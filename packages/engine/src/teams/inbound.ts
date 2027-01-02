import { and, asc, eq, gte, isNull, lt, or, schema, sql } from "@contobot/db";
import { type AppLocale, appLocale } from "@contobot/i18n/locale";
import { type AnswerCard, answerCardsAsText } from "@contobot/ui/answer/cards";
import { type ApprovalView, decideApproval } from "../approvals";
import { canTalkTo, REACH_COLUMNS, speakerFor } from "../audience";
import { sha256 } from "../crypto";
import { openPersonAgentDm } from "../dms";
import { ForbiddenError, NotFoundError } from "../errors";
import { publishMessageCreated } from "../events";
import { wantMachine } from "../machine-wake";
import { inStandby } from "../machines";
import { hiddenInstructionsText } from "../message-preview";
import { insertMessageWithRuns, messageView } from "../messages";
import { getMembership } from "../organizations";
import { type AgentQuestionRow, answerQuestion, dismissQuestion } from "../questions";
import { personLocale } from "../requester";
import { closedRefusal, orgStanding } from "../standing";
import type { Approval } from "../tools/gateway";
import { buildApprovalAdaptiveCard, buildQuestionAdaptiveCard, buildResolvedAdaptiveCard, cardText } from "./cards";
import { getValidOrgGraphToken, openBotClientSecret, provisionerOf, requireTeamsConfig } from "./connection";
import { validateTeamsTenant, verifyTeamsBotJwt } from "./jwt";
import type {
  AdaptiveCardAttachment,
  BotFrameworkActivity,
  TeamsBotRow,
  TeamsConnectionRow,
  TeamsConversationType,
  TeamsDeps,
  TeamsMessageMeta,
} from "./types";

const {
  agentRuns,
  agents,
  machines,
  messages,
  organizationMembers,
  teamsBots,
  teamsCards,
  teamsConnections,
  teamsConversations,
  users,
} = schema;

/**
 * Determines whether an incoming Teams message activity is addressed to this bot.
 * - Echoes from the bot itself are never addressed to it.
 * - Direct messages (`conversationType === "personal"`) are always addressed to it.
 * - Team channels and group chats are addressed ONLY when the bot is explicitly `@mention`ed.
 */
export function isActivityAddressedToBot(
  activity: BotFrameworkActivity,
  bot: Pick<TeamsBotRow, "entraAppId">,
): boolean {
  if (activity.type !== "message") return false;
  if (activity.from?.role === "bot") return false;
  const recipientId = activity.recipient?.id?.trim();
  const fromId = activity.from?.id?.trim();
  if (recipientId && fromId && recipientId.toLowerCase() === fromId.toLowerCase()) return false;

  const convType =
    activity.conversation?.conversationType ?? (activity.conversation?.isGroup ? "groupChat" : "personal");
  if (convType === "personal") return true;

  const botIds = new Set<string>();
  if (recipientId) botIds.add(recipientId.toLowerCase());
  if (bot.entraAppId) {
    botIds.add(bot.entraAppId.toLowerCase());
    botIds.add(`28:${bot.entraAppId.toLowerCase()}`);
  }
  return (activity.entities ?? []).some((entity) => {
    if (entity.type !== "mention") return false;
    const mentionedId = entity.mentioned?.id?.trim().toLowerCase();
    return Boolean(mentionedId && botIds.has(mentionedId));
  });
}

