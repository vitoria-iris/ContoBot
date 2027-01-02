import { and, eq, isNull, schema } from "@contobot/db";
import { requireAgentManager } from "../agents";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { sealSecret } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { requireActiveMembership } from "../organizations";
import {
  botSecretAad,
  botView,
  canManageTeams,
  getValidOrgGraphToken,
  provisionerOf,
  requireTeamsConfig,
} from "./connection";
import { buildTeamsAppPackageZip, bumpManifestVersion } from "./manifest";
import type { TeamsBotRow, TeamsBotView, TeamsConnectionRow, TeamsDeps } from "./types";

const { agents, teamsBots, teamsConnections } = schema;

function azureBotNameFor(orgId: string, agentId: string): string {
  const cleanOrg = orgId
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 12)
    .toLowerCase();
  const cleanAgent = agentId
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 12)
    .toLowerCase();
  return `cb-${cleanOrg}-${cleanAgent}`;
}

async function resolveAgentPhoto(deps: TeamsDeps, orgId: string, photoPath: string | null): Promise<Uint8Array | null> {
  if (!photoPath || !deps.loadAgentPhoto) return null;
  try {
    return await deps.loadAgentPhoto(orgId, photoPath);
  } catch {
    return null;
  }
}

/**
 * Tears down remote Microsoft resources in reverse provisioning order (Teams catalog app -> Azure Bot -> Entra app).
 * Returns any errors encountered so callers know whether cleanup completed with zero leftovers.
 */
