import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { Message } from "@contobot/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** `count` old person messages in #general, one minute apart, oldest first. */
const history = (count: number): Message[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `h-${i}`,
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "person" as const, id: "u-walter" },
    body: `Mensagem antiga ${i}`,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(Date.UTC(2026, 9, 1, 8, 0) + i * 60_000).toISOString(),
  }));

test("the older pages on screen are read again after the connection is lost: what left goes, what changed shows", async () => {
  const state = seedState();
  state.messages = history(130);
  const api = createFakeApi(state);
  const { sockets } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
  const confirm = () => act(async () => sockets.last().push({ type: "subscribed", channelId: GENERAL_ID }));
  await settle(8);
  await act(async () => sockets.last().open());
  await confirm();
  await settle(8);
  const list = screen().getByRole("region", { name: "Mensagens" });
  await act(async () => {
    fireEvent.wheel(list);
    fireEvent.scroll(list, { target: { scrollTop: 0 } });
  });
  await settle(8);
  expect(document.body.textContent).toContain("Mensagem antiga 10");

  await act(async () => sockets.last().drop(1006));
  state.messages = state.messages
    .filter((m) => m.id !== "h-10")
    .map((m) => (m.id === "h-11" ? { ...m, body: "Outras palavras" } : m));
  await act(() => new Promise((r) => setTimeout(r, 650)));
  await act(async () => sockets.last().open());
  await confirm();
  await act(() => new Promise((r) => setTimeout(r, 100)));
  await settle(10);
  expect(document.querySelector('[data-message-id="h-10"]')).toBeNull();
  expect(document.body.textContent).toContain("Outras palavras");
}, 20_000);
