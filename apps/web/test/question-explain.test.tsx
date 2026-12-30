import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { AgentQuestion } from "@contobot/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApiWithComputer, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const WHY = "O estorno sai da conta da loja e não dá para desfazer depois.";

/** A conversation with one question of Ada's, in calm chat (the default look) or with every step shown. */
async function show({
  calm = true,
  why = WHY as unknown,
  question = {} as Partial<AgentQuestion>,
  before = (_: ReturnType<typeof seedState>) => {},
}) {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.showActivity = !calm;
  const asked = {
    id: "q-why",
    agentId: ADA_ID,
    channelId: ENG_ID,
    threadId: null,
    messageId: "msg-q-why",
    text: "Posso fazer o estorno do pedido?",
    choices: ["Sim, pode fazer", "Ainda não"],
    status: "open",
    answer: null,
    answeredByUserId: null,
    explainable: true,
    ...question,
  };
  state.messages.push({
    id: "msg-q-why",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: "r-q-why",
    meta: { question: asked, ...(why === null ? {} : { why }) },
    createdAt: new Date().toISOString(),
  } as (typeof state.messages)[number]);
  before(state);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApiWithComputer(state) });
  await settle(5);
  await act(async () => r.sockets.last().open());
  await settle(2);
  return state;
}
const card = () => screen().getByRole("group", { name: "Pergunta de Ada" });
const unclear = () => within(card()).queryByRole("button", { name: "Não entendi" });
const calls = (state: Awaited<ReturnType<typeof show>>, method: string) =>
  state.calls.filter((c) => c.method === method);

describe.each([
  ["calm chat", true],
  ["the full card", false],
])("%s: I don't understand (docs/adr/doug-0243-explain-a-question.md)", (_, calm) => {
  test("one click asks for the explanation, answers and skips nothing, and the card says so", async () => {
    const state = await show({ calm });
    await click(unclear() as Element);
    await settle(4);
    expect(calls(state, "questions.explain").map((c) => c.args)).toEqual([[ORG_ID, "q-why"]]);
    expect([...calls(state, "questions.answer"), ...calls(state, "questions.dismiss")]).toEqual([]);
    expect(card().textContent).toContain("Você pediu uma explicação.");
    expect(card().textContent).not.toContain("pulou");
    // Closed: nothing left to press, and the reason leaves with the buttons.
    for (const name of ["Não entendi", "Pular", "Outra resposta", /Sim, pode fazer/])
      expect(within(card()).queryByRole("button", { name })).toBeNull();
    expect(card().textContent).not.toContain(WHY);
  });

  test("a double click sends it once, and nothing else can be pressed meanwhile", async () => {
    let go = () => {};
    const state = await show({
      calm,
      before: (s) => {
        s.answerHold = new Promise<void>((resolve) => {
          go = resolve;
        });
      },
    });
    const button = unclear() as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await click(button);
    await click(within(card()).getByRole("button", { name: /Sim, pode fazer/ }));
    go();
    await settle(4);
    expect(calls(state, "questions.explain")).toHaveLength(1);
    expect(calls(state, "questions.answer")).toEqual([]);
  });

  test("someone answered first: the card closes and says so", async () => {
    await show({
      calm,
      before: (s) => {
        s.answeredElsewhere = new Set(["q-why"]);
      },
    });
    await click(unclear() as Element);
    await settle(4);
    expect(card().textContent).toContain("Esta pergunta já foi respondida ou encerrada.");
  });

  test("a server from before, and a question for someone else, show no button", async () => {
    await show({ calm, question: { explainable: undefined } });
    expect(unclear()).toBeNull();
    cleanup();
    await show({ calm, question: { requestedForUserId: "someone-else" } });
    expect(unclear()).toBeNull();
  });

  test("the reason is one quiet line, and leaves when it is empty or says the question again", async () => {
    await show({ calm });
    expect(card().querySelector(".q-card__why, .rq__reason")?.textContent).toBe(WHY);
    for (const why of [null, "", "Preciso saber se posso fazer o estorno do pedido."]) {
      cleanup();
      await show({ calm, why });
      expect(card().querySelector(".q-card__why, .rq__reason")).toBeNull();
    }
  });
});

test("someone else asked for the explanation: the closed card says who", async () => {
  await show({
    question: { status: "answered", unclear: true, answeredByUserId: "user-unknown", explainable: undefined },
    before: (s) => {
      const other = s.members?.find((m) => m.userId !== s.me?.user.id);
      const q = s.messages.at(-1)?.meta?.question as AgentQuestion;
      q.answeredByUserId = other?.userId ?? null;
    },
  });
  expect(card().textContent).toMatch(/\p{L}+ pediu uma explicação\./u);
  expect(card().textContent).not.toContain("Você pediu");
});