export async function cleanupRemoteBotResources(
  deps: TeamsDeps,
  orgAccessToken: string | null,
  resources: {
    teamsCatalogAppId?: string | null;
    azureBotName?: string | null;
    entraObjectId?: string | null;
  },
): Promise<string[]> {
  const provisioner = provisionerOf(deps);
  const errors: string[] = [];

  if (resources.teamsCatalogAppId && orgAccessToken) {
    try {
      await provisioner.deleteTeamsApp({ orgAccessToken, catalogAppId: resources.teamsCatalogAppId });
    } catch (err) {
      errors.push(`catalog: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (resources.azureBotName) {
    try {
      await provisioner.deleteAzureBot({ botName: resources.azureBotName });
    } catch (err) {
      errors.push(`azure_bot: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (resources.entraObjectId && orgAccessToken) {
    try {
      await provisioner.deleteEntraBotApp({ orgAccessToken, objectId: resources.entraObjectId });
    } catch (err) {
      errors.push(`entra_app: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return errors;
}

/**
 * Enables an agent as its own Microsoft Teams bot:
 * 1. Creates Entra ID app + service principal + client secret (sealed with envelope encryption)
 * 2. Provisions Azure Bot Service resource (when ARM is configured)
 * 3. Builds Teams App Manifest ZIP with the agent's name + photo and publishes to the org's Teams App Catalog
 * 4. Waits for catalog propagation before marking the bot active
 *
 * Atomic rollback: if ANY step fails, every created remote resource is immediately cleaned up in reverse order
 * so a failure midway leaves zero leftovers.
 */
export async function enableAgentTeamsBot(
  deps: TeamsDeps,
  userId: string,
  orgId: string,
  agentId: string,
): Promise<TeamsBotView> {
  const config = requireTeamsConfig(deps);
  await requireAgentManager(deps.db, userId, orgId, agentId);

  const [conn] = await deps.db
    .select()
    .from(teamsConnections)
    .where(and(eq(teamsConnections.orgId, orgId), eq(teamsConnections.status, "connected")))
    .limit(1);
  if (!conn) {
    throw new ValidationError("Connect Microsoft 365 before enabling a Teams bot", "teams.not_connected");
  }

  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)))
    .limit(1);
  if (!agent) throw new NotFoundError("Agent not found");

  const [existing] = await deps.db
    .select()
    .from(teamsBots)
    .where(and(eq(teamsBots.orgId, orgId), eq(teamsBots.agentId, agentId)))
    .limit(1);
  if (existing) {
    if (existing.status === "removing") {
      throw new ConflictError("This agent's Teams bot is currently being removed", "teams.bot_removing");
    }
    if (existing.status === "active" || existing.status === "provisioning") {
      throw new ConflictError("This agent already has an active Teams bot", "teams.bot_active");
    }
    await deps.db.delete(teamsBots).where(eq(teamsBots.id, existing.id));
  }

  const now = deps.now?.() ?? new Date();
  const externalId = Bun.randomUUIDv7();
  const [row] = await deps.db
    .insert(teamsBots)
    .values({
      orgId,
      connectionId: conn.id,
      agentId,
      status: "provisioning",
      teamsExternalId: externalId,
      manifestVersion: "1.0.0",
      createdByUserId: userId,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("Failed to create Teams bot record");

  const provisioner = provisionerOf(deps);
  let orgAccessToken: string | null = null;
  let entraObjectId: string | null = null;
  let azureBotName: string | null = null;
  let teamsCatalogAppId: string | null = null;

  try {
    const tokenResult = await getValidOrgGraphToken(deps, conn);
    orgAccessToken = tokenResult.accessToken;
    const photoBytes = await resolveAgentPhoto(deps, orgId, agent.photo ?? null);

    // Step 1: Entra ID application + service principal + client secret
    const entra = await provisioner.createEntraBotApp({
      orgAccessToken,
      displayName: agent.name,
      photoBytes,
    });
    entraObjectId = entra.objectId;

    const sealedSecret = await sealSecret(deps.keyWrapper, entra.secret, botSecretAad(orgId, row.id));
    await deps.db
      .update(teamsBots)
      .set({
        entraAppId: entra.appId,
        entraObjectId: entra.objectId,
        entraSecretKeyId: entra.secretKeyId,
        secretCiphertext: sealedSecret.ciphertext,
        wrappedDataKey: sealedSecret.wrappedDataKey,
        kekId: sealedSecret.kekId,
        secretExpiresAt: entra.secretExpiresAt,
        updatedAt: deps.now?.() ?? new Date(),
      })
      .where(eq(teamsBots.id, row.id));

    // Step 2: Azure Bot Service registration (when ARM is configured; no-op in Entra-only self-hosted mode)
    const candidateAzureBot =
      config.azureSubscriptionId && config.azureResourceGroup ? azureBotNameFor(orgId, agentId) : null;
    if (candidateAzureBot) {
      // Kept before the call: a request that times out may have made it, and deleting one that isn't there is fine.
      azureBotName = candidateAzureBot;
      await deps.db
        .update(teamsBots)
        .set({ azureBotName, updatedAt: deps.now?.() ?? new Date() })
        .where(eq(teamsBots.id, row.id));
      await provisioner.provisionAzureBot({
        botName: candidateAzureBot,
        displayName: agent.name,
        appId: entra.appId,
        tenantId: conn.tenantId,
        endpointUrl: `${config.botEndpointBase}/${row.id}`,
      });
    }

    // Step 3: Build manifest ZIP with agent name + photo and publish to org Teams App Catalog
    const packageZip = buildTeamsAppPackageZip({
      externalId,
      botAppId: entra.appId,
      agentName: agent.name,
      agentRole: agent.role,
      accentColor: agent.appearance?.color ?? null,
      version: "1.0.0",
      publicUrl: config.publicUrl,
      photoPngBytes: photoBytes,
    });
    const published = await provisioner.publishTeamsApp({ orgAccessToken, packageZip });
    teamsCatalogAppId = published.catalogAppId;
    await deps.db
      .update(teamsBots)
      .set({ teamsCatalogAppId, updatedAt: deps.now?.() ?? new Date() })
      .where(eq(teamsBots.id, row.id));

    // Step 4: Wait for Teams App Catalog propagation before activating
    await provisioner.waitForTeamsAppPropagation({
      orgAccessToken,
      catalogAppId: teamsCatalogAppId,
      externalId,
    });

    const activatedAt = deps.now?.() ?? new Date();
    const [active] = await deps.db
      .update(teamsBots)
      .set({
        status: "active",
        syncedName: agent.name,
        syncedPhoto: agent.photo ?? null,
        lastError: null,
        updatedAt: activatedAt,
      })
      .where(eq(teamsBots.id, row.id))
      .returning();

    await recordAudit(deps.db, {
      orgId,
      ...actingFor(userId),
      action: "teams.bot_enabled",
      target: { type: "agent", id: agentId },
      details: { botId: row.id, entraAppId: entra.appId, teamsCatalogAppId },
    });

    if (!active) throw new Error("Failed to activate Teams bot");
    return botView(active);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const cleanupErrors = await cleanupRemoteBotResources(deps, orgAccessToken, {
      teamsCatalogAppId,
      azureBotName,
      entraObjectId,
    });
    if (cleanupErrors.length === 0) {
      // Clean rollback: zero remote resources and zero DB rows left behind.
      await deps.db.delete(teamsBots).where(eq(teamsBots.id, row.id));
    } else {
      // Remote cleanup hit a transient error: keep row in `removing` so daily maintenance finishes tearing it down.
      await deps.db
        .update(teamsBots)
        .set({
          status: "removing",
          lastError: `rollback pending: ${cleanupErrors.join("; ")}`,
          updatedAt: deps.now?.() ?? new Date(),
        })
        .where(eq(teamsBots.id, row.id));
    }
    throw new ValidationError(`Could not enable Teams bot: ${reason}`, "teams.provision_failed");
  }
}

/**
 * Finishes removing a Teams bot row (used by both user-initiated disable and daily interrupted-removal cleanup).
 * Returns `true` if every remote resource and the DB row were removed cleanly, or `false` if deferred for retry.
 */
export async function tearDownTeamsBotRow(
  deps: TeamsDeps,
  bot: TeamsBotRow,
  conn: TeamsConnectionRow | null,
): Promise<boolean> {
  let orgAccessToken: string | null = null;
  // Whatever the connection's status: a disconnected one keeps its sealed tokens until its last bot is down.
  if (conn) {
    try {
      orgAccessToken = (await getValidOrgGraphToken(deps, conn)).accessToken;
    } catch {
      orgAccessToken = null;
    }
  }

  // If remote Graph resources exist and we could not get an org token, keep row in `removing` for retry.
  if ((bot.teamsCatalogAppId || bot.entraObjectId) && !orgAccessToken) {
    await deps.db
      .update(teamsBots)
      .set({
        status: "removing",
        lastError: "Waiting for Microsoft 365 credentials to complete cleanup",
        updatedAt: deps.now?.() ?? new Date(),
      })
      .where(eq(teamsBots.id, bot.id));
    return false;
  }

  const errors = await cleanupRemoteBotResources(deps, orgAccessToken, {
    teamsCatalogAppId: bot.teamsCatalogAppId,
    azureBotName: bot.azureBotName,
    entraObjectId: bot.entraObjectId,
  });

  if (errors.length === 0) {
    await deps.db.delete(teamsBots).where(eq(teamsBots.id, bot.id));
    return true;
  }

  await deps.db
    .update(teamsBots)
    .set({
      status: "removing",
      lastError: errors.join("; ").slice(0, 500),
      updatedAt: deps.now?.() ?? new Date(),
    })
    .where(eq(teamsBots.id, bot.id));
  return false;
}

/** Disables an agent's Teams bot and removes both the bot registration and the org Teams catalog app. */
export async function disableAgentTeamsBot(
  deps: TeamsDeps,
  userId: string,
  orgId: string,
  agentId: string,
): Promise<{ removed: boolean; pendingCleanup: boolean }> {
  requireTeamsConfig(deps);
  await requireAgentManager(deps.db, userId, orgId, agentId);

  const [bot] = await deps.db
    .select()
    .from(teamsBots)
    .where(and(eq(teamsBots.orgId, orgId), eq(teamsBots.agentId, agentId)))
    .limit(1);
  if (!bot) return { removed: true, pendingCleanup: false };

  // Mark `removing` first so inbound webhooks immediately stop accepting activities for this bot.
  const [marked] = await deps.db
    .update(teamsBots)
    .set({ status: "removing", updatedAt: deps.now?.() ?? new Date() })
    .where(eq(teamsBots.id, bot.id))
    .returning();

  const [conn] = await deps.db
    .select()
    .from(teamsConnections)
    .where(eq(teamsConnections.id, bot.connectionId))
    .limit(1);
  const done = await tearDownTeamsBotRow(deps, marked ?? bot, conn ?? null);

  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "teams.bot_disabled",
    target: { type: "agent", id: agentId },
    details: { botId: bot.id, pendingCleanup: !done },
  });

  return { removed: done, pendingCleanup: !done };
}

/** Disconnects the workspace's Microsoft 365 organization and tears down all its Teams bots cleanly. */
export async function disconnectTeams(
  deps: TeamsDeps,
  userId: string,
  orgId: string,
): Promise<{ disconnected: boolean; pendingCleanups: number }> {
  requireTeamsConfig(deps);
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  if (!canManageTeams(membership)) {
    throw new ForbiddenError("Only workspace admins can disconnect Microsoft Teams");
  }

  const [conn] = await deps.db.select().from(teamsConnections).where(eq(teamsConnections.orgId, orgId)).limit(1);
  if (!conn) return { disconnected: true, pendingCleanups: 0 };

  const bots = await deps.db.select().from(teamsBots).where(eq(teamsBots.orgId, orgId));
  let pendingCleanups = 0;
  for (const bot of bots) {
    const [marked] = await deps.db
      .update(teamsBots)
      .set({ status: "removing", updatedAt: deps.now?.() ?? new Date() })
      .where(eq(teamsBots.id, bot.id))
      .returning();
    const cleaned = await tearDownTeamsBotRow(deps, marked ?? bot, conn);
    if (!cleaned) pendingCleanups++;
  }

  if (pendingCleanups === 0) {
    await deps.db.delete(teamsConnections).where(eq(teamsConnections.id, conn.id));
  } else {
    // Keep connection row in `disconnected` state only until interrupted bot cleanups finish.
    await deps.db
      .update(teamsConnections)
      .set({ status: "disconnected", updatedAt: deps.now?.() ?? new Date() })
      .where(eq(teamsConnections.id, conn.id));
  }

  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "teams.disconnected",
    target: { type: "organization", id: orgId },
    details: { tenantId: conn.tenantId, pendingCleanups },
  });

  return { disconnected: true, pendingCleanups };
}

/** The sync a person asks for: only who manages the agent. */
export async function requestTeamsBotSync(deps: TeamsDeps, userId: string, orgId: string, agentId: string) {
  requireTeamsConfig(deps);
  await requireAgentManager(deps.db, userId, orgId, agentId);
  return syncAgentTeamsBotProfile(deps, orgId, agentId, { force: true });
}

/** Syncs an active Teams bot's name and photo with the agent's current platform identity. */
export async function syncAgentTeamsBotProfile(
  deps: TeamsDeps,
  orgId: string,
  agentId: string,
  options: { force?: boolean } = {},
): Promise<{ synced: boolean; version?: string }> {
  if (!deps.config?.appId || !deps.config?.appSecret) return { synced: false };

  const [bot] = await deps.db
    .select()
    .from(teamsBots)
    .where(and(eq(teamsBots.orgId, orgId), eq(teamsBots.agentId, agentId), eq(teamsBots.status, "active")))
    .limit(1);
  if (!bot?.entraObjectId || !bot.entraAppId || !bot.teamsCatalogAppId || !bot.teamsExternalId) {
    return { synced: false };
  }

  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt)))
    .limit(1);
  if (!agent) return { synced: false };

  if (!options.force && bot.syncedName === agent.name && (bot.syncedPhoto ?? null) === (agent.photo ?? null)) {
    return { synced: false };
  }

  const [conn] = await deps.db
    .select()
    .from(teamsConnections)
    .where(and(eq(teamsConnections.id, bot.connectionId), eq(teamsConnections.status, "connected")))
    .limit(1);
  if (!conn) return { synced: false };

  const { accessToken } = await getValidOrgGraphToken(deps, conn);
  const provisioner = provisionerOf(deps);
  const photoBytes = await resolveAgentPhoto(deps, orgId, agent.photo ?? null);

  await provisioner.updateEntraBotProfile({
    orgAccessToken: accessToken,
    objectId: bot.entraObjectId,
    displayName: agent.name,
    photoBytes,
  });

  const nextVersion = bumpManifestVersion(bot.manifestVersion);
  const packageZip = buildTeamsAppPackageZip({
    externalId: bot.teamsExternalId,
    botAppId: bot.entraAppId,
    agentName: agent.name,
    agentRole: agent.role,
    accentColor: agent.appearance?.color ?? null,
    version: nextVersion,
    publicUrl: deps.config.publicUrl,
    photoPngBytes: photoBytes,
  });
  await provisioner.updateTeamsApp({
    orgAccessToken: accessToken,
    catalogAppId: bot.teamsCatalogAppId,
    packageZip,
  });

  await deps.db
    .update(teamsBots)
    .set({
      manifestVersion: nextVersion,
      syncedName: agent.name,
      syncedPhoto: agent.photo ?? null,
      updatedAt: deps.now?.() ?? new Date(),
    })
    .where(eq(teamsBots.id, bot.id));

  return { synced: true, version: nextVersion };
}

/**
 * Takes down every bot of a workspace about to be deleted, while the sealed tokens that can do it still exist. Returns
 * the ids of the bots Microsoft still has.
 */
export async function removeOrgTeamsBots(deps: TeamsDeps, orgId: string): Promise<string[]> {
  if (!deps.config) return [];
  const bots = await deps.db.select().from(teamsBots).where(eq(teamsBots.orgId, orgId));
  const left: string[] = [];
  for (const bot of bots) {
    const [conn] = await deps.db.select().from(teamsConnections).where(eq(teamsConnections.id, bot.connectionId));
    if (!(await tearDownTeamsBotRow(deps, bot, conn ?? null))) left.push(bot.id);
  }
  return left;
}
