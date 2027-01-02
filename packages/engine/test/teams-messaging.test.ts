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
import { type Fixture, SECRET, setup } from "./fixtures";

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
  channelSends: Array<{ teamId: string; channelId: string; replyToMessageId?: string; text: string }>;
  ownerEmail: string;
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
    async getBotAccessToken() {
      return "bot-access-token";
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
    async listChannels() {
      return [{ teamId: "team-1", teamName: "Engineering", channelId: "ch-1", channelName: "General" }];
    },
    async listChannelMessages({ replyToMessageId }) {
      return [
        {
          id: replyToMessageId ? "reply-1" : "root-1",
          createdDateTime: "2027-01-02T10:00:00Z",
          fromName: "Carlos",
          body: replyToMessageId ? "Thread reply from Teams" : "Channel message from Teams",
        },
      ];
    },
    async listChatMessages() {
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
        teamId: input.teamId,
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
      return null;
    },
  };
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

    expect(await mirrorTeamsApprovalCard(deps, approval as typeof schema.approvals.$inferSelect)).toBe(true);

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
      channelSends: [] as Array<{ teamId: string; channelId: string; replyToMessageId?: string; text: string }>,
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
});
