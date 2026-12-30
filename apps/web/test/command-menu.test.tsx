import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { SearchHit } from "@contobot/client";
import { SEARCH_WAIT_MS } from "@contobot/client/lib/use-settled";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { KEPT_AWAY, onScreen } from "@/chat/on-screen";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * The palette's latest conversations and found messages (F-067): it opens on up to five conversations, finds up to
 * five messages once the person stops typing, and opens the picked one at itself. Asking an agent stays as it was.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const last = (id: string, minutes: number) => ({
  id: `last-${id}`,
  preview: "oi",
  authorId: "u-joao",
  authorName: "João",
  createdAt: minutesAgo(minutes),
  authorType: "person" as const,
});

/** #general just spoken in, #eng before it, five more channels older still, one I'm not in, and Ada's DM. */
function busy(): FakeState {
  const state = seedState();
  const [eng, general] = state.channels;
  if (!eng || !general) throw new Error("the seed has two channels");
  const room = (n: number) => ({
    ...general,
    id: `c-old-${n}`,
    name: `antigo-${n}`,
    lastMessage: last(`o${n}`, 900 + n),
  });
  state.channels = [
    { ...eng, lastMessage: last("eng", 30) },
    { ...general, lastMessage: last("general", 2) },
    ...[1, 2, 3, 4, 5].map(room),
    { ...general, id: "c-out", name: "de-fora", isMember: false, lastMessage: last("out", 1) },
  ];
  state.dms = [{ channelId: "dm-ada", with: { type: "agent", id: ADA_ID, name: "Ada", handle: "ada" } }];
  state.messages.push({
    id: "m-dm",
    channelId: "dm-ada",
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "o relatório ficou pronto",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: minutesAgo(10),
  });
  return state;
}

const input = () => screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" }) as HTMLInputElement;
const list = () => screen().getByRole("listbox", { name: "Resultados" });
/** The rows under one heading, in order, by their words. */
const under = (heading: string) => {
  const rows: string[] = [];
  let here = false;
  for (const row of list().children) {
    const title = row.querySelector(".ac-menu__heading");
    if (title) here = title.textContent === heading;
    if (here) rows.push(row.querySelector('[role="option"]')?.textContent ?? "");
  }
  return rows;
};
const type = (value: string) => act(async () => void fireEvent.change(input(), { target: { value } }));
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const press = () => act(async () => void fireEvent.keyDown(window, { key: "k", metaKey: true }));

async function open(state = busy(), api = createFakeApi(state), at = `/org/${ORG_ID}/members`) {
  const r = await renderApp(at, { api });
  await settle(6);
  await press();
  await waitFor(() => expect(input()).toBeTruthy(), { timeout: 5000 });
  await settle(3);
  return { ...r, api, state };
}

const hit = (n: number, over: Partial<SearchHit> = {}): SearchHit => ({
  kind: "message",
  sourceId: `h-${n}`,
  channelIds: [ENG_ID],
  title: "João",
  snippet: `deploy número ${n}`,
  score: 1,
  createdAt: minutesAgo(n),
  messageId: `h-${n}`,
  threadId: null,
  author: { type: "person", id: "u-joao", name: "João" },
  ...over,
});

describe("the palette's latest conversations", () => {
  test("it opens on five, newest first, only the ones I'm in, each once", async () => {
    await open();
    const recent = under("Recentes");
    expect(recent).toHaveLength(5);
    expect(recent[0]).toContain("#general");
    expect(recent[1]).toContain("Ada");
    expect(recent[2]).toContain("#eng");
    expect(recent[3]).toContain("#antigo-1");
    expect(recent.join()).not.toContain("de-fora");
    expect(within(list()).getAllByText("#general")).toHaveLength(1);
  });

  test("typing takes them away and finds the same conversation in its own place", async () => {
    await open();
    await type("general");
    expect(under("Recentes")).toEqual([]);
    expect(under("Ir para")[0]).toContain("#general");
  });

  test("Enter opens the first one, the arrows go on to the next", async () => {
    const { router } = await open();
    await act(async () => void fireEvent.keyDown(input(), { key: "ArrowDown" }));
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter" }));
    await settle(3);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
  });

  test("none yet: no heading, the palette as it was", async () => {
    await open(seedState());
    expect(under("Recentes")).toEqual([]);
    expect(under("Ir para")[0]).toContain("#eng");
  });
});

