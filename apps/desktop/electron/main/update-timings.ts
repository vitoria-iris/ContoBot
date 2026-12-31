import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api } from "./api";

/**
 * How long each step of an update took on this computer, so "faster" can be measured against a real before. A file in
 * the app's own folder and nothing else: it is never sent, and holds versions, times and how it ended, no names, no
 * addresses, no error text.
 */

/** The update's steps in order; `wait` is for agents to finish, `closed` from the exit to the new app's start. */
export type TimedStep = "check" | "snapshot" | "install" | "package" | "verify" | "wait" | "backup" | "stop" | "closed";

export interface UpdateTiming {
  startedAt: string;
  from: string;
  to: string | null;
  /** Who started it: a person, or the daily update. */
  by: "person" | "daily";
  /** `switching` until the next start says how it ended. */
  outcome: "switching" | "updated" | "restored" | "failed" | "canceled";
  /** Milliseconds per step. */
  steps: Partial<Record<TimedStep, number>>;
  totalMs: number;
}

/** The newest ones kept. */
export const TIMINGS_KEPT = 30;
const path = () => join(api().app.getPath("userData"), "contobot-update-timings.json");

export function loadTimings(): UpdateTiming[] {
  try {
    const raw = JSON.parse(readFileSync(path(), "utf8")) as unknown;
    return Array.isArray(raw) ? (raw as UpdateTiming[]).filter((t) => t && typeof t.startedAt === "string") : [];
  } catch {
    return [];
  }
}

/** Never fails an update: without the file only the measure is lost. */
function save(list: UpdateTiming[]): void {
  try {
    writeFileSync(path(), JSON.stringify(list.slice(-TIMINGS_KEPT), null, 2), { mode: 0o600 });
  } catch {
    // Not measured this time.
  }
}

/** One update's watch: each `step` ends the one before it, and `end` writes the whole. */
export function timeUpdate(from: string, by: UpdateTiming["by"], now: () => number = Date.now) {
  const started = now();
  const steps: UpdateTiming["steps"] = {};
  let current: { step: TimedStep; since: number } | null = null;
  const close = () => {
    if (current) steps[current.step] = (steps[current.step] ?? 0) + now() - current.since;
    current = null;
  };
  let ended = false;
  return {
    step(step: TimedStep): void {
      close();
      current = { step, since: now() };
    },
    end(outcome: UpdateTiming["outcome"], to: string | null): void {
      if (ended) return;
      ended = true;
      close();
      const startedAt = new Date(started).toISOString();
      save([...loadTimings(), { startedAt, from, to, by, outcome, steps, totalMs: now() - started }]);
    },
  };
}

/** On the next start: how long the app stayed closed, and whether it came back on the new version. */
export function finishTiming(updated: boolean, now: number = Date.now()): void {
  const list = loadTimings();
  const last = list.at(-1);
  if (last?.outcome !== "switching") return;
  const totalMs = Math.max(last.totalMs, now - Date.parse(last.startedAt));
  const closed = totalMs - last.totalMs;
  list[list.length - 1] = {
    ...last,
    outcome: updated ? "updated" : "restored",
    steps: { ...last.steps, closed },
    totalMs,
  };
  save(list);
}
