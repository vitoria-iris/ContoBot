import { describe, expect, test } from "bun:test";
import { questionOf } from "../../src/features/chat/logic";

const cards = await Bun.file(new URL("../../src/features/chat/cards.tsx", import.meta.url).pathname).text();
const question = cards.slice(cards.indexOf("export function QuestionCard("), cards.indexOf("// ── Thread link"));

describe("I don't understand, on the phone (docs/adr/doug-0243-explain-a-question.md)", () => {
  test("the card reads that the server takes it, and that someone asked for it", () => {
    const base = { id: "q", agentId: "a", text: "Qual ambiente?", status: "open" };
    expect(questionOf({ question: { ...base, explainable: true } })?.explainable).toBe(true);
    expect(questionOf({ question: base })?.explainable).toBeUndefined();
    const closed = questionOf({ question: { ...base, status: "answered", unclear: true, answeredByUserId: "u" } });
    expect(closed).toMatchObject({ status: "answered", unclear: true, answer: null });
  });

  test("the button sends its own call, never an answer or a skip, and only once", () => {
    const explain = question.slice(question.indexOf("const explain = () =>"), question.indexOf("const busy ="));
    expect(explain).toContain("if (explainSent.current) return;");
    expect(explain).toContain(".explain(orgId, q.id)");
    expect(explain).not.toContain(".answer(");
    expect(explain).not.toContain(".dismiss(");
    expect(question).toContain("const busy = picking !== null || skipping || explaining;");
  });

  test("both looks show it, and the reason, only while the question waits", () => {
    expect(question).toContain("const explainButton = q.explainable ? (");
    expect(question.match(/\{explainButton\}/g)?.length).toBe(2);
    // For someone else, calm chat and the full card.
    expect(question.match(/(notice|reason)=\{reason\}/g)?.length).toBe(3);
    const answered = question.slice(question.indexOf('if (q.status === "answered")'), question.indexOf("const why ="));
    expect(answered).toContain('t("question.explainingByYou")');
    expect(answered).not.toContain("reason");
  });
});