describe("the palette's messages", () => {
  test("nothing is asked per key: one search, for messages, once the person stops", async () => {
    const { state } = await open();
    for (const q of ["l", "lo", "log", "login"]) await type(q);
    const asked = () => state.calls.filter((c) => c.method === "search.query").map((c) => c.args[1]);
    expect(asked()).toEqual([]);
    await wait(SEARCH_WAIT_MS + 60);
    await settle(3);
    expect(asked()).toEqual([expect.objectContaining({ q: "login", kinds: ["message"] })]);
    const [row] = under("Mensagens");
    expect(row).toContain("João");
    expect(row).toContain("#eng");
    expect(row).toContain("o login está devolvendo 401");
    expect(list().querySelector("mark")?.textContent).toBe("login");
  });

  test("at most five, and none from a place I'm not in", async () => {
    const state = busy();
    const api = createFakeApi(state);
    api.search.query = async () => [
      hit(0, { channelIds: ["c-out"], snippet: "deploy de fora" }),
      hit(1, { channelIds: ["c-unknown"], snippet: "deploy escondido" }),
      ...[2, 3, 4, 5, 6, 7, 8].map((n) => hit(n)),
    ];
    await open(state, api);
    await type("deploy");
    await wait(SEARCH_WAIT_MS + 60);
    await settle(3);
    expect(under("Mensagens").map((r) => r.match(/número \d/)?.[0])).toEqual([
      "número 2",
      "número 3",
      "número 4",
      "número 5",
      "número 6",
    ]);
  });

  test("an answer that comes late never shows under other words", async () => {
    const state = busy();
    const api = createFakeApi(state);
    const answers = new Map<string, (hits: SearchHit[]) => void>();
    api.search.query = (_org, { q }) => new Promise((resolve) => answers.set(q, resolve));
    await open(state, api);
    await type("deploy");
    await wait(SEARCH_WAIT_MS + 60);
    await type("banco");
    await wait(SEARCH_WAIT_MS + 60);
    await act(async () => answers.get("banco")?.([hit(1, { snippet: "o banco caiu" })]));
    await settle(2);
    await act(async () => answers.get("deploy")?.([hit(2, { snippet: "deploy atrasado" })]));
    await settle(2);
    expect(under("Mensagens")).toEqual([expect.stringContaining("o banco caiu")]);
    // And what was found leaves with the first key that changes the words.
    await type("bancos");
    expect(under("Mensagens")).toEqual([]);
  });

  test("they arrive last: the row Enter would pick stays, asking an agent as before", async () => {
    const { router } = await open();
    await type("ada, o login");
    const before = within(list())
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(before[0]).toContain("Ada, o login");
    await type("login");
    const rows = () =>
      within(list())
        .getAllByRole("option")
        .map((o) => o.textContent?.replace("↵", ""));
    const waiting = rows();
    await wait(SEARCH_WAIT_MS + 60);
    await settle(3);
    expect(under("Mensagens").length).toBeGreaterThan(0);
    expect(rows().slice(0, waiting.length)).toEqual(waiting);
    await type("ada, o login");
    await act(async () => void fireEvent.keyDown(input(), { key: "Enter" }));
    await settle(3);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
  });

  test("a reply opens in its thread and a DM's message in the DM, each at itself", async () => {
    const state = busy();
    const api = createFakeApi(state);
    api.search.query = async () => [
      hit(1, { threadId: "root-1", snippet: "deploy na thread" }),
      hit(2, { channelIds: ["dm-ada"], snippet: "deploy na conversa" }),
    ];
    const { router } = await open(state, api);
    const pick = async (words: RegExp) => {
      await type("deploy");
      await wait(SEARCH_WAIT_MS + 60);
      await settle(3);
      await act(async () => void fireEvent.click(within(list()).getByText(words)));
      await settle(3);
    };
    await pick(/na conversa/);
    expect(router.state.location.href).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}?m=h-2`);
    await press();
    await pick(/na thread/);
    expect(router.state.location.href).toBe(`/org/${ORG_ID}/threads/root-1?m=h-1`);
  });

  test("the same message picked again goes to it again", async () => {
    const { router } = await open(busy(), undefined, `/org/${ORG_ID}/c/${ENG_ID}`);
    const pick = async () => {
      await type("login");
      await wait(SEARCH_WAIT_MS + 60);
      await settle(3);
      await act(async () => void fireEvent.click(list().querySelector("mark") as HTMLElement));
      await settle(6);
    };
    const row = () => document.querySelector('[data-message-id="m-1"]') as HTMLElement;
    await pick();
    expect(router.state.location.href).toBe(`/org/${ORG_ID}/c/${ENG_ID}?m=m-1`);
    await waitFor(() => expect(row().classList.contains("ac-msg--focus")).toBe(true));
    row().classList.remove("ac-msg--focus");
    await press();
    await settle(2);
    await pick();
    expect(router.state.location.href).toBe(`/org/${ORG_ID}/c/${ENG_ID}?m=m-1`);
    await waitFor(() => expect(row().classList.contains("ac-msg--focus")).toBe(true));
  });

  test("a message opened here and a file let go on that conversation's row: each keeps the other's", async () => {
    const { router, state } = await open(busy(), undefined, `/org/${ORG_ID}/c/${GENERAL_ID}`);
    const eng = `/org/${ORG_ID}/c/${ENG_ID}`;
    const pick = async () => {
      await type("login");
      await wait(SEARCH_WAIT_MS + 60);
      await settle(3);
      await act(async () => void fireEvent.click(list().querySelector("mark") as HTMLElement));
      await settle(8);
      expect(router.state.location.href).toBe(`${eng}?m=m-1`);
      const row = onScreen('[data-message-id="m-1"]') as HTMLElement;
      await waitFor(() => expect(row.classList.contains("ac-msg--focus")).toBe(true));
      row.classList.remove("ac-msg--focus");
    };
    const drop = async (name: string) => {
      const files = [new File(["x"], name, { type: "text/plain" })];
      const row = document.querySelector(`nav.sidebar a[href="${eng}"]`) as HTMLElement;
      await act(
        async () => void fireEvent.drop(row, { dataTransfer: { types: ["Files"], files, dropEffect: "none" } }),
      );
      await settle(12);
    };
    const attached = () =>
      [...document.querySelectorAll(".ac-composer__file-remove")]
        .filter((b) => !b.closest(KEPT_AWAY))
        .map((b) => b.getAttribute("aria-label"));
    await pick();
    await drop("plano.txt");
    expect(router.state.location.pathname).toBe(eng);
    expect(attached()).toEqual(["Remover plano.txt"]);
    await press();
    await settle(2);
    await pick();
    expect(attached()).toEqual(["Remover plano.txt"]);
    await drop("notas.txt");
    expect(attached()).toEqual(["Remover plano.txt", "Remover notas.txt"]);
    expect(state.calls.filter((c) => c.method === "artifacts.upload")).toHaveLength(2);
    expect(state.calls.filter((c) => c.method === "chat.post")).toEqual([]);
  });
});
