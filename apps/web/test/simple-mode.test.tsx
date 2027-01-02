import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Simple mode (docs/adr/doug-0045-simple-mode.md): the settings' short list, Avançado holding the rest, and "Mostrar
 * opções avançadas" in Sua conta showing everything again. An agent's page without the choice is now the lab's compact
 * profile (lab-shape.test.tsx, the addendum of 2026-11-26), so only the full page's ways back are held here.
 */

afterEach(() => cleanup());

type State = ReturnType<typeof seedState>;
/** A person who never touched the choice, on a server that keeps it. */
const simple = (state: State = seedState()) => withChatPrefs(state, {});
const go = async (path: string, state: State = simple()) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const nav = () => screen().getByRole("navigation", { name: "Seções das configurações" });
const rows = () => [...nav().querySelectorAll(".settings__link")].map((l) => l.lastChild?.textContent);
const STRIP = '.settings__body [role="tablist"]:not([aria-label="IA e uso"])';
const tabs = () => [...document.querySelectorAll(`${STRIP} [role="tab"]`)].map((t) => t.textContent);

describe("an agent's page", () => {
  test("an address with a tab opens that focused single-panel view without tabs", async () => {
    await go(`agents/${ADA_ID}?tab=memory`);
    expect(screen().getByRole("heading", { level: 1, name: "Memória" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Ada" })).toBeTruthy();
    expect(screen().queryByRole("tablist", { name: "Seções da Ada" })).toBeNull();
  });

  test("with the choice on, the full front comes back", async () => {
    await go(`agents/${ADA_ID}`, withChatPrefs(seedState(), { advanced: true }));
    expect(screen().getByRole("button", { name: "Tarefas" })).toBeTruthy();
    expect(screen().getByRole("heading", { name: "Hoje" })).toBeTruthy();
    expect(document.querySelector(".agf-block")).toBeNull();
  });
});

describe("the settings", () => {
  test("the lean 9 pages always stay visible; with no section named, Geral", async () => {
    const { router } = await go("settings", simple(seedState({ authConfig: { cloud: false } })));
    expect(rows()).toEqual([
      "Geral",
      "Você",
      "Regras do time",
      "Modelos de IA",
      "Apps e integrações",
      "Dispositivos",
      "Pessoas",
      "Seus dados",
      "Avançado",
    ]);
    expect(nav().querySelector('[aria-current="page"]')?.lastChild?.textContent).toBe("Geral");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings`);
    expect(within(nav()).queryByRole("button", { name: "Avançado" })).toBeNull();
  });

  test("Pessoas holds the people, media, invitations and roles", async () => {
    await go("settings/roles");
    expect(nav().querySelector('[aria-current="page"]')?.lastChild?.textContent).toBe("Pessoas");
    expect(tabs()).toEqual(["Membros", "Convites", "Cargos", "GIFs e figurinhas"]);
  });

  test("audit always opens under Avançado even with Modo Dev off", async () => {
    await go("settings/audit");
    expect(nav().querySelector('[aria-current="page"]')?.lastChild?.textContent).toBe("Avançado");
    expect(screen().getByRole("heading", { level: 2, name: "Histórico" })).toBeTruthy();
  });

  test("Modo Dev in Geral saves the preference while keeping Avançado visible", async () => {
    const { state } = await go("settings/start");
    expect(rows()).toContain("Avançado");
    const toggle = screen().getByRole("switch", { name: "Modo Dev" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await click(toggle);
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ advanced: true });
    expect(rows()).toContain("Avançado");
  });

  test("Modo Instinto shows on Geral's own list, on by default, and its switch saves it (docs/adr/doug-0080-instinct-mode.md)", async () => {
    const { state } = await go("settings/start");
    const toggle = screen().getByRole("switch", { name: "Modo Instinto" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    expect(state.instinct?.on).toBe(false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  test("who can't change Modo Instinto sees whether it is on, the switch locked", async () => {
    const state = simple();
    state.instinct = { on: true, canEdit: false };
    await go("settings/start", state);
    const toggle = screen().getByRole("switch", { name: "Modo Instinto" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.hasAttribute("disabled") || toggle.getAttribute("aria-disabled") === "true").toBe(true);
    expect(screen().getByText("Só donos e administradores mudam.")).toBeTruthy();
  });

  test("with Modo Dev on, Avançado shows the technical groups and Geral stays focused on its own rows", async () => {
    await go("settings/developer", withChatPrefs(seedState(), { advanced: true }));
    const body = document.querySelector(".vd-settings") as HTMLElement;
    expect(within(body).getByRole("heading", { level: 2, name: /Avançado/ })).toBeTruthy();
    expect(body.querySelector('[data-row="mcp"]')).toBeTruthy();
  });
});
