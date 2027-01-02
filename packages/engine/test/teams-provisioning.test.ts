import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryBlobStore } from "@contobot/adapters";
import { eq, schema } from "@contobot/db";
import {
  agentPhotoIcon,
  completeTeamsOAuthCallback,
  createLocalKeyWrapper,
  createSolidPng,
  createTeamsConnectLink,
  disableAgentTeamsBot,
  disconnectTeams,
  enableAgentTeamsBot,
  getTeamsStatus,
  inspectTeamsConnectLink,
  parseMeetingUrl,
  removeOrgTeamsBots,
  requestTeamsBotSync,
  setAgentPhoto,
  startTeamsConnect,
  syncAgentTeamsBotProfile,
  TEAMS_SYNC_PROFILE_JOB,
  type TeamsDeps,
  type TeamsProvisioner,
  teamsMaintenanceTick,
  updateAgent,
} from "../src";
import { MCP_PRESETS } from "../src/connectors/presets";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

interface FakeCloudState {
  entraApps: Map<string, { appId: string; displayName: string; secrets: Map<string, string>; hasPhoto: boolean }>;
  azureBots: Map<string, { displayName: string; appId: string; endpointUrl: string }>;
  catalogApps: Map<string, { externalId: string; packageZip: Buffer; updates: number }>;
  propagationChecks: number;
  refreshCalls: number;
  failAt?: "azure" | "publish" | "propagation" | "delete_catalog" | "refresh" | "outage";
  tenantId?: string;
}

function createFakeProvisioner(state: FakeCloudState): TeamsProvisioner {
  let seq = 0;
  return {
    async exchangeAuthCode({ code }) {
      if (code === "bad-code") throw new Error("invalid_grant");
      return {
        tenantId: state.tenantId ?? "tenant-acme-001",
        tokens: {
          accessToken: "graph-access-initial",
          refreshToken: "graph-refresh-initial",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      };
    },
    async refreshOrgTokens({ refreshToken }) {
      state.refreshCalls++;
      if (state.failAt === "outage") throw new Error("Microsoft token refresh failed (503): try later");
      if (state.failAt === "refresh") throw new Error("AADSTS70000: refresh token revoked");
      return {
        accessToken: `graph-access-refreshed-${state.refreshCalls}`,
        refreshToken: `${refreshToken}-next`,
        expiresAt: new Date(Date.now() + 7200_000).toISOString(),
      };
    },
    async fetchTenantInfo({ tenantId }) {
      return { tenantId, tenantName: "Acme Corp", tenantDomain: "acme.example.com" };
    },
    async getBotAccessToken() {
      return "bot-token-001";
    },
    async createEntraBotApp({ displayName, photoBytes }) {
      seq++;
      const objectId = `entra-obj-${seq}`;
      const appId = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
      const keyId = `key-${seq}-v1`;
      const secret = `secret-${seq}-v1`;
      state.entraApps.set(objectId, {
        appId,
        displayName,
        secrets: new Map([[keyId, secret]]),
        hasPhoto: Boolean(photoBytes && photoBytes.length > 0),
      });
      return {
        appId,
        objectId,
        secret,
        secretKeyId: keyId,
        secretExpiresAt: new Date(Date.now() + 180 * 86_400_000),
      };
    },
    async updateEntraBotProfile({ objectId, displayName, photoBytes }) {
      const app = state.entraApps.get(objectId);
      if (!app) throw new Error("Entra app not found");
      app.displayName = displayName;
      if (photoBytes) app.hasPhoto = true;
    },
    async rotateEntraBotSecret({ objectId }) {
      const app = state.entraApps.get(objectId);
      if (!app) throw new Error("Entra app not found");
      seq++;
      const newKeyId = `key-rotated-${seq}`;
      const newSecret = `secret-rotated-${seq}`;
      app.secrets.set(newKeyId, newSecret);
      return {
        secret: newSecret,
        secretKeyId: newKeyId,
        secretExpiresAt: new Date(Date.now() + 180 * 86_400_000),
      };
    },
    async deleteEntraBotApp({ objectId }) {
      state.entraApps.delete(objectId);
    },
    async provisionAzureBot({ botName, displayName, appId, endpointUrl }) {
      if (state.failAt === "azure") throw new Error("Azure ARM quota exceeded");
      state.azureBots.set(botName, { displayName, appId, endpointUrl });
    },
    async deleteAzureBot({ botName }) {
      state.azureBots.delete(botName);
    },
    async publishTeamsApp({ packageZip }) {
      if (state.failAt === "publish") throw new Error("Teams catalog rejected package");
      seq++;
      const catalogAppId = `catalog-app-${seq}`;
      const manifestText = packageZip.toString("utf8");
      const idMatch = /"id":\s*"([^"]+)"/.exec(manifestText);
      state.catalogApps.set(catalogAppId, {
        externalId: idMatch?.[1] ?? "",
        packageZip,
        updates: 0,
      });
      return { catalogAppId };
    },
    async updateTeamsApp({ catalogAppId, packageZip }) {
      const existing = state.catalogApps.get(catalogAppId);
      if (!existing) throw new Error("Catalog app not found");
      existing.packageZip = packageZip;
      existing.updates++;
    },
    async waitForTeamsAppPropagation() {
      state.propagationChecks++;
      if (state.failAt === "propagation") throw new Error("Timed out waiting for propagation");
    },
    async deleteTeamsApp({ catalogAppId }) {
      if (state.failAt === "delete_catalog") throw new Error("Transient Graph 503");
      state.catalogApps.delete(catalogAppId);
    },
    async sendBotActivity() {
      return { id: "act-1" };
    },
    async updateBotActivity() {},
    async createPersonalConversation() {
      return { conversationId: "personal-conv-1" };
    },
    async teamGroupId() {
      return null;
    },
    async listChannels() {
      return [];
    },
    async listChannelMessages() {
      return [];
    },
    async listChatMessages() {
      return [];
    },
    async sendChannelMessage() {
      return { id: "msg-1" };
    },
    async lookupUser() {
      return null;
    },
  };
}

