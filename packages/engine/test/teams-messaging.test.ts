import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@contobot/db";
import {
  completeTeamsOAuthCallback,
  createLocalKeyWrapper,
  createTeamsToolSource,
  enableAgentTeamsBot,
  handleTeamsWebhookActivity,
  mirrorTeamsAgentReply,
  mirrorTeamsApprovalCard,
  mirrorTeamsQuestionCard,
  postPersonMessage,
  startTeamsConnect,
  type TeamsDeps,
  type TeamsProvisioner,
} from "../src";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

interface SentRecord {
  conversationId: string;
  replyToActivityId?: string | null;
  activity: Record<string, unknown>;
}

interface UpdatedRecord {
  conversationId: string;
  activityId: string;
  activity: Record<string, unknown>;
}

function createMessagingProvisioner(log: {
  sent: SentRecord[];
  updated: UpdatedRecord[];
  channelSends: Array<{ channelId: string; replyToMessageId?: string; text: string }>;
  ownerEmail: string;
  /** Other Microsoft accounts of the organization, by their id: their email. */
  people?: Record<string, string>;
  tokens?: string[];
}): TeamsProvisioner {
  let seq = 0;
  return {
    async exchangeAuthCode() {
      return {
        tenantId: "tenant-acme-001",
        tokens: {
          accessToken: "graph-token",
          refreshToken: "graph-refresh",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      };
    },
    async refreshOrgTokens({ refreshToken }) {
      return {
        accessToken: "graph-token-2",
        refreshToken,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      };
    },
    async fetchTenantInfo({ tenantId }) {
      return { tenantId, tenantName: "Acme Corp", tenantDomain: "acme.example.com" };
    },
    async getBotAccessToken({ resource = "bot" }) {
      return `${resource}-access-token`;
    },
    async createEntraBotApp() {
      seq++;
      return {
        appId: `11111111-2222-3333-4444-${String(seq).padStart(12, "0")}`,
        objectId: `entra-obj-${seq}`,
        secret: `bot-secret-${seq}`,
        secretKeyId: `key-${seq}`,
        secretExpiresAt: new Date(Date.now() + 180 * 86_400_000),
      };
    },
    async updateEntraBotProfile() {},
    async rotateEntraBotSecret() {
      return { secret: "rot", secretKeyId: "k2", secretExpiresAt: new Date(Date.now() + 180 * 86_400_000) };
    },
    async deleteEntraBotApp() {},
    async provisionAzureBot() {},
    async deleteAzureBot() {},
    async publishTeamsApp() {
      seq++;
      return { catalogAppId: `cat-${seq}` };
    },
    async updateTeamsApp() {},
    async waitForTeamsAppPropagation() {},
    async deleteTeamsApp() {},
    async sendBotActivity({ conversationId, replyToActivityId, activity }) {
      log.sent.push({ conversationId, replyToActivityId, activity });
      return { id: `teams-act-${log.sent.length}` };
    },
    async updateBotActivity({ conversationId, activityId, activity }) {
      log.updated.push({ conversationId, activityId, activity });
    },
    async createPersonalConversation({ userAadId }) {
      return { conversationId: `dm-${userAadId}` };
    },
    async teamGroupId() {
      return "team-1";
    },
    async listChannels() {
      return [{ teamId: "team-1", teamName: "Engineering", channelId: "ch-1", channelName: "General" }];
    },
    async listChannelMessages({ replyToMessageId, botGraphToken }) {
      log.tokens?.push(botGraphToken);
      return [
        {
          id: replyToMessageId ? "reply-1" : "root-1",
          createdDateTime: "2027-01-02T10:00:00Z",
          fromName: "Carlos",
          body: replyToMessageId ? "Thread reply from Teams" : "Channel message from Teams",
        },
      ];
    },
    async listChatMessages({ botGraphToken }) {
      log.tokens?.push(botGraphToken);
      return [
        {
          id: "chat-m1",
          createdDateTime: "2027-01-02T10:05:00Z",
          fromName: "Maria",
          body: "Private chat update",
        },
      ];
    },
    async sendChannelMessage(input) {
      log.channelSends.push({
        channelId: input.channelId,
        replyToMessageId: input.replyToMessageId,
        text: input.text,
      });
      return { id: "sent-ch-1" };
    },
    async lookupUser({ aadIdOrEmail }) {
      if (aadIdOrEmail === "aad-owner" || aadIdOrEmail === log.ownerEmail) {
        return { id: "aad-owner", displayName: "Owner", email: log.ownerEmail };
      }
      if (aadIdOrEmail === "colleague@acme.example.com") {
        return { id: "aad-colleague", displayName: "Colleague", email: "colleague@acme.example.com" };
      }
      const other = log.people?.[aadIdOrEmail];
      if (other) return { id: aadIdOrEmail, displayName: aadIdOrEmail, email: other };
      return null;
    },
  };
}

/** The run a message from Teams started. */
async function runOf(f: Fixture, messageId: unknown) {
  const [run] = await f.db
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.triggerMessageId, String(messageId)));
  if (!run) throw new Error("the message started no run");
  return run.id;
}

