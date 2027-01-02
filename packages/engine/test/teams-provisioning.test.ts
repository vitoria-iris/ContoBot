import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  completeTeamsOAuthCallback,
  createLocalKeyWrapper,
  createTeamsConnectLink,
  disableAgentTeamsBot,
  disconnectTeams,
  enableAgentTeamsBot,
  getTeamsStatus,
  inspectTeamsConnectLink,
  parseMeetingUrl,
  startTeamsConnect,
  syncAgentTeamsBotProfile,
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
  failAt?: "azure" | "publish" | "propagation" | "delete_catalog" | "refresh";
}

function createFakeProvisioner(state: FakeCloudState): TeamsProvisioner {
  let seq = 0;
  return {
    async exchangeAuthCode({ code }) {
      if (code === "bad-code") throw new Error("invalid_grant");
      return {
        tenantId: "tenant-acme-001",
        tokens: {
          accessToken: "graph-access-initial",
          refreshToken: "graph-refresh-initial",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      };
    },
    async refreshOrgTokens({ refreshToken }) {
      state.refreshCalls++;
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
    async rotateEntraBotSecret({ objectId, previousKeyId }) {
      const app = state.entraApps.get(objectId);
      if (!app) throw new Error("Entra app not found");
      seq++;
      const newKeyId = `key-rotated-${seq}`;
      const newSecret = `secret-rotated-${seq}`;
      app.secrets.set(newKeyId, newSecret);
      if (previousKeyId) app.secrets.delete(previousKeyId);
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
      .set({ tokenExpiresAt: soon })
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

  test("preserves existing Composio microsoft-teams connector preset and Teams meeting listener", () => {
    const preset = MCP_PRESETS.find((p) => p.id === "microsoft-teams");
    expect(preset).toBeDefined();
    expect(preset?.composio?.toolkit).toBe("microsoft_teams");
    expect(preset?.composio?.actions).toContain("MICROSOFT_TEAMS_TEAMS_POST_CHANNEL_MESSAGE");

    const parsed = parseMeetingUrl("https://teams.live.com/meet/9392232431496?p=SecretPass123");
    expect(parsed?.platform).toBe("microsoft_teams");
  });
});