/** Strips `<at>BotName</at>` mention tags targeting the bot from Teams message text. */
export function stripBotMentions(activity: BotFrameworkActivity, bot: Pick<TeamsBotRow, "entraAppId">): string {
  let text = activity.text ?? "";
  const botIds = new Set<string>();
  if (activity.recipient?.id) botIds.add(activity.recipient.id.trim().toLowerCase());
  if (bot.entraAppId) {
    botIds.add(bot.entraAppId.toLowerCase());
    botIds.add(`28:${bot.entraAppId.toLowerCase()}`);
  }
  for (const entity of activity.entities ?? []) {
    if (entity.type !== "mention") continue;
    const mentionedId = entity.mentioned?.id?.trim().toLowerCase();
    if (mentionedId && botIds.has(mentionedId) && entity.text) {
      text = text.replace(entity.text, " ");
    }
  }
  return text
    .replace(/<at>[^<]*<\/at>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extracts an Adaptive Card action payload from either `Action.Submit` (`message.value`) or `Action.Execute` (`invoke`). */
function extractCardAction(activity: BotFrameworkActivity): Record<string, unknown> | null {
  if (activity.type === "invoke" && activity.name === "adaptiveCard/action") {
    const action = (activity.value as { action?: { data?: Record<string, unknown> } } | undefined)?.action;
    if (action?.data && typeof action.data.contobotAction === "string") {
      return action.data;
    }
  }
  if (activity.type === "message" && activity.value && typeof activity.value.contobotAction === "string") {
    return activity.value;
  }
  return null;
}

interface TeamsActor {
  /** The member of the workspace who wrote, or null: nobody here has that Microsoft account's email. */
  userId: string | null;
  displayName: string;
  locale: AppLocale;
}

/**
 * Who wrote, as a member of the workspace: the Microsoft account Teams names, looked up in the connected organization,
 * by its email. Never anyone else in their place: the agent works with the permissions of whoever asks, so a colleague
 * (or a guest) with no account here neither talks to it nor decides anything.
 */
async function teamsActor(
  deps: TeamsDeps,
  conn: TeamsConnectionRow,
  activity: BotFrameworkActivity,
): Promise<TeamsActor> {
  const unknown: TeamsActor = {
    userId: null,
    displayName: activity.from?.name?.trim() || "Microsoft Teams",
    locale: appLocale([activity.locale], true) ?? "en",
  };
  const aadId = activity.from?.aadObjectId?.trim();
  if (!aadId) return unknown;
  const { accessToken } = await getValidOrgGraphToken(deps, conn);
  const person = await provisionerOf(deps).lookupUser({ orgAccessToken: accessToken, aadIdOrEmail: aadId });
  if (!person?.email) return unknown;
  const [member] = await deps.db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(organizationMembers.orgId, conn.orgId), sql`lower(${users.email}) = ${person.email.toLowerCase()}`))
    .limit(1);
  // `getMembership` leaves out a blocked member.
  if (!member || !(await getMembership(deps.db, member.userId, conn.orgId))) return unknown;
  return {
    userId: member.userId,
    displayName: person.displayName || unknown.displayName,
    locale: await personLocale(deps.db, member.userId, activity.locale),
  };
}

async function botToken(deps: TeamsDeps, bot: TeamsBotRow, conn: TeamsConnectionRow): Promise<string> {
  return provisionerOf(deps).getBotAccessToken({
    tenantId: conn.tenantId,
    appId: bot.entraAppId ?? "",
    appSecret: await openBotClientSecret(deps, bot),
  });
}

/** A line from the bot itself where the activity came from (why it did nothing). Best effort; nothing is stored. */
async function sayInTeams(
  deps: TeamsDeps,
  bot: TeamsBotRow,
  conn: TeamsConnectionRow,
  activity: BotFrameworkActivity,
  out: Record<string, unknown>,
) {
  const conversationId = activity.conversation?.id?.trim();
  if (!conversationId || !activity.serviceUrl) return;
  try {
    await provisionerOf(deps).sendBotActivity({
      botAccessToken: await botToken(deps, bot, conn),
      serviceUrl: activity.serviceUrl,
      conversationId,
      replyToActivityId: activity.id,
      activity: out,
    });
  } catch (error) {
    deps.log?.warn("Teams line not sent", { botId: bot.id, error: String(error) });
  }
}

/** The message a Teams thread's conversation hangs from here, which says where it comes from. It tells nobody. */
async function openTeamsThread(
  deps: TeamsDeps,
  bot: TeamsBotRow,
  channelId: string,
  title: string,
  activity: BotFrameworkActivity,
): Promise<string> {
  const place = activity.conversation?.name?.trim() || activity.channelData?.channel?.name?.trim();
  const { message } = await insertMessageWithRuns(
    deps.db,
    {
      orgId: bot.orgId,
      channelId,
      threadId: null,
      author: { type: "agent", agentId: bot.agentId, runId: null, hop: 0, stretchId: null },
      body: place ? `${title}: ${place.slice(0, 120)}` : title,
    },
    { startRuns: false, deliver: false, kind: "dm" },
  );
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(message));
  return message.id;
}

