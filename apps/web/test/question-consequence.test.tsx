import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { AgentQuestion, ArtifactDetail } from "@contobot/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ChoicesCard } from "@/components/blocks/ChoicesCard";
import { ADA_ID, createFakeApi, createFakeApiWithComputer, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const SEND = "Enviar agora";
const WAIT = "Esperar até segunda";
const LONG = "O e-mail sai para todos os clientes da carteira, com o boleto em anexo, e não dá para desfazer. ".repeat(
  2,
);
const NOTES: NonNullable<AgentQuestion["choiceNotes"]> = [
  { choice: SEND, consequence: LONG.trim() },
  { choice: WAIT, consequence: "Nada sai hoje.", recommended: true },
];

async function show(calm: boolean, question: Partial<AgentQuestion> = { choiceNotes: NOTES }) {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.showActivity = !calm;
  // Only this request waits here, so the dock above the composer shows it.
  state.messages = [];
  state.messages.push({
    id: "msg-q",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: "r-q",
    meta: {
      question: {
        id: "q-1",
        agentId: ADA_ID,
        channelId: ENG_ID,
        threadId: null,
        messageId: "msg-q",
        text: "Envio o aviso?",
        choices: [SEND, WAIT],
        status: "open",
        answer: null,
        answeredByUserId: null,
        explainable: true,
        ...question,
      },
    },
    createdAt: new Date().toISOString(),
  } as (typeof state.messages)[number]);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApiWithComputer(state) });
  await settle(5);
  await act(async () => r.sockets.last().open());
  await settle(2);
  return state;
}
const card = () => screen().getByRole("group", { name: "Pergunta de Ada" });
const rows = () => [...card().querySelectorAll<HTMLButtonElement>("[data-choice]")];
const sent = (state: Awaited<ReturnType<typeof show>>) =>
  state.calls.filter((c) => c.method.startsWith("questions.")).map((c) => [c.method, c.args[2]]);

describe.each([
  ["calm chat", true],
  ["the full card", false],
])("%s: choices with what they lead to and a recommendation", (_, calm) => {
  test("each shows its sentence whole, one has the mark in words, and a screen reader hears all three", async () => {
    await show(calm);
    const [send, wait] = rows();
    expect(send?.querySelector(".choice-note")?.textContent).toBe(LONG.trim());
    expect(send?.querySelector(".choice-mark")).toBeNull();
    expect(wait?.querySelector(".choice-mark")?.textContent).toBe("Recomendada");
    expect(within(card()).getByRole("button", { name: `${WAIT}. Recomendada. Nada sai hoje.` })).toBe(
      wait as HTMLButtonElement,
    );
    expect(within(card()).getByRole("button", { name: `${SEND}. ${LONG.trim()}` })).toBe(send as HTMLButtonElement);
  });

  test("the recommended one is not picked, focused or sent, and no button uses it", async () => {
    const state = await show(calm);
    expect(sent(state)).toEqual([]);
    for (const row of rows()) {
      expect(document.activeElement).not.toBe(row);
      expect([
        row.getAttribute("aria-pressed"),
        row.getAttribute("aria-checked"),
        row.hasAttribute("autofocus"),
      ]).toEqual([null, null, false]);
    }
    expect(within(card()).getAllByRole("button", { name: /Recomendada/ })).toHaveLength(1);
    // Enter and Space with the focus on the card itself pick nothing.
    await act(async () => {
      fireEvent.keyDown(card(), { key: "Enter" });
      fireEvent.keyDown(card(), { key: " " });
    });
    expect(sent(state)).toEqual([]);
  });

  test("a click and a number key send the choice's own words", async () => {
    const state = await show(calm);
    await click(rows()[0] as Element);
    await settle(4);
    expect(sent(state)).toEqual([["questions.answer", { choice: SEND }]]);
    cleanup();
    const again = await show(calm);
    await act(async () => fireEvent.keyDown(rows()[0] as Element, { key: "2" }));
    await settle(4);
    expect(sent(again)).toEqual([["questions.answer", { choice: WAIT }]]);
  });

  test("the dock above the composer offers them whole too, and presses the card's own choice", async () => {
    const state = await show(calm);
    const dock = [...document.querySelectorAll<HTMLButtonElement>(".ask-dock__option")];
    const wait = dock.find((b) => b.getAttribute("aria-label") === `${WAIT}. Recomendada. Nada sai hoje.`);
    expect(wait?.querySelector(".choice-note")?.textContent).toBe("Nada sai hoje.");
    expect(wait?.querySelector(".choice-mark")?.textContent).toBe("Recomendada");
    expect(dock.every((b) => !b.hasAttribute("aria-pressed") && document.activeElement !== b)).toBe(true);
    await click(wait as Element);
    await settle(4);
    expect(sent(state)).toEqual([["questions.answer", { choice: WAIT }]]);
  });

  test("I don't understand stands beside them and chooses nothing", async () => {
    const state = await show(calm);
    await click(within(card()).getByRole("button", { name: "Não entendi" }));
    await settle(4);
    expect(sent(state).map(([method]) => method)).toEqual(["questions.explain"]);
    expect(card().querySelector(".choice-note, .choice-mark")).toBeNull();
  });

  test("the old format is drawn as before, and two recommended show no mark", async () => {
    await show(calm, {});
    for (const row of rows()) {
      expect(row.querySelector(".choice-note, .choice-mark")).toBeNull();
      expect([row.hasAttribute("aria-label"), row.hasAttribute("data-noted")]).toEqual([false, false]);
    }
    expect(rows().map((r) => r.textContent?.replace(/^[A1B2]/, ""))).toEqual([SEND, WAIT]);
    cleanup();
    await show(calm, { choiceNotes: NOTES.map((n) => ({ ...n, recommended: true })) });
    expect(card().querySelector(".choice-mark")).toBeNull();
    expect(card().querySelectorAll(".choice-note")).toHaveLength(2);
  });
});

