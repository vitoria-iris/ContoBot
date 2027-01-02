import { and, eq, isNotNull, isNull, lt, or, schema } from "@contobot/db";
import { sealSecret } from "../crypto";
import { tearDownTeamsBotRow } from "./bots";
import { botSecretAad, getValidOrgGraphToken, provisionerOf } from "./connection";
import type { TeamsDeps } from "./types";

const { agents, teamsBots, teamsConnectLinks, teamsConnections } = schema;

/** An access token lives about an hour and is renewed on use; this keeps the refresh token behind it alive. */
const TOKEN_REFRESH_EVERY_MS = 24 * 3600_000;
/** Setting a bot up takes about a minute: one still at it after this was cut short (a restart). */
const PROVISIONING_STUCK_MS = 30 * 60_000;
/** Microsoft's refusals that only signing in again solves; anything else (an outage) is tried again. */
const NEEDS_SIGN_IN = /invalid_grant|interaction_required|AADSTS\d+/i;
/** Rotate bot Entra client secrets expiring within 30 days. */
const SECRET_ROTATE_WINDOW_MS = 30 * 86_400_000;

export interface TeamsMaintenanceReport {
  refreshedConnections: number;
  failedConnections: number;
  rotatedBotSecrets: number;
  failedBotSecrets: number;
  cleanedRemovals: number;
  pendingRemovals: number;
  purgedLinks: number;
}

/**
 * Microsoft Teams maintenance (docs/adr/doug-0258-teams-bot-channel.md), safe to run as often as wanted:
 * 1. Renews each Microsoft 365 connection once a day (marks `needs_reconnect` only when Microsoft refuses the grant).
 * 2. Rotates per-agent Entra ID bot client secrets about to expire; the old one works until its own date.
 * 3. Finishes interrupted setups and removals, and removes the bots of deleted agents.
 * 4. Removes disconnected org rows once all their pending bot cleanups have finished.
 * 5. Purges expired unused admin connect links.
 */
export async function teamsMaintenanceTick(deps: TeamsDeps): Promise<TeamsMaintenanceReport> {
  const report: TeamsMaintenanceReport = {
    refreshedConnections: 0,
    failedConnections: 0,
    rotatedBotSecrets: 0,
    failedBotSecrets: 0,
    cleanedRemovals: 0,
    pendingRemovals: 0,
    purgedLinks: 0,
  };
  if (!deps.config?.appId || !deps.config?.appSecret) return report;

  const now = deps.now?.() ?? new Date();
  const refreshedBefore = new Date(now.getTime() - TOKEN_REFRESH_EVERY_MS);
  const secretCutoff = new Date(now.getTime() + SECRET_ROTATE_WINDOW_MS);

  // 1. Refresh expiring org OAuth tokens
  const expiringConns = await deps.db
    .select()
    .from(teamsConnections)
    .where(
      and(
        eq(teamsConnections.status, "connected"),
        or(isNull(teamsConnections.lastRefreshedAt), lt(teamsConnections.lastRefreshedAt, refreshedBefore)),
      ),
    );

  for (const conn of expiringConns) {
    try {
      await getValidOrgGraphToken(deps, conn, { forceRefresh: true });
      report.refreshedConnections++;
    } catch (err) {
      report.failedConnections++;
      const reason = err instanceof Error ? err.message : String(err);
      if (!NEEDS_SIGN_IN.test(reason)) {
        deps.log?.warn("Teams connection not renewed yet", { connectionId: conn.id, error: reason });
        continue;
      }
      await deps.db
        .update(teamsConnections)
        .set({
          status: "needs_reconnect",
          lastError: reason.slice(0, 400),
          updatedAt: now,
        })
        .where(eq(teamsConnections.id, conn.id));
    }
  }

  // 2. Rotate expiring bot client secrets
  const expiringBots = await deps.db
    .select()
    .from(teamsBots)
    .where(
      and(
        eq(teamsBots.status, "active"),
        or(isNull(teamsBots.secretExpiresAt), lt(teamsBots.secretExpiresAt, secretCutoff)),
      ),
    );

  const provisioner = provisionerOf(deps);
  for (const bot of expiringBots) {
    if (!bot.entraObjectId) continue;
    const [conn] = await deps.db
      .select()
      .from(teamsConnections)
      .where(and(eq(teamsConnections.id, bot.connectionId), eq(teamsConnections.status, "connected")))
      .limit(1);
    if (!conn) continue;

    try {
      const { accessToken } = await getValidOrgGraphToken(deps, conn);
      const rotated = await provisioner.rotateEntraBotSecret({
        orgAccessToken: accessToken,
        objectId: bot.entraObjectId,
      });
      const sealed = await sealSecret(deps.keyWrapper, rotated.secret, botSecretAad(bot.orgId, bot.id));
      await deps.db
        .update(teamsBots)
        .set({
          entraSecretKeyId: rotated.secretKeyId,
          secretCiphertext: sealed.ciphertext,
          wrappedDataKey: sealed.wrappedDataKey,
          kekId: sealed.kekId,
          secretExpiresAt: rotated.secretExpiresAt,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(teamsBots.id, bot.id));
      report.rotatedBotSecrets++;
    } catch (err) {
      report.failedBotSecrets++;
      deps.log?.warn("Teams bot secret rotation failed", { botId: bot.id, error: String(err) });
    }
  }

  // 3. Interrupted setups and removals, and the bots of agents that no longer exist
  const leftovers = await deps.db
    .select({ bot: teamsBots })
    .from(teamsBots)
    .innerJoin(agents, eq(agents.id, teamsBots.agentId))
    .where(
      or(
        eq(teamsBots.status, "removing"),
        isNotNull(agents.deletedAt),
        and(
          eq(teamsBots.status, "provisioning"),
          lt(teamsBots.updatedAt, new Date(now.getTime() - PROVISIONING_STUCK_MS)),
        ),
      ),
    );
  for (const { bot } of leftovers) {
    const [conn] = await deps.db
      .select()
      .from(teamsConnections)
      .where(eq(teamsConnections.id, bot.connectionId))
      .limit(1);
    const cleaned = await tearDownTeamsBotRow(deps, bot, conn ?? null);
    if (cleaned) report.cleanedRemovals++;
    else report.pendingRemovals++;
  }

  // 4. Delete disconnected connection rows once no bots remain under them
  const disconnectedConns = await deps.db
    .select({ id: teamsConnections.id })
    .from(teamsConnections)
    .where(eq(teamsConnections.status, "disconnected"));
  for (const conn of disconnectedConns) {
    const [remaining] = await deps.db
      .select({ id: teamsBots.id })
      .from(teamsBots)
      .where(eq(teamsBots.connectionId, conn.id))
      .limit(1);
    if (!remaining) {
      await deps.db.delete(teamsConnections).where(eq(teamsConnections.id, conn.id));
    }
  }

  // 5. Purge expired connect links
  const deletedLinks = await deps.db
    .delete(teamsConnectLinks)
    .where(lt(teamsConnectLinks.expiresAt, now))
    .returning({ id: teamsConnectLinks.id });
  report.purgedLinks = deletedLinks.length;

  return report;
}
