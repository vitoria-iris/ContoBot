import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type AiTestState, aiTestTitle, aiTestWhy, aiTestWord } from "@contobot/client/lib/connection-test";
import { translator } from "./fixtures";

// The phone's card after a plan's sign-in (ADR 0059, addendum 2026-12-29): the web's rules and words, from the client.

const t = await translator("pt-BR");
const source = (name: string) => readFileSync(join(import.meta.dir, "../../src/features/ai", name), "utf8");

test("the words: all set only for an answer, a skipped test is not tested, a failure says why", () => {
  const skipped: AiTestState = { at: "none", until: "test" };
  expect(aiTestTitle(t, { at: "ok", ms: 2400 })).toBe("Tudo certo");
  expect(aiTestTitle(t, skipped)).toBe("Conectada, mas sem teste");
  expect(aiTestWord(t, skipped, "test")).toBe("Não testado");
  expect(aiTestWhy(t, "pt-BR", { at: "failed", step: "test", cause: "timeout" })).toBe(
    "A IA demorou demais para responder. Teste de novo.",
  );
});

test("every place a plan is connected shows the card, which keeps no rule of its own", () => {
  expect(source("AiTestCard.tsx")).toContain("useAiConnectionTest(");
  expect(source("AiTestCard.tsx")).toContain('t("connectAi.test.skip")');
  for (const place of ["ConnectAiSteps.tsx", "AccountAssignment.tsx"]) expect(source(place)).toContain("<AiTestCard");
});

test("the agent's face is glad only once its AI answered", () => {
  expect(source("ConnectAiSteps.tsx")).toContain("onAnswered={() => setAnswered(true)}");
  expect(source("ConnectAiSteps.tsx")).toContain('answered ? { expression: "happy" as const } : {}');
});
