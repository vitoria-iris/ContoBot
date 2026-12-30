import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { keys } from "../api/keys";
import type { AiConnectionTest, AiConnectionTestInput, AiTestStep } from "../api/types";

import { errorText } from "./errors";
import { usageWhen } from "./plan-usage";

/*
 * The card that follows a sign-in, on the web and the phone (ADR 0059, addendum 2026-12-29): computer, program,
 * sign-in and test. "All set" is said only for a real answer. A skipped test is said as not tested, never as passed.
 */

export const AI_TEST_STEPS: readonly AiTestStep[] = ["computer", "program", "login", "test"];

/** `none`: skipped, "Test now" is offered. `until`: the first step no answer vouches for. */
export type AiTestState =
  | { at: "running"; from: AiTestStep }
  | { at: "ok"; ms: number }
  | { at: "failed"; step: AiTestStep; cause: string; resetsAt?: string; error?: unknown }
  | { at: "none"; until: AiTestStep };

export type AiTestMark = "done" | "running" | "failed" | "waiting" | "untested";

/** How one step shows. The steps before the one being asked (or that failed) already passed. */
export function aiTestMark(state: AiTestState, step: AiTestStep): AiTestMark {
  if (state.at === "ok") return "done";
  const here = state.at === "running" ? state.from : state.at === "failed" ? state.step : state.until;
  const gap = AI_TEST_STEPS.indexOf(step) - AI_TEST_STEPS.indexOf(here);
  if (gap < 0) return "done";
  if (state.at === "none") return "untested";
  if (gap > 0) return "waiting";
  return state.at;
}

/** A step's word at its row's end. */
export function aiTestWord(t: TFunction, state: AiTestState, step: AiTestStep): string {
  const mark = aiTestMark(state, step);
  if (step === "test" && state.at === "ok") return t("connectAi.test.answered", { seconds: secondsOf(state.ms) });
  if (step === "test" && mark === "running") return t("connectAi.test.asking");
  return t(`connectAi.test.mark.${mark}`);
}

const secondsOf = (ms: number) => Math.max(1, Math.round(ms / 1000));

const CAUSES = [
  "no_computer",
  "offline",
  "paused",
  "as_root",
  "runner_old",
  "busy",
  "missing",
  "off",
  "signed_out",
  "refused",
  "not_served",
  "limit",
  "cap",
  "hold",
  "policy",
  "billing",
  "model",
  "network",
  "provider",
  "timeout",
  "empty",
  "unknown",
  "no_reply",
] as const;
type Cause = (typeof CAUSES)[number];

/** Why it stopped, in plain words. A cause a newer server names reads as unknown. */
export function aiTestWhy(
  t: TFunction,
  locale: string,
  state: Extract<AiTestState, { at: "failed" }>,
  now = new Date(),
): string {
  if (state.error !== undefined) return errorText(t, state.error);
  const cause: Cause = CAUSES.find((c) => c === state.cause) ?? "unknown";
  if ((cause === "limit" || cause === "cap") && state.resetsAt && Date.parse(state.resetsAt) > now.getTime())
    return t(`connectAi.test.why.${cause}Until`, { when: usageWhen(t, locale, state.resetsAt, now) });
  return t(`connectAi.test.why.${cause}`);
}

export const aiTestTitle = (t: TFunction, state: AiTestState) => t(`connectAi.test.title.${state.at}`);

/**
 * The failed step's own way out: `signIn` (the same account once more), `install` (the program), else the step asked
 * again (`again`). `account`: a sign-in made here, which can be made again.
 */
export function aiTestFix(
  state: Extract<AiTestState, { at: "failed" }>,
  has: { account: boolean; installs: boolean },
): "signIn" | "install" | "again" {
  if (state.step === "login" && state.cause !== "not_served" && has.account) return "signIn";
  if (state.step === "program" && state.cause === "missing" && has.installs) return "install";
  return "again";
}

/** The button that asks the step again. */
export const aiTestAgain = (t: TFunction, step: AiTestStep) =>
  t(step === "test" ? "connectAi.test.again" : "connectAi.test.check");

/**
 * One connection's test. It asks by itself as the card shows (the sign-in just ended), `skip` stops it on the
 * computer too, and `run(step)` asks again from the step that failed. Leaving the card stops it as `skip` does.
 */
export function useAiConnectionTest(orgId: string, input: AiConnectionTestInput) {
  const api = useApi();
  const qc = useQueryClient();
  const [state, setState] = useState<AiTestState>({ at: "running", from: "test" });
  const asking = useRef<AbortController | null>(null);
  const asked = useRef(input);
  useEffect(() => {
    asked.current = input;
  });
  const run = useCallback(
    async (from: AiTestStep) => {
      asking.current?.abort();
      const mine = new AbortController();
      asking.current = mine;
      setState({ at: "running", from });
      const next = await api.machines.testAi(orgId, asked.current, mine.signal).then(resultState, failedState);
      // Skipped, asked again or gone meanwhile: this answer is nobody's.
      if (mine.signal.aborted) return;
      asking.current = null;
      setState(next);
      // What it found (a sign-in refused, a limit, the plan's use) shows wherever the account does.
      for (const key of [keys.aiAccounts(orgId), keys.aiStatus(orgId), keys.planUsage(orgId)])
        void qc.invalidateQueries({ queryKey: key });
    },
    [api, qc, orgId],
  );
  useEffect(() => {
    // A tick later: a card replaced at once by the screen that follows it asks nothing.
    const timer = setTimeout(() => void run("test"), 0);
    return () => {
      clearTimeout(timer);
      asking.current?.abort();
    };
  }, [run]);
  const skip = useCallback(() => {
    asking.current?.abort();
    asking.current = null;
    setState((s) =>
      s.at === "running" ? { at: "none", until: s.from } : s.at === "failed" ? { at: "none", until: s.step } : s,
    );
  }, []);
  return { state, run, skip };
}

const resultState = (result: AiConnectionTest): AiTestState =>
  result.ok
    ? { at: "ok", ms: result.ms }
    : {
        at: "failed",
        step: result.step,
        cause: result.cause,
        ...(result.resetsAt ? { resetsAt: result.resetsAt } : {}),
      };

function failedState(error: unknown): AiTestState {
  // A server older than the app has no test to run: not tested, and nothing went wrong.
  if (error instanceof ApiError && error.status === 404 && error.code === "not_found")
    return { at: "none", until: "test" };
  if (error instanceof ApiError) return { at: "failed", step: "test", cause: "unknown", error };
  return { at: "failed", step: "test", cause: "no_reply" };
}