/** Wakes a sleeping workspace managed machine (`standbyAt !== null`) so the run can wait and resume on it. */
async function wakeSleepingWorkspaceMachine(
  deps: TeamsDeps,
  orgId: string,
  agentMachineId: string | null,
): Promise<boolean> {
  const nowMs = (deps.now?.() ?? new Date()).getTime();
  const rows = await deps.db
    .select({ id: machines.id, kind: machines.kind, standbyAt: machines.standbyAt })
    .from(machines)
    .where(and(eq(machines.orgId, orgId), isNull(machines.deletedAt)));

  const target =
    (agentMachineId ? rows.find((m) => m.id === agentMachineId) : null) ??
    rows.find((m) => m.kind === "managed") ??
    null;

  if (target && inStandby(target)) {
    await wantMachine(deps.db, target.id, "run", nowMs);
    return true;
  }
  return false;
}

export interface HandleTeamsWebhookResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Handles an incoming Bot Framework webhook POST for a specific agent bot (`/api/webhooks/teams/messages/:botId`).
 *
 * Security & filtering invariants:
 * 1. Rejects when Teams is not configured (`404`).
 * 2. Verifies Microsoft Bot Framework RS256 JWT signature + `aud === bot.entraAppId` + `serviceUrl` (`401`).
 * 3. Verifies tenant ID matches the workspace's connected M365 organization (`403`).
 * 4. Handles Adaptive Card button clicks (questions & approvals) and resumes paused runs.
 * 5. Discards any message not addressed to the bot (non-mention in channels/groups) with ZERO database writes.
 * 6. Wakes a sleeping workspace machine if in standby, and routes addressed messages through ContoBot's run engine.
 */
