import {
  type BotFrameworkActivity,
  completeTeamsOAuthCallback,
  createTeamsConnectLink,
  disableAgentTeamsBot,
  disconnectTeams,
  enableAgentTeamsBot,
  getTeamsStatus,
  handleTeamsWebhookActivity,
  inspectTeamsConnectLink,
  startTeamsConnect,
  syncAgentTeamsBotProfile,
} from "@contobot/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { readWebhookText } from "../webhook-body";
import { type AppDeps, createAppRouter, errors, json, OrgParams, requireSession, security, teamsDeps } from "./context";

const tags = ["Microsoft Teams"];

const TEAMS_WEBHOOK_MAX = 2 * 1024 * 1024;

const TeamsConnectionSchema = z
  .object({
    id: z.uuid(),
    tenantId: z.string(),
    tenantName: z.string(),
    tenantDomain: z.string().nullable(),
    status: z.enum(["connected", "needs_reconnect", "disconnected"]),
    connectedAt: z.string(),
    lastRefreshedAt: z.string().nullable(),
    lastError: z.string().nullable(),
  })
  .openapi("TeamsConnection");

const TeamsBotSchema = z
  .object({
    id: z.uuid(),
    agentId: z.uuid(),
    status: z.enum(["provisioning", "active", "removing", "failed"]),
    entraAppId: z.string().nullable(),
    teamsCatalogAppId: z.string().nullable(),
    manifestVersion: z.string(),
    syncedName: z.string().nullable(),
    lastError: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("TeamsBot");

const TeamsStatusSchema = z
  .object({
    available: z.boolean(),
    connected: z.boolean(),
    canManage: z.boolean(),
    connection: TeamsConnectionSchema.nullable(),
    bots: z.array(TeamsBotSchema),
  })
  .openapi("TeamsStatus");

const AgentParams = OrgParams.extend({ agentId: z.uuid() });

/**
 * Authenticated workspace routes for Microsoft Teams bot channel management
 * (docs/adr/doug-0258-teams-bot-channel.md). Every route refuses with `404 teams.off`
 * on servers where `TEAMS_APP_ID` / `TEAMS_APP_SECRET` are unset.
 */
export function teamsRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/teams",
      tags,
      security,
      summary: "Workspace Microsoft Teams connection status and agent bots",
      request: { params: OrgParams },
      responses: { 200: json(TeamsStatusSchema), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await getTeamsStatus(teamsDeps(deps), c.get("user").id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/teams/connect-url",
      tags,
      security,
      summary: "Start Microsoft 365 organization OAuth connection for Teams",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ url: z.string() })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await startTeamsConnect(teamsDeps(deps), c.get("user").id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/teams/connect-link",
      tags,
      security,
      summary: "Create a shareable admin link that names this workspace before opening Microsoft",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            id: z.string(),
            url: z.string(),
            expiresAt: z.string(),
            workspaceName: z.string(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createTeamsConnectLink(teamsDeps(deps), c.get("user").id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/teams",
      tags,
      security,
      summary: "Disconnect Microsoft 365 organization and remove all agent Teams bots",
      request: { params: OrgParams },
      responses: {
        200: json(z.object({ disconnected: z.boolean(), pendingCleanups: z.number().int() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await disconnectTeams(teamsDeps(deps), c.get("user").id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/teams/bots/{agentId}",
      tags,
      security,
      summary: "Enable an agent as its own Microsoft Teams bot",
      request: { params: AgentParams },
      responses: { 200: json(TeamsBotSchema), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await enableAgentTeamsBot(teamsDeps(deps), c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/teams/bots/{agentId}",
      tags,
      security,
      summary: "Disable and remove an agent's Microsoft Teams bot and catalog app",
      request: { params: AgentParams },
      responses: {
        200: json(z.object({ removed: z.boolean(), pendingCleanup: z.boolean() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await disableAgentTeamsBot(teamsDeps(deps), c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/teams/bots/{agentId}/sync",
      tags,
      security,
      summary: "Sync an agent's Teams bot name and photo with its platform identity",
      request: { params: AgentParams },
      responses: {
        200: json(z.object({ synced: z.boolean(), version: z.string().optional() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      // Verify agent manager permission via status/enable guard before syncing
      await getTeamsStatus(teamsDeps(deps), c.get("user").id, orgId);
      return c.json(await syncAgentTeamsBotProfile(teamsDeps(deps), orgId, agentId, { force: true }), 200);
    },
  );

  return app;
}

/**
 * Public Microsoft Teams endpoints:
 * - `GET /api/teams/connect/:token`: workspace-named preview page data for a Teams admin handoff link
 * - `GET /api/webhooks/teams/oauth/callback`: Microsoft OAuth callback
 * - `POST /api/webhooks/teams/messages/:botId`: Microsoft Bot Framework messaging & Adaptive Card webhook
 */
export function registerTeamsPublicRoutes(api: OpenAPIHono, deps: AppDeps) {
  api.get("/teams/connect/:token", async (c) => {
    const preview = await inspectTeamsConnectLink(teamsDeps(deps), c.req.param("token"));
    return c.json(preview, 200);
  });

  api.get("/webhooks/teams/oauth/callback", async (c) => {
    const tDeps = teamsDeps(deps);
    if (!tDeps.config) return c.json({ error: "not found" }, 404);
    const code = c.req.query("code");
    const state = c.req.query("state");
    const error = c.req.query("error");
    const errorDescription = c.req.query("error_description");
    const publicBase = deps.config.PUBLIC_URL.replace(/\/+$/, "");

    try {
      const { orgId } = await completeTeamsOAuthCallback(tDeps, {
        code,
        state,
        error,
        errorDescription,
      });
      return c.redirect(`${publicBase}/org/${encodeURIComponent(orgId)}/settings/connectors?teams=connected`, 302);
    } catch {
      return c.redirect(`${publicBase}/?teams=failed`, 302);
    }
  });

  api.post("/webhooks/teams/messages/:botId", async (c) => {
    const tDeps = teamsDeps(deps);
    if (!tDeps.config) return c.json({ error: "not found" }, 404);
    const raw = await readWebhookText(c.req.raw, TEAMS_WEBHOOK_MAX);
    if (raw === null) return c.json({ error: "too large" }, 413);
    let activity: BotFrameworkActivity;
    try {
      activity = JSON.parse(raw) as BotFrameworkActivity;
    } catch {
      return c.json({ error: "invalid body" }, 400);
    }
    const result = await handleTeamsWebhookActivity(
      tDeps,
      c.req.param("botId"),
      c.req.header("authorization"),
      activity,
    );
    return c.json(result.body, result.status as 200 | 400 | 401 | 403 | 404);
  });
}
