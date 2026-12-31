import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  inArray,
  isNull,
  like,
  lte,
  or,
  schema,
  sql,
} from "@contobot/db";
import { type AgentProposalCard, agentProposalOf } from "../agent-proposals";
import { recordAudit } from "../audit";
import { lockAuditChains } from "../audit-chain";
import { caches } from "../cache";
import { enqueue } from "../outbox";

const { agentScopes, agents, agentTwins, auditLog, connectorConnections, mailAccounts, messages } = schema;

/**
 * An app's private access (`isPrivateConnectorScope`) is one a person picks (docs/adr/doug-0099-native-google-workspace.md,
 * addendum 2026-12-30). This looks at the agents that hold the reading of a team's Google Workspace mailbox and settles
 * the ones whose own history says it came with the card they were made from and that nobody picked it since. Whatever
 * the history doesn't prove stays as it is and is counted.
 *
 * - The history is the audit trail (it is never pruned while the workspace lives) and the card. Nothing else marks
 *   what was settled: the row it leaves in the trail is itself a reason never to look at that agent again.
 * - Copies of one agent (`agent-twins.ts`) are one: settled together, or kept together when any of them has to stay.
 * - Runs on every replica's workers, right after boot and then now and then: each agent, or group of copies, is
 *   settled in a transaction of its own that locks it and reads its history again.
 */

const CONNECTOR = "google-workspace";
const READ = "google-workspace:gmail.read";
const WRITE = "google-workspace:gmail.write";
const PRIVATE = "google-workspace:gmail.";
/** The way an audit row says this made the change. */
export const PICKED_ACCESS_VIA = "picked_access";
/** The outbox job telling people an agent's private access ended (`notifyAppAccessEnded`). */
export const APP_ACCESS_ENDED_JOB = "agent.app_access_ended";

/** A grant's time is the database's at its save's start and its audit row's the server's, a little later. */
const SAME_SAVE_MS = 5 * 60_000;
/** A card waits a day to be decided; read from well before the agent it made. */
const CARD_BEFORE_MS = 7 * 24 * 3600_000;

/**
 * Why an agent keeps it. `picked`: its history shows a person's choice. `card_gone`: made from a card that is no
 * longer there. `unproven`: the rest (made another way, a change the trail doesn't tell).
 */
export type KeptWhy = "picked" | "card_gone" | "unproven";

export interface PickedAccessResult {
  settled: { orgId: string; agentId: string; connectionId: string }[];
  kept: { orgId: string; agentId: string; why: KeptWhy }[];
  /** Left for the next time: its copies were being synced, or it changed meanwhile. */
  later: number;
  failed: { agentIds: string[]; error: unknown }[];
}

type AuditRow = Pick<typeof auditLog.$inferSelect, "action" | "details" | "createdAt">;
type Connection = Pick<
  typeof connectorConnections.$inferSelect,
  "id" | "orgId" | "accountId" | "ownerUserId" | "revokedAt"
>;

interface Holder {
  orgId: string;
  agentId: string;
  twinId: string | null;
  createdAt: Date;
  held: { connectionId: string; accountId: string | null; grantedAt: Date }[];
}

interface Judged extends Holder {
  verdict: { is: "card"; decidedBy: string | null } | { is: "copy" } | { is: "kept"; why: KeptWhy };
  /** Every group of copies it is or was in. */
  groups: string[];
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown) => list(v).filter((x): x is string => typeof x === "string");
/** The `{ connectionId, scope }` rows of a sync's or of this one's audit row. */
const grantsIn = (v: unknown) =>
  list(v).flatMap((g) => {
    const { connectionId, scope } = (g && typeof g === "object" ? g : {}) as Record<string, unknown>;
    return typeof scope === "string" ? [{ connectionId: String(connectionId ?? ""), scope }] : [];
  });
const isPrivateTool = (name: string) => /gmail_/.test(name);
const near = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) <= SAME_SAVE_MS;