export async function handleTeamsWebhookActivity(
  deps: TeamsDeps,
  botId: string,
  authHeader: string | undefined,
  activity: BotFrameworkActivity,
): Promise<HandleTeamsWebhookResult> {
  requireTeamsConfig(deps);

  const [bot] = await deps.db
    .select()
    .from(teamsBots)
    .where(and(eq(teamsBots.id, botId), eq(teamsBots.status, "active")))
    .limit(1);
  if (!bot?.entraAppId) {
    return { status: 404, body: { error: "Teams bot not found" } };
  }

  const [conn] = await deps.db
    .select()
    .from(teamsConnections)
    .where(and(eq(teamsConnections.id, bot.connectionId), eq(teamsConnections.status, "connected")))
    .limit(1);
  if (!conn) {
    return { status: 404, body: { error: "Teams organization connection not active" } };
  }

  // 1. Verify Microsoft Bot Framework JWT signature, audience and serviceUrl
  const jwtResult = deps.verifyJwt
    ? await deps.verifyJwt(authHeader, bot.entraAppId, activity.serviceUrl)
    : await verifyTeamsBotJwt(authHeader, bot.entraAppId, activity.serviceUrl, {
        http: deps.http ?? fetch,
        now: deps.now,
      });
  if (!jwtResult.valid) {
    return { status: 401, body: { error: "unauthorized", reason: jwtResult.reason ?? "invalid_signature" } };
  }

  // 2. Verify channel and Microsoft 365 organization tenant
  if (activity.channelId && activity.channelId !== "msteams") {
    return { status: 403, body: { error: "forbidden", reason: "unsupported_channel" } };
  }
  const tenantCheck = validateTeamsTenant(activity, conn.tenantId);
  if (!tenantCheck.ok) {
    return { status: 403, body: { error: "forbidden", reason: tenantCheck.reason ?? "tenant_mismatch" } };
  }

  const [agent] = await deps.db
    .select({
      ...REACH_COLUMNS,
      id: agents.id,
      orgId: agents.orgId,
      name: agents.name,
      machineId: agents.machineId,
    })
    .from(agents)
    .where(
      and(eq(agents.id, bot.agentId), eq(agents.orgId, bot.orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)),
    )
    .limit(1);
  if (!agent) {
    return { status: 404, body: { error: "Agent unavailable" } };
  }

  // A workspace that was closed or is being deleted takes nothing new, like in the apps.
  if (closedRefusal(await orgStanding(deps.db, bot.orgId))) {
    return { status: 200, body: { ok: true, ignored: true, reason: "workspace_closed" } };
  }

  // 3. Adaptive Card button actions (questions & approvals)
  const cardAction = extractCardAction(activity);
  if (cardAction) {
    return handleTeamsCardAction(deps, bot, conn, agent, activity, cardAction);
  }

  // 4. Filter: non-addressed messages are immediately discarded with ZERO DB writes
  if (!isActivityAddressedToBot(activity, bot)) {
    return { status: 200, body: { ok: true, ignored: true } };
  }

  const text = stripBotMentions(activity, bot);
  if (!text) {
    return { status: 200, body: { ok: true, ignored: true } };
  }

  const conversationId = activity.conversation?.id?.trim();
  const serviceUrl = activity.serviceUrl?.trim();
  if (!conversationId || !serviceUrl) {
    return { status: 400, body: { error: "missing conversation context" } };
  }

  const { userId, displayName, locale } = await teamsActor(deps, conn, activity);
  if (!userId) {
    const words = cardText(locale, "unknownPerson", { agent: agent.name });
    await sayInTeams(deps, bot, conn, activity, { type: "message", text: words });
    return { status: 200, body: { ok: true, ignored: true, reason: "no_workspace_member" } };
  }

  // Who may talk to the agent here may talk to it there, and nobody else.
  const speaker = await speakerFor(deps.db, bot.orgId, userId);
  if (!canTalkTo(agent, userId, speaker)) {
    const words = cardText(locale, "noAccess", { agent: agent.name });
    await sayInTeams(deps, bot, conn, activity, { type: "message", text: words });
    return { status: 200, body: { ok: true, ignored: true, reason: "agent_audience_forbidden" } };
  }

  // 5. Wake sleeping workspace machine if in standby
  const wokeMachine = await wakeSleepingWorkspaceMachine(deps, bot.orgId, agent.machineId ?? null);

  await sayInTeams(deps, bot, conn, activity, { type: "typing" });

  // 6. Map Teams conversation/thread -> ContoBot DM/thread
  const convType = (
    activity.conversation?.conversationType === "channel" || activity.conversation?.conversationType === "groupChat"
      ? activity.conversation.conversationType
      : "personal"
  ) as TeamsConversationType;
  const now = deps.now?.() ?? new Date();

  // Each person talks in their own DM with the agent, also when several mention it in one Teams thread: what one of them
  // has with it is never another's to read.
  const dm = await openPersonAgentDm(deps.db, bot.orgId, userId, agent.id);
  const [known] = await deps.db
    .select()
    .from(teamsConversations)
    .where(
      and(
        eq(teamsConversations.botId, bot.id),
        eq(teamsConversations.teamsConversationId, conversationId),
        eq(teamsConversations.memberUserId, userId),
      ),
    )
    .limit(1);
  const existingConv = known?.channelId === dm.id ? known : undefined;

  // Post through ContoBot's normal person message pipeline (triggers agent run with full tools, permissions, standby wait)
  const postFn = deps.postPersonMessage;
  if (!postFn) {
    throw new Error("Teams inbound handler requires postPersonMessage dependency");
  }

  // A Teams thread or group is its own thread in that DM: in the main conversation the mention would join whatever the
  // agent is doing there for this person, and the two answers would mix.
  const threadId =
    convType === "personal"
      ? undefined
      : (existingConv?.threadId ?? (await openTeamsThread(deps, bot, dm.id, cardText(locale, "thread"), activity)));
  const teams: TeamsMessageMeta = {
    botId: bot.id,
    conversationId,
    serviceUrl,
    activityId: activity.id ?? null,
    replyToId: activity.id ?? activity.replyToId ?? null,
    conversationType: convType,
    senderName: displayName,
    senderAadId: activity.from?.aadObjectId ?? null,
    teamId: activity.channelData?.team?.id ?? null,
    teamGroupId: activity.channelData?.team?.aadGroupId ?? null,
    teamsChannelId: activity.channelData?.channel?.id ?? null,
  };
  const posted = await postFn(userId, bot.orgId, dm.id, {
    body: text,
    // Microsoft sends an activity again when our answer is late: the same one is posted once.
    ...(activity.id ? { clientId: `teams-${sha256(`${bot.id}|${conversationId}|${activity.id}`).slice(0, 48)}` } : {}),
    ...(threadId ? { threadId } : {}),
    origin: "teams",
    meta: { readOutside: true, teams },
  });

  await deps.db
    .insert(teamsConversations)
    .values({
      orgId: bot.orgId,
      botId: bot.id,
      teamsConversationId: conversationId,
      conversationType: convType,
      serviceUrl,
      teamId: activity.channelData?.team?.id ?? null,
      teamsChannelId: activity.channelData?.channel?.id ?? null,
      replyToActivityId: activity.id ?? activity.replyToId ?? null,
      channelId: dm.id,
      threadId: threadId ?? null,
      memberUserId: userId,
      senderAadId: activity.from?.aadObjectId ?? null,
      senderName: displayName,
      lastActivityAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [teamsConversations.botId, teamsConversations.teamsConversationId, teamsConversations.memberUserId],
      set: {
        serviceUrl,
        channelId: dm.id,
        replyToActivityId: activity.id ?? activity.replyToId ?? null,
        threadId: threadId ?? null,
        senderName: displayName,
        lastActivityAt: now,
      },
    });

  deps.wakeWorkers?.();
  return {
    status: 200,
    body: { ok: true, messageId: posted.id, wokeMachine },
  };
}

