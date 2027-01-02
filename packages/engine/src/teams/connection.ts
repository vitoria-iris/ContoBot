import { createHmac } from "node:crypto";
import { and, desc, eq, isNull, schema, sql } from "@contobot/db";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { deriveSecret, openSecret, randomToken, safeEqual, sealSecret, sha256 } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { can, requireActiveMembership } from "../organizations";
import { createMicrosoftTeamsProvisioner, TEAMS_OAUTH_SCOPES } from "./provisioner";
import type {
  TeamsBotView,
  TeamsConnectionRow,
  TeamsConnectionView,
  TeamsConnectLinkPreview,
  TeamsDeps,
  TeamsOrgTokens,
  TeamsProvisioner,
  TeamsRuntimeConfig,
  TeamsStatusView,
} from "./types";

const { organizations, teamsBots, teamsConnectLinks, teamsConnections } = schema;

const CONNECT_LINK_TTL_MS = 72 * 3600_000;
const OAUTH_STATE_TTL_MS = 30 * 60_000;
const TOKEN_REFRESH_LEAD_MS = 10 * 60_000;

export function requireTeamsConfig(deps: Pick<TeamsDeps, "config">): TeamsRuntimeConfig {
  if (!deps.config?.appId || !deps.config.appSecret) {
    throw new NotFoundError("Microsoft Teams integration is not configured on this server", "teams.off");
  }
  return deps.config;
}

export function provisionerOf(deps: TeamsDeps): TeamsProvisioner {
  if (deps.provisioner) return deps.provisioner;
  return createMicrosoftTeamsProvisioner(requireTeamsConfig(deps), deps.http ?? fetch);
}

export function teamsOAuthRedirectUri(config: Pick<TeamsRuntimeConfig, "publicUrl">): string {
  return `${config.publicUrl.replace(/\/+$/, "")}/api/webhooks/teams/oauth/callback`;
}

export function connectionAad(orgId: string): string {
  return `teams-connection|${orgId}`;
}

export function botSecretAad(orgId: string, botId: string): string {
  return `teams-bot-secret|${orgId}|${botId}`;
}

export function teamsConnectionView(row: TeamsConnectionRow): TeamsConnectionView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    tenantName: row.tenantName,
    tenantDomain: row.tenantDomain,
    status: row.status,
    connectedAt: row.connectedAt.toISOString(),
    lastRefreshedAt: row.lastRefreshedAt?.toISOString() ?? null,
    lastError: row.lastError,
  };
}