/** The agents that hold it now on a team's connection; only these ones and their copies when `only` says so. */
async function holders(db: Executor, only?: { agentIds: string[]; twinIds: string[] }): Promise<Holder[]> {
  const rows = await db
    .select({
      orgId: agentScopes.orgId,
      agentId: agentScopes.agentId,
      twinId: agents.twinId,
      createdAt: agents.createdAt,
      connectionId: connectorConnections.id,
      accountId: connectorConnections.accountId,
      grantedAt: agentScopes.createdAt,
    })
    .from(agentScopes)
    .innerJoin(agents, and(eq(agents.id, agentScopes.agentId), isNull(agents.deletedAt)))
    .innerJoin(
      connectorConnections,
      and(
        eq(connectorConnections.id, agentScopes.connectionId),
        eq(connectorConnections.connector, CONNECTOR),
        isNull(connectorConnections.ownerUserId),
        isNull(connectorConnections.revokedAt),
      ),
    )
    .where(
      and(
        eq(agentScopes.scope, READ),
        only
          ? or(
              inArray(agents.id, only.agentIds),
              only.twinIds.length > 0 ? inArray(agents.twinId, only.twinIds) : undefined,
            )
          : undefined,
      ),
    );
  const out = new Map<string, Holder>();
  for (const { connectionId, accountId, grantedAt, ...agent } of rows) {
    const holder = out.get(agent.agentId) ?? { ...agent, held: [] };
    holder.held.push({ connectionId, accountId, grantedAt });
    out.set(agent.agentId, holder);
  }
  return [...out.values()];
}

/** The card the agent was made from, by the agent that proposed it (`via` of its creation's audit row). */
async function cardOf(db: Executor, h: Holder, proposedBy: string): Promise<AgentProposalCard | null> {
  const [row] = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, h.orgId),
        eq(messages.authorAgentId, proposedBy),
        gte(messages.createdAt, new Date(h.createdAt.getTime() - CARD_BEFORE_MS)),
        lte(messages.createdAt, new Date(h.createdAt.getTime() + SAME_SAVE_MS)),
        sql`${messages.meta}->'actionCard'->>'agentId' = ${h.agentId}`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  return agentProposalOf(row?.meta);
}

/** What the agent holds besides the reading that only a person gives: the mailbox's writing, a tool of it, its mail rules. */
async function holdsPicked(db: Executor, h: Holder, mailboxes: Set<string>) {
  const rows = await db
    .select({ connectionId: agentScopes.connectionId, scope: agentScopes.scope })
    .from(agentScopes)
    .where(and(eq(agentScopes.orgId, h.orgId), eq(agentScopes.agentId, h.agentId)));
  return rows.some(
    (g) =>
      g.scope === WRITE ||
      (/^(tool|deny):/.test(g.scope) && isPrivateTool(g.scope)) ||
      (g.scope.startsWith("mail:") && g.connectionId !== null && mailboxes.has(g.connectionId)),
  );
}

/** Whether a row of the trail shows a person deciding about it. */
function showsPick(r: AuditRow, mailboxes: Set<string>) {
  const d = r.details;
  if (r.action === "agent.mail_access_changed") return d.level !== "none" && mailboxes.has(String(d.accountId));
  if (r.action === "access_review.decided") return String(d.scope).startsWith(PRIVATE);
  if (r.action !== "agent.access_changed") return false;
  return (
    strings(d.scopes).includes(WRITE) ||
    [...strings(d.allow), ...strings(d.deny)].some(isPrivateTool) ||
    // Taken once, by a person in a copy or by this: held again, someone gave it.
    grantsIn(d.removed).some((g) => g.scope.startsWith(PRIVATE)) ||
    grantsIn(d.added).some((g) => g.scope === WRITE)
  );
}

