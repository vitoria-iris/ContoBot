import { and, type Executor, eq, isNull, lt, schema } from "@contobot/db";

/**
 * A connected Linux computer whose runner is root takes agents' work for 30 days after the notice that asks to
 * connect it again (docs/adr/doug-0108-contained-runner-everywhere.md, addendum 2026-12-30).
 */
type Row = typeof schema.machines.$inferSelect;

export const AS_ROOT_DAYS = 30;

/** Whether a connected Linux computer's runner is root, outside system mode: it says so of the desktops and the terminal (`not_as_root`). */
export const runsAsRoot = (m: Pick<Row, "kind" | "os" | "executors">): boolean =>
  m.kind === "connected" &&
  m.os === "linux" &&
  m.executors?.mode !== "system" &&
  [m.executors?.desktop?.code, m.executors?.terminal?.code].includes("not_as_root");

export type AsRootRow = Pick<Row, "kind" | "os" | "executors" | "asRootNoticedAt">;

/** When it stops taking agents' work; null: its runner isn't root (or doesn't say), or no notice was given yet. */
export function asRootDeadline(m: AsRootRow): Date | null {
  if (!m.asRootNoticedAt || !runsAsRoot(m)) return null;
  return new Date(m.asRootNoticedAt.getTime() + AS_ROOT_DAYS * 24 * 60 * 60_000);
}

export function asRootEnded(m: AsRootRow, now = new Date()): boolean {
  const deadline = asRootDeadline(m);
  return deadline !== null && deadline.getTime() <= now.getTime();
}

/** Whose request it is: a run, or (where the request names no run) the agent it works for. */
export interface WorkOf {
  runId?: string;
  agentId?: string;
}

/** Whether this is work begun before the deadline and not over: that run, or a run of that agent. It goes on. */
export async function startedBefore(db: Executor, orgId: string, deadline: Date, work: WorkOf): Promise<boolean> {
  const { agentRuns } = schema;
  const whose = work.runId
    ? eq(agentRuns.id, work.runId)
    : work.agentId
      ? eq(agentRuns.agentId, work.agentId)
      : undefined;
  if (!whose) return false;
  const [run] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), whose, lt(agentRuns.startedAt, deadline), isNull(agentRuns.finishedAt)))
    .limit(1);
  return run !== undefined;
}

/** What an agent relays, and what the run's error says. */
export const asRootMessage = (name: string) =>
  `The computer ${name} no longer takes agents' work: it has to be connected again. Whoever manages it finds how in Settings › Devices. Nothing new can start there before that.`;
