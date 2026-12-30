import { and, eq, isNull, schema } from "@contobot/db";
import {
  type AccessLevel,
  accessTitle,
  connectionReadScopes,
  holdsReadLevel,
  isAccessLevel,
  separatesReading,
} from "../access-requests";
import { browserProfilesFor, grantBrowserProfile } from "../browser/profiles";
import type { ServedAgents } from "../connectors/mcp";
import { onlyServesText } from "../team";
import { REQUEST_PERMISSION_TOOL } from "./permission-name";
import {
  ALL_TOOLS,
  BUILTIN_SCOPES,
  CONNECTOR_ALL,
  grantedScopeKeys,
  grantKey,
  grantScopes,
  impliedByWrite,
  mailConnectionIds,
  NOT_IN_ALL,
} from "./scopes";
import type { ToolContext, ToolDefinition, ToolSource } from "./types";

export { REQUEST_PERMISSION_TOOL };

export interface MissingPermission {
  /** A built-in scope (`browser:use`) or `connector:<connectionId>`. */
  id: string;
  label: string;
  connectionId: string | null;
  scope: string;
  /** A browser profile of the workspace (ADR 0110): granted on its own, never through "all tools". */
  profileId?: string;
  /** A connector the agent already reads ("Ler" on its page): what is missing is writing. */
  reads?: true;
}

/**
 * What the agent could still be given: built-in scopes it doesn't hold (nor
 * through "all tools" or a write scope), and the org's connectors it has no
 * grant on at all, or only reads (`reads`: writing is what it lacks). Mailboxes
 * and databases have their own screens.
 */
export async function missingPermissions(ctx: Pick<ToolContext, "db" | "orgId" | "agentId">) {
  const granted = await grantedScopeKeys(ctx.db, ctx.orgId, ctx.agentId);
  const all = granted.has(grantKey(null, ALL_TOOLS));
  const out: MissingPermission[] = [];
  for (const [scope, info] of Object.entries(BUILTIN_SCOPES)) {
    if (granted.has(grantKey(null, scope))) continue;
    const write = impliedByWrite(scope);
    if (write && granted.has(grantKey(null, write))) continue;
    if (all && !NOT_IN_ALL.has(scope)) continue;
    out.push({ id: scope, label: info.label, connectionId: null, scope });
  }
  const [connections, { others }] = await Promise.all([
    all ? [] : connectionsToGive(ctx, granted),
    browserProfilesFor(ctx.db, ctx.orgId, ctx.agentId),
  ]);
  for (const c of connections) {
    out.push({
      id: `connector:${c.id}`,
      label: c.label,
      connectionId: c.id,
      scope: CONNECTOR_ALL,
      ...(c.reads ? { reads: true } : {}),
    });
  }
  for (const pr of others) {
    out.push({
      id: `browser-profile:${pr.id}`,
      label: `Browser profile "${pr.name}"`,
      connectionId: null,
      scope: "",
      profileId: pr.id,
    });
  }
  return out;
}

/** The team's connectors the agent has no grant on at all, or only reads, mailboxes and databases aside. */
async function connectionsToGive(ctx: Pick<ToolContext, "db" | "orgId">, granted: Set<string>) {
  const held = new Set([...granted].map((k) => k.split("|")[0]));
  const connections = await ctx.db
    .select({
      id: schema.connectorConnections.id,
      label: schema.connectorConnections.label,
      connector: schema.connectorConnections.connector,
      oauthScopes: schema.connectorConnections.oauthScopes,
      toolPrefix: schema.connectorConnections.toolPrefix,
    })
    .from(schema.connectorConnections)
    .where(
      and(
        eq(schema.connectorConnections.orgId, ctx.orgId),
        isNull(schema.connectorConnections.revokedAt),
        // A person's own connection reaches an agent only from that person, never through a card.
        isNull(schema.connectorConnections.ownerUserId),
      ),
    );
  // Any other mix of grants was picked by hand on the agent's page: only an admin changes it there.
  const free = connections.flatMap((c) => {
    if (!held.has(c.id)) return [{ ...c, reads: false }];
    return holdsReadLevel(granted, c) ? [{ ...c, reads: true }] : [];
  });
  const own = await mailConnectionIds(
    ctx.db,
    ctx.orgId,
    free.map((c) => c.id),
  );
  return free.filter((c) => !own.has(c.id));
}

/** The person who approved this call's card, or null when it has none yet (`checkCall` before the card is posted). */
async function approvedCard(c: ToolContext) {
  if (!c.toolUseId) return null;
  const [approval] = await c.db
    .select({ by: schema.approvals.decidedByUserId, status: schema.approvals.status })
    .from(schema.approvals)
    .where(and(eq(schema.approvals.runId, c.runId), eq(schema.approvals.toolUseId, c.toolUseId)));
  return approval?.status === "approved" ? approval : null;
}

const connectionOf = async (c: Pick<ToolContext, "db" | "orgId">, id: string) => {
  const [row] = await c.db
    .select()
    .from(schema.connectorConnections)
    .where(and(eq(schema.connectorConnections.orgId, c.orgId), eq(schema.connectorConnections.id, id)));
  return row;
};

