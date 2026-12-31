import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { together } from "../../electron/main/agents-working";
import { provideApi } from "../../electron/main/api";
import { jobsSay } from "../../electron/main/computer-use";
import {
  githubUpdate,
  LATER_MS,
  putUpdateAway,
  restartForUpdate,
  setUpdatePages,
  untilIdle,
  updateCardState,
  updatePutAway,
} from "../../electron/main/github-update";
import { readSavedLook, saveLook, updateOffer } from "../../electron/main/github-update-notice";
import { checked } from "../../electron/main/main-window";
import { finishTiming, loadTimings, TIMINGS_KEPT, timeUpdate } from "../../electron/main/update-timings";
import { tasksSay } from "../../electron/main/workspaces";

/** The update never cuts an agent's work without a yes, "Depois" holds, and each step's time stays on this computer. */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "update-agents-"));
  provideApi({ app: { getPath: () => dir } } as never);
});
afterEach(() => {
  provideApi(null);
  setUpdatePages(async () => false);
  rmSync(dir, { recursive: true, force: true });
});

describe("whether an agent works here", () => {
  test("a runner's jobs count, its background tasks don't, and no answer is unknown", () => {
    expect(jobsSay({ jobs: [] })).toBe("no");
    expect(jobsSay({ jobs: [{ id: "a", kind: "brain" }] })).toBe("yes");
    expect(jobsSay({ jobs: [{ id: "a", kind: "task", background: true }] })).toBe("no");
    expect(jobsSay(null)).toBe("unknown");
    expect(jobsSay({})).toBe("unknown");
  });

  test("on the server here, runs the person can't see count; one waiting for a person doesn't", () => {
    const task = (status: string) => ({ runId: "r", status });
    expect(tasksSay({ tasks: [task("running")] })).toBe("yes");
    expect(tasksSay({ tasks: [task("waiting_approval"), task("queued")], hidden: { working: 0 } })).toBe("no");
    expect(tasksSay({ tasks: [], hidden: { total: 1, working: 1 } })).toBe("yes");
    expect(tasksSay({ error: "x" })).toBe("unknown");
  });

  test("work anywhere is work, and what can't be told is never rest", () => {
    expect(together(["no", "yes", "unknown"])).toBe("yes");
    expect(together(["no", "unknown"])).toBe("unknown");
    expect(together(["no", "no"])).toBe("no");
    expect(together([])).toBe("no");
  });
});

describe("a built update with agents at work", () => {
  test("nobody working: it goes on at once, with nothing said", async () => {
    let held = 0;
    expect(
      await untilIdle(
        () => held++,
        async () => "no",
        1,
      ),
    ).toBe(false);
    expect(held).toBe(0);
  });

  test("it waits, saying so once, until they are done, one that can't tell included", async () => {
    const answers = ["yes", "yes", "unknown", "no"] as const;
    let i = 0;
    const waits: boolean[] = [];
    const forced = await untilIdle(
      () => waits.push(updateCardState().waiting),
      async () => answers[i++] ?? "no",
      1,
    );
    expect(forced).toBe(false);
    expect(i).toBe(4);
    expect(waits).toEqual([true]);
    expect(updateCardState().waiting).toBe(false);
  });

  test("a server that only comes back up is looked at again before anything is said", async () => {
    const look = async (answers: ("unknown" | "no")[]) => {
      let held = 0;
      await untilIdle(
        () => held++,
        async () => answers.shift() ?? "no",
        1,
      );
      return held;
    };
    expect(await look(["unknown", "no"])).toBe(0);
    expect(await look(["unknown", "unknown", "no"])).toBe(1);
  });

  test("Restart now ends the wait with them still at work", async () => {
    const waiting = untilIdle(
      () => setTimeout(restartForUpdate, 5),
      async () => "yes",
      60_000,
    );
    expect(await waiting).toBe(true);
    // With nothing waiting it does nothing.
    restartForUpdate();
  });
});

