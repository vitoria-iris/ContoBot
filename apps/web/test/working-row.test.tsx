import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { runLines } from "./run-lines";

afterEach(() => cleanup());

const ids = { threadId: null, runId: "r-live", agentId: ADA_ID };

const open = async () => {
  const state = seedState();
  // The default: the technical steps are off, and what an agent does is said in everyday words.
  const org = state.me?.organizations[0];
  if (org) org.showActivity = false;
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const ev = (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
  return { state, ev };
};
const started = (ev: (event: Record<string, unknown>) => Promise<void>) =>
  ev({ type: "agent.run", ...ids, status: "running", startedAt: new Date(Date.now() - 13_000).toISOString() });
/** At work for a while already, on a step. */
const thinking = async (ev: (event: Record<string, unknown>) => Promise<void>) => {
  await started(ev);
  await ev({ type: "agent.tool", ...ids, tool: "read_file", toolUseId: "t1", detail: "apps/api/auth/refresh.ts" });
  await settle(3);
};
/** At work for a while already, writing its reply (an older server's delta carries some of it). */
const writing = async (ev: (event: Record<string, unknown>) => Promise<void>) => {
  await started(ev);
  await ev({ type: "agent.typing", ...ids });
  await ev({ type: "agent.delta", ...ids, seq: 0, text: "O refresh expira cedo." });
  await settle(3);
};
const bar = () => document.querySelector(".ac-typing__text") as HTMLElement;
const row = () => document.querySelector('[data-run-id="r-live"]') as HTMLElement | null;
const steps = () => [...document.querySelectorAll(".run-steps__step")].map((l) => l.textContent);
const button = (name: string | RegExp) => within(row() as HTMLElement).queryByRole("button", { name });
const cancels = (state: ReturnType<typeof seedState>) => state.calls.filter((c) => c.method === "agents.cancelRun");
const did = async (ev: (event: Record<string, unknown>) => Promise<void>, tool: string, id: string, more = {}) => {
  await ev({ type: "agent.tool", ...ids, tool, connector: "GitHub", service: "github", toolUseId: id, ...more });
  await ev({ type: "agent.tool", ...ids, tool: null, toolUseId: id });
};

describe("while it works its row in the conversation says it (docs/adr/doug-0252-steps-in-the-conversation.md)", () => {
  test("on a step: under its name, what it does and for how long, with Direcionar and Parar", async () => {
    const { state, ev } = await open();
    await thinking(ev);
    expect(runLines()).toEqual(["Ada · Mexendo nos arquivos do PC"]);
    // The name is on screen in a group, and the time counts.
    expect(row()?.classList.contains("ac-msg--waiting")).toBe(false);
    expect(row()?.querySelector(".run-steps__time")?.textContent).toMatch(/\d+ s/);
    // Steps come and go silently for a screen reader.
    expect(row()?.querySelector(".run-steps")?.getAttribute("aria-live")).toBe("off");
    await act(async () => fireEvent.click(button("Direcionar") as HTMLElement));
    const box = screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;
    expect(box.value).toContain("@ada");
    await act(async () => fireEvent.click(button("Parar") as HTMLElement));
    expect(cancels(state)).toHaveLength(1);
  });

  test("its latest three steps in everyday words, repeats counted, the others behind 'Ver os 6 passos'", async () => {
    const { ev } = await open();
    await started(ev);
    await did(ev, "search_code", "a");
    await did(ev, "list_commits", "b");
    await did(ev, "get_file_contents", "c");
    await did(ev, "get_file_contents", "d");
    await did(ev, "pull_request_read", "e");
    await did(ev, "zzz_unheard_of", "f");
    await settle(2);
    expect(steps()).toEqual([
      "Leu um arquivo no GitHub ×2",
      "Leu um pull request no GitHub",
      "Usou uma ferramenta no GitHub",
    ]);
    const more = button("Ver os 6 passos") as HTMLElement;
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await act(async () => fireEvent.click(more));
    expect(steps()).toHaveLength(5);
    expect(row()?.textContent).not.toContain("zzz");
    await act(async () => fireEvent.click(button("Mostrar só os últimos") as HTMLElement));
    expect(steps()).toHaveLength(3);
  });

  test("the agent's own sentence shows; one worded for it doesn't", async () => {
    const { ev } = await open();
    await started(ev);
    await did(ev, "search_code", "a", { said: "Procurando onde o login quebra" });
    expect(row()?.querySelector(".run-steps__said")).toBeNull();
    await did(ev, "search_code", "b", { said: "Vou conferir o login primeiro", own: true });
    await did(ev, "search_code", "c");
    expect(row()?.querySelector(".run-steps__said")?.textContent).toBe("Vou conferir o login primeiro");
  });

  test("writing: its row says so, and none of an older server's words", async () => {
    const { ev } = await open();
    await writing(ev);
    expect(runLines()).toEqual(["Ada · Escrevendo"]);
    expect(document.body.textContent).not.toContain("O refresh expira cedo.");
  });

  test("its reply as it is written goes over one line, the steps closed", async () => {
    const { ev } = await open();
    await started(ev);
    await did(ev, "search_code", "a");
    await ev({ type: "agent.draft", ...ids, key: "k", at: 0, text: "O refresh expira cedo." });
    await settle(3);
    expect(row()?.textContent).toContain("O refresh expira cedo.");
    expect(steps()).toEqual([]);
    expect(button("Ver o passo")).toBeTruthy();
  });

  test("it ended badly: why first, then its steps closed, one click away", async () => {
    const { ev } = await open();
    await started(ev);
    await did(ev, "search_code", "a");
    await ev({ type: "run.finished", ...ids, status: "failed", error: "boom" });
    await settle(3);
    expect(row()?.querySelector(".ac-msg__error")).toBeTruthy();
    expect(steps()).toEqual([]);
    await act(async () => fireEvent.click(button("Ver o passo") as HTMLElement));
    expect(steps()).toEqual(["Fez uma busca no GitHub"]);
  });

  test("someone typing beside it: the bar says who types, her row what she does", async () => {
    const { ev } = await open();
    await thinking(ev);
    await ev({ type: "user.typing", userId: "u-joao", threadId: null, ttlMs: 6000 });
    await settle(2);
    expect(runLines()).toEqual(["Ada · Mexendo nos arquivos do PC"]);
    expect(bar().textContent).toBe("João está digitando…");
  });
});

describe("the card a finished work leaves", () => {
  const finish = async (ev: (event: Record<string, unknown>) => Promise<void>, meta: Record<string, unknown>) => {
    await started(ev);
    await ev({
      type: "message.created",
      messageId: "m-done",
      message: {
        id: "m-done",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: "Corrigi o login.",
        mentionedAgentIds: [],
        agentRunId: "r-live",
        meta,
        createdAt: new Date(Date.now() + 1000).toISOString(),
      },
    });
    await ev({ type: "agent.run", ...ids, status: "done" });
    await settle(3);
    return document.querySelector('[data-message-id="m-done"]') as HTMLElement;
  };

  test("ordinary work: 'Como foi feito' and how long it took, opens the summary on demand", async () => {
    const { ev } = await open();
    const work = { steps: 2, durationMs: 62_000, calls: [{ name: "search_code", connector: "GitHub", n: 2 }] };
    const reply = await finish(ev, { work });
    const card = reply.querySelector(".how-card") as HTMLElement;
    expect(card.textContent).toBe("Como foi feito1 min");
    expect(document.querySelector(".work-summary")).toBeNull();
    fireEvent.click(card);
    await settle(3);
    expect(document.querySelector(".work-summary")?.textContent).toContain("Como foi feito");
    fireEvent.click(
      within(document.querySelector(".work-summary") as HTMLElement).getByRole("button", { name: "Fechar" }),
    );
    expect(document.querySelector(".work-summary")).toBeNull();
  });

  test("a reply with no steps behind it has none", async () => {
    const { ev } = await open();
    const reply = await finish(ev, {});
    expect(reply.textContent).toContain("Corrigi o login.");
    expect(reply.querySelector(".how-card")).toBeNull();
  });
});

const openDm = async () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  const dmId = seedDm(state, { type: "agent", id: ADA_ID });
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const ev = (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: dmId, event: { channelId: dmId, ...event } }));
  return { state, ev };
};

test("in an agent DM with the side pane closed, the composer carries the stop", async () => {
  const { ev } = await openDm();
  await writing(ev);
  // The pane is closed: without its "Parar", the box used to show no way to stop a running answer.
  expect(screen().getByRole("button", { name: "Parar a Ada" })).toBeTruthy();
});

test("the composer's own stop is there while she works", async () => {
  const { ev } = await open();
  await writing(ev);
  expect(runLines()).toEqual(["Ada · Escrevendo"]);
  expect(screen().getByRole("button", { name: "Parar a Ada" })).toBeTruthy();
});