export function botView(row: typeof teamsBots.$inferSelect): TeamsBotView {
  return {
    id: row.id,
    agentId: row.agentId,
    status: row.status,
    entraAppId: row.entraAppId,
    teamsCatalogAppId: row.teamsCatalogAppId,
    manifestVersion: row.manifestVersion,
    syncedName: row.syncedName,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

interface OAuthStatePayload {
  orgId: string;
  actorId: string | null;
  linkId?: string;
  exp: number;
}

function signOAuthState(masterSecret: string, payload: OAuthStatePayload): string {
  const key = deriveSecret(masterSecret, "teams-oauth");
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", key).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyOAuthState(masterSecret: string, state: string, now = Date.now()): OAuthStatePayload | null {
  const parts = state.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts as [string, string];
  const key = deriveSecret(masterSecret, "teams-oauth");
  const expected = createHmac("sha256", key).update(encoded).digest("base64url");
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as OAuthStatePayload;
    if (!parsed.orgId || typeof parsed.exp !== "number" || parsed.exp < now) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function buildMicrosoftAuthorizeUrl(config: TeamsRuntimeConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.appId,
    response_type: "code",
    redirect_uri: teamsOAuthRedirectUri(config),
    response_mode: "query",
    scope: TEAMS_OAUTH_SCOPES,
    state,
    prompt: "consent",
  });
  return `https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?${params.toString()}`;
}

export function canManageTeams(membership: Parameters<typeof can>[0]): boolean {
  return can(membership, "manage_connectors") || can(membership, "configure");
}

/** Returns the workspace's Teams connection status and every agent bot. */
export async function getTeamsStatus(deps: TeamsDeps, userId: string, orgId: string): Promise<TeamsStatusView> {
  requireTeamsConfig(deps);
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  const [conn] = await deps.db.select().from(teamsConnections).where(eq(teamsConnections.orgId, orgId)).limit(1);
  const bots = await deps.db
    .select()
    .from(teamsBots)
    .where(eq(teamsBots.orgId, orgId))
    .orderBy(desc(teamsBots.createdAt));

  return {
    available: true,
    connected: Boolean(conn && conn.status === "connected"),
    canManage: canManageTeams(membership),
    connection: conn ? teamsConnectionView(conn) : null,
    bots: bots.map(botView),
  };
}

/** Creates a direct Microsoft OAuth authorize URL for a workspace admin. */
export async function startTeamsConnect(deps: TeamsDeps, userId: string, orgId: string): Promise<{ url: string }> {
  const config = requireTeamsConfig(deps);
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  if (!canManageTeams(membership)) {
    throw new ForbiddenError("Only workspace admins can connect Microsoft Teams");
  }
  const now = (deps.now?.() ?? new Date()).getTime();
  const state = signOAuthState(deps.masterSecret, {
    orgId,
    actorId: userId,
    exp: now + OAUTH_STATE_TTL_MS,
  });
  return { url: buildMicrosoftAuthorizeUrl(config, state) };
}

/**
 * Generates a shareable admin handoff link (`/connect/teams/<token>`).
 * Opening that link displays the workspace's name BEFORE sending the Microsoft 365 admin to Microsoft's login page.
 */
export async function createTeamsConnectLink(
  deps: TeamsDeps,
  userId: string,
  orgId: string,
): Promise<{ id: string; url: string; expiresAt: string; workspaceName: string }> {
  const config = requireTeamsConfig(deps);
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  if (!canManageTeams(membership)) {
    throw new ForbiddenError("Only workspace admins can create a Microsoft Teams connect link");
  }
  const [org] = await deps.db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (!org) throw new NotFoundError("Organization not found");

  const rawToken = randomToken(24);
  const now = deps.now?.() ?? new Date();
  const expiresAt = new Date(now.getTime() + CONNECT_LINK_TTL_MS);

  const [created] = await deps.db
    .insert(teamsConnectLinks)
    .values({
      orgId,
      tokenHash: sha256(rawToken),
      createdByUserId: userId,
      expiresAt,
    })
    .returning();

  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "teams.connect_link_created",
    target: { type: "organization", id: orgId },
    details: { linkId: created?.id ?? null },
  });

  return {
    id: created?.id ?? "",
    url: `${config.publicUrl.replace(/\/+$/, "")}/connect/teams/${rawToken}`,
    expiresAt: expiresAt.toISOString(),
    workspaceName: org.name,
  };
}

/**
 * Public preview for a shareable admin connect link: reveals the workspace name and a fresh signed Microsoft
 * authorize URL without requiring the Teams admin to sign in to ContoBot first.
 */
export async function inspectTeamsConnectLink(deps: TeamsDeps, rawToken: string): Promise<TeamsConnectLinkPreview> {
  const config = requireTeamsConfig(deps);
  const trimmed = rawToken.trim();
  if (!trimmed) throw new NotFoundError("Invalid or expired Teams connect link", "teams.invalid_link");

  const [row] = await deps.db
    .select({
      id: teamsConnectLinks.id,
      orgId: teamsConnectLinks.orgId,
      createdByUserId: teamsConnectLinks.createdByUserId,
      expiresAt: teamsConnectLinks.expiresAt,
      usedAt: teamsConnectLinks.usedAt,
      workspaceName: organizations.name,
    })
    .from(teamsConnectLinks)
    .innerJoin(organizations, eq(organizations.id, teamsConnectLinks.orgId))
    .where(eq(teamsConnectLinks.tokenHash, sha256(trimmed)))
    .limit(1);

  if (!row) throw new NotFoundError("Invalid or expired Teams connect link", "teams.invalid_link");

  const now = deps.now?.() ?? new Date();
  const valid = row.usedAt === null && row.expiresAt.getTime() > now.getTime();
  if (!valid) {
    return {
      valid: false,
      workspaceName: row.workspaceName,
      expiresAt: row.expiresAt.toISOString(),
      authorizeUrl: null,
    };
  }

  const state = signOAuthState(deps.masterSecret, {
    orgId: row.orgId,
    actorId: row.createdByUserId,
    linkId: row.id,
    exp: now.getTime() + OAUTH_STATE_TTL_MS,
  });

  return {
    valid: true,
    workspaceName: row.workspaceName,
    expiresAt: row.expiresAt.toISOString(),
    authorizeUrl: buildMicrosoftAuthorizeUrl(config, state),
  };
}

