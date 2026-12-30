import { describe, expect, test } from "bun:test";
import { choiceRows } from "@contobot/client/lib/agent-questions";
import { questionOf } from "../../src/features/chat/logic";

const read = (file: string) => Bun.file(new URL(`../../src/features/${file}`, import.meta.url).pathname).text();
const cards = await read("chat/cards.tsx");
const question = cards.slice(cards.indexOf("export function QuestionCard("), cards.indexOf("// ── Thread link"));

const base = { id: "q", agentId: "a", text: "Envio?", status: "open", choices: ["Enviar", "Esperar"] };
const notes = [{ choice: "Esperar", consequence: "Nada sai hoje.", recommended: true }];

describe("choices with what they lead to, on the phone (docs/adr/doug-0246-choices-with-consequences.md)", () => {
  test("the message's question brings them; the old format is only its choices", () => {
    const q = questionOf({ question: { ...base, choiceNotes: notes } });
    expect(q?.choices).toEqual(["Enviar", "Esperar"]);
    expect(choiceRows(q?.choices, q?.choiceNotes)).toEqual([
      { label: "Enviar" },
      { label: "Esperar", consequence: "Nada sai hoje.", recommended: true },
    ]);
    const old = questionOf({ question: base });
    expect(old && "choiceNotes" in old).toBe(false);
    expect(choiceRows(old?.choices, old?.choiceNotes)).toEqual([{ label: "Enviar" }, { label: "Esperar" }]);
    expect(questionOf({ question: { ...base, choiceNotes: "x" } })?.choiceNotes).toBeUndefined();
  });

  test("both looks draw them, say them to a screen reader and send the choice's own words", () => {
    expect(question.match(/<ChoiceWords row=\{row\}/g)?.length).toBe(2);
    expect(question.match(/\{row\.consequence\}/g)?.length).toBe(2);
    expect(question.match(/accessibilityLabel=\{choiceSpoken\(row, t\("question\.recommended"\)\)/g)?.length).toBe(2);
    expect(question).toContain("answer({ choice: row.label })");
    expect(question).toContain("onPick(row.label)");
  });

  test("a recommended choice is a mark alone: picked only by a tap", () => {
    const mark = question.slice(
      question.indexOf("function ChoiceWords("),
      question.indexOf("An open question in calm"),
    );
    expect(mark).toContain('<Chip label={t("question.recommended")} />');
    // Its state never comes from the recommendation.
    expect(question.replace(mark, "")).not.toContain("recommended)");
    expect(question).toContain("useState<string | null>(null)");
  });

  test("the island and the choice card draw them too", async () => {
    const island = await read("island/NoticeIsland.tsx");
    expect(island).toContain("note={s.consequence}");
    expect(island).toContain('spoken={choiceSpoken(s, t("question.recommended"))}');
    expect(island).toContain("answer(s.label, true)");
    const choices = await read("blocks/ChoicesCard.tsx");
    expect(choices).toContain('{advised === i ? <Chip label={t("question.recommended")} /> : null}');
  });
});