/** Handles Adaptive Card button clicks for questions (`ask_user`) and approvals (`approvals`), as whoever clicked. */
async function handleTeamsCardAction(
  deps: TeamsDeps,
  bot: TeamsBotRow,
  conn: TeamsConnectionRow,
  agent: { name: string },
  activity: BotFrameworkActivity,
  data: Record<string, unknown>,
): Promise<HandleTeamsWebhookResult> {
  const action = String(data.contobotAction ?? "");
  const { userId, locale } = await teamsActor(deps, conn, activity);
  if (!userId) {
    const words = cardText(locale, "unknownPerson", { agent: agent.name });
    await sayInTeams(deps, bot, conn, activity, { type: "message", text: words });
    return { status: 403, body: { error: "no_workspace_member" } };
  }

  const invoke = activity.type === "invoke";
  const resolved = async (
    kind: "question" | "approval",
    targetId: string,
    view: ResolvedCard,
  ): Promise<HandleTeamsWebhookResult> => {
    await syncTeamsCardResolved(deps, bot.orgId, kind, targetId, view);
    deps.wakeWorkers?.();
    if (!invoke) return { status: 200, body: { ok: true } };
    return {
      status: 200,
      body: {
        statusCode: 200,
        type: "application/vnd.microsoft.card.adaptive",
        value: (await resolvedCard(deps, agent.name, view)).content,
      },
    };
  };

  try {
    if (action === "question_answer") {
      const questionId = String(data.questionId ?? "");
      const choice = typeof data.choice === "string" && data.choice.trim() ? data.choice.trim() : undefined;
      const text =
        typeof data.answerText === "string" && data.answerText.trim()
          ? data.answerText.trim()
          : typeof activity.value?.answerText === "string" && activity.value.answerText.trim()
            ? activity.value.answerText.trim()
            : undefined;
      const answered = await answerQuestion({ db: deps.db, pubsub: deps.pubsub }, userId, bot.orgId, questionId, {
        choice,
        text,
      });
      return await resolved("question", questionId, {
        title: answered.text,
        outcome: "answered",
        words: answered.answer,
        byUserId: userId,
      });
    }

    if (action === "question_dismiss") {
      const questionId = String(data.questionId ?? "");
      const dismissed = await dismissQuestion({ db: deps.db, pubsub: deps.pubsub }, userId, bot.orgId, questionId);
      return await resolved("question", questionId, { title: dismissed.text, outcome: "skipped", byUserId: userId });
    }

    if (action === "approval_decide") {
      const approvalId = String(data.approvalId ?? "");
      const decision = data.decision === "approve" ? "approve" : data.decision === "refuse" ? "refuse" : null;
      if (!decision) return { status: 400, body: { error: "invalid_decision" } };
      const reason =
        typeof data.reason === "string" && data.reason.trim()
          ? data.reason.trim()
          : typeof activity.value?.reason === "string" && activity.value.reason.trim()
            ? activity.value.reason.trim()
            : undefined;
      if (!deps.pubsub) {
        throw new Error("PubSub is required to decide approvals from Teams");
      }
      const decided = await decideApproval(
        { db: deps.db, pubsub: deps.pubsub, now: deps.now },
        userId,
        bot.orgId,
        approvalId,
        { decision, reason },
      );
      return await resolved("approval", approvalId, {
        title: decided.title,
        outcome: decision === "approve" ? "approved" : "refused",
        words: decision === "refuse" ? reason : null,
        byUserId: userId,
      });
    }

    return { status: 400, body: { error: "unknown_card_action" } };
  } catch (err) {
    // Answered already, expired, or not theirs to decide: a button that does nothing would look broken.
    await sayInTeams(deps, bot, conn, activity, { type: "message", text: cardText(locale, "failed") });
    if (err instanceof ForbiddenError) return { status: 403, body: { error: err.message } };
    if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
    return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
  }
}

