import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { schema } from "@contobot/db";
import type { ModelRequest } from "@contobot/providers";
import {
  answerQuestion,
  choicesText,
  drainOutbox,
  explainQuestion,
  listMessages,
  postPersonMessage,
  questionView,
  validateContent,
} from "../src";
import { CONSEQUENCE_MAX_CHARS, choiceNotesOf } from "../src/choice-notes";
import { listNotifications } from "../src/notifications";
import { type Fixture, setup } from "./fixtures";

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const CHOICES = ["Enviar agora", "Esperar até segunda"];
const NOTES = [
  { choice: "Enviar agora", consequence: "O e-mail sai para 40 clientes e não dá para desfazer." },
  { choice: "Esperar até segunda", consequence: "Nada sai hoje.", recommended: true as const },
];

describe("what an agent adds to a question's choices", () => {
  test("kept in the choices' order and exact words; nothing added is null", () => {
    expect(choiceNotesOf([...NOTES].reverse(), CHOICES)).toEqual({ notes: NOTES });
    expect(choiceNotesOf([{ choice: " enviar AGORA ", consequence: " Sai \n já. " }], CHOICES)).toEqual({
      notes: [{ choice: "Enviar agora", consequence: "Sai já." }],
    });
    for (const nothing of [
      undefined,
      null,
      [],
      "x",
      [{ choice: "Enviar agora", consequence: " ", recommended: false }],
    ])
      expect(choiceNotesOf(nothing, CHOICES)).toEqual({ notes: null });
  });

  test("one recommended keeps its mark; with two, none does and the consequences stay", () => {
    expect(choiceNotesOf([{ choice: "Enviar agora", recommended: true }], CHOICES).notes).toEqual([
      { choice: "Enviar agora", recommended: true },
    ]);
    const both = NOTES.map((n) => ({ ...n, recommended: true }));
    expect(choiceNotesOf(both, CHOICES).notes).toEqual(
      NOTES.map(({ choice, consequence }) => ({ choice, consequence })),
    );
    const bare = CHOICES.map((choice) => ({ choice, recommended: true }));
    expect(choiceNotesOf(bare, CHOICES)).toEqual({ notes: null });
    // The same choice said twice is one recommendation.
    const twice = [
      { choice: "Enviar agora", recommended: true },
      { choice: "Enviar agora", consequence: "Sai já.", recommended: true },
    ];
    expect(choiceNotesOf(twice, CHOICES).notes).toEqual([
      { choice: "Enviar agora", consequence: "Sai já.", recommended: true },
    ]);
  });

  test("a note on something that isn't a choice is named, not lost", () => {
    expect(choiceNotesOf([{ choice: "Apagar", consequence: "Some tudo." }], CHOICES)).toEqual({
      notes: null,
      unknown: "Apagar",
    });
  });
});

const WHY = "I need a person's answer before I go on: this decides what I change next.";
const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