async function judge(db: Executor, h: Holder): Promise<Judged> {
  const [connections, trail] = await Promise.all([
    db
      .select({
        id: connectorConnections.id,
        orgId: connectorConnections.orgId,
        accountId: connectorConnections.accountId,
        ownerUserId: connectorConnections.ownerUserId,
        revokedAt: connectorConnections.revokedAt,
      })
      .from(connectorConnections)
      .where(and(eq(connectorConnections.orgId, h.orgId), eq(connectorConnections.connector, CONNECTOR))),
    db
      .select({ action: auditLog.action, details: auditLog.details, createdAt: auditLog.createdAt })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.orgId, h.orgId),
          eq(auditLog.targetId, h.agentId),
          gte(auditLog.createdAt, new Date(h.createdAt.getTime() - SAME_SAVE_MS)),
          or(like(auditLog.action, "agent.%"), eq(auditLog.action, "access_review.decided")),
        ),
      )
      .orderBy(auditLog.id),
  ]);
  const boxes = await db
    .select({ id: mailAccounts.id })
    .from(mailAccounts)
    .where(
      and(
        eq(mailAccounts.orgId, h.orgId),
        inArray(
          mailAccounts.connectorConnectionId,
          connections.map((c) => c.id),
        ),
      ),
    );
  const mailboxes = new Set(boxes.map((b) => b.id));
  const groups = [
    ...new Set([
      ...(h.twinId ? [h.twinId] : []),
      ...trail.flatMap((r) => (r.action === "agent.twin_linked" ? strings([r.details.twinId]) : [])),
    ]),
  ];
  const verdict = async (): Promise<Judged["verdict"]> => {
    if ((await holdsPicked(db, h, mailboxes)) || trail.some((r) => showsPick(r, mailboxes)))
      return { is: "kept", why: "picked" };
    const changes = trail.filter((r) => r.action === "agent.access_changed");
    // The connection was taken off the agent once: what gave it back isn't the card.
    if (
      changes.some((r) => r.details.level === "none" && h.held.some((x) => x.connectionId === r.details.connectionId))
    )
      return { is: "kept", why: "unproven" };
    // A save of the whole access names every scope it leaves: one that leaves this out was a person taking it.
    const saves = changes.filter((r) => Array.isArray(r.details.scopes));
    const readsIn = (r: AuditRow) => strings(r.details.scopes).filter((s) => s === READ).length;
    if (saves.some((r, i) => i > 0 && readsIn(r) !== readsIn(saves[0] as AuditRow)))
      return { is: "kept", why: "picked" };
    const synced = changes.filter(
      (r) => r.details.via === "twin_sync" && grantsIn(r.details.added).some((g) => g.scope === READ),
    );
    const told = (at: Date) => [...saves.filter((r) => readsIn(r) > 0), ...synced].some((r) => near(r.createdAt, at));

    const via = trail.find((r) => r.action === "agent.created")?.details.via;
    if (typeof via === "string") {
      const card = await cardOf(db, h, via);
      if (!card) return { is: "kept", why: "card_gone" };
      const reads = proposedReads(card, connections);
      const first = saves[0];
      const fromCard =
        card.applied !== undefined &&
        first !== undefined &&
        near(first.createdAt, h.createdAt) &&
        reads.length > 0 &&
        readsIn(first) === reads.length &&
        h.held.length === reads.length &&
        h.held.every((x) => told(x.grantedAt) && reads.some((c) => sameAccount(c, x)));
      return fromCard ? { is: "card", decidedBy: card.decidedByUserId } : { is: "kept", why: "unproven" };
    }
    // A copy: brought from another workspace with what the agent had there, or given it by the copies' sync.
    const carried = trail.find((r) => r.action === "agent.carried");
    const arrived = (at: Date) =>
      (carried !== undefined && at >= h.createdAt && at.getTime() <= carried.createdAt.getTime() + SAME_SAVE_MS) ||
      told(at);
    const isCopy =
      (carried !== undefined || synced.length > 0) &&
      saves.every((r) => readsIn(r) === h.held.length) &&
      h.held.every((x) => arrived(x.grantedAt));
    return isCopy ? { is: "copy" } : { is: "kept", why: "unproven" };
  };
  return { ...h, groups, verdict: await verdict() };
}

/** The Google Workspace connections the card gave to read. */
const proposedReads = (card: AgentProposalCard, connections: Connection[]) =>
  card.params.draft.access.flatMap((a) => {
    const c = a.level === "read" ? connections.find((x) => x.id === a.connectionId) : undefined;
    return c ? [c] : [];
  });

/** Signing in again makes a connection anew: it is the same one while the account is. */
const sameAccount = (c: Connection, held: Holder["held"][number]) =>
  c.id === held.connectionId || (c.accountId !== null && c.accountId === held.accountId);

/** Copies of one agent together, each group with what is to be done with all of it. */
function grouped(judged: Judged[]): { members: Judged[]; why: KeptWhy | null }[] {
  const groups: Judged[][] = [];
  for (const j of judged) {
    const joined = groups.filter((g) => g.some((m) => m.groups.some((id) => j.groups.includes(id))));
    for (const g of joined) groups.splice(groups.indexOf(g), 1);
    groups.push([...joined.flat(), j]);
  }
  return groups.map((members) => {
    const kept = members.flatMap((m) => (m.verdict.is === "kept" ? [m.verdict.why] : []));
    if (kept.length > 0) return { members, why: kept.includes("picked") ? "picked" : (kept[0] ?? "unproven") };
    const accounts = members.filter((m) => m.verdict.is === "card").flatMap((m) => m.held.map((x) => x.accountId));
    const proven = members.every(
      (m) => m.verdict.is === "card" || m.held.every((x) => x.accountId !== null && accounts.includes(x.accountId)),
    );
    return { members, why: proven ? null : "unproven" };
  });
}

const judgeAll = async (db: Executor, found: Holder[]) => {
  const out: Judged[] = [];
  for (const h of found) out.push(await judge(db, h));
  return grouped(out);
};

