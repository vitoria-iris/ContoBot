import { isAllowedTeamsServiceUrl } from "./jwt";
import type {
  CreatedEntraBotApp,
  RotatedEntraSecret,
  TeamsChannelSummary,
  TeamsGraphMessage,
  TeamsGraphUser,
  TeamsOrgTokens,
  TeamsProvisioner,
  TeamsRuntimeConfig,
  TeamsTenantInfo,
} from "./types";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const ARM_BASE = "https://management.azure.com";
const PROPAGATION_MAX_ATTEMPTS = 12;
const PROPAGATION_DELAY_MS = 2_500;

/**
 * What the admin who connects Microsoft 365 lends the server: to register the bots, publish their apps and know who
 * writes. Nothing that reads or writes a message: each bot does that as itself, where its app is installed
 * (`TEAMS_RSC_PERMISSIONS`), so an agent never reads that admin's own chats nor speaks in their name.
 */
export const TEAMS_OAUTH_SCOPES = [
  "openid",
  "profile",
  "offline_access",
  "Organization.Read.All",
  "Application.ReadWrite.All",
  "AppCatalog.ReadWrite.All",
  "Team.ReadBasic.All",
  "User.Read.All",
].join(" ");

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length < 2) return {};
  try {
    return JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function readErrorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; error_description?: string };
    if (typeof parsed.error_description === "string") return parsed.error_description.slice(0, 300);
    if (typeof parsed.error === "object" && parsed.error?.message) return parsed.error.message.slice(0, 300);
    if (typeof parsed.error === "string") return parsed.error.slice(0, 300);
  } catch {
    // plain text
  }
  return text.slice(0, 300) || `HTTP ${res.status}`;
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .trim();
}

/**
 * Default Microsoft Graph + Azure ARM + Bot Framework provisioner for self-hosted and cloud ContoBot servers.
 * When `azureSubscriptionId` and `azureResourceGroup` are configured, creates/deletes Azure Bot Service resources
 * alongside Entra ID app registrations and org Teams App Catalog entries; otherwise operates in lightweight
 * Entra + Org App Catalog mode.
 */
