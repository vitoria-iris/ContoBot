import { and, type Database, type Executor, eq, inArray, isNull, schema } from "@contobot/db";
import { CONNECTOR_CATALOG, catalogToolName, connectorScope } from "./connectors/catalog";
import type { ConnectorConnection } from "./connectors/connections";
import { classifiedTools, customScope, isCustom } from "./connectors/custom";
import { signInCoversTool } from "./connectors/native/oauth-scopes";
import { isSensitive } from "./tools/gateway";
import { REQUEST_PERMISSION_TOOL } from "./tools/permission-name";
import { grantKey, isPrivateConnectorScope } from "./tools/scopes";

const { connectorConnections } = schema;

/**
 * The level an agent asks for on a connector and the one a person gives (docs/adr/doug-0243-access-request-level.md):
 * the agent's page's own two, `read` its read scopes and `write` the whole connection. No level is stored: the grants
 * are, and the Tool Gateway holds them on every call.
 */
export type AccessLevel = "read" | "write";
export const isAccessLevel = (v: unknown): v is AccessLevel => v === "read" || v === "write";

const CONNECTOR_PERMISSION = "connector:";

type Connection = Pick<ConnectorConnection, "id" | "connector" | "oauthScopes" | "toolPrefix">;

/**
 * What "read" grants on a connection, as `connectorResource` in the apps' access levels says it: a server by address's
 * read scope, or a catalog connector's `*.read` scopes that hold no sensitive tool and that the sign-in covers. Never a
 * mailbox's.
 */
export function connectionReadScopes(c: Connection): string[] {
  if (isCustom(c)) return [customScope(c.id, "read")];
  const def = CONNECTOR_CATALOG[c.connector];
  if (!def) return [];
  return Object.keys(def.scopes).flatMap((id) => {
    const scope = connectorScope(def.id, id);
    if (!id.endsWith(".read") || isPrivateConnectorScope(scope)) return [];
    const tools = Object.entries(def.tools).filter(([name, t]) => t.scope === id && signInCoversTool(c, name));
    const sensitive = tools.some(([name, t]) =>
      isSensitive({ name: catalogToolName(c, name), scope: "", sensitive: t.sensitive }),
    );
    return tools.length > 0 && !sensitive ? [scope] : [];
  });
}

/**
 * Whether the connection tells reading from writing: some tool of it is known to only read. One with none (a server
 * with a single tool that does everything, or one whose tools nobody classified yet) can't be given to read alone.
 */
export async function separatesReading(db: Executor, c: Connection): Promise<boolean> {
  if (!isCustom(c)) return connectionReadScopes(c).length > 0;
  return (await classifiedTools(db as Database, c.id)).some((t) => t.access === "read" && !t.sensitive);
}

/** Whether the agent holds exactly the "read" level on a connection: every read scope of it and nothing else. */
export function holdsReadLevel(granted: Set<string>, c: Connection): boolean {
  const prefix = grantKey(c.id, "");
  const held = [...granted]
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length))
    .filter((scope) => !scope.startsWith("deny:") && !isPrivateConnectorScope(scope));
  const read = connectionReadScopes(c);
  return read.length > 0 && held.length === read.length && read.every((scope) => held.includes(scope));
}

/** The words after the name in a request's title, by the level it is for. */
const TITLE_LEVEL: Record<AccessLevel, string> = { read: " (read only)", write: " (read and write)" };
export const accessTitle = (label: string, level: AccessLevel | null) =>
  `Turn on: ${label}${level ? TITLE_LEVEL[level] : ""}`;

type AccessRow = Pick<typeof schema.approvals.$inferSelect, "id" | "agentId" | "tool" | "params" | "title">;

/** The connection an access request is for; null: a built-in, a browser profile, or not an access request. */
export function requestedConnection(row: Pick<AccessRow, "tool" | "params">): string | null {
  const permission = row.params?.permission;
  return row.tool === REQUEST_PERMISSION_TOOL &&
    typeof permission === "string" &&
    permission.startsWith(CONNECTOR_PERMISSION)
    ? permission.slice(CONNECTOR_PERMISSION.length)
    : null;
}

/** What the card of a connector's access request offers whoever decides it. */
export interface AccessChoice {
  /** The level the agent asked for; null: a request from before it had to say one, which asks for the whole. */
  asked: AccessLevel | null;
  /** The levels a person may give. Only `write` when the connector can't separate them, or when it reads already. */
  levels: AccessLevel[];
  /** The agent reads it already: approving adds writing, refusing leaves reading. */
  reads: boolean;
  /** Catalog id of the connection, `custom:{id}` for a server by address. */
  connector: string;
}

/** The choice of each connector's access request among `rows`, by the request's id. */
export async function accessChoices(
  db: Executor,
  orgId: string,
  rows: readonly AccessRow[],
): Promise<Map<string, AccessChoice>> {
  const asked = rows.flatMap((row) => {
    const connectionId = requestedConnection(row);
    return connectionId ? [{ row, connectionId }] : [];
  });
  const out = new Map<string, AccessChoice>();
  if (asked.length === 0) return out;
  const agentIds = [...new Set(asked.map((a) => a.row.agentId))];
  const [connections, grants] = await Promise.all([
    db
      .select()
      .from(connectorConnections)
      .where(and(eq(connectorConnections.orgId, orgId), isNull(connectorConnections.revokedAt))),
    db
      .select({
        agentId: schema.agentScopes.agentId,
        connectionId: schema.agentScopes.connectionId,
        scope: schema.agentScopes.scope,
      })
      .from(schema.agentScopes)
      .where(and(eq(schema.agentScopes.orgId, orgId), inArray(schema.agentScopes.agentId, agentIds))),
  ]);
  const separates = new Map<string, boolean>();
  for (const { row, connectionId } of asked) {
    const c = connections.find((x) => x.id === connectionId);
    if (!c) continue;
    const known = separates.get(c.id) ?? (await separatesReading(db, c));
    separates.set(c.id, known);
    const keys = new Set(grants.filter((g) => g.agentId === row.agentId).map((g) => grantKey(g.connectionId, g.scope)));
    const reads = holdsReadLevel(keys, c);
    out.set(row.id, {
      asked: isAccessLevel(row.params.access) ? row.params.access : null,
      levels: known && !reads ? ["read", "write"] : ["write"],
      reads,
      connector: c.connector,
    });
  }
  return out;
}

/**
 * A request's stored call with the level a person chose instead of the one it asked for: what runs, and is hashed, is
 * their level. Null: this request offers no such level.
 */
export async function withChosenAccess(
  db: Executor,
  orgId: string,
  row: AccessRow,
  level: AccessLevel,
): Promise<{ params: Record<string, unknown>; title: string } | null> {
  const choice = (await accessChoices(db, orgId, [row])).get(row.id);
  if (!choice?.levels.includes(level)) return null;
  const suffix = choice.asked ? TITLE_LEVEL[choice.asked] : "";
  const plain = suffix && row.title.endsWith(suffix) ? row.title.slice(0, -suffix.length) : row.title;
  return { params: { ...row.params, access: level }, title: `${plain}${TITLE_LEVEL[level]}` };
}