/** Settles every agent whose history proves it, and says which ones stay and why. Safe to run again, and at once. */
export async function settlePickedAccess(db: Database): Promise<PickedAccessResult> {
  const result: PickedAccessResult = { settled: [], kept: [], later: 0, failed: [] };
  for (const { members, why } of await judgeAll(db, await holders(db))) {
    if (why) {
      result.kept.push(...members.map(({ orgId, agentId }) => ({ orgId, agentId, why })));
      continue;
    }
    try {
      const settled = await settle(db, members);
      if (settled) result.settled.push(...settled);
      else result.later++;
    } catch (error) {
      // One that fails leaves the others to their turn, and is looked at again the next time.
      result.failed.push({ agentIds: members.map((m) => m.agentId), error });
    }
  }
  return result;
}

/** One agent with its copies, all or nothing. Null: it changed since it was read, or its copies are being synced. */
async function settle(db: Database, members: Judged[]) {
  const agentIds = members.map((m) => m.agentId).sort();
  const settled = await db.transaction(async (tx) => {
    // As every save of an agent's access, and as linking copies does: the agents first, then their group.
    const locked = await tx
      .select({ id: agents.id, twinId: agents.twinId })
      .from(agents)
      .where(inArray(agents.id, agentIds))
      .orderBy(agents.id)
      .for("no key update");
    const twinIds = [...new Set(locked.flatMap((a) => a.twinId ?? []))].sort();
    const twins = twinIds.length
      ? await tx.select().from(agentTwins).where(inArray(agentTwins.id, twinIds)).orderBy(agentTwins.id).for("update")
      : [];
    if (twins.some((t) => t.syncingUntil !== null && t.syncingUntil > new Date())) return null;
    const now = await judgeAll(tx, await holders(tx, { agentIds, twinIds }));
    const [group] = now;
    if (!group || now.length !== 1 || group.why) return null;
    if (group.members.some((m) => !agentIds.includes(m.agentId))) return null;

    const gone: { member: Judged; connectionId: string; grantedByUserId: string | null; grantedAt: Date }[] = [];
    for (const member of group.members) {
      const rows = await tx
        .delete(agentScopes)
        .where(
          and(
            eq(agentScopes.orgId, member.orgId),
            eq(agentScopes.agentId, member.agentId),
            eq(agentScopes.scope, READ),
            inArray(
              agentScopes.connectionId,
              member.held.map((x) => x.connectionId),
            ),
          ),
        )
        .returning({
          connectionId: agentScopes.connectionId,
          grantedByUserId: agentScopes.grantedByUserId,
          grantedAt: agentScopes.createdAt,
        });
      for (const r of rows) if (r.connectionId) gone.push({ ...r, connectionId: r.connectionId, member });
    }
    // The copies' last sync knew of it: left there, one a person gives it to later would read as unchanged, and lose
    // it to the others.
    for (const t of twins) {
      const scopes = (t.base as { scopes?: Record<string, string[]> }).scopes;
      if (!scopes) continue;
      const keys = new Set(gone.map((g) => `${g.member.agentId}|${g.connectionId}|${READ}`));
      const kept = Object.entries(scopes).map(([id, held]) => [id, held.filter((k) => !keys.has(`${id}|${k}`))]);
      await tx
        .update(agentTwins)
        .set({ base: { ...t.base, scopes: Object.fromEntries(kept) } })
        .where(eq(agentTwins.id, t.id));
    }
    const approvedBy = group.members.flatMap((m) => (m.verdict.is === "card" ? (m.verdict.decidedBy ?? []) : []));
    await lockAuditChains(
      tx,
      group.members.map((m) => m.orgId),
    );
    for (const member of group.members) {
      const its = gone.filter((g) => g.member === member);
      if (its.length === 0) continue;
      await recordAudit(tx, {
        orgId: member.orgId,
        actor: { type: "system", id: null },
        action: "agent.access_changed",
        target: { type: "agent", id: member.agentId },
        // Whole, so it can be given back as it was.
        details: {
          via: PICKED_ACCESS_VIA,
          added: [],
          removed: its.map((g) => ({
            connectionId: g.connectionId,
            scope: READ,
            grantedByUserId: g.grantedByUserId,
            grantedAt: g.grantedAt.toISOString(),
          })),
        },
      });
      for (const g of its)
        await enqueue(tx, {
          orgId: member.orgId,
          kind: APP_ACCESS_ENDED_JOB,
          payload: { agentId: member.agentId, connectionId: g.connectionId, approvedBy },
          dedupeKey: `app-access-ended:${member.agentId}:${g.connectionId}`,
        });
    }
    return gone.map((g) => ({ orgId: g.member.orgId, agentId: g.member.agentId, connectionId: g.connectionId }));
  });
  for (const s of settled ?? []) caches.scopes.delete(`${s.orgId}:${s.agentId}`);
  return settled;
}