interface TeamsTarget {
  bot: TeamsBotRow;
  conn: TeamsConnectionRow;
  conversationId: string;
  serviceUrl: string;
  replyToActivityId: string | null;
  /** Who asked there: the cards are in their language. */
  askedBy: string | null;
}

/** What `meta.teams` keeps of a message that came from Teams. */
export function teamsMetaOf(meta: unknown): TeamsMessageMeta | null {
  const teams = (meta as { teams?: Partial<TeamsMessageMeta> } | null | undefined)?.teams;
  return typeof teams?.conversationId === "string" && typeof teams.serviceUrl === "string" && teams.botId
    ? (teams as TeamsMessageMeta)
    : null;
}

/**
 * Where in Teams a run's words go back: the chat or thread its own request came from, never what a routine or a
 * question asked in the app writes in the same conversation. What joined the run while it worked counts too: a private
 * message from Teams takes the answer there, one typed in the app keeps it in the app, and a run asked in a channel or
 * a group goes silent there once anything from elsewhere joined it, since its answer may carry that.
 */
async function teamsTargetOfRun(
  deps: TeamsDeps,
  orgId: string,
  agentId: string,
  runId: string | null,
  before?: Date,
): Promise<TeamsTarget | null> {
  if (!deps.config || !runId) return null;
  const [trigger] = await deps.db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      threadId: messages.threadId,
      createdAt: messages.createdAt,
      meta: messages.meta,
    })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.id, agentRuns.triggerMessageId), eq(messages.orgId, agentRuns.orgId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId), eq(agentRuns.agentId, agentId)))
    .limit(1);
  if (!trigger) return null;

  const said = await deps.db
    .select({ meta: messages.meta, userId: messages.authorUserId })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, trigger.channelId),
        eq(messages.authorType, "person"),
        gte(messages.createdAt, trigger.createdAt),
        before ? or(eq(messages.id, trigger.id), lt(messages.createdAt, before)) : undefined,
        trigger.threadId
          ? eq(messages.threadId, trigger.threadId)
          : or(isNull(messages.threadId), eq(messages.threadId, trigger.id)),
      ),
    )
    .orderBy(asc(messages.createdAt));
  const from = said.map((m) => ({ teams: teamsMetaOf(m.meta), userId: m.userId }));
  const last = from.at(-1);
  const shared = from.find((m) => m.teams && m.teams.conversationType !== "personal")?.teams?.conversationId;
  if (shared && from.some((m) => m.teams?.conversationId !== shared)) return null;
  if (!last?.teams) return null;

  const [active] = await deps.db
    .select({ bot: teamsBots, conn: teamsConnections })
    .from(teamsBots)
    .innerJoin(teamsConnections, eq(teamsConnections.id, teamsBots.connectionId))
    .where(
      and(
        eq(teamsBots.id, last.teams.botId),
        eq(teamsBots.orgId, orgId),
        eq(teamsBots.agentId, agentId),
        eq(teamsBots.status, "active"),
        eq(teamsConnections.status, "connected"),
      ),
    )
    .limit(1);
  if (!active?.bot.entraAppId) return null;
  return {
    ...active,
    conversationId: last.teams.conversationId,
    serviceUrl: last.teams.serviceUrl,
    replyToActivityId: last.teams.replyToId,
    askedBy: last.userId,
  };
}

