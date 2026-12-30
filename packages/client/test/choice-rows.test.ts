import { describe, expect, test } from "bun:test";
import type { AgentQuestion, AppNotification } from "../src";
import { choiceRows, choiceSpoken } from "../src/lib/agent-questions";
import { recommendedOption } from "../src/lib/choices";
import { quickReply } from "../src/lib/notifications";

const CHOICES = ["Enviar agora", "Esperar"];
const NOTES = [
  { choice: "Esperar", consequence: "Nada sai hoje.", recommended: true as const },
  { choice: "Enviar agora", consequence: "Sai para 40 clientes." },
];

describe("a question's choices with what the agent added", () => {
  test("each note goes to its own choice, whatever their order", () => {
    expect(choiceRows(CHOICES, NOTES)).toEqual([
      { label: "Enviar agora", consequence: "Sai para 40 clientes." },
      { label: "Esperar", consequence: "Nada sai hoje.", recommended: true },
    ]);
  });

  test("the old format is only its choices, and so is a malformed one", () => {
    const plain = [{ label: "Enviar agora" }, { label: "Esperar" }];
    expect(choiceRows(CHOICES)).toEqual(plain);
    for (const bad of [null, "x", {}, [null], [{ consequence: "Sem dono." }], [{ choice: "Outra", recommended: true }]])
      expect(choiceRows(CHOICES, bad as unknown as typeof NOTES)).toEqual(plain);
    expect(choiceRows(null, NOTES)).toEqual([]);
  });

  test("more than one recommended: none keeps the mark", () => {
    const both = NOTES.map((n) => ({ ...n, recommended: true as const }));
    expect(choiceRows(CHOICES, both).some((r) => r.recommended)).toBe(false);
    const option = (label: string, recommended?: true) => ({ label, ...(recommended ? { recommended } : {}) });
    const q = (...options: ReturnType<typeof option>[]) => ({ question: "Quando?", options });
    expect(recommendedOption(q(option("Hoje"), option("Amanhã", true)))).toBe(1);
    expect(recommendedOption(q(option("Hoje", true), option("Amanhã", true)))).toBeNull();
    expect(recommendedOption(q(option("Hoje"), option("Amanhã")))).toBeNull();
  });

  test("a screen reader hears the choice, the recommendation and the consequence as sentences", () => {
    const [send, wait] = choiceRows(CHOICES, NOTES);
    expect(choiceSpoken(wait ?? { label: "" }, "Recomendada")).toBe("Esperar. Recomendada. Nada sai hoje.");
    expect(choiceSpoken(send ?? { label: "" }, "Recomendada")).toBe("Enviar agora. Sai para 40 clientes.");
    expect(choiceSpoken({ label: "Esperar" }, "Recomendada")).toBeUndefined();
  });

  test("the notice islands get the same rows, plain ones from an older server", () => {
    const notice = (latest: object) =>
      ({ kind: "agent_question", source: { questionId: "q", channelId: "c" }, latest }) as unknown as AppNotification;
    expect(quickReply(notice({ suggestions: CHOICES, choiceNotes: NOTES }), false).suggestions).toEqual(
      choiceRows(CHOICES, NOTES),
    );
    expect(quickReply(notice({ suggestions: CHOICES }), false).suggestions).toEqual(choiceRows(CHOICES));
    expect(quickReply(notice({ suggestions: CHOICES, choiceNotes: NOTES }), true).suggestions).toEqual([]);
  });
});

/**
 * How the phone apps already installed read a question (`questionOf` at 4d10dcb998, before `choiceNotes`): any choice
 * that isn't a string is dropped, so the choices may never become objects.
 */
function installedAppReads(raw: Record<string, unknown>) {
  const choices = Array.isArray(raw.choices)
    ? raw.choices.filter((c): c is string => typeof c === "string" && !!c)
    : [];
  return { text: raw.text, choices: choices.length > 0 ? choices : null, status: raw.status };
}

test("an app installed before reads the new question as it always did", () => {
  const sent = {
    id: "q",
    agentId: "a",
    channelId: "c",
    threadId: null,
    messageId: null,
    text: "Envio?",
    choices: CHOICES,
    choiceNotes: NOTES,
    status: "open",
    answer: null,
    answeredByUserId: null,
  } satisfies AgentQuestion;
  expect(installedAppReads(JSON.parse(JSON.stringify(sent)))).toEqual({
    text: "Envio?",
    choices: CHOICES,
    status: "open",
  });
});
