import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Configurações › Geral: which agents may answer captchas (docs/adr/doug-0252-agents-answer-captchas.md). */

afterEach(() => cleanup());

const RISK = "Alguns sites proíbem isso e podem bloquear a conta.";
const open = async (state: ReturnType<typeof seedState>) => {
  await renderApp(`/org/${ORG_ID}/settings/general`, { api: createFakeApi(state) });
  // The page itself, not a number of turns: a busy machine is still opening it by then.
  await waitFor(() => screen().getByRole("heading", { name: "Geral" }), { timeout: 10_000 });
  await settle(6);
};
/** The same, on a server and for a person that have the card. */
const openCard = async (state: ReturnType<typeof seedState>) => {
  await open(state);
  await waitFor(() => screen().getByRole("heading", { name: "Captchas" }), { timeout: 10_000 });
};
const card = () => {
  const section = screen().getByRole("heading", { name: "Captchas" }).closest(".ac-card, [aria-labelledby]");
  if (!section) throw new Error("no card");
  return within(section as HTMLElement);
};
const press = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
/** The team's agents as the server lists them here, none chosen. */
const seeded = (enabled: boolean) => {
  const state = seedState();
  const agents = state.agents.slice(0, 2).map((a) => ({ id: a.id, name: a.name, allowed: false }));
  state.captcha = { enabled, agents, history: [] };
  return { state, agents };
};
const calls = (state: ReturnType<typeof seedState>, method: string) =>
  state.calls.filter((c) => c.method === method).map((c) => c.args.slice(1));

describe("captchas", () => {
  test("off by default, with the risk in sight; on, it asks which agents", async () => {
    const { state, agents } = seeded(false);
    await openCard(state);
    const toggle = card().getByRole("switch", { name: "Deixar agentes responderem captchas" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(card().getByText(RISK)).toBeTruthy();
    expect(card().queryByRole("button", { name: "Escolher agente" })).toBeNull();
    await press(toggle);
    expect(calls(state, "orgs.setCaptcha")).toEqual([[true]]);
    expect(card().getByText(/Nenhum agente escolhido ainda/)).toBeTruthy();

    await press(card().getByRole("button", { name: "Escolher agente" }));
    const first = agents[0];
    if (!first) throw new Error("no agent");
    await press(within(screen().getByRole("dialog")).getByRole("button", { name: new RegExp(first.name) }));
    expect(calls(state, "orgs.setCaptchaAgent")).toEqual([[first.id, true]]);
    await press(card().getByRole("switch", { name: first.name }));
    expect(calls(state, "orgs.setCaptchaAgent").at(-1)).toEqual([first.id, false]);
  });

  test("the history says the agent, the site, when and how it ended", async () => {
    const { state, agents } = seeded(true);
    const agent = agents[0];
    if (!agent || !state.captcha) throw new Error("no agent");
    state.captcha.history = (["passed", "person", "refused", "stopped", "open"] as const).map((result, i) => ({
      id: `h${i}`,
      agentId: agent.id,
      agentName: agent.name,
      site: `site-${i}.example`,
      result,
      at: "2026-12-29T14:05:00.000Z",
    }));
    await openCard(state);
    await press(card().getByRole("button", { name: /Histórico/ }));
    const dialog = within(screen().getByRole("dialog"));
    for (const words of ["Passou", "Chamou uma pessoa", "O site recusou", "Desligado no meio", "Em andamento"])
      expect(dialog.getByText(new RegExp(`^${words} · ${agent.name} · `))).toBeTruthy();
    expect(dialog.getByText("site-0.example")).toBeTruthy();
  });

  test("a server from before it, or a person who isn't an administrator, sees no card", async () => {
    const old = seedState();
    old.captcha = null;
    await open(old);
    expect(screen().queryByRole("heading", { name: "Captchas" })).toBeNull();
    cleanup();
    const { state } = seeded(true);
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await open(state);
    expect(screen().queryByRole("heading", { name: "Captchas" })).toBeNull();
  });
});
