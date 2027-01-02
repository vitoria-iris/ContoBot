import { and, desc, eq, gt, isNull, lt, schema, sql } from "@contobot/db";
import { type AnswerCard, answerCardsAsText } from "@contobot/ui/answer/cards";
import { type ApprovalView, decideApproval } from "../approvals";
import { canTalkTo, REACH_COLUMNS, speakerFor } from "../audience";
import { openPersonAgentDm } from "../dms";
import { ForbiddenError, NotFoundError } from "../errors";
import { wantMachine } from "../machine-wake";
import { inStandby } from "../machines";
import { hiddenInstructionsText } from "../message-preview";
import { type AgentQuestionRow, answerQuestion, dismissQuestion } from "../questions";
import type { Approval } from "../tools/gateway";
import { buildApprovalAdaptiveCard, buildQuestionAdaptiveCard, buildResolvedAdaptiveCard } from "./cards";
import { getValidOrgGraphToken, openBotClientSecret, provisionerOf, requireTeamsConfig } from "./connection";
import { validateTeamsTenant, verifyTeamsBotJwt } from "./jwt";
import type { BotFrameworkActivity, TeamsBotRow, TeamsConnectionRow, TeamsDeps } from "./types";

const {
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

/** How long after a Teams message in a mapped conversation agent replies mirror back to Teams. */
export const TEAMS_MIRROR_MS = 24 * 60 * 60_000;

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

/** Resolves the ContoBot workspace user for a Teams sender (AAD email lookup -> fallback to agent owner/connector). */
async function resolveTeamsActorUserId(
  deps: TeamsDeps,
  conn: TeamsConnectionRow,
  agent: Pick<
    typeof agents.$inferSelect,
    "id" | "orgId" | "ownerUserId" | "audienceMode" | "audienceUserIds" | "audienceRoleIds"
  >,
  activity: BotFrameworkActivity,
  strictForAction = false,
): Promise<{ userId: string | null; displayName: string }> {
  const senderName = activity.from?.name?.trim() || "Teams user";
  const aadId = activity.from?.aadObjectId?.trim();

  if (aadId) {
    try {
      const { accessToken } = await getValidOrgGraphToken(deps, conn);
      const graphUser = await provisionerOf(deps).lookupUser({ orgAccessToken: accessToken, aadIdOrEmail: aadId });
      if (graphUser?.email) {
        const [member] = await deps.db
          .select({ userId: organizationMembers.userId })
          .from(organizationMembers)
          .innerJoin(users, eq(users.id, organizationMembers.userId))
          .where(
            and(
              eq(organizationMembers.orgId, conn.orgId),
              sql`lower(${users.email}) = ${graphUser.email.toLowerCase()}`,
            ),
          )
          .limit(1);
        if (member) {
          return { userId: member.userId, displayName: graphUser.displayName || senderName };
        }
      }
    } catch {
      // Fall through to workspace authority fallback when Graph lookup is unavailable.
    }
  }

  // Fallback for tenant-verified M365 members whose ContoBot email isn't matched yet.
  if (strictForAction) {
    return { userId: agent.ownerUserId ?? conn.connectedByUserId ?? null, displayName: senderName };
  }
  return { userId: agent.ownerUserId ?? conn.connectedByUserId ?? null, displayName: senderName };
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

  const { userId, displayName } = await resolveTeamsActorUserId(deps, conn, agent, activity);
  if (!userId) {
    return { status: 403, body: { error: "no_workspace_actor" } };
  }

  // Respect ContoBot's agent audience rules for matched members
  const speaker = await speakerFor(deps.db, bot.orgId, userId);
  if (!canTalkTo(agent, userId, speaker)) {
    return { status: 403, body: { error: "agent_audience_forbidden" } };
  }

  // 5. Wake sleeping workspace machine if in standby
  const wokeMachine = await wakeSleepingWorkspaceMachine(deps, bot.orgId, agent.machineId ?? null);

  // Send a lightweight typing indicator (best effort) so the Teams user sees activity immediately
  const provisioner = provisionerOf(deps);
  try {
    const botSecret = await openBotClientSecret(deps, bot);
    const botToken = await provisioner.getBotAccessToken({
      tenantId: conn.tenantId,
      appId: bot.entraAppId,
      appSecret: botSecret,
    });
    await provisioner
      .sendBotActivity({
        botAccessToken: botToken,
        serviceUrl,
        conversationId,
        replyToActivityId: activity.id,
        activity: { type: "typing" },
      })
      .catch(() => {});
  } catch {
    // Never block message ingestion if typing indicator fails.
  }

  // 6. Map Teams conversation/thread -> ContoBot DM/thread
  const convType = (
    activity.conversation?.conversationType === "channel" || activity.conversation?.conversationType === "groupChat"
      ? activity.conversation.conversationType
      : "personal"
  ) as "personal" | "channel" | "groupChat";
  const now = deps.now?.() ?? new Date();

  const [existingConv] = await deps.db
    .select()
    .from(teamsConversations)
    .where(and(eq(teamsConversations.botId, bot.id), eq(teamsConversations.teamsConversationId, conversationId)))
    .limit(1);

  const dm = existingConv
    ? { id: existingConv.channelId }
    : await openPersonAgentDm(deps.db, bot.orgId, userId, agent.id);

  // Post through ContoBot's normal person message pipeline (triggers agent run with full tools, permissions, standby wait)
  const postFn = deps.postPersonMessage;
  if (!postFn) {
    throw new Error("Teams inbound handler requires postPersonMessage dependency");
  }

  const threadId = convType === "personal" ? undefined : (existingConv?.threadId ?? undefined);
  const posted = await postFn(userId, bot.orgId, dm.id, {
    body: text,
    ...(threadId ? { threadId } : {}),
    origin: "teams",
    meta: {
      readOutside: true,
      teams: {
        botId: bot.id,
        conversationId,
        serviceUrl,
        activityId: activity.id ?? null,
        replyToId: activity.id ?? activity.replyToId ?? null,
        conversationType: convType,
        senderName: displayName,
        senderAadId: activity.from?.aadObjectId ?? null,
        teamId: activity.channelData?.team?.id ?? null,
        teamsChannelId: activity.channelData?.channel?.id ?? null,
      },
    },
  });

  const resolvedThreadId = convType === "personal" ? null : (existingConv?.threadId ?? posted.threadId ?? posted.id);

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
      threadId: resolvedThreadId,
      memberUserId: userId,
      senderAadId: activity.from?.aadObjectId ?? null,
      senderName: displayName,
      lastActivityAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: [teamsConversations.botId, teamsConversations.teamsConversationId],
      set: {
        serviceUrl,
        replyToActivityId: activity.id ?? activity.replyToId ?? null,
        ...(resolvedThreadId ? { threadId: resolvedThreadId } : {}),
        memberUserId: userId,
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

/** Handles Adaptive Card button clicks for questions (`ask_user`) and approvals (`approvals`). */
async function handleTeamsCardAction(
  deps: TeamsDeps,
  bot: TeamsBotRow,
  conn: TeamsConnectionRow,
  agent: Pick<
    typeof agents.$inferSelect,
    "id" | "orgId" | "name" | "ownerUserId" | "audienceMode" | "audienceUserIds" | "audienceRoleIds"
  >,
  activity: BotFrameworkActivity,
  data: Record<string, unknown>,
): Promise<HandleTeamsWebhookResult> {
  const action = String(data.contobotAction ?? "");
  const { userId, displayName } = await resolveTeamsActorUserId(deps, conn, agent, activity, true);
  if (!userId) return { status: 403, body: { error: "no_workspace_actor" } };

  const invoke = activity.type === "invoke";
  const replyPayload = (statusLine: string, title: string) =>
    invoke
      ? {
          status: 200,
          body: {
            statusCode: 200,
            type: "application/vnd.microsoft.card.adaptive",
            value: buildResolvedAdaptiveCard({ agentName: agent.name, title, statusLine }).content,
          },
        }
      : { status: 200, body: { ok: true, status: statusLine } };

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
      const statusLine = `Respondido por ${displayName}: ${answered.answer ?? choice ?? text ?? "OK"}`;
      await syncTeamsCardResolved(deps, bot.orgId, "question", questionId, {
        agentName: agent.name,
        title: answered.text,
        statusLine,
      });
      deps.wakeWorkers?.();
      return replyPayload(statusLine, answered.text);
    }

    if (action === "question_dismiss") {
      const questionId = String(data.questionId ?? "");
      const dismissed = await dismissQuestion({ db: deps.db, pubsub: deps.pubsub }, userId, bot.orgId, questionId);
      const statusLine = `Pulado por ${displayName}`;
      await syncTeamsCardResolved(deps, bot.orgId, "question", questionId, {
        agentName: agent.name,
        title: dismissed.text,
        statusLine,
      });
      deps.wakeWorkers?.();
      return replyPayload(statusLine, dismissed.text);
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
      const statusLine =
        decision === "approve"
          ? `Aprovado por ${displayName}`
          : `Recusado por ${displayName}${reason ? `: ${reason}` : ""}`;
      await syncTeamsCardResolved(deps, bot.orgId, "approval", approvalId, {
        agentName: agent.name,
        title: decided.title,
        statusLine,
      });
      deps.wakeWorkers?.();
      return replyPayload(statusLine, decided.title);
    }

    return { status: 400, body: { error: "unknown_card_action" } };
  } catch (err) {
    if (err instanceof ForbiddenError) return { status: 403, body: { error: err.message } };
    if (err instanceof NotFoundError) return { status: 404, body: { error: err.message } };
    return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
  }
}

/** Finds the active Teams conversation mapping for an agent message or pause card. */
async function findMappedTeamsTarget(
  deps: TeamsDeps,
  orgId: string,
  agentId: string,
  channelId: string,
  threadId: string | null,
  beforeDate?: Date,
): Promise<{
  bot: TeamsBotRow;
  conn: TeamsConnectionRow;
  conversationId: string;
  serviceUrl: string;
  replyToActivityId: string | null;
} | null> {
  if (!deps.config?.appId || !deps.config?.appSecret) return null;

  const [bot] = await deps.db
    .select()
    .from(teamsBots)
    .where(and(eq(teamsBots.orgId, orgId), eq(teamsBots.agentId, agentId), eq(teamsBots.status, "active")))
    .limit(1);
  if (!bot?.entraAppId) return null;

  const [conn] = await deps.db
    .select()
    .from(teamsConnections)
    .where(and(eq(teamsConnections.id, bot.connectionId), eq(teamsConnections.status, "connected")))
    .limit(1);
  if (!conn) return null;

  // Prefer checking the latest person message in this channel/thread to ensure we only mirror Teams-originated turns.
  const cutoff = new Date((deps.now?.() ?? new Date()).getTime() - TEAMS_MIRROR_MS);
  const [asked] = await deps.db
    .select({ meta: messages.meta, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        eq(messages.authorType, "person"),
        threadId ? eq(messages.threadId, threadId) : sql`${messages.threadId} is null`,
        ...(beforeDate ? [lt(messages.createdAt, beforeDate)] : []),
        gt(messages.createdAt, cutoff),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);

  // If `threadId` is set (e.g. `approval.threadRootId` pointing at the DM's trigger message or a channel thread root),
  // check the root message itself when no reply exists under `threadId` yet.
  if (!asked && threadId) {
    const [rootMsg] = await deps.db
      .select({ meta: messages.meta, createdAt: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, threadId), gt(messages.createdAt, cutoff)))
      .limit(1);
    const rootTeams = (
      rootMsg?.meta as {
        teams?: { botId?: string; conversationId?: string; serviceUrl?: string; replyToId?: string | null };
      } | null
    )?.teams;
    if (rootTeams?.conversationId && rootTeams.serviceUrl && rootTeams.botId === bot.id) {
      return {
        bot,
        conn,
        conversationId: rootTeams.conversationId,
        serviceUrl: rootTeams.serviceUrl,
        replyToActivityId: rootTeams.replyToId ?? null,
      };
    }
  }

  // If the user started replying from the ContoBot web/mobile app instead of Teams, do not mirror back to Teams.
  const teamsMeta = (
    asked?.meta as {
      teams?: { botId?: string; conversationId?: string; serviceUrl?: string; replyToId?: string | null };
    } | null
  )?.teams;

  if (asked && !teamsMeta) {
    // Also check thread root message if threadId is set (since the root message itself has threadId = null).
    if (!threadId) return null;
    const [rootMsg] = await deps.db
      .select({ meta: messages.meta })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, threadId)))
      .limit(1);
    const rootTeams = (
      rootMsg?.meta as {
        teams?: { botId?: string; conversationId?: string; serviceUrl?: string; replyToId?: string | null };
      } | null
    )?.teams;
    if (!rootTeams?.conversationId || !rootTeams.serviceUrl) return null;
    return {
      bot,
      conn,
      conversationId: rootTeams.conversationId,
      serviceUrl: rootTeams.serviceUrl,
      replyToActivityId: rootTeams.replyToId ?? null,
    };
  }

  if (teamsMeta?.conversationId && teamsMeta.serviceUrl && teamsMeta.botId === bot.id) {
    return {
      bot,
      conn,
      conversationId: teamsMeta.conversationId,
      serviceUrl: teamsMeta.serviceUrl,
      replyToActivityId: teamsMeta.replyToId ?? null,
    };
  }

  // Fallback for thread-root-only conversations (first turn in a channel thread)
  const [conv] = await deps.db
    .select()
    .from(teamsConversations)
    .where(
      and(
        eq(teamsConversations.botId, bot.id),
        eq(teamsConversations.channelId, channelId),
        threadId ? eq(teamsConversations.threadId, threadId) : isNull(teamsConversations.threadId),
      ),
    )
    .orderBy(desc(teamsConversations.lastActivityAt))
    .limit(1);

  if (!conv) return null;
  if (conv.lastActivityAt.getTime() < cutoff.getTime()) return null;

  return {
    bot,
    conn,
    conversationId: conv.teamsConversationId,
    serviceUrl: conv.serviceUrl,
    replyToActivityId: conv.replyToActivityId,
  };
}

