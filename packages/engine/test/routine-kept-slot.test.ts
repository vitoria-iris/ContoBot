import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  closeRoutineRun,
  deleteRoutine,
  executeRoutineRun,
  queueRoutineRun,
  setRoutineActive,
  stopRoutineRun,
  updateRoutine,
} from "../src";
import { queueEventRun, startGatheredRun } from "../src/routine-events";
import { pauseRoutine } from "../src/routine-state";
import { type Fixture, setup } from "./fixtures";
import { agentRunRow, briefs, channelRoutine, fire, minutesFromNow, routineDeps, routineRow } from "./routine-fixtures";

/** A slot due while the routine's run still works: kept, at most one, and run once after it (ADR 0053 §6.3). */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const runsOf = (routineId: string) =>
  f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routineId))
    .orderBy(schema.routineRuns.at);
const jobOf = async (id: string) =>
  (
    await f.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.dedupeKey, `routine.run:${id}`))
  )[0];
const slot = (routineId: string, minutes: number) => fireSlot(routineId, minutes, "schedule");
/** Its job runs; the row it leaves is read apart, since a kept slot moves to a row of its own. */
async function fireSlot(routineId: string, minutes: number, trigger: "schedule" | "manual") {
  const queued = await queueRoutineRun({ db: f.db }, await routineRow(f, routineId), minutesFromNow(minutes), trigger);
  await executeRoutineRun(routineDeps(f), queued?.id ?? "");
  return queued?.id ?? "";
}
/** The routine working since two hours ago, its agent run really running. */
async function working(input: Parameters<typeof channelRoutine>[1] = {}) {
  f = await setup();
  const routine = await channelRoutine(f, input);
  const first = await fire(f, routine.id, minutesFromNow(-120), "schedule");
  await f.db
    .update(schema.agentRuns)
    .set({ status: "running" })
    .where(eq(schema.agentRuns.id, first.agentRunId ?? ""));
  return { routine, first };
}
type End = Parameters<typeof closeRoutineRun>[2];
/** The run ends, as the engine ends it. */
async function end(agentRunId: string | null, how: End = { status: "done", text: "" }) {
  await f.db
    .update(schema.agentRuns)
    .set({ status: how.status === "done" ? "done" : "failed" })
    .where(eq(schema.agentRuns.id, agentRunId ?? ""));
  await closeRoutineRun({ db: f.db, pubsub: f.pubsub }, await agentRunRow(f, agentRunId), how);
}
/** Whether any of the routine's runs has a job, or an agent run, beyond the first. */
const later = async (routineId: string) => (await runsOf(routineId)).slice(1);

describe("a slot due while the routine works", () => {
  test("waits for the run to end, then runs once as the slot it is", async () => {
    const { routine, first } = await working();
    const id = await slot(routine.id, -60);
    const [kept] = await later(routine.id);
    expect(kept).toMatchObject({ status: "queued", trigger: "schedule", event: { gathered: true }, agentRunId: null });
    expect(kept?.id).not.toBe(id);
    expect(await jobOf(kept?.id ?? "")).toBeUndefined();
    expect(await startGatheredRun({ db: f.db }, routine.id)).toBe(false);

    await end(first.agentRunId);
    const [starting] = await later(routine.id);
    expect(starting).toMatchObject({ id: kept?.id, status: "queued", event: null });
    expect(await jobOf(kept?.id ?? "")).toMatchObject({ status: "pending" });
    await executeRoutineRun(routineDeps(f), kept?.id ?? "");
    const [ran] = await later(routine.id);
    expect(ran).toMatchObject({ status: "started", at: kept?.at });
    expect((await briefs(f)).at(-1)?.meta.routineBrief).toMatchObject({ dueAt: kept?.at.toISOString() });

    await end(ran?.agentRunId ?? null);
    expect(await runsOf(routine.id)).toHaveLength(2);
    expect(await f.db.select().from(schema.agentRuns)).toHaveLength(2);
  });

  test("only the newest is kept, however many come", async () => {
    const { routine, first } = await working();
    for (const minutes of [-90, -60, -30]) await slot(routine.id, minutes);
    expect((await later(routine.id)).map((r) => [r.status, r.code])).toEqual([
      ["skipped", "previous_running"],
      ["skipped", "previous_running"],
      ["queued", null],
    ]);
    // One whose job came late, after a newer slot was kept: it doesn't take its place.
    await slot(routine.id, -45);
    const kept = (await later(routine.id)).filter((r) => r.status === "queued");
    expect(kept).toHaveLength(1);
    await end(first.agentRunId);
    expect((await later(routine.id)).filter((r) => r.status === "queued").map((r) => r.id)).toEqual([
      kept[0]?.id ?? "",
    ]);
  });

  test("a run that failed lets it go on too; behind a run not yet started, a slot is skipped", async () => {
    const { routine, first } = await working();
    await slot(routine.id, -60);
    await end(first.agentRunId, { status: "failed", code: "provider_error" });
    const [kept] = await later(routine.id);
    expect(await jobOf(kept?.id ?? "")).toMatchObject({ status: "pending" });
    await slot(routine.id, -30);
    expect((await later(routine.id)).map((r) => [r.status, r.code])).toEqual([
      ["queued", null],
      ["skipped", "previous_running"],
    ]);
  });

  test("a run asked by hand meanwhile is skipped, and the kept slot stays", async () => {
    const { routine } = await working();
    await slot(routine.id, -60);
    await fireSlot(routine.id, -30, "manual");
    expect((await later(routine.id)).map((r) => [r.status, r.code])).toEqual([
      ["queued", null],
      ["skipped", "previous_running"],
    ]);
  });

  test("a newer slot that starts first takes its place", async () => {
    const { routine, first } = await working();
    await slot(routine.id, -60);
    // The run ended and nothing started the kept slot yet (its worker died there).
    await f.db.update(schema.agentRuns).set({ status: "done" });
    await f.db
      .update(schema.routineRuns)
      .set({ status: "silent", finishedAt: new Date() })
      .where(eq(schema.routineRuns.id, first.id));
    await slot(routine.id, -30);
    expect((await later(routine.id)).map((r) => [r.status, r.code])).toEqual([
      ["skipped", "previous_running"],
      ["started", null],
    ]);
  });

  test("the end of the run and a new slot at the same moment never put two at work", async () => {
    for (let i = 0; i < 4; i++) {
      const { routine, first } = await working();
      await slot(routine.id, -60);
      await Promise.all([end(first.agentRunId), slot(routine.id, -30)]);
      for (const r of await runsOf(routine.id)) await executeRoutineRun(routineDeps(f), r.id);
      const open = (await runsOf(routine.id)).filter((r) => r.agentRunId && !r.finishedAt);
      expect(open.length).toBeLessThanOrEqual(1);
      await f.close();
    }
    f = undefined as unknown as Fixture;
  }, 60_000);
});