async function postToTarget(deps: TeamsDeps, target: TeamsTarget, activity: Record<string, unknown>) {
  return provisionerOf(deps).sendBotActivity({
    botAccessToken: await botToken(deps, target.bot, target.conn),
    serviceUrl: target.serviceUrl,
    conversationId: target.conversationId,
    replyToActivityId: target.replyToActivityId,
    activity,
  });
}

/**
 * Mirrors an agent's reply in ContoBot back to the originating Microsoft Teams chat or thread.
 * Skips question/approval cards (those are posted as interactive Adaptive Cards by `mirrorTeamsQuestionCard`/`mirrorTeamsApprovalCard`).
 */
export async function mirrorTeamsAgentReply(
  deps: TeamsDeps,
  message: Pick<
    typeof schema.messages.$inferSelect,
    "id" | "orgId" | "authorType" | "authorAgentId" | "agentRunId" | "body" | "createdAt"
  > &
    Partial<Pick<typeof schema.messages.$inferSelect, "meta">>,
): Promise<boolean> {
  if (message.authorType !== "agent" || !message.authorAgentId) return false;
  const meta = message.meta as Record<string, unknown> | undefined;
  // Pause cards are sent as interactive Adaptive Cards separately; skip plain text mirrors of cards/notices.
  if (meta?.question || meta?.approval || meta?.approvals || meta?.notice || meta?.noAi || meta?.movedOn) {
    return false;
  }

  const shownCards = Array.isArray(meta?.cards) ? (meta.cards as AnswerCard[]) : null;
  const text = [answerCardsAsText(message.body, shownCards).trim(), hiddenInstructionsText(meta)]
    .filter(Boolean)
    .join("\n\n");
  if (!text) return false;

  const target = await teamsTargetOfRun(
    deps,
    message.orgId,
    message.authorAgentId,
    message.agentRunId,
    message.createdAt,
  );
  if (!target) return false;
  await postToTarget(deps, target, { type: "message", textFormat: "markdown", text });
  return true;
}

async function agentName(deps: TeamsDeps, agentId: string) {
  const [agent] = await deps.db.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId)).limit(1);
  return agent?.name ?? "ContoBot";
}

async function postCard(
  deps: TeamsDeps,
  target: TeamsTarget,
  kind: "question" | "approval",
  targetId: string,
  card: AdaptiveCardAttachment,
) {
  const sent = await postToTarget(deps, target, { type: "message", attachments: [card] });
  await deps.db
    .insert(teamsCards)
    .values({
      orgId: target.bot.orgId,
      botId: target.bot.id,
      kind,
      targetId,
      teamsConversationId: target.conversationId,
      serviceUrl: target.serviceUrl,
      activityId: sent.id,
      status: "open",
    })
    .onConflictDoNothing();
}