/**
 * Mirrors an agent's reply in ContoBot back to the originating Microsoft Teams chat or thread.
 * Skips question/approval cards (those are posted as interactive Adaptive Cards by `mirrorTeamsQuestionCard`/`mirrorTeamsApprovalCard`).
 */
export async function mirrorTeamsAgentReply(
  deps: TeamsDeps,
  message: Pick<
    typeof schema.messages.$inferSelect,
    "id" | "orgId" | "channelId" | "threadId" | "authorType" | "authorAgentId" | "body" | "createdAt"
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

  const target = await findMappedTeamsTarget(
    deps,
    message.orgId,
    message.authorAgentId,
    message.channelId,
    message.threadId,
    message.createdAt,
  );
  if (!target?.bot.entraAppId) return false;

  const botSecret = await openBotClientSecret(deps, target.bot);
  const provisioner = provisionerOf(deps);
  const botToken = await provisioner.getBotAccessToken({
    tenantId: target.conn.tenantId,
    appId: target.bot.entraAppId,
    appSecret: botSecret,
  });

  await provisioner.sendBotActivity({
    botAccessToken: botToken,
    serviceUrl: target.serviceUrl,
    conversationId: target.conversationId,
    replyToActivityId: target.replyToActivityId,
    activity: {
      type: "message",
      textFormat: "markdown",
      text,
    },
  });
  return true;
}