/**
 * `request_permission`: an agent that lacks something a request needs asks
 * for it instead of failing. Always an approval (the existing card, "Esperando
 * você", push); approving turns it on for the agent. A connector is asked for at a level (`access`), and what is given
 * is the level of the card as it was decided (`access-requests.ts`): read, its read scopes, or write, all its tools
 * (sensitive ones still ask every time). A card from before the level existed gives the whole, as it asked. Only those
 * who give it access on the agent's page decide
 * (`decidingKeys` in approvals.ts), and the grant is theirs. Always listed (an
 * approved card still finds it once nothing is missing), with what is. A connection whose key serves other agents
 * (`servedAgents`) is refused before any card: approved, its tools would only fail.
 */
export function createPermissionToolSource(deps: { servedAgents?: ServedAgents } = {}): ToolSource {
  return {
    name: "permissions",
    async tools(ctx) {
      const missing = await missingPermissions(ctx).catch(() => []);
      const labels = new Map(missing.map((m) => [m.id, m.label]));
      const tool: ToolDefinition = {
        name: REQUEST_PERMISSION_TOOL,
        description: `Request missing permissions via an admin approval card (pauses until decided) instead of giving up, working around it or telling the person to do it themselves. ${
          missing.length
            ? `Missing: ${missing.map((m) => `${m.id} (${m.label}${m.reads ? ", which you only read" : ""})`).join("; ")}.`
            : "All available permissions enabled."
        }${labels.has("issues:write") ? " A task goes on our board: ask for issues:write, never make it in another tool the person didn't name." : ""}`,
        scope: "",
        sensitive: true,
        inputSchema: {
          type: "object",
          properties: {
            permission: missing.length
              ? { type: "string", enum: missing.map((m) => m.id) }
              : { type: "string", maxLength: 200 },
            access: {
              type: "string",
              enum: ["read", "write"],
              description: "Required for a connector: the least the request needs. write also reads.",
            },
          },
          required: ["permission"],
          additionalProperties: false,
        },
        describe(input) {
          const id = String(input.permission ?? "");
          const level = id.startsWith("connector:") && isAccessLevel(input.access) ? input.access : null;
          return { title: accessTitle(labels.get(id) ?? id, level) };
        },
        async checkCall(input, c) {
          const id = String(input.permission ?? "");
          if (!id.startsWith("connector:")) return { ok: true };
          const connectionId = id.slice("connector:".length);
          const label = labels.get(id) ?? id;
          const serves = await deps.servedAgents?.(c, connectionId);
          if (serves && !serves.includes(c.agentId))
            return { ok: false, message: `Not turned on: ${await onlyServesText(c, label, serves)}` };
          // Approved: its level is the person's. A card from before the level existed has none.
          if (await approvedCard(c)) return { ok: true };
          if (!isAccessLevel(input.access))
            return {
              ok: false,
              message: `Not asked: say the level ${label} needs, access "read" to look things up or "write" to also create, change or delete.`,
            };
          if (input.access === "write") return { ok: true };
          if (missing.some((m) => m.id === id && m.reads))
            return { ok: false, message: `Not asked: you already read ${label}. Ask with access "write" for more.` };
          const connection = await connectionOf(c, connectionId);
          if (connection && !(await separatesReading(c.db, connection)))
            return {
              ok: false,
              message: `Not asked: ${label} can't be given to read only, none of its tools is known to just read. If the request needs it, ask with access "write": the card says it covers both.`,
            };
          return { ok: true };
        },
        async execute(input, c) {
          const id = String(input.permission ?? "");
          // Read again: it may have been turned on (or the connector removed) while the card waited.
          const wanted = (await missingPermissions(c)).find((m) => m.id === id);
          if (!wanted)
            return {
              content: `Nothing to turn on: ${labels.get(id) ?? id} is already on for you, or no longer exists.`,
            };
          // The person who approved the card gave it, as on the agent's page.
          const by = (await approvedCard(c))?.by ?? null;
          if (wanted.profileId) {
            await grantBrowserProfile(
              c.db,
              c.orgId,
              wanted.profileId,
              c.agentId,
              by ? { type: "person", id: by } : { type: "agent", id: c.agentId },
            );
            return {
              content: `Turned on: ${wanted.label}. Switch to it with browser_profile; carry on with the request.`,
            };
          }
          const level: AccessLevel = input.access === "read" ? "read" : "write";
          if (wanted.connectionId && level === "read") {
            const connection = await connectionOf(c, wanted.connectionId);
            const scopes = connection ? connectionReadScopes(connection) : [];
            if (wanted.reads || scopes.length === 0)
              return { content: `Nothing to turn on: ${wanted.reads ? `you already read ${wanted.label}` : id}.` };
            await grantScopes(
              c.db,
              c.orgId,
              c.agentId,
              scopes.map((scope) => ({ connectionId: wanted.connectionId, scope })),
              by,
            );
            return {
              content: `Turned on: ${wanted.label}, to read only. That is the level the person gave, whatever you asked: its tools that create, change or delete are refused. Carry on with what reading allows and say what it doesn't. Ask for access "write" only if a later request needs it.`,
            };
          }
          await grantScopes(c.db, c.orgId, c.agentId, [{ connectionId: wanted.connectionId, scope: wanted.scope }], by);
          return {
            content: `Turned on: ${wanted.label}. Its tools are yours from your next step; carry on with the request.`,
          };
        },
      };
      return [tool];
    },
  };
}