test("the inbox's card draws them too, and answers with the choice's own words", async () => {
  const state = seedState({
    notifications: [
      {
        id: "n-q",
        kind: "agent_question",
        waiting: true,
        actors: [{ type: "agent", id: ADA_ID }],
        count: 1,
        source: { channelId: ENG_ID, questionId: "q-1" },
        latest: { text: "Envio o aviso?", suggestions: [SEND, WAIT], choiceNotes: NOTES },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        readAt: null,
        doneAt: null,
        snoozedUntil: null,
      } as unknown as NonNullable<Parameters<typeof seedState>[0]>["notifications"] extends (infer N)[] | undefined
        ? N
        : never,
    ],
  });
  await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApiWithComputer(state) });
  await settle(6);
  const item = document.querySelector('[data-n="n-q"]') as HTMLElement;
  const wait = within(item).getByRole("button", { name: `${WAIT}. Recomendada. Nada sai hoje.` });
  expect(wait.querySelector(".choice-note")?.textContent).toBe("Nada sai hoje.");
});

test("the choice card marks one option, unpicked; two marked show none", async () => {
  const draw = async (both: boolean) => {
    const api = createFakeApi();
    api.artifacts.get = async (_orgId, id) =>
      ({
        id,
        title: "Envio",
        kind: "choices",
        createdBy: { type: "agent", id: ADA_ID },
        shownVersion: 1,
        content: {
          kind: "choices",
          questions: [
            {
              question: "Quando?",
              options: [
                { label: "Hoje", description: "Sai às 18h.", ...(both ? { recommended: true } : {}) },
                { label: "Amanhã", recommended: true },
              ],
            },
          ],
        },
      }) as unknown as ArtifactDetail;
    await renderPage(<ChoicesCard id="card-1" />, { api, org: true });
    await settle(6);
    return [...document.querySelectorAll<HTMLButtonElement>(".choices__option")];
  };
  const options = await draw(false);
  expect(options.map((o) => o.querySelector(".ac-chip")?.textContent ?? null)).toEqual([null, "Recomendada", null]);
  expect(options.map((o) => o.getAttribute("aria-pressed"))).toEqual(["false", "false", "false"]);
  cleanup();
  expect((await draw(true)).some((o) => o.querySelector(".ac-chip"))).toBe(false);
});