/** Posts an interactive Adaptive Card to Teams when a Teams-originated agent run asks a question (`ask_user`). */
export async function mirrorTeamsQuestionCard(
  deps: TeamsDeps,
  question: AgentQuestionRow,
  why?: string | null,
): Promise<boolean> {
  const target = await findMappedTeamsTarget(
    deps,
    question.orgId,
    question.agentId,
    question.channelId,
    question.threadId,
  );
  if (!target?.bot.entraAppId) return false;

  const [agent] = await deps.db
    .select({ name: agents.name })
    .from(agents)
    .where(eq(agents.id, question.agentId))
    .limit(1);

  const card = buildQuestionAdaptiveCard({
    questionId: question.id,
    agentName: agent?.name ?? "ContoBot",
    text: question.text,
    choices: question.choices,
    choiceNotes: question.choiceNotes,
    why,
  });

  const botSecret = await openBotClientSecret(deps, target.bot);
  const provisioner = provisionerOf(deps);
  const botToken = await provisioner.getBotAccessToken({
    tenantId: target.conn.tenantId,
    appId: target.bot.entraAppId,
    appSecret: botSecret,
  });

  const sent = await provisioner.sendBotActivity({
    botAccessToken: botToken,
    serviceUrl: target.serviceUrl,
    conversationId: target.conversationId,
    replyToActivityId: target.replyToActivityId,
    activity: {
      type: "message",
      attachments: [card],
    },
  });

  await deps.db
    .insert(teamsCards)
    .values({
      orgId: question.orgId,
      botId: target.bot.id,
      kind: "question",
      targetId: question.id,
      teamsConversationId: target.conversationId,
      serviceUrl: target.serviceUrl,
      activityId: sent.id || Bun.randomUUIDv7(),
      status: "open",
    })
    .onConflictDoNothing();

  return true;
}