export function createMicrosoftTeamsProvisioner(
  config: TeamsRuntimeConfig,
  http: typeof fetch = fetch,
  options: { sleep?: (ms: number) => Promise<void> } = {},
): TeamsProvisioner {
  const sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  async function graphJson<T>(accessToken: string, path: string, init: RequestInit = {}): Promise<T> {
    const res = await http(`${GRAPH_BASE}${path}`, {
      ...init,
      signal: AbortSignal.timeout(25_000),
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(init.body && !(init.body instanceof Uint8Array) && !(init.body instanceof Buffer)
          ? { "content-type": "application/json" }
          : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      throw new Error(`Microsoft Graph ${path} failed (${res.status}): ${await readErrorMessage(res)}`);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async function getArmToken(): Promise<string> {
    const tenant = config.azureTenantId ?? "organizations";
    const clientId = config.azureClientId ?? config.appId;
    const clientSecret = config.azureClientSecret ?? config.appSecret;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: "https://management.azure.com/.default",
    });
    const res = await http(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Azure ARM token failed (${res.status}): ${await readErrorMessage(res)}`);
    const data = (await res.json()) as { access_token?: string };
    if (!data.access_token) throw new Error("Azure ARM token missing access_token");
    return data.access_token;
  }

  return {
    async exchangeAuthCode({ code, redirectUri }) {
      const body = new URLSearchParams({
        client_id: config.appId,
        client_secret: config.appSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        scope: TEAMS_OAUTH_SCOPES,
      });
      const res = await http("https://login.microsoftonline.com/organizations/oauth2/v2.0/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok)
        throw new Error(`Microsoft OAuth token exchange failed (${res.status}): ${await readErrorMessage(res)}`);
      const data = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
        id_token?: string;
      };
      if (!data.access_token || !data.refresh_token) {
        throw new Error("Microsoft OAuth did not return access and refresh tokens");
      }
      const claims = decodeJwtPayload(data.id_token ?? data.access_token);
      const tenantId = typeof claims.tid === "string" ? claims.tid : "";
      if (!tenantId) throw new Error("Microsoft OAuth token missing tenant id (tid)");
      const expiresAt = new Date(Date.now() + (data.expires_in ?? 3600) * 1000).toISOString();
      return {
        tenantId,
        tokens: {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresAt,
          scope: data.scope,
        },
      };
    },

    async refreshOrgTokens({ tenantId, refreshToken }): Promise<TeamsOrgTokens> {
      const body = new URLSearchParams({
        client_id: config.appId,
        client_secret: config.appSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        scope: TEAMS_OAUTH_SCOPES,
      });
      const res = await http(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Microsoft token refresh failed (${res.status}): ${await readErrorMessage(res)}`);
      const data = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
      };
      if (!data.access_token) throw new Error("Microsoft token refresh missing access_token");
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? refreshToken,
        expiresAt: new Date(Date.now() + (data.expires_in ?? 3600) * 1000).toISOString(),
        scope: data.scope,
      };
    },

    async fetchTenantInfo({ accessToken, tenantId }): Promise<TeamsTenantInfo> {
      const data = await graphJson<{
        value?: Array<{
          id?: string;
          displayName?: string;
          verifiedDomains?: Array<{ name?: string; isDefault?: boolean }>;
        }>;
      }>(accessToken, "/organization?$select=id,displayName,verifiedDomains");
      const org = data.value?.[0];
      const domain = org?.verifiedDomains?.find((d) => d.isDefault)?.name ?? org?.verifiedDomains?.[0]?.name ?? null;
      return {
        tenantId: org?.id ?? tenantId,
        tenantName: org?.displayName ?? domain ?? tenantId,
        tenantDomain: domain,
      };
    },

    async getBotAccessToken({ tenantId, appId, appSecret, resource = "bot" }): Promise<string> {
      const body = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: appId,
        client_secret: appSecret,
        scope: `https://${resource === "graph" ? "graph.microsoft.com" : "api.botframework.com"}/.default`,
      });
      const res = await http(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Bot Framework token failed (${res.status}): ${await readErrorMessage(res)}`);
      const data = (await res.json()) as { access_token?: string };
      if (!data.access_token) throw new Error("Bot Framework token missing access_token");
      return data.access_token;
    },

    async createEntraBotApp({ orgAccessToken, displayName, photoBytes }): Promise<CreatedEntraBotApp> {
      const app = await graphJson<{ id: string; appId: string }>(orgAccessToken, "/applications", {
        method: "POST",
        body: JSON.stringify({
          displayName: displayName.slice(0, 120),
          signInAudience: "AzureADMyOrg",
        }),
      });
      try {
        await graphJson(orgAccessToken, "/servicePrincipals", {
          method: "POST",
          body: JSON.stringify({ appId: app.appId }),
        });
        const expiresAt = new Date(Date.now() + 180 * 86_400_000);
        const pw = await graphJson<{ keyId: string; secretText: string; endDateTime?: string }>(
          orgAccessToken,
          `/applications/${encodeURIComponent(app.id)}/addPassword`,
          {
            method: "POST",
            body: JSON.stringify({
              passwordCredential: {
                displayName: "contobot-teams",
                endDateTime: expiresAt.toISOString(),
              },
            }),
          },
        );
        if (photoBytes && photoBytes.length > 0) {
          await http(`${GRAPH_BASE}/applications/${encodeURIComponent(app.id)}/logo`, {
            method: "PUT",
            headers: { authorization: `Bearer ${orgAccessToken}`, "content-type": "image/png" },
            body: Buffer.from(photoBytes),
            signal: AbortSignal.timeout(15_000),
          }).catch(() => {});
        }
        return {
          appId: app.appId,
          objectId: app.id,
          secret: pw.secretText,
          secretKeyId: pw.keyId,
          secretExpiresAt: pw.endDateTime ? new Date(pw.endDateTime) : expiresAt,
        };
      } catch (err) {
        // Roll back the Entra app if service principal or password creation failed.
        await graphJson(orgAccessToken, `/applications/${encodeURIComponent(app.id)}`, { method: "DELETE" }).catch(
          () => {},
        );
        throw err;
      }
    },

    async updateEntraBotProfile({ orgAccessToken, objectId, displayName, photoBytes }): Promise<void> {
      await graphJson(orgAccessToken, `/applications/${encodeURIComponent(objectId)}`, {
        method: "PATCH",
        body: JSON.stringify({ displayName: displayName.slice(0, 120) }),
      });
      if (photoBytes && photoBytes.length > 0) {
        await http(`${GRAPH_BASE}/applications/${encodeURIComponent(objectId)}/logo`, {
          method: "PUT",
          headers: { authorization: `Bearer ${orgAccessToken}`, "content-type": "image/png" },
          body: Buffer.from(photoBytes),
          signal: AbortSignal.timeout(15_000),
        }).catch(() => {});
      }
    },

    async rotateEntraBotSecret({ orgAccessToken, objectId }): Promise<RotatedEntraSecret> {
      const expiresAt = new Date(Date.now() + 180 * 86_400_000);
      const pw = await graphJson<{ keyId: string; secretText: string; endDateTime?: string }>(
        orgAccessToken,
        `/applications/${encodeURIComponent(objectId)}/addPassword`,
        {
          method: "POST",
          body: JSON.stringify({
            passwordCredential: {
              displayName: `contobot-teams-${Date.now()}`,
              endDateTime: expiresAt.toISOString(),
            },
          }),
        },
      );
      // The one before is left to its own date, at most a month away: a new one takes minutes to work everywhere.
      return {
        secret: pw.secretText,
        secretKeyId: pw.keyId,
        secretExpiresAt: pw.endDateTime ? new Date(pw.endDateTime) : expiresAt,
      };
    },

    async deleteEntraBotApp({ orgAccessToken, objectId }): Promise<void> {
      const res = await http(`${GRAPH_BASE}/applications/${encodeURIComponent(objectId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${orgAccessToken}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Delete Entra app failed (${res.status}): ${await readErrorMessage(res)}`);
      }
    },

    async provisionAzureBot({ botName, displayName, appId, tenantId, endpointUrl }): Promise<void> {
      if (!config.azureSubscriptionId || !config.azureResourceGroup) return;
      const armToken = await getArmToken();
      const base = `${ARM_BASE}/subscriptions/${encodeURIComponent(config.azureSubscriptionId)}/resourceGroups/${encodeURIComponent(config.azureResourceGroup)}/providers/Microsoft.BotService/botServices/${encodeURIComponent(botName)}`;
      const putRes = await http(`${base}?api-version=2022-09-15`, {
        method: "PUT",
        headers: { authorization: `Bearer ${armToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          location: "global",
          kind: "azurebot",
          sku: { name: "F0" },
          properties: {
            displayName: displayName.slice(0, 120),
            endpoint: endpointUrl,
            msaAppId: appId,
            msaAppType: "SingleTenant",
            msaAppTenantId: tenantId,
          },
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!putRes.ok)
        throw new Error(`Azure Bot Service PUT failed (${putRes.status}): ${await readErrorMessage(putRes)}`);

      const chRes = await http(`${base}/channels/MsTeamsChannel?api-version=2022-09-15`, {
        method: "PUT",
        headers: { authorization: `Bearer ${armToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          location: "global",
          properties: {
            channelName: "MsTeamsChannel",
            properties: { isEnabled: true },
          },
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!chRes.ok) {
        await http(`${base}?api-version=2022-09-15`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${armToken}` },
          signal: AbortSignal.timeout(15_000),
        }).catch(() => {});
        throw new Error(`Azure Bot Teams channel enable failed (${chRes.status}): ${await readErrorMessage(chRes)}`);
      }
    },

    async deleteAzureBot({ botName }): Promise<void> {
      if (!config.azureSubscriptionId || !config.azureResourceGroup) return;
      const armToken = await getArmToken();
      const url = `${ARM_BASE}/subscriptions/${encodeURIComponent(config.azureSubscriptionId)}/resourceGroups/${encodeURIComponent(config.azureResourceGroup)}/providers/Microsoft.BotService/botServices/${encodeURIComponent(botName)}?api-version=2022-09-15`;
      const res = await http(url, {
        method: "DELETE",
        headers: { authorization: `Bearer ${armToken}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Delete Azure Bot failed (${res.status}): ${await readErrorMessage(res)}`);
      }
    },

    async publishTeamsApp({ orgAccessToken, packageZip }): Promise<{ catalogAppId: string }> {
      const res = await http(`${GRAPH_BASE}/appCatalogs/teamsApps`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgAccessToken}`, "content-type": "application/zip" },
        body: packageZip,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Publish Teams catalog app failed (${res.status}): ${await readErrorMessage(res)}`);
      const data = (await res.json()) as { id?: string };
      if (!data.id) throw new Error("Teams app catalog response missing id");
      return { catalogAppId: data.id };
    },

    async updateTeamsApp({ orgAccessToken, catalogAppId, packageZip }): Promise<void> {
      const res = await http(`${GRAPH_BASE}/appCatalogs/teamsApps/${encodeURIComponent(catalogAppId)}/appDefinitions`, {
        method: "POST",
        headers: { authorization: `Bearer ${orgAccessToken}`, "content-type": "application/zip" },
        body: packageZip,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Update Teams catalog app failed (${res.status}): ${await readErrorMessage(res)}`);
    },

    async waitForTeamsAppPropagation({ orgAccessToken, catalogAppId, externalId }): Promise<void> {
      for (let attempt = 0; attempt < PROPAGATION_MAX_ATTEMPTS; attempt++) {
        const res = await http(
          `${GRAPH_BASE}/appCatalogs/teamsApps?$filter=externalId eq '${encodeURIComponent(externalId)}'`,
          {
            headers: { authorization: `Bearer ${orgAccessToken}` },
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (res.ok) {
          const data = (await res.json()) as { value?: Array<{ id?: string; externalId?: string }> };
          if (data.value?.some((item) => item.id === catalogAppId || item.externalId === externalId)) {
            return;
          }
        }
        if (attempt + 1 < PROPAGATION_MAX_ATTEMPTS) await sleep(PROPAGATION_DELAY_MS);
      }
      throw new Error("Timed out waiting for Teams app catalog propagation");
    },

    async deleteTeamsApp({ orgAccessToken, catalogAppId }): Promise<void> {
      const res = await http(`${GRAPH_BASE}/appCatalogs/teamsApps/${encodeURIComponent(catalogAppId)}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${orgAccessToken}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Delete Teams catalog app failed (${res.status}): ${await readErrorMessage(res)}`);
      }
    },

    async sendBotActivity({ botAccessToken, serviceUrl, conversationId, replyToActivityId, activity }) {
      if (!isAllowedTeamsServiceUrl(serviceUrl)) {
        throw new Error("Refusing to post to untrusted Teams serviceUrl");
      }
      const base = serviceUrl.replace(/\/+$/, "");
      const path = replyToActivityId
        ? `/v3/conversations/${encodeURIComponent(conversationId)}/activities/${encodeURIComponent(replyToActivityId)}`
        : `/v3/conversations/${encodeURIComponent(conversationId)}/activities`;
      const res = await http(`${base}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${botAccessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(activity),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Bot Framework sendActivity failed (${res.status}): ${await readErrorMessage(res)}`);
      const data = (await res.json().catch(() => ({}))) as { id?: string };
      return { id: data.id ?? "" };
    },

    async updateBotActivity({ botAccessToken, serviceUrl, conversationId, activityId, activity }) {
      if (!isAllowedTeamsServiceUrl(serviceUrl)) {
        throw new Error("Refusing to update untrusted Teams serviceUrl");
      }
      const base = serviceUrl.replace(/\/+$/, "");
      const url = `${base}/v3/conversations/${encodeURIComponent(conversationId)}/activities/${encodeURIComponent(activityId)}`;
      const res = await http(url, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${botAccessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(activity),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok)
        throw new Error(`Bot Framework updateActivity failed (${res.status}): ${await readErrorMessage(res)}`);
    },

    async createPersonalConversation({ botAccessToken, serviceUrl, tenantId, botAppId, userAadId }) {
      if (!isAllowedTeamsServiceUrl(serviceUrl)) {
        throw new Error("Refusing to create conversation on untrusted Teams serviceUrl");
      }
      const base = serviceUrl.replace(/\/+$/, "");
      const res = await http(`${base}/v3/conversations`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${botAccessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          bot: { id: `28:${botAppId}` },
          members: [{ id: userAadId }],
          channelData: { tenant: { id: tenantId } },
          isGroup: false,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok)
        throw new Error(`Bot Framework createConversation failed (${res.status}): ${await readErrorMessage(res)}`);
      const data = (await res.json()) as { id?: string };
      if (!data.id) throw new Error("Bot Framework createConversation missing id");
      return { conversationId: data.id };
    },

    async teamGroupId({ botAccessToken, serviceUrl, teamId }) {
      if (!isAllowedTeamsServiceUrl(serviceUrl)) throw new Error("Refusing to ask an untrusted Teams serviceUrl");
      const res = await http(`${serviceUrl.replace(/\/+$/, "")}/v3/teams/${encodeURIComponent(teamId)}`, {
        headers: { authorization: `Bearer ${botAccessToken}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      return ((await res.json()) as { aadGroupId?: string }).aadGroupId ?? null;
    },

    async listChannels({ orgAccessToken, botGraphToken }): Promise<TeamsChannelSummary[]> {
      const teams = await graphJson<{ value?: Array<{ id: string; displayName?: string }> }>(
        orgAccessToken,
        "/teams?$select=id,displayName",
      );
      const out: TeamsChannelSummary[] = [];
      for (const team of teams.value ?? []) {
        // Microsoft refuses a team the bot's app is not installed in: that one is not the agent's to see.
        const channels = await graphJson<{ value?: Array<{ id: string; displayName?: string; description?: string }> }>(
          botGraphToken,
          `/teams/${encodeURIComponent(team.id)}/channels?$select=id,displayName,description`,
        ).catch(() => ({ value: [] }));
        for (const ch of channels.value ?? []) {
          out.push({
            teamId: team.id,
            teamName: team.displayName ?? team.id,
            channelId: ch.id,
            channelName: ch.displayName ?? ch.id,
            description: ch.description ?? null,
          });
        }
      }
      return out;
    },

    async listChannelMessages({
      botGraphToken,
      teamId,
      channelId,
      replyToMessageId,
      limit = 25,
    }): Promise<TeamsGraphMessage[]> {
      const path = replyToMessageId
        ? `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(replyToMessageId)}/replies?$top=${Math.min(limit, 50)}`
        : `/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages?$top=${Math.min(limit, 50)}`;
      const data = await graphJson<{
        value?: Array<{
          id: string;
          createdDateTime?: string;
          replyToId?: string | null;
          from?: { user?: { displayName?: string; id?: string }; application?: { displayName?: string } };
          body?: { content?: string };
        }>;
      }>(botGraphToken, path);
      return (data.value ?? []).map((m) => ({
        id: m.id,
        createdDateTime: m.createdDateTime ?? "",
        fromName: m.from?.user?.displayName ?? m.from?.application?.displayName ?? "Unknown",
        fromAadId: m.from?.user?.id ?? null,
        body: stripHtml(m.body?.content ?? ""),
        replyToId: m.replyToId ?? null,
      }));
    },

    async listChatMessages({ botGraphToken, chatId, limit = 25 }): Promise<TeamsGraphMessage[]> {
      const data = await graphJson<{
        value?: Array<{
          id: string;
          createdDateTime?: string;
          from?: { user?: { displayName?: string; id?: string }; application?: { displayName?: string } };
          body?: { content?: string };
        }>;
      }>(botGraphToken, `/chats/${encodeURIComponent(chatId)}/messages?$top=${Math.min(limit, 50)}`);
      return (data.value ?? []).map((m) => ({
        id: m.id,
        createdDateTime: m.createdDateTime ?? "",
        fromName: m.from?.user?.displayName ?? m.from?.application?.displayName ?? "Unknown",
        fromAadId: m.from?.user?.id ?? null,
        body: stripHtml(m.body?.content ?? ""),
      }));
    },

    async sendChannelMessage({ botAccessToken, serviceUrl, tenantId, botAppId, channelId, replyToMessageId, text }) {
      const activity = { type: "message", textFormat: "markdown", text };
      if (replyToMessageId) {
        return this.sendBotActivity({
          botAccessToken,
          serviceUrl,
          conversationId: `${channelId};messageid=${replyToMessageId}`,
          activity,
        });
      }
      if (!isAllowedTeamsServiceUrl(serviceUrl)) throw new Error("Refusing to post to untrusted Teams serviceUrl");
      const res = await http(`${serviceUrl.replace(/\/+$/, "")}/v3/conversations`, {
        method: "POST",
        headers: { authorization: `Bearer ${botAccessToken}`, "content-type": "application/json" },
        body: JSON.stringify({
          isGroup: true,
          bot: { id: `28:${botAppId}` },
          tenantId,
          channelData: { channel: { id: channelId }, tenant: { id: tenantId } },
          activity,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Teams channel post failed (${res.status}): ${await readErrorMessage(res)}`);
      const data = (await res.json().catch(() => ({}))) as { id?: string; activityId?: string };
      return { id: data.activityId ?? data.id ?? "" };
    },

    async lookupUser({ orgAccessToken, aadIdOrEmail }): Promise<TeamsGraphUser | null> {
      const q = aadIdOrEmail.trim();
      if (!q) return null;
      try {
        const u = await graphJson<{
          id: string;
          displayName?: string;
          mail?: string;
          userPrincipalName?: string;
        }>(orgAccessToken, `/users/${encodeURIComponent(q)}?$select=id,displayName,mail,userPrincipalName`);
        return {
          id: u.id,
          displayName: u.displayName ?? q,
          email: (u.mail || u.userPrincipalName || null)?.toLowerCase() ?? null,
        };
      } catch {
        return null;
      }
    },
  };
}