/** Completes Microsoft 365 OAuth callback, verifies state, seals tokens, and saves the org connection. */
export async function completeTeamsOAuthCallback(
  deps: TeamsDeps,
  input: { code?: string; state?: string; error?: string; errorDescription?: string },
): Promise<{ orgId: string; connection: TeamsConnectionView }> {
  const config = requireTeamsConfig(deps);
  if (input.error) {
    throw new ValidationError(input.errorDescription || `Microsoft OAuth failed: ${input.error}`, "teams.oauth_failed");
  }
  if (!input.code || !input.state) {
    throw new ValidationError("Missing OAuth code or state", "teams.oauth_failed");
  }

  const now = deps.now?.() ?? new Date();
  const verified = verifyOAuthState(deps.masterSecret, input.state, now.getTime());
  if (!verified) {
    throw new ValidationError("Expired or invalid OAuth state", "teams.oauth_failed");
  }

  if (verified.linkId) {
    const [link] = await deps.db
      .select({ id: teamsConnectLinks.id, usedAt: teamsConnectLinks.usedAt, expiresAt: teamsConnectLinks.expiresAt })
      .from(teamsConnectLinks)
      .where(and(eq(teamsConnectLinks.id, verified.linkId), eq(teamsConnectLinks.orgId, verified.orgId)))
      .limit(1);
    if (!link || link.usedAt !== null || link.expiresAt.getTime() <= now.getTime()) {
      throw new ValidationError("Teams connect link has expired or was already used", "teams.invalid_link");
    }
  }

  const provisioner = provisionerOf(deps);
  const exchanged = await provisioner.exchangeAuthCode({
    code: input.code,
    redirectUri: teamsOAuthRedirectUri(config),
  });
  const tenant = await provisioner.fetchTenantInfo({
    accessToken: exchanged.tokens.accessToken,
    tenantId: exchanged.tenantId,
  });

  // Another Microsoft 365 would strand the bots already published in this one: nobody could remove them any more.
  const [current] = await deps.db
    .select({ tenantId: teamsConnections.tenantId })
    .from(teamsConnections)
    .where(eq(teamsConnections.orgId, verified.orgId))
    .limit(1);
  if (current && current.tenantId !== tenant.tenantId) {
    const [bot] = await deps.db
      .select({ id: teamsBots.id })
      .from(teamsBots)
      .where(eq(teamsBots.orgId, verified.orgId))
      .limit(1);
    if (bot) {
      throw new ConflictError("Disconnect the current Microsoft 365 before connecting another", "teams.other_tenant");
    }
  }

  const sealed = await sealSecret(deps.keyWrapper, JSON.stringify(exchanged.tokens), connectionAad(verified.orgId));
  const tokenExpiresAt = new Date(exchanged.tokens.expiresAt);

  const [saved] = await deps.db
    .insert(teamsConnections)
    .values({
      orgId: verified.orgId,
      tenantId: tenant.tenantId,
      tenantName: tenant.tenantName,
      tenantDomain: tenant.tenantDomain,
      status: "connected",
      tokensCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
      tokenExpiresAt,
      connectedByUserId: verified.actorId,
      connectedAt: now,
      lastRefreshedAt: now,
      lastError: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: teamsConnections.orgId,
      set: {
        tenantId: tenant.tenantId,
        tenantName: tenant.tenantName,
        tenantDomain: tenant.tenantDomain,
        status: "connected",
        tokensCiphertext: sealed.ciphertext,
        wrappedDataKey: sealed.wrappedDataKey,
        kekId: sealed.kekId,
        tokenExpiresAt,
        connectedByUserId: verified.actorId,
        lastRefreshedAt: now,
        lastError: null,
        updatedAt: now,
      },
    })
    .returning();

  if (verified.linkId) {
    await deps.db
      .update(teamsConnectLinks)
      .set({ usedAt: now })
      .where(and(eq(teamsConnectLinks.id, verified.linkId), isNull(teamsConnectLinks.usedAt)));
  }

  await recordAudit(deps.db, {
    orgId: verified.orgId,
    ...(verified.actorId ? actingFor(verified.actorId) : { actor: { type: "system" as const, id: null } }),
    action: "teams.connected",
    target: { type: "organization", id: verified.orgId },
    details: { tenantId: tenant.tenantId, tenantName: tenant.tenantName },
  });

  if (!saved) throw new Error("Failed to store Teams connection");
  return { orgId: verified.orgId, connection: teamsConnectionView(saved) };
}