/** Posts an interactive Adaptive Card to Teams when a Teams-originated agent run requests an approval. */
export async function mirrorTeamsApprovalCard(deps: TeamsDeps, approval: Approval | ApprovalView): Promise<boolean> {
  const orgId = "orgId" in approval ? approval.orgId : null;
  if (!orgId) return false;
  const threadId = "threadRootId" in approval ? approval.threadRootId : approval.threadId;

  const target = await findMappedTeamsTarget(deps, orgId, approval.agentId, approval.channelId, threadId ?? null);
  if (!target?.bot.entraAppId) return false;

  const [agent] = await deps.db
    .select({ name: agents.name })
    .from(agents)
    .where(eq(agents.id, approval.agentId))
    .limit(1);

  const card = buildApprovalAdaptiveCard({
    approvalId: approval.id,
    agentName: agent?.name ?? "ContoBot",
    title: approval.title,
    detail: approval.detail,
    tool: approval.tool,
    why: approval.why,
  });

  const botSecret = await openBotClientSecret(deps, target.bot);
  const provisioner = provisionerOf(deps);
  const botToken = await provisioner.getBotAccessToken({
    tenantId: target.conn.tenantId,
    appId: target.bot.entraAppId,
    appSecret: botSecret,
  });

  const sent = await provisioner.sendBotActivity({
    botAccessToken: botToken,
    serviceUrl: target.serviceUrl,
    conversationId: target.conversationId,
    replyToActivityId: target.replyToActivityId,
    activity: {
      type: "message",
      attachments: [card],
    },
  });

  await deps.db
    .insert(teamsCards)
    .values({
      orgId,
      botId: target.bot.id,
      kind: "approval",
      targetId: approval.id,
      teamsConversationId: target.conversationId,
      serviceUrl: target.serviceUrl,
      activityId: sent.id || Bun.randomUUIDv7(),
      status: "open",
    })
    .onConflictDoNothing();

  return true;
}

/** Updates a posted Teams Adaptive Card in place once resolved (from either Teams or ContoBot web/mobile). */
export async function syncTeamsCardResolved(
  deps: TeamsDeps,
  orgId: string,
  kind: "question" | "approval",
  targetId: string,
  view: { agentName: string; title: string; statusLine: string },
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

  try {
    const botSecret = await openBotClientSecret(deps, bot);
    const provisioner = provisionerOf(deps);
    const botToken = await provisioner.getBotAccessToken({
      tenantId: conn.tenantId,
      appId: bot.entraAppId,
      appSecret: botSecret,
    });
    const resolvedCard = buildResolvedAdaptiveCard(view);
    await provisioner.updateBotActivity({
      botAccessToken: botToken,
      serviceUrl: cardRow.serviceUrl,
      conversationId: cardRow.teamsConversationId,
      activityId: cardRow.activityId,
      activity: {
        type: "message",
        id: cardRow.activityId,
        attachments: [resolvedCard],
      },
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
