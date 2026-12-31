import { afterEach, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { runLines } from "./run-lines";

afterEach(() => {
  cleanup();
  setSystemTime();
});

/** What an agent at work is doing, in its own row (docs/adr/doug-0255-steps-in-the-conversation.md). */
const block = () => document.querySelector(".run-steps") as HTMLElement;
const said = () => block()?.querySelector(".run-steps__said")?.textContent ?? null;
const steps = () => [...document.querySelectorAll(".run-steps__step")].map((s) => s.textContent);

async function open() {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.showActivity = false;
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  for (let i = 0; i < 20 && !r.sockets.last(); i++) await settle(3);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const ids = { threadId: null, runId: "r-live", agentId: ADA_ID };
  return (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...ids, ...event } }));
}

test("only the sentence the agent wrote itself is said as its own; it goes once the answer is on its way", async () => {
  const ev = await open();
  await ev({ type: "agent.run", status: "running" });
  // Words another model put on the step are no sentence of the agent's.
  await ev({ type: "agent.step", tool: "Read", said: "Lendo o painel" });
  await settle(2);
  expect(said()).toBeNull();
  await ev({ type: "agent.step", tool: "Read", said: "Vou ler o painel de tarefas do app", own: true });
  await settle(2);
  expect(said()).toBe("Vou ler o painel de tarefas do app");
  await ev({ type: "agent.typing" });
  await settle(3);
  expect(runLines()).toEqual(["Ada · Escrevendo"]);
});

test("a computer brain's own calls are steps too, in everyday words, the last three and the rest a click away", async () => {
  const ev = await open();
  await ev({ type: "agent.run", status: "running" });
  for (const tool of ["Read", "Bash", "Bash", "Edit", "WebSearch", "Read"]) await ev({ type: "agent.step", tool });
  await settle(2);
  expect(steps()).toHaveLength(3);
  expect(block().textContent).not.toMatch(/Bash|WebSearch|Edit/);
  const more = within(block()).getByRole("button", { name: "Ver os 5 passos" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  await act(async () => fireEvent.click(more));
  expect(steps()).toHaveLength(4);
  expect(steps()[1]).toContain("×2");
});

test("nothing here opens the profile or a panel, and nothing is announced as it changes", async () => {
  const ev = await open();
  await ev({ type: "agent.run", status: "running" });
  await ev({ type: "agent.tool", tool: "github_list_prs" });
  await settle(2);
  expect(block().getAttribute("aria-live")).toBe("off");
  expect(within(block()).queryByRole("button", { name: "Ver" })).toBeNull();
  expect(screen().queryByRole("complementary", { name: "Perfil da Ada" })).toBeNull();
});