/** Reads and unseals the org's Graph tokens, automatically refreshing if expired or within 10 minutes of expiry. */
export async function getValidOrgGraphToken(
  deps: TeamsDeps,
  conn: TeamsConnectionRow,
  options: { forceRefresh?: boolean } = {},
): Promise<{ accessToken: string; tokens: TeamsOrgTokens }> {
  const wrappers = [deps.keyWrapper, ...(deps.legacyKeyWrappers ?? [])];
  const raw = await openSecret(
    wrappers,
    { ciphertext: conn.tokensCiphertext, wrappedDataKey: conn.wrappedDataKey, kekId: conn.kekId },
    connectionAad(conn.orgId),
  );
  const tokens = JSON.parse(raw) as TeamsOrgTokens;
  const now = deps.now?.() ?? new Date();
  const expiresAtMs = Date.parse(tokens.expiresAt);
  const needsRefresh =
    options.forceRefresh === true ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs - now.getTime() < TOKEN_REFRESH_LEAD_MS;

  if (!needsRefresh) {
    return { accessToken: tokens.accessToken, tokens };
  }

  const provisioner = provisionerOf(deps);
  const refreshed = await provisioner.refreshOrgTokens({
    tenantId: conn.tenantId,
    refreshToken: tokens.refreshToken,
  });
  const sealed = await sealSecret(deps.keyWrapper, JSON.stringify(refreshed), connectionAad(conn.orgId));
  await deps.db
    .update(teamsConnections)
    .set({
      tokensCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
      tokenExpiresAt: new Date(refreshed.expiresAt),
      // A disconnected one stays so: its token is renewed only to finish taking its bots down.
      status: sql`case when ${teamsConnections.status} = 'needs_reconnect' then 'connected' else ${teamsConnections.status} end`,
      lastRefreshedAt: now,
      lastError: null,
      updatedAt: now,
    })
    .where(eq(teamsConnections.id, conn.id));

  return { accessToken: refreshed.accessToken, tokens: refreshed };
}

/** Unseals a bot's Entra client secret. */
export async function openBotClientSecret(deps: TeamsDeps, bot: typeof teamsBots.$inferSelect): Promise<string> {
  if (!bot.secretCiphertext || !bot.wrappedDataKey || !bot.kekId) {
    throw new Error("Bot client secret is missing");
  }
  const wrappers = [deps.keyWrapper, ...(deps.legacyKeyWrappers ?? [])];
  return openSecret(
    wrappers,
    { ciphertext: bot.secretCiphertext, wrappedDataKey: bot.wrappedDataKey, kekId: bot.kekId },
    botSecretAad(bot.orgId, bot.id),
  );
}