function makeDeps(f: Fixture, provisioner: TeamsProvisioner, overrides: Partial<TeamsDeps> = {}): TeamsDeps {
  return {
    db: f.db,
    config: {
      appId: "operator-teams-app-id",
      appSecret: "operator-teams-app-secret",
      publicUrl: "https://chat.example.com",
      botEndpointBase: "https://chat.example.com/api/webhooks/teams/messages",
      azureSubscriptionId: "sub-123",
      azureResourceGroup: "rg-contobot",
    },
    masterSecret: SECRET,
    keyWrapper: createLocalKeyWrapper(SECRET),
    pubsub: f.pubsub,
    provisioner,
    ...overrides,
  };
}

describe("Microsoft Teams provisioning, atomic rollback, removal, sync & maintenance", () => {
  test("server without TEAMS_* config never offers Teams and refuses with teams.off", async () => {
    f = await setup();
    const state: FakeCloudState = {
      entraApps: new Map(),
      azureBots: new Map(),
      catalogApps: new Map(),
      propagationChecks: 0,
      refreshCalls: 0,
    };
    const offDeps = makeDeps(f, createFakeProvisioner(state), { config: null });
    await expect(getTeamsStatus(offDeps, f.owner.id, f.org.id)).rejects.toMatchObject({ code: "teams.off" });
    await expect(startTeamsConnect(offDeps, f.owner.id, f.org.id)).rejects.toMatchObject({ code: "teams.off" });
    await expect(createTeamsConnectLink(offDeps, f.owner.id, f.org.id)).rejects.toMatchObject({ code: "teams.off" });
  });

  test("admin connects Microsoft 365 via workspace-named handoff link; non-admin is forbidden", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Membro");
    const state: FakeCloudState = {
      entraApps: new Map(),
      azureBots: new Map(),
      catalogApps: new Map(),
      propagationChecks: 0,
      refreshCalls: 0,
    };
    const deps = makeDeps(f, createFakeProvisioner(state));

    await expect(createTeamsConnectLink(deps, member.id, f.org.id)).rejects.toThrow();

    const link = await createTeamsConnectLink(deps, f.owner.id, f.org.id);
    expect(link.workspaceName).toBe(f.org.name);
    expect(link.url).toContain("/connect/teams/");

    const token = link.url.split("/connect/teams/")[1] ?? "";
    const preview = await inspectTeamsConnectLink(deps, token);
    expect(preview.valid).toBe(true);
    expect(preview.workspaceName).toBe(f.org.name);
    expect(preview.authorizeUrl).toContain("login.microsoftonline.com/organizations/oauth2/v2.0/authorize");

    const stateParam = new URL(preview.authorizeUrl as string).searchParams.get("state") ?? "";
    const completed = await completeTeamsOAuthCallback(deps, { code: "auth-code-123", state: stateParam });
    expect(completed.connection.tenantId).toBe("tenant-acme-001");
    expect(completed.connection.tenantName).toBe("Acme Corp");
    expect(completed.connection.status).toBe("connected");

    // Link is single-use: preview now marks invalid and replay is rejected
    const afterUse = await inspectTeamsConnectLink(deps, token);
    expect(afterUse.valid).toBe(false);
    expect(afterUse.authorizeUrl).toBeNull();
    await expect(completeTeamsOAuthCallback(deps, { code: "auth-code-123", state: stateParam })).rejects.toMatchObject({
      code: "teams.invalid_link",
    });

    // Tokens stored encrypted (never plaintext)
    const [stored] = await f.db
      .select()
      .from(schema.teamsConnections)
      .where(eq(schema.teamsConnections.orgId, f.org.id));
    expect(stored?.tokensCiphertext).not.toContain("graph-access-initial");
    expect(stored?.tokensCiphertext).not.toContain("graph-refresh-initial");
  });

  test("enabling waits for propagation, partial failure leaves zero leftovers, and removal cleans up both bot and app", async () => {
    f = await setup();
    const state: FakeCloudState = {
      entraApps: new Map(),
      azureBots: new Map(),
      catalogApps: new Map(),
      propagationChecks: 0,
      refreshCalls: 0,
    };
    const deps = makeDeps(f, createFakeProvisioner(state));
    const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
    const oauthState = new URL(url).searchParams.get("state") ?? "";
    await completeTeamsOAuthCallback(deps, { code: "ok", state: oauthState });

    // 1. Failure during catalog propagation -> rolls back catalog app, Azure bot, Entra app AND DB row!
    state.failAt = "propagation";
    await expect(enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id)).rejects.toMatchObject({
      code: "teams.provision_failed",
    });
    expect(state.entraApps.size).toBe(0);
    expect(state.azureBots.size).toBe(0);
    expect(state.catalogApps.size).toBe(0);
    expect(await f.db.select().from(schema.teamsBots).where(eq(schema.teamsBots.orgId, f.org.id))).toHaveLength(0);

    // 2. Clean enable succeeds after waiting for propagation
    state.failAt = undefined;
    const enabled = await enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);
    expect(enabled.status).toBe("active");
    expect(enabled.entraAppId).toBeTruthy();
    expect(enabled.teamsCatalogAppId).toBeTruthy();
    expect(state.propagationChecks).toBe(2);
    expect(state.entraApps.size).toBe(1);
    expect(state.azureBots.size).toBe(1);
    expect(state.catalogApps.size).toBe(1);

    // 3. Name sync follows platform changes
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { name: "Rosa Atualizada" });
    const synced = await syncAgentTeamsBotProfile(deps, f.org.id, f.agent.id);
    expect(synced.synced).toBe(true);
    expect(synced.version).toBe("1.0.1");
    const entraEntry = [...state.entraApps.values()][0];
    expect(entraEntry?.displayName).toBe("Rosa Atualizada");
    const catalogEntry = [...state.catalogApps.values()][0];
    expect(catalogEntry?.updates).toBe(1);
    expect(catalogEntry?.packageZip.toString("utf8")).toContain("Rosa Atualizada");

    // 4. Clean disable removes Entra app, Azure bot, Teams catalog app and DB row
    const disabled = await disableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);
    expect(disabled).toEqual({ removed: true, pendingCleanup: false });
    expect(state.entraApps.size).toBe(0);
    expect(state.azureBots.size).toBe(0);
    expect(state.catalogApps.size).toBe(0);
    expect(await f.db.select().from(schema.teamsBots).where(eq(schema.teamsBots.orgId, f.org.id))).toHaveLength(0);
  });

  test("daily maintenance refreshes org tokens, rotates expiring bot secrets, and cleans interrupted removals", async () => {
    f = await setup();
    const state: FakeCloudState = {
      entraApps: new Map(),
      azureBots: new Map(),
      catalogApps: new Map(),
      propagationChecks: 0,
      refreshCalls: 0,
    };
    const deps = makeDeps(f, createFakeProvisioner(state));
    const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
    await completeTeamsOAuthCallback(deps, { code: "ok", state: new URL(url).searchParams.get("state") ?? "" });
    const bot = await enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);

    // Backdate token & bot secret expiry so maintenance triggers renewal + rotation
    const soon = new Date(Date.now() + 60_000);
    await f.db
      .update(schema.teamsConnections)
      .set({ lastRefreshedAt: new Date(Date.now() - 25 * 3600_000) })
      .where(eq(schema.teamsConnections.orgId, f.org.id));
    await f.db.update(schema.teamsBots).set({ secretExpiresAt: soon }).where(eq(schema.teamsBots.id, bot.id));

    const firstTick = await teamsMaintenanceTick(deps);
    expect(firstTick.refreshedConnections).toBe(1);
    expect(firstTick.rotatedBotSecrets).toBe(1);
    expect(firstTick.failedConnections).toBe(0);

    // Simulate interrupted removal (transient Graph outage during catalog delete)
    state.failAt = "delete_catalog";
    const interrupted = await disableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);
    expect(interrupted).toEqual({ removed: false, pendingCleanup: true });
    expect(state.catalogApps.size).toBe(1);

    // Next maintenance tick retries and finishes cleanup with zero leftovers
    state.failAt = undefined;
    const secondTick = await teamsMaintenanceTick(deps);
    expect(secondTick.cleanedRemovals).toBe(1);
    expect(secondTick.pendingRemovals).toBe(0);
    expect(state.catalogApps.size).toBe(0);
    expect(state.entraApps.size).toBe(0);
    expect(state.azureBots.size).toBe(0);

    // Disconnecting org succeeds cleanly
    const disc = await disconnectTeams(deps, f.owner.id, f.org.id);
    expect(disc).toEqual({ disconnected: true, pendingCleanups: 0 });
  });

  async function connected() {
    f = await setup();
    const state: FakeCloudState = {
      entraApps: new Map(),
      azureBots: new Map(),
      catalogApps: new Map(),
      propagationChecks: 0,
      refreshCalls: 0,
    };
    const deps = makeDeps(f, createFakeProvisioner(state));
    const connect = async () => {
      const { url } = await startTeamsConnect(deps, f.owner.id, f.org.id);
      return completeTeamsOAuthCallback(deps, { code: "ok", state: new URL(url).searchParams.get("state") ?? "" });
    };
    await connect();
    const enable = () => enableAgentTeamsBot(deps, f.owner.id, f.org.id, f.agent.id);
    const nothingLeft = async () => {
      expect([state.entraApps.size, state.azureBots.size, state.catalogApps.size]).toEqual([0, 0, 0]);
      expect(await f.db.select().from(schema.teamsBots)).toHaveLength(0);
    };
    return { state, deps, connect, enable, nothingLeft };
  }

  test("a disconnection Microsoft cut short is finished later, and the connection never comes back by itself", async () => {
    const { state, deps, enable, nothingLeft } = await connected();
    await enable();
    state.failAt = "delete_catalog";
    expect(await disconnectTeams(deps, f.owner.id, f.org.id)).toEqual({ disconnected: true, pendingCleanups: 1 });
    // Its access token is long expired by then.
    await teamsMaintenanceTick({ ...deps, now: () => new Date(Date.now() + 5 * 3600_000) });
    const [still] = await f.db.select({ status: schema.teamsConnections.status }).from(schema.teamsConnections);
    expect(still?.status).toBe("disconnected");
    state.failAt = undefined;
    await teamsMaintenanceTick(deps);
    await nothingLeft();
    expect(await f.db.select().from(schema.teamsConnections)).toHaveLength(0);
  });

  test("a setup a restart cut short, a deleted agent's bot and a deleted workspace's leave nothing at Microsoft", async () => {
    const { deps, enable, nothingLeft } = await connected();
    const bot = await enable();
    const set = (values: Partial<typeof schema.teamsBots.$inferInsert>) =>
      f.db.update(schema.teamsBots).set(values).where(eq(schema.teamsBots.id, bot.id));
    await set({ status: "provisioning", updatedAt: new Date() });
    expect((await teamsMaintenanceTick(deps)).cleanedRemovals).toBe(0);
    await set({ updatedAt: new Date(Date.now() - 3600_000) });
    expect((await teamsMaintenanceTick(deps)).cleanedRemovals).toBe(1);
    await nothingLeft();

    await enable();
    expect(await removeOrgTeamsBots(deps, f.org.id)).toEqual([]);
    await nothingLeft();

    await enable();
    await f.db.update(schema.agents).set({ deletedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
    await teamsMaintenanceTick(deps);
    await nothingLeft();
  });

  test("an outage at Microsoft keeps the connection; only a refused grant asks to sign in again", async () => {
    const { state, deps } = await connected();
    const tick = async () => {
      await f.db.update(schema.teamsConnections).set({ lastRefreshedAt: new Date(0) });
      await teamsMaintenanceTick(deps);
      const [row] = await f.db.select({ status: schema.teamsConnections.status }).from(schema.teamsConnections);
      return row?.status;
    };
    state.failAt = "outage";
    expect(await tick()).toBe("connected");
    state.failAt = "refresh";
    expect(await tick()).toBe("needs_reconnect");
  });

  test("another Microsoft 365 waits for the bots of this one to go; a member who doesn't manage the agent can't sync it", async () => {
    const { state, deps, connect, enable } = await connected();
    await enable();
    const member = await addMember(f.db, f.org.id, "member", "Membro");
    await expect(requestTeamsBotSync(deps, member.id, f.org.id, f.agent.id)).rejects.toThrow();
    expect((await requestTeamsBotSync(deps, f.owner.id, f.org.id, f.agent.id)).synced).toBe(true);
    state.tenantId = "tenant-other";
    await expect(connect()).rejects.toMatchObject({ code: "teams.other_tenant" });
    await disconnectTeams(deps, f.owner.id, f.org.id);
    expect((await connect()).connection.tenantId).toBe("tenant-other");
  });

  test("renaming the agent or changing its photo queues its bot's sync, every time, with the photo as a 192 px PNG", async () => {
    const { enable } = await connected();
    await enable();
    const blobs = createMemoryBlobStore();
    for (const name of ["Ana", "Bia", "Ana"]) await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { name });
    const jpeg = await new Bun.Image(createSolidPng(400, 400, "#AA3311")).jpeg().bytes();
    const { photo } = await setAgentPhoto({ db: f.db, blobs }, f.owner.id, f.org.id, f.agent.id, jpeg);
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, TEAMS_SYNC_PROFILE_JOB));
    expect(jobs).toHaveLength(4);
    const icon = Buffer.from((await agentPhotoIcon(blobs, f.org.id, photo)) ?? []);
    expect(icon.subarray(1, 4).toString()).toBe("PNG");
    expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([192, 192]);
  });

  test("preserves existing Composio microsoft-teams connector preset and Teams meeting listener", () => {
    const preset = MCP_PRESETS.find((p) => p.id === "microsoft-teams");
    expect(preset).toBeDefined();
    expect(preset?.composio?.toolkit).toBe("microsoft_teams");
    expect(preset?.composio?.actions).toContain("MICROSOFT_TEAMS_TEAMS_POST_CHANNEL_MESSAGE");

    const parsed = parseMeetingUrl("https://teams.live.com/meet/9392232431496?p=SecretPass123");
    expect(parsed?.platform).toBe("microsoft_teams");
  });
});
