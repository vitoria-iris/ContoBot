import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import {
  AI_TEST_STEPS,
  type AiTestState,
  aiTestFix,
  aiTestMark,
  aiTestTitle,
  aiTestWhy,
  aiTestWord,
} from "../src/lib/connection-test";

const t = ((key: string, o?: Record<string, unknown>) => (o ? `${key}${JSON.stringify(o)}` : key)) as TFunction;
const marks = (state: AiTestState) => AI_TEST_STEPS.map((step) => aiTestMark(state, step));
const failed = (step: (typeof AI_TEST_STEPS)[number], cause: string, resetsAt?: string) =>
  ({ at: "failed", step, cause, ...(resetsAt ? { resetsAt } : {}) }) as const;

describe("the card after a sign-in (ADR 0059, addendum 2026-12-29)", () => {
  test("the test is done only for a real answer", () => {
    expect(marks({ at: "running", from: "test" })).toEqual(["done", "done", "done", "running"]);
    expect(marks({ at: "ok", ms: 2400 })).toEqual(["done", "done", "done", "done"]);
    expect(aiTestWord(t, { at: "ok", ms: 2400 }, "test")).toBe('connectAi.test.answered{"seconds":2}');
    expect(aiTestWord(t, { at: "ok", ms: 80 }, "test")).toBe('connectAi.test.answered{"seconds":1}');
  });

  test("skipped is not tested, with its own title, and what never passed is not said as ready", () => {
    const skipped: AiTestState = { at: "none", until: "test" };
    expect(marks(skipped)).toEqual(["done", "done", "done", "untested"]);
    expect(aiTestTitle(t, skipped)).toBe("connectAi.test.title.none");
    expect(marks({ at: "none", until: "computer" })).toEqual(["untested", "untested", "untested", "untested"]);
  });

  test("a failure marks its own step; asked again, it goes on from there", () => {
    expect(marks(failed("program", "missing"))).toEqual(["done", "failed", "waiting", "waiting"]);
    expect(marks({ at: "running", from: "program" })).toEqual(["done", "running", "waiting", "waiting"]);
  });

  test("each failed step has its own way out", () => {
    const has = { account: true, installs: true };
    expect(aiTestFix(failed("computer", "offline"), has)).toBe("again");
    expect(aiTestFix(failed("program", "missing"), has)).toBe("install");
    expect(aiTestFix(failed("program", "missing"), { ...has, installs: false })).toBe("again");
    expect(aiTestFix(failed("program", "off"), has)).toBe("again");
    expect(aiTestFix(failed("login", "refused"), has)).toBe("signIn");
    expect(aiTestFix(failed("login", "signed_out"), { ...has, account: false })).toBe("again");
    expect(aiTestFix(failed("login", "not_served"), has)).toBe("again");
    expect(aiTestFix(failed("test", "timeout"), has)).toBe("again");
  });

  test("the cause in plain words: a limit says when it ends while that is ahead, a newer server's cause is unknown", () => {
    const now = new Date("2026-12-29T12:00:00Z");
    expect(aiTestWhy(t, "pt-BR", failed("test", "limit", "2026-12-29T18:00:00Z"), now)).toStartWith(
      "connectAi.test.why.limitUntil",
    );
    expect(aiTestWhy(t, "pt-BR", failed("test", "limit", "2026-12-29T09:00:00Z"), now)).toBe(
      "connectAi.test.why.limit",
    );
    expect(aiTestWhy(t, "pt-BR", failed("test", "cap"), now)).toBe("connectAi.test.why.cap");
    expect(aiTestWhy(t, "pt-BR", failed("computer", "as_root"), now)).toBe("connectAi.test.why.as_root");
    expect(aiTestWhy(t, "pt-BR", failed("test", "sunspots"), now)).toBe("connectAi.test.why.unknown");
  });
});