/** Posts an interactive Adaptive Card to Teams when a Teams-originated agent run asks a question (`ask_user`). */
export async function mirrorTeamsQuestionCard(
  deps: TeamsDeps,
  question: AgentQuestionRow,
  why?: string | null,
): Promise<boolean> {
  const target = await teamsTargetOfRun(deps, question.orgId, question.agentId, question.runId);
  if (!target) return false;
  const card = buildQuestionAdaptiveCard({
    locale: await personLocale(deps.db, target.askedBy),
    questionId: question.id,
    agentName: await agentName(deps, question.agentId),
    text: question.text,
    choices: question.choices,
    choiceNotes: question.choiceNotes,
    why,
  });
  await postCard(deps, target, "question", question.id, card);
  return true;
}

/** Posts an interactive Adaptive Card to Teams when a Teams-originated agent run requests an approval. */
export async function mirrorTeamsApprovalCard(
  deps: TeamsDeps,
  orgId: string,
  approval: Pick<Approval | ApprovalView, "id" | "agentId" | "runId" | "title" | "detail" | "tool" | "why">,
): Promise<boolean> {
  const target = await teamsTargetOfRun(deps, orgId, approval.agentId, approval.runId);
  if (!target) return false;
  const card = buildApprovalAdaptiveCard({
    locale: await personLocale(deps.db, target.askedBy),
    approvalId: approval.id,
    agentName: await agentName(deps, approval.agentId),
    title: approval.title,
    detail: approval.detail,
    tool: approval.tool,
    why: approval.why,
  });
  await postCard(deps, target, "approval", approval.id, card);
  return true;
}

/** How a question or an approval ended, whoever ended it and from wherever. */
export interface ResolvedCard {
  title: string;
  outcome: "answered" | "skipped" | "approved" | "refused";
  /** The answer, or why it was refused. */
  words?: string | null;
  byUserId: string;
}

async function resolvedCard(deps: TeamsDeps, name: string, view: ResolvedCard) {
  const [by] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, view.byUserId)).limit(1);
  const key = view.outcome === "refused" && view.words ? "refusedWhy" : view.outcome;
  const line = cardText(await personLocale(deps.db, view.byUserId), key, {
    name: by?.name ?? "ContoBot",
    words: view.words ?? "",
  });
  return buildResolvedAdaptiveCard({ agentName: name, title: view.title, statusLine: line });
}

/** Updates a posted Teams Adaptive Card in place once resolved (from either Teams or ContoBot web/mobile). */
export async function syncTeamsCardResolved(
  deps: TeamsDeps,
  orgId: string,
  kind: "question" | "approval",
  targetId: string,
  view: ResolvedCard,
): Promise<boolean> {
  if (!deps.config?.appId || !deps.config?.appSecret) return false;

  const [cardRow] = await deps.db
    .select()
    .from(teamsCards)
    .where(
      and(
        eq(teamsCards.orgId, orgId),
        eq(teamsCards.kind, kind),
        eq(teamsCards.targetId, targetId),
        eq(teamsCards.status, "open"),
      ),
    )
    .limit(1);
  if (!cardRow) return false;

  const [bot] = await deps.db.select().from(teamsBots).where(eq(teamsBots.id, cardRow.botId)).limit(1);
  const [conn] = bot
    ? await deps.db.select().from(teamsConnections).where(eq(teamsConnections.id, bot.connectionId)).limit(1)
    : [];

  const now = deps.now?.() ?? new Date();
  await deps.db.update(teamsCards).set({ status: "resolved", resolvedAt: now }).where(eq(teamsCards.id, cardRow.id));

  if (!bot?.entraAppId || !conn || conn.status !== "connected") return false;

  // Teams gave the card no id: there is nothing to change in place.
  if (!cardRow.activityId) return false;
  try {
    const card = await resolvedCard(deps, await agentName(deps, bot.agentId), view);
    await provisionerOf(deps).updateBotActivity({
      botAccessToken: await botToken(deps, bot, conn),
      serviceUrl: cardRow.serviceUrl,
      conversationId: cardRow.teamsConversationId,
      activityId: cardRow.activityId,
      activity: { type: "message", id: cardRow.activityId, attachments: [card] },
    });
    return true;
  } catch (err) {
    deps.log?.warn("Failed to update resolved Teams Adaptive Card", {
      cardId: cardRow.id,
      error: String(err),
    });
    return false;
  }
}
