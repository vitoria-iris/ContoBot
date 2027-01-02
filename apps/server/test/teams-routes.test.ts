import { afterEach, describe, expect, test } from "bun:test";
import { createLocalKeyWrapper, postPersonMessage, type TeamsDeps, type TeamsProvisioner } from "@contobot/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

function createServerFakeProvisioner(): TeamsProvisioner {
  let seq = 0;
  return {
    async exchangeAuthCode() {
      return {
        tenantId: "tenant-server-01",
        tokens: {
          accessToken: "srv-graph-token",
          refreshToken: "srv-graph-refresh",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      };
    },
    async refreshOrgTokens({ refreshToken }) {
      return {
        accessToken: "srv-graph-token-2",
        refreshToken,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      };
    },
    async fetchTenantInfo({ tenantId }) {
      return { tenantId, tenantName: "Contoso Ltda", tenantDomain: "contoso.com.br" };
    },
    async getBotAccessToken() {
      return "srv-bot-token";
    },
    async createEntraBotApp() {
      seq++;
      return {
        appId: `22222222-3333-4444-5555-${String(seq).padStart(12, "0")}`,
        objectId: `srv-entra-${seq}`,
        secret: `srv-secret-${seq}`,
        secretKeyId: `srv-key-${seq}`,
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
      return { catalogAppId: `srv-cat-${seq}` };
    },
    async updateTeamsApp() {},
    async waitForTeamsAppPropagation() {},
    async deleteTeamsApp() {},
    async sendBotActivity() {
      return { id: "srv-act-1" };
    },
    async updateBotActivity() {},
    async createPersonalConversation() {
      return { conversationId: "srv-dm-1" };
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
      return { id: "srv-msg-1" };
    },
    async lookupUser() {
      return { id: "aad-admin", displayName: "Admin", email: "admin@contoso.com" };
    },
  };
}

describe("Microsoft Teams HTTP routes", () => {
  test("server without TEAMS_APP_ID/TEAMS_APP_SECRET exposes teams: false and returns 404 on every Teams route", async () => {
    t = await createTestServer();
    const b = browser(t);
    await signUp(b, "admin@example.com");
    const { orgId } = await seedOrg(b);

    const authCfg = await t.app.request("/api/app/auth-config");
    expect(authCfg.status).toBe(200);
    expect(((await authCfg.json()) as { teams?: boolean }).teams).toBe(false);

    const statusRes = await b(`/api/app/organizations/${orgId}/teams`);
    expect(statusRes.status).toBe(404);
    expect(((await statusRes.json()) as { error?: { code?: string } }).error?.code).toBe("teams.off");

    const hookRes = await t.app.request("/api/webhooks/teams/messages/00000000-0000-0000-0000-000000000001", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "message" }),
    });
    expect(hookRes.status).toBe(404);
  });

  test("configured server supports workspace-named connect link, OAuth callback, bot toggle, and webhook auth/tenant checks", async () => {
    const provisioner = createServerFakeProvisioner();
    let wiredDeps: TeamsDeps | undefined;

    t = await createTestServer({
      env: {
        TEAMS_APP_ID: "test-teams-app-id",
        TEAMS_APP_SECRET: "test-teams-app-secret",
      },
      teams: new Proxy({} as TeamsDeps, {
        get(_target, prop) {
          if (!wiredDeps) throw new Error("wiredDeps not initialized yet");
          return wiredDeps[prop as keyof TeamsDeps];
        },
      }),
    });
    const server = t;
    wiredDeps = {
      db: server.db,
      config: {
        appId: "test-teams-app-id",
        appSecret: "test-teams-app-secret",
        publicUrl: server.config.PUBLIC_URL,
        botEndpointBase: `${server.config.PUBLIC_URL}/api/webhooks/teams/messages`,
      },
      masterSecret: server.config.AGENTES_SECRET,
      keyWrapper: createLocalKeyWrapper(server.config.AGENTES_SECRET),
      pubsub: server.adapters.pubsub,
      provisioner,
      verifyJwt: async (auth) => (auth === "Bearer valid-ms-jwt" ? { valid: true } : { valid: false, reason: "bad" }),
      postPersonMessage: (userId, orgId, channelId, input) =>
        postPersonMessage({ db: server.db, pubsub: server.adapters.pubsub }, userId, orgId, channelId, input),
    };

    const b = browser(server);
    await signUp(b, "admin@contoso.com");
    const { orgId, agentId } = await seedOrg(b);

    // auth/config reports teams: true
    const authCfg = await server.app.request("/api/app/auth-config");
    expect(((await authCfg.json()) as { teams?: boolean }).teams).toBe(true);

    // Generate shareable admin connect link and inspect publicly (no cookie!)
    const linkRes = await b(`/api/app/organizations/${orgId}/teams/connect-link`, { json: {} });
    expect(linkRes.status).toBe(200);
    const linkData = (await linkRes.json()) as { url: string; workspaceName: string };
    expect(linkData.workspaceName).toBeTruthy();
    const token = linkData.url.split("/connect/teams/")[1] ?? "";

    const previewRes = await t.app.request(`/api/teams/connect/${token}`);
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as { valid: boolean; workspaceName: string; authorizeUrl: string };
    expect(preview.valid).toBe(true);
    expect(preview.workspaceName).toBe(linkData.workspaceName);
    const oauthState = new URL(preview.authorizeUrl).searchParams.get("state") ?? "";

    // Complete OAuth callback
    const cbRes = await t.app.request(
      `/api/webhooks/teams/oauth/callback?code=ms-code&state=${encodeURIComponent(oauthState)}`,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toContain(`/org/${orgId}/settings/connectors?teams=connected`);

    // Enable agent bot
    const enableRes = await b(`/api/app/organizations/${orgId}/teams/bots/${agentId}`, { json: {} });
    expect(enableRes.status).toBe(200);
    const bot = (await enableRes.json()) as { id: string; status: string; entraAppId: string };
    expect(bot.status).toBe("active");

    // Webhook: missing/invalid JWT -> 401
    const unauth = await t.app.request(`/api/webhooks/teams/messages/${bot.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer bad" },
      body: JSON.stringify({
        type: "message",
        channelId: "msteams",
        serviceUrl: "https://smba.trafficmanager.net/amer/",
        conversation: { id: "c1", conversationType: "personal", tenantId: "tenant-server-01" },
        text: "oi",
      }),
    });
    expect(unauth.status).toBe(401);

    // Webhook: valid JWT + wrong tenant -> 403
    const wrongTenant = await t.app.request(`/api/webhooks/teams/messages/${bot.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer valid-ms-jwt" },
      body: JSON.stringify({
        type: "message",
        channelId: "msteams",
        serviceUrl: "https://smba.trafficmanager.net/amer/",
        conversation: { id: "c1", conversationType: "personal", tenantId: "other-org" },
        text: "oi",
      }),
    });
    expect(wrongTenant.status).toBe(403);

    // Webhook: valid JWT + matching tenant + DM -> 200
    const okDm = await t.app.request(`/api/webhooks/teams/messages/${bot.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer valid-ms-jwt" },
      body: JSON.stringify({
        type: "message",
        id: "act-1",
        channelId: "msteams",
        serviceUrl: "https://smba.trafficmanager.net/amer/",
        from: { id: "u1", name: "Admin", aadObjectId: "aad-admin" },
        recipient: { id: `28:${bot.entraAppId}` },
        conversation: { id: "c1", conversationType: "personal", tenantId: "tenant-server-01" },
        channelData: { tenant: { id: "tenant-server-01" } },
        text: "Olá agente!",
      }),
    });
    expect(okDm.status).toBe(200);
    expect(((await okDm.json()) as { messageId?: string }).messageId).toBeString();

    // Disable bot cleans up cleanly
    const delBot = await b(`/api/app/organizations/${orgId}/teams/bots/${agentId}`, { method: "DELETE" });
    expect(delBot.status).toBe(200);
    expect(await delBot.json()).toEqual({ removed: true, pendingCleanup: false });
  });
});