/** A run that asks once with `input`; what it hears back is its reply. */
async function ask(input: Record<string, unknown>) {
  const heard: string[] = [];
  f = await setup({
    askUser: true,
    reply: (req) => {
      const last = lastText(req);
      if (last.includes("tool_result")) {
        heard.push(last);
        return { chunks: ["Certo."] };
      }
      return { chunks: [], toolUses: [{ name: "ask_user", input: { why: WHY, ...input } }] };
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev avisa" });
  await drainOutbox(f.db, f.handlers);
  const [q] = await f.db.select().from(schema.agentQuestions);
  return { q, heard };
}

describe("ask_user with consequences and a recommendation", () => {
  test("the card and the inbox carry them beside plain choices, and the agent hears the choice's own words", async () => {
    const { q, heard } = await ask({ question: "Envio o aviso?", choices: CHOICES, choice_notes: NOTES });
    expect(q).toMatchObject({ choices: CHOICES, choiceNotes: NOTES, status: "open", answer: null });
    const card = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).find((m) => m.id === q?.messageId);
    // `choices` is still a list of words: what an app from before reads (packages/client/test/choice-rows.test.ts).
    expect(card?.meta.question).toMatchObject({ choices: CHOICES, choiceNotes: NOTES, status: "open", answer: null });
    const inbox = await listNotifications({ db: f.db }, f.owner.id, f.org.id, {});
    const notice = inbox.items.find((n) => n.kind === "agent_question");
    expect(notice?.latest).toMatchObject({ suggestions: CHOICES, choiceNotes: NOTES });

    await answerQuestion({ db: f.db }, f.owner.id, f.org.id, q?.id ?? "", { choice: "Enviar agora" });
    await drainOutbox(f.db, f.handlers);
    expect(heard.at(-1)).toContain("The person answered: Enviar agora");
    expect(heard.at(-1)).not.toContain("40 clientes");
    expect(heard.at(-1)).not.toContain("recommend");
  });

  test("I don't understand works on it as on any other: nothing is chosen, the recommended one neither", async () => {
    const { q } = await ask({ question: "Envio o aviso?", choices: CHOICES, choice_notes: NOTES });
    const closed = await explainQuestion({ db: f.db }, f.owner.id, f.org.id, q?.id ?? "");
    expect(closed).toMatchObject({ unclear: true, answer: null, choiceNotes: NOTES });
  });

  test("without them it is the question it was, and one stored before reads the same", async () => {
    const { q } = await ask({ question: "Envio o aviso?", choices: CHOICES });
    if (!q) throw new Error("not asked");
    expect(q.choiceNotes).toBeNull();
    expect("choiceNotes" in questionView(q)).toBe(false);
    const { answer } = await answerQuestion({ db: f.db }, f.owner.id, f.org.id, q.id, { choice: CHOICES[1] });
    expect(answer).toBe("Esperar até segunda");
  });

  test("a consequence for no choice, or one too long, goes back to the agent and posts no card", async () => {
    const stray = await ask({
      question: "Envio o aviso?",
      choices: CHOICES,
      choice_notes: [{ choice: "Cancelar", consequence: "Nada sai." }],
    });
    expect(stray.q).toBeUndefined();
    expect(stray.heard[0]).toContain("Cancelar");
    await f.close();
    const long = await ask({
      question: "Envio o aviso?",
      choices: CHOICES,
      choice_notes: [{ choice: "Enviar agora", consequence: "a".repeat(CONSEQUENCE_MAX_CHARS + 1) }],
    });
    expect(long.q).toBeUndefined();
    expect(long.heard[0]).toContain("too long");
  });

  test("the agent is told when to use each, and that nothing is picked for the person", async () => {
    await ask({ question: "Envio o aviso?", choices: CHOICES });
    const tool = f.provider.calls[0]?.request.tools?.find((t) => t.name === "ask_user");
    const said = JSON.stringify(tool?.inputSchema);
    expect(said).toContain("Leave it out when the choices speak for themselves");
    expect(said).toContain("sensitive");
    expect(said).toContain("only with a real reason");
    expect(said).toContain("nothing is picked for them");
    // The simple format is still the format.
    expect((tool?.inputSchema as { required?: string[] } | undefined)?.required).not.toContain("choice_notes");
  });
});

describe("a recommendation on the choice card (ask_choices)", () => {
  const options = [{ label: "Hoje", description: "Sai às 18h", recommended: true }, { label: "Amanhã" }];
  test("one per question is kept, two are none, and the text for models says it", () => {
    const card = validateContent({ kind: "choices", questions: [{ question: "Quando?", options }] });
    if (card.kind !== "choices") throw new Error("not a choice card");
    expect(card.questions[0]?.options).toEqual([
      { label: "Hoje", description: "Sai às 18h", recommended: true },
      { label: "Amanhã" },
    ]);
    expect(choicesText(card.questions)).toContain("A. Hoje [recommended] (Sai às 18h)");
    const both = options.map((o) => ({ ...o, recommended: true }));
    expect(validateContent({ kind: "choices", questions: [{ question: "Quando?", options: both }] })).toEqual({
      kind: "choices",
      questions: [
        { question: "Quando?", options: [{ label: "Hoje", description: "Sai às 18h" }, { label: "Amanhã" }] },
      ],
    });
  });
});