describe("from the page", () => {
  test("only the card's own words reach the app, and anyway only as a clear yes", () => {
    const kind = "contobotUpdate";
    expect(checked({ kind, install: true, card: true, anyway: "yes", sha: "x" })).toEqual({
      kind,
      install: true,
      card: true,
      anyway: false,
    });
    expect(checked({ kind, install: true, card: true, anyway: true }).anyway).toBe(true);
    // A page older than the card: the app's own dialog asks.
    expect(checked({ kind, install: true })).toEqual({ kind, install: true });
    expect(checked({ kind, later: true })).toEqual({ kind, later: true });
    expect(checked({ kind, restart: true })).toEqual({ kind, restart: true });
    expect(checked({ kind, restart: 1 })).toEqual({ kind });
  });

  test("a failure from the card is told on the card, with no dialog over it", async () => {
    const dialogs: unknown[] = [];
    const told: string[] = [];
    provideApi({
      app: { getPath: () => dir },
      dialog: { showMessageBox: async (options: unknown) => dialogs.push(options) },
    } as never);
    setUpdatePages(async (script) => {
      told.push(script);
      return true;
    });
    expect(await githubUpdate({ card: true })).toBe(false);
    expect(dialogs).toEqual([]);
    expect(told.length).toBeGreaterThan(0);
    expect(updateCardState()).toEqual({ waiting: false, problem: "other" });
    putUpdateAway();
    expect(updateCardState().problem).toBeNull();
  });
});

test("Later holds the daily update for a day, for that version only", () => {
  const look = (version: string) => saveLook({ at: 1, running: "a", update: { version, notes: "Novo" } });
  const now = 1_000_000;
  putUpdateAway(now);
  expect(updatePutAway(now)).toBe(false);
  look("1.0.0.10");
  putUpdateAway(now);
  expect(updatePutAway(now + 1)).toBe(true);
  expect(updatePutAway(now + LATER_MS)).toBe(false);
  look("1.0.0.11");
  expect(updatePutAway(now + 1)).toBe(false);
});

test("the changes are kept with the day's look, and a look from before them still reads", () => {
  const look = { at: 1, running: "a", update: { version: "1.0.0.10", notes: "Um\nDois" } };
  expect(readSavedLook(JSON.stringify(look))).toEqual(look);
  const old = { at: 1, running: "a", update: { version: "1.0.0.10" } };
  expect(readSavedLook(JSON.stringify(old))).toEqual(old);
});

test("the menu's question warns about the agent and names the button for what it does", () => {
  const input = { from: "1.0.0.9", to: "1.0.0.10", changes: "Novo", language: "pt-BR", warned: false, advice: null };
  expect(updateOffer({ ...input, working: "yes" })).toMatchObject({ buttons: ["Cancelar", "Atualizar assim mesmo"] });
  expect(updateOffer({ ...input, working: "yes" }).detail).toContain("Há agente trabalhando");
  expect(updateOffer({ ...input, working: "unknown" }).detail).toContain("Não deu para saber");
  expect(updateOffer(input).buttons).toEqual(["Cancelar", "Atualizar"]);
});

describe("how long each step took", () => {
  test("every step, the wait and the time closed, finished by the next start", () => {
    let now = 1_000;
    const timing = timeUpdate("1.0.0.9", "daily", () => now);
    for (const [step, ms] of [
      ["check", 10],
      ["package", 200],
      ["wait", 30],
      ["backup", 5],
      ["wait", 7],
      ["stop", 3],
    ] as const) {
      timing.step(step);
      now += ms;
    }
    timing.end("switching", "1.0.0.10");
    timing.end("failed", null);
    finishTiming(true, now + 40);
    expect(loadTimings()).toEqual([
      {
        startedAt: "1970-01-01T00:00:01.000Z",
        from: "1.0.0.9",
        to: "1.0.0.10",
        by: "daily",
        outcome: "updated",
        steps: { check: 10, package: 200, wait: 37, backup: 5, stop: 3, closed: 40 },
        totalMs: 295,
      },
    ]);
    // Only an update that was switching is finished.
    finishTiming(false, now + 90);
    expect(loadTimings()[0]?.outcome).toBe("updated");
  });

  test("only the newest are kept, with nothing in the file but versions, times and the ending", () => {
    for (let i = 0; i < TIMINGS_KEPT + 3; i++) timeUpdate(`1.0.0.${i}`, "person").end("canceled", null);
    const kept = loadTimings();
    expect(kept).toHaveLength(TIMINGS_KEPT);
    expect(kept.at(-1)?.from).toBe(`1.0.0.${TIMINGS_KEPT + 2}`);
    const written = JSON.parse(readFileSync(join(dir, "contobot-update-timings.json"), "utf8"));
    expect(Object.keys(written[0]).sort()).toEqual(["by", "from", "outcome", "startedAt", "steps", "to", "totalMs"]);
  });
});