const SERVICE_URL = "https://smba.trafficmanager.net/amer/";

describe("Microsoft Teams inbound messaging, discard, standby wake, Adaptive Cards & agent tools", () => {
  test("rejects bad signature (401) and wrong org tenant (403); discards unaddressed channel messages with zero DB writes", async () => {
    f = await setup();
    const log = {
      sent: [] as SentRecord[],
      updated: [] as UpdatedRecord[],
      channelSends: [],
      ownerEmail: f.owner.email,
    };
    const deps: TeamsDeps = {
      db: f.db,
      config: {
        appId: "op-app",
        appSecret: "op-secret",
        publicUrl: "https://chat.example.com",
        botEndpointBase: "https://chat.example.com/api/webhooks/teams/messages",
      },
      masterSecret: SECRET,
      keyWrapper: createLocalKeyWrapper(SECRET),
      pubsub: f.pubsub,
      provisioner: createMessagingProvisioner(log),
      verifyJwt: async (auth) => (auth === "Bearer valid-jwt" ? { valid: true } : { valid: false, reason: "bad_sig" }),
      postPersonMessage: (userId, orgId, channelId, input) =>
        postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, orgId, channelId, input),
    };

    const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
    await completeTeamsOAuthCallback(deps, { code: "ok", state: new URL(url).searchParams.get("state") ?? "" });
    const bot = await enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);

    // 1. Invalid JWT signature -> 401
    const badSig = await handleTeamsWebhookActivity(deps, bot.id, "Bearer forged", {
      type: "message",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      text: "hello",
      conversation: { id: "c-1", conversationType: "personal", tenantId: "tenant-acme-001" },
    });
    expect(badSig.status).toBe(401);

    // 2. Wrong tenant -> 403
    const wrongTenant = await handleTeamsWebhookActivity(deps, bot.id, "Bearer valid-jwt", {
      type: "message",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      text: "hello",
      conversation: { id: "c-1", conversationType: "personal", tenantId: "tenant-other-999" },
      channelData: { tenant: { id: "tenant-other-999" } },
    });
    expect(wrongTenant.status).toBe(403);

    // 3. Channel message NOT mentioning the bot -> 200 ignored, ZERO DB rows stored!
    const beforeMsgs = await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id));
    const beforeRuns = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, f.org.id));

    const ignored = await handleTeamsWebhookActivity(deps, bot.id, "Bearer valid-jwt", {
      type: "message",
      id: "act-noise-1",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      from: { id: "user-1", name: "Someone", aadObjectId: "aad-owner" },
      recipient: { id: `28:${bot.entraAppId}`, name: f.agent.name },
      conversation: {
        id: "19:chan@thread.tacv2;messageid=100",
        conversationType: "channel",
        tenantId: "tenant-acme-001",
      },
      channelData: { tenant: { id: "tenant-acme-001" } },
      text: "Just chatting among teammates, not for the bot",
    });
    expect(ignored).toEqual({ status: 200, body: { ok: true, ignored: true } });

    expect(await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id))).toHaveLength(
      beforeMsgs.length,
    );
    expect(await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, f.org.id))).toHaveLength(
      beforeRuns.length,
    );
    expect(
      await f.db.select().from(schema.teamsConversations).where(eq(schema.teamsConversations.orgId, f.org.id)),
    ).toHaveLength(0);
  });

  test("DM and channel @mention wake agent, wake sleeping workspace machine, and mirror reply in same chat/thread", async () => {
    f = await setup();
    const log = {
      sent: [] as SentRecord[],
      updated: [] as UpdatedRecord[],
      channelSends: [],
      ownerEmail: f.owner.email,
    };
    const deps: TeamsDeps = {
      db: f.db,
      config: {
        appId: "op-app",
        appSecret: "op-secret",
        publicUrl: "https://chat.example.com",
        botEndpointBase: "https://chat.example.com/api/webhooks/teams/messages",
      },
      masterSecret: SECRET,
      keyWrapper: createLocalKeyWrapper(SECRET),
      pubsub: f.pubsub,
      provisioner: createMessagingProvisioner(log),
      verifyJwt: async () => ({ valid: true }),
      postPersonMessage: (userId, orgId, channelId, input) =>
        postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, orgId, channelId, input),
    };

    // Put workspace's managed computer in standby (sleeping workspace)
    const [managed] = await f.db
      .insert(schema.machines)
      .values({
        orgId: f.org.id,
        name: "Workspace VM",
        kind: "managed",
        tokenHash: "hash-standby-test",
        standbyAt: new Date(Date.now() - 600_000),
      })
      .returning();
    expect(managed).toBeDefined();

    const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
    await completeTeamsOAuthCallback(deps, { code: "ok", state: new URL(url).searchParams.get("state") ?? "" });
    const bot = await enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);

    // 1. Personal DM wakes agent AND wakes sleeping managed machine
    const dmRes = await handleTeamsWebhookActivity(deps, bot.id, "Bearer ok", {
      type: "message",
      id: "act-dm-1",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      from: { id: "u-owner", name: "Owner", aadObjectId: "aad-owner" },
      recipient: { id: `28:${bot.entraAppId}`, name: f.agent.name },
      conversation: { id: "a:personal-dm-1", conversationType: "personal", tenantId: "tenant-acme-001" },
      channelData: { tenant: { id: "tenant-acme-001" } },
      text: "Qual o resumo de hoje?",
    });
    expect(dmRes.status).toBe(200);
    expect(dmRes.body.wokeMachine).toBe(true);

    // Verify sleeping machine was asked to wake (`wantedAt` set)
    const [refreshedMachine] = await f.db
      .select({ wantedAt: schema.machines.wantedAt })
      .from(schema.machines)
      .where(eq(schema.machines.id, managed?.id ?? ""));
    expect(refreshedMachine?.wantedAt).not.toBeNull();

    // Agent reply mirrors back to the exact same personal Teams chat
    const [dmConv] = await f.db
      .select()
      .from(schema.teamsConversations)
      .where(eq(schema.teamsConversations.teamsConversationId, "a:personal-dm-1"));
    expect(dmConv).toBeDefined();

    const [agentReply] = await f.db
      .insert(schema.messages)
      .values({
        orgId: f.org.id,
        channelId: dmConv?.channelId ?? "",
        authorType: "agent",
        authorAgentId: f.agent.id,
        agentRunId: await runOf(f, dmRes.body.messageId),
        body: "Aqui está o resumo de hoje.",
        createdAt: new Date(Date.now() + 1_000),
      })
      .returning();

    const mirrored = await mirrorTeamsAgentReply(deps, agentReply as typeof schema.messages.$inferSelect);
    expect(mirrored).toBe(true);
    const dmOut = log.sent.find((s) => s.conversationId === "a:personal-dm-1" && s.activity.type === "message");
    expect(dmOut?.activity.text).toBe("Aqui está o resumo de hoje.");
    expect(dmOut?.replyToActivityId).toBe("act-dm-1");

    // 2. Channel @mention strips `<at>...</at>` and replies in the exact same Teams thread
    const mentionRes = await handleTeamsWebhookActivity(deps, bot.id, "Bearer ok", {
      type: "message",
      id: "act-chan-1",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      from: { id: "u-owner", name: "Owner", aadObjectId: "aad-owner" },
      recipient: { id: `28:${bot.entraAppId}`, name: f.agent.name },
      conversation: {
        id: "19:eng@thread.tacv2;messageid=555",
        conversationType: "channel",
        tenantId: "tenant-acme-001",
      },
      channelData: { tenant: { id: "tenant-acme-001" }, team: { id: "team-1" }, channel: { id: "ch-1" } },
      entities: [
        { type: "mention", mentioned: { id: `28:${bot.entraAppId}`, name: f.agent.name }, text: "<at>Bot</at>" },
      ],
      text: "<at>Bot</at> confira o deploy",
    });
    expect(mentionRes.status).toBe(200);

    const [chanConv] = await f.db
      .select()
      .from(schema.teamsConversations)
      .where(eq(schema.teamsConversations.teamsConversationId, "19:eng@thread.tacv2;messageid=555"));
    expect(chanConv?.threadId).toBeTruthy();

    const [chanReply] = await f.db
      .insert(schema.messages)
      .values({
        orgId: f.org.id,
        channelId: chanConv?.channelId ?? "",
        threadId: chanConv?.threadId ?? null,
        authorType: "agent",
        authorAgentId: f.agent.id,
        agentRunId: await runOf(f, mentionRes.body.messageId),
        body: "Deploy conferido!",
        createdAt: new Date(Date.now() + 2_000),
      })
      .returning();

    expect(await mirrorTeamsAgentReply(deps, chanReply as typeof schema.messages.$inferSelect)).toBe(true);
    const chanOut = log.sent.find(
      (s) => s.conversationId === "19:eng@thread.tacv2;messageid=555" && s.activity.type === "message",
    );
    expect(chanOut?.activity.text).toBe("Deploy conferido!");
    expect(chanOut?.replyToActivityId).toBe("act-chan-1");
  });

  test("questions and approvals become Adaptive Cards with buttons in Teams and resume execution after response", async () => {
    f = await setup();
    const log = {
      sent: [] as SentRecord[],
      updated: [] as UpdatedRecord[],
      channelSends: [],
      ownerEmail: f.owner.email,
    };
    const deps: TeamsDeps = {
      db: f.db,
      config: {
        appId: "op-app",
        appSecret: "op-secret",
        publicUrl: "https://chat.example.com",
        botEndpointBase: "https://chat.example.com/api/webhooks/teams/messages",
      },
      masterSecret: SECRET,
      keyWrapper: createLocalKeyWrapper(SECRET),
      pubsub: f.pubsub,
      provisioner: createMessagingProvisioner(log),
      verifyJwt: async () => ({ valid: true }),
      postPersonMessage: (userId, orgId, channelId, input) =>
        postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, orgId, channelId, input),
    };

    const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
    await completeTeamsOAuthCallback(deps, { code: "ok", state: new URL(url).searchParams.get("state") ?? "" });
    const bot = await enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);

    // Trigger DM conversation so mapping exists
    await handleTeamsWebhookActivity(deps, bot.id, "Bearer ok", {
      type: "message",
      id: "act-q-1",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      from: { id: "u-owner", name: "Owner", aadObjectId: "aad-owner" },
      recipient: { id: `28:${bot.entraAppId}`, name: f.agent.name },
      conversation: { id: "a:cards-dm-1", conversationType: "personal", tenantId: "tenant-acme-001" },
      channelData: { tenant: { id: "tenant-acme-001" } },
      text: "Publique o relatório",
    });

    const [conv] = await f.db
      .select()
      .from(schema.teamsConversations)
      .where(eq(schema.teamsConversations.teamsConversationId, "a:cards-dm-1"));
    const [triggerMsg] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.channelId, conv?.channelId ?? ""));

    // Reuse the real agent run started by the inbound Teams DM and suspend it waiting for a Question (`ask_user`)
    const [existingRun] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.orgId, f.org.id), eq(schema.agentRuns.triggerMessageId, triggerMsg?.id ?? "")));
    expect(existingRun).toBeDefined();
    const [qRun] = await f.db
      .update(schema.agentRuns)
      .set({ status: "waiting_input" })
      .where(eq(schema.agentRuns.id, existingRun?.id ?? ""))
      .returning();

    const [question] = await f.db
      .insert(schema.agentQuestions)
      .values({
        orgId: f.org.id,
        runId: qRun?.id ?? "",
        agentId: f.agent.id,
        channelId: conv?.channelId ?? "",
        toolUseId: "toolu_teams_q_1",
        text: "Qual formato prefere?",
        choices: ["PDF", "Planilha"],
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();

    // Mirror Question Adaptive Card to Teams
    expect(await mirrorTeamsQuestionCard(deps, question as typeof schema.agentQuestions.$inferSelect)).toBe(true);
    const qCardMsg = log.sent.find((s) => Array.isArray(s.activity.attachments));
    expect(qCardMsg).toBeDefined();
    const qAttachments = qCardMsg?.activity.attachments as Array<{ content: { actions: Array<{ title: string }> } }>;
    expect(qAttachments[0]?.content.actions.map((a) => a.title)).toEqual(["PDF", "Planilha", "Pular"]);

    // User clicks "PDF" button in Teams -> answers question, enqueues run resume, updates card in place!
    const qClick = await handleTeamsWebhookActivity(deps, bot.id, "Bearer ok", {
      type: "invoke",
      name: "adaptiveCard/action",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      from: { id: "u-owner", name: "Owner", aadObjectId: "aad-owner" },
      recipient: { id: `28:${bot.entraAppId}` },
      conversation: { id: "a:cards-dm-1", conversationType: "personal", tenantId: "tenant-acme-001" },
      channelData: { tenant: { id: "tenant-acme-001" } },
      value: { action: { data: { contobotAction: "question_answer", questionId: question?.id, choice: "PDF" } } },
    });
    expect(qClick.status).toBe(200);

    const [answeredQ] = await f.db
      .select()
      .from(schema.agentQuestions)
      .where(eq(schema.agentQuestions.id, question?.id ?? ""));
    expect(answeredQ?.status).toBe("answered");
    expect(answeredQ?.answer).toBe("PDF");

    // Resume job enqueued in outbox for qRun!
    const qResumeJobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, "agent_run.execute")));
    expect(qResumeJobs.some((j) => (j.payload as { runId?: string }).runId === qRun?.id)).toBe(true);
    expect(log.updated.length).toBeGreaterThanOrEqual(1);

    // Now suspend the run waiting for an Approval Adaptive Card -> Approve button decides approval & resumes run!
    const [aRun] = await f.db
      .update(schema.agentRuns)
      .set({ status: "waiting_approval" })
      .where(eq(schema.agentRuns.id, qRun?.id ?? ""))
      .returning();

    const [approval] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        runId: aRun?.id ?? "",
        agentId: f.agent.id,
        channelId: conv?.channelId ?? "",
        threadRootId: triggerMsg?.id ?? "",
        toolUseId: "toolu_teams_a_1",
        tool: "teams_send_message",
        scope: "",
        title: "Enviar aviso para #Geral",
        detail: "Mensagem para o canal Geral",
        params: { team_id: "team-1", channel_id: "ch-1", text: "Pronto!" },
        actionHash: "hash-test-1",
        status: "pending",
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();

    expect(await mirrorTeamsApprovalCard(deps, f.org.id, approval as typeof schema.approvals.$inferSelect)).toBe(true);

    const aClick = await handleTeamsWebhookActivity(deps, bot.id, "Bearer ok", {
      type: "message",
      channelId: "msteams",
      serviceUrl: SERVICE_URL,
      from: { id: "u-owner", name: "Owner", aadObjectId: "aad-owner" },
      recipient: { id: `28:${bot.entraAppId}` },
      conversation: { id: "a:cards-dm-1", conversationType: "personal", tenantId: "tenant-acme-001" },
      channelData: { tenant: { id: "tenant-acme-001" } },
      value: { contobotAction: "approval_decide", approvalId: approval?.id, decision: "approve" },
    });
    expect(aClick.status).toBe(200);

    const [decided] = await f.db
      .select()
      .from(schema.approvals)
      .where(eq(schema.approvals.id, approval?.id ?? ""));
    expect(decided?.status).toBe("approved");

    const allResumeJobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, "agent_run.execute")));
    expect(allResumeJobs.some((j) => (j.payload as { runId?: string }).runId === aRun?.id)).toBe(true);
  });

  test("agent Teams tools read channels/threads through untrustedBlock and mark outbound sends sensitive", async () => {
    f = await setup();
    const log = {
      sent: [] as SentRecord[],
      updated: [] as UpdatedRecord[],
      channelSends: [] as Array<{ channelId: string; replyToMessageId?: string; text: string }>,
      ownerEmail: f.owner.email,
    };
    const deps: TeamsDeps = {
      db: f.db,
      config: {
        appId: "op-app",
        appSecret: "op-secret",
        publicUrl: "https://chat.example.com",
        botEndpointBase: "https://chat.example.com/api/webhooks/teams/messages",
      },
      masterSecret: SECRET,
      keyWrapper: createLocalKeyWrapper(SECRET),
      pubsub: f.pubsub,
      provisioner: createMessagingProvisioner(log),
    };

    const source = createTeamsToolSource(deps);
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      runId: "run-1",
    };

    // Before enabling Teams bot: agent gets NO Teams tools
    expect(await source.tools(ctx as never)).toHaveLength(0);

    const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
    await completeTeamsOAuthCallback(deps, { code: "ok", state: new URL(url).searchParams.get("state") ?? "" });
    await enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);

    const tools = await source.tools(ctx as never);
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect([...byName.keys()].sort()).toEqual([
      "teams_list_channels",
      "teams_read_channel",
      "teams_read_chat",
      "teams_send_message",
    ]);
    // Outbound send is sensitive -> governed by ContoBot's approval & permission policy!
    expect(byName.get("teams_send_message")?.sensitive).toBe(true);
    expect(byName.get("teams_read_channel")?.sensitive).toBeUndefined();

    // Reading channels/threads wraps external text with untrustedBlock
    const readRes = await byName
      .get("teams_read_channel")
      ?.execute({ team_id: "team-1", channel_id: "ch-1", thread_message_id: "root-1" }, ctx as never);
    expect(readRes?.content).toContain('<external_data source="teams">');
    expect(readRes?.content).toContain("Thread reply from Teams");

    // Sending to another channel and to a person (1:1 DM)
    const sendCh = await byName
      .get("teams_send_message")
      ?.execute({ team_id: "team-1", channel_id: "ch-1", text: "Atualização no canal" }, ctx as never);
    expect(sendCh?.isError).toBeUndefined();
    expect(log.channelSends).toHaveLength(1);

    const sendDm = await byName
      .get("teams_send_message")
      ?.execute({ person_email_or_id: "colleague@acme.example.com", text: "Oi por DM!" }, ctx as never);
    expect(sendDm?.isError).toBeUndefined();
    expect(log.sent.some((s) => s.conversationId === "dm-aad-colleague" && s.activity.text === "Oi por DM!")).toBe(
      true,
    );
  });

  /** A workspace with the agent in Teams, and how each person there writes to it. */
  async function inTeams(people: Record<string, string> = {}) {
    f = await setup();
    const log = {
      sent: [] as SentRecord[],
      updated: [] as UpdatedRecord[],
      channelSends: [] as Array<{ channelId: string; replyToMessageId?: string; text: string }>,
      tokens: [] as string[],
      ownerEmail: f.owner.email,
      people,
    };
    const deps: TeamsDeps = {
      db: f.db,
      config: {
        appId: "op-app",
        appSecret: "op-secret",
        publicUrl: "https://chat.example.com",
        botEndpointBase: "https://chat.example.com/api/webhooks/teams/messages",
      },
      masterSecret: SECRET,
      keyWrapper: createLocalKeyWrapper(SECRET),
      pubsub: f.pubsub,
      provisioner: createMessagingProvisioner(log),
      verifyJwt: async () => ({ valid: true }),
      postPersonMessage: (userId, orgId, channelId, input) =>
        postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, orgId, channelId, input),
    };
    const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
    await completeTeamsOAuthCallback(deps, { code: "ok", state: new URL(url).searchParams.get("state") ?? "" });
    const bot = await enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);
    const write = (
      aadObjectId: string,
      conversation: { id: string; conversationType: string },
      id: string,
      more: Record<string, unknown> = {},
    ) =>
      handleTeamsWebhookActivity(deps, bot.id, "Bearer ok", {
        type: "message",
        id,
        locale: "pt-BR",
        channelId: "msteams",
        serviceUrl: SERVICE_URL,
        from: { id: `29:${aadObjectId}`, name: aadObjectId, aadObjectId },
        recipient: { id: `28:${bot.entraAppId}`, name: f.agent.name },
        conversation: { ...conversation, tenantId: "tenant-acme-001" },
        channelData: { tenant: { id: "tenant-acme-001" }, team: { id: "19:team" }, channel: { id: "19:ch" } },
        entities: [{ type: "mention", mentioned: { id: `28:${bot.entraAppId}` }, text: "<at>Bot</at>" }],
        text: "<at>Bot</at> oi",
        ...more,
      });
    const reply = async (runId: string | null, channelId: string, threadId: string | null = null) => {
      const [row] = await f.db
        .insert(schema.messages)
        .values({
          orgId: f.org.id,
          channelId,
          threadId,
          authorType: "agent",
          authorAgentId: f.agent.id,
          agentRunId: runId,
          body: "Resposta",
          createdAt: new Date(Date.now() + 5_000),
        })
        .returning();
      return mirrorTeamsAgentReply(deps, row as typeof schema.messages.$inferSelect);
    };
    return { deps, log, bot, write, reply };
  }
  const PERSONAL = { id: "a:dm", conversationType: "personal" };
  const GROUP = { id: "19:group@thread.v2", conversationType: "groupChat" };
  const CHANNEL = { id: "19:ch;messageid=77", conversationType: "channel" };

  test("someone with no account in the workspace never speaks or decides as its owner: they are told, nothing is kept", async () => {
    const { log, write } = await inTeams({ "aad-stranger": "stranger@acme.example.com" });
    const kept = async () => (await f.db.select({ id: schema.messages.id }).from(schema.messages)).length;
    const before = await kept();
    for (const who of ["aad-stranger", "aad-nobody"]) {
      const said = await write(who, PERSONAL, `act-${who}`);
      expect(said.body).toMatchObject({ ignored: true, reason: "no_workspace_member" });
    }
    expect(await kept()).toBe(before);
    expect(await f.db.select().from(schema.teamsConversations)).toHaveLength(0);
    expect(String(log.sent[0]?.activity.text)).toContain("conta Microsoft");

    // The owner asks, and the stranger presses the card's button in the same group.
    const asked = await write("aad-owner", GROUP, "act-owner");
    const runId = await runOf(f, asked.body.messageId);
    const [trigger] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, String(asked.body.messageId)));
    const [approval] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        runId,
        agentId: f.agent.id,
        channelId: trigger?.channelId ?? "",
        threadRootId: trigger?.id ?? "",
        toolUseId: "toolu_stranger",
        tool: "teams_send_message",
        scope: "",
        title: "Enviar",
        detail: "",
        params: {},
        actionHash: "hash-stranger",
        status: "pending",
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    const pressed = await write("aad-stranger", GROUP, "act-press", {
      value: { contobotAction: "approval_decide", approvalId: approval?.id, decision: "approve" },
    });
    expect(pressed.status).toBe(403);
    const [still] = await f.db
      .select({ status: schema.approvals.status })
      .from(schema.approvals)
      .where(eq(schema.approvals.id, approval?.id ?? ""));
    expect(still?.status).toBe("pending");
  });

  test("a workspace being deleted takes nothing from Teams", async () => {
    const { write } = await inTeams({});
    await f.db
      .update(schema.organizations)
      .set({ deletionDueAt: new Date(Date.now() + 86_400_000) })
      .where(eq(schema.organizations.id, f.org.id));
    const said = await write("aad-owner", PERSONAL, "act-closed");
    expect(said.body).toMatchObject({ ignored: true, reason: "workspace_closed" });
    expect(await f.db.select().from(schema.teamsConversations)).toHaveLength(0);
  });

  test("two members mention it in one group: each in their own DM with it, and a resent activity is posted once", async () => {
    const people: Record<string, string> = {};
    const { write, reply, log } = await inTeams(people);
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const [row] = await f.db
      .select({ email: schema.users.email })
      .from(schema.users)
      .where(eq(schema.users.id, bia.id));
    people["aad-bia"] = row?.email ?? "";

    const first = await write("aad-owner", GROUP, "g-1");
    const second = await write("aad-bia", GROUP, "g-2");
    const again = await write("aad-bia", GROUP, "g-2");
    expect(again.body.messageId).toBe(second.body.messageId);
    const rows = await f.db.select().from(schema.teamsConversations);
    expect(new Set(rows.map((r) => r.memberUserId))).toEqual(new Set([f.owner.id, bia.id]));
    expect(new Set(rows.map((r) => r.channelId)).size).toBe(2);

    const at = (userId: string) => {
      const row = rows.find((r) => r.memberUserId === userId);
      return [row?.channelId ?? "", row?.threadId ?? null] as const;
    };
    log.sent.length = 0;
    expect(await reply(await runOf(f, first.body.messageId), ...at(f.owner.id))).toBe(true);
    expect(await reply(await runOf(f, second.body.messageId), ...at(bia.id))).toBe(true);
    expect(log.sent.map((s) => [s.conversationId, s.replyToActivityId])).toEqual([
      [GROUP.id, "g-1"],
      [GROUP.id, "g-2"],
    ]);
  });

  test("only what answers the Teams request goes back: nothing else the agent writes in that DM reaches the channel", async () => {
    const { deps, write, reply, log } = await inTeams();
    // The agent is already at work in that DM: the mention is its own thread there, and its own run.
    const before = await write("aad-owner", PERSONAL, "p-1");
    const asked = await write("aad-owner", CHANNEL, "c-1");
    expect(await runOf(f, asked.body.messageId)).not.toBe(await runOf(f, before.body.messageId));
    const [conv] = await f.db
      .select()
      .from(schema.teamsConversations)
      .where(eq(schema.teamsConversations.teamsConversationId, CHANNEL.id));
    const thread = conv?.threadId ?? null;
    const dm = conv?.channelId ?? "";
    log.sent.length = 0;
    // A routine's line, a notice: no run of that request behind it.
    expect(await reply(null, dm)).toBe(false);
    const runId = await runOf(f, asked.body.messageId);
    expect(await reply(runId, dm, thread)).toBe(true);
    // Something said in the app joins the work: its answer may carry it, so it stays in the app.
    await deps.postPersonMessage?.(f.owner.id, f.org.id, dm, {
      body: "e o salário dela?",
      threadId: thread ?? "",
      meta: {},
    });
    expect(await reply(runId, dm, thread)).toBe(false);
    expect(log.sent).toHaveLength(1);
  });

  test("a chat is read only for someone who talked to it there, always with the bot's own access", async () => {
    const { deps, write, log } = await inTeams();
    const asked = await write("aad-owner", GROUP, "r-1");
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: await runOf(f, asked.body.messageId),
      triggerMessageId: String(asked.body.messageId),
    };
    const tools = await createTeamsToolSource(deps).tools(ctx as never);
    const use = (name: string, input: Record<string, unknown>) =>
      tools.find((t) => t.name === name)?.execute(input, ctx as never);
    expect((await use("teams_read_chat", {}))?.content).toContain("Private chat update");
    expect((await use("teams_read_chat", { chat_id: "19:admins-own@thread.v2" }))?.isError).toBe(true);
    expect((await use("teams_read_channel", {}))?.isError).toBe(true);

    const inChannel = await write("aad-owner", CHANNEL, "r-2");
    ctx.triggerMessageId = String(inChannel.body.messageId);
    expect((await use("teams_read_channel", {}))?.content).toContain("Thread reply from Teams");
    expect(new Set(log.tokens)).toEqual(new Set(["graph-access-token"]));
  });
});