describe("a routine that changed meanwhile doesn't run it", () => {
  const nothingLeft = async (routineId: string) => {
    expect((await later(routineId)).filter((r) => r.status === "queued" || r.agentRunId)).toEqual([]);
    expect(await f.db.select().from(schema.agentRuns)).toHaveLength(1);
  };

  test("stopped, paused or deleted", async () => {
    const acts = [
      (id: string) => stopRoutineRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id),
      (id: string) => setRoutineActive(routineDeps(f), f.owner.id, f.org.id, id, false),
      (id: string) => deleteRoutine(routineDeps(f), f.owner.id, f.org.id, id),
    ];
    for (const act of acts) {
      const { routine } = await working();
      await slot(routine.id, -60);
      await act(routine.id);
      expect(await startGatheredRun({ db: f.db }, routine.id)).toBe(false);
      await nothingLeft(routine.id);
      await f.close();
    }
    f = undefined as unknown as Fixture;
  }, 60_000);

  test("paused by itself, even resumed before the run ends", async () => {
    const { routine, first } = await working();
    await slot(routine.id, -60);
    await pauseRoutine({ db: f.db, pubsub: f.pubsub }, await routineRow(f, routine.id), "audience");
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, routine.id, true);
    await end(first.agentRunId);
    await nothingLeft(routine.id);
    expect((await later(routine.id)).map((r) => r.code)).toEqual(["paused"]);
  });

  test("its times changed", async () => {
    const { routine, first } = await working();
    await slot(routine.id, -60);
    await updateRoutine(routineDeps(f), f.owner.id, f.org.id, routine.id, {
      trigger: { type: "schedule", phrase: "todo dia às 9h" },
    });
    await end(first.agentRunId);
    await nothingLeft(routine.id);
  });

  test("a slot more than 12 hours old is missed", async () => {
    const { routine, first } = await working();
    await slot(routine.id, -60);
    const [kept] = await later(routine.id);
    await f.db
      .update(schema.routineRuns)
      .set({ at: minutesFromNow(-13 * 60) })
      .where(eq(schema.routineRuns.id, kept?.id ?? ""));
    await end(first.agentRunId);
    await executeRoutineRun(routineDeps(f), kept?.id ?? "");
    const row = (await runsOf(routine.id)).find((r) => r.id === kept?.id);
    expect(row).toMatchObject({ status: "missed", code: "stale", agentRunId: null });
  });
});

test("a person's ask that joined the kept slot is kept whatever slots come", async () => {
  const { routine, first } = await working();
  await slot(routine.id, -60);
  const ask = { type: "widget.change", summary: "Mostre por mês" };
  await queueEventRun({ db: f.db }, { id: routine.id, orgId: f.org.id }, { event: ask });
  await slot(routine.id, -30);
  const [kept, skipped] = await later(routine.id);
  expect(skipped).toMatchObject({ status: "skipped", code: "previous_running" });
  await end(first.agentRunId);
  const [next] = await later(routine.id);
  expect(next).toMatchObject({ id: kept?.id, status: "queued" });
  expect(JSON.stringify(next?.event)).toContain("Mostre por mês");
  expect(next?.event).not.toHaveProperty("gathered");
});
