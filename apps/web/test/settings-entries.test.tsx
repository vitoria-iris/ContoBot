import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* A team's settings (docs/adr/doug-0055-redesign-vidro.md, doug-0045's addendum): the five sections, then Desenvolvedor
   with Modo Dev (on where the server sends no choice, as the seed's). Geral and Desenvolvedor list their sections as
   rows; the other entries hold theirs as tabs. Every section keeps its address, which opens under its entry. */

afterEach(() => cleanup());

type State = ReturnType<typeof seedState>;
const go = async (path: string, state: State = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};
const nav = () => screen().getByRole("navigation", { name: "Seções das configurações" });
const rows = () => [...nav().querySelectorAll(".settings__link")].map((l) => l.lastChild?.textContent);
const marked = () => nav().querySelector('[aria-current="page"]')?.lastChild?.textContent;
/** The entry's own tab strip (IA e uso has tabs of its own inside, which are not sections). */
const STRIP = '.settings__body [role="tablist"]:not([aria-label="IA e uso"])';
const tabs = () => [...document.querySelectorAll(`${STRIP} [role="tab"]`)].map((t) => t.textContent);
const chosen = () => document.querySelector(`${STRIP} [role="tab"][aria-selected="true"]`)?.textContent;

describe("the list", () => {
  test("a team's lean 9 pages: Geral, Você, Regras do time, Modelos de IA, Apps e integrações, Dispositivos, Pessoas, Seus dados, Avançado", async () => {
    await go("settings", seedState({ authConfig: { cloud: false } }));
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
    expect(marked()).toBe("Geral");
    expect(within(nav()).queryByRole("button", { name: "Avançado" })).toBeNull();
  });

  test("without Modo Dev, Avançado and all 9 pages stay visible and audit opens under Avançado", async () => {
    const state = seedState({ authConfig: { cloud: false } });
    if (state.me?.organizations[0]) state.me.organizations[0].chatPrefs = {};
    await go("settings/audit", state);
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
    expect(marked()).toBe("Avançado");
  });

  test("a member keeps all 9 entries with only their allowed tabs (skills under Regras do time, vault under Seus dados)", async () => {
    const state = seedState({ authConfig: { cloud: true } });
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go("settings/connectors", state);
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
    expect(tabs()).toEqual(["Apps conectados", "Apps de IA", "MCPs das CLIs"]);
  });

  test("the tile grid is gone from Geral", async () => {
    await go("settings/general");
    expect(document.querySelector(".settings-tiles, .settings-tile")).toBeNull();
    expect(screen().queryByText("Tudo do workspace")).toBeNull();
  });
});

describe("unified search in settings", () => {
  test("searching 'modelo' finds IA e uso (under Modelos de IA) and opens it on click", async () => {
    const { router } = await go("settings");
    const box = screen().getByRole("searchbox", { name: "Buscar nas configurações" });
    await act(async () => fireEvent.change(box, { target: { value: "modelo" } }));
    await settle(4);
    const hit = within(nav()).getByRole("link", { name: /^IA e uso/ });
    expect(hit.textContent).toContain("Modelos de IA");
    await act(async () => fireEvent.click(hit));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/usage`);
  });

  test("searching 'limite' finds budget/limits", async () => {
    await go("settings");
    const box = screen().getByRole("searchbox", { name: "Buscar nas configurações" });
    await act(async () => fireEvent.change(box, { target: { value: "limite" } }));
    await settle(4);
    expect(within(nav()).getAllByRole("link", { name: /Orçamento padrão|IA e uso/ }).length).toBeGreaterThan(0);
  });

  test("searching an agent's name finds the agent and navigates to its own page", async () => {
    const { router } = await go("settings");
    const box = screen().getByRole("searchbox", { name: "Buscar nas configurações" });
    await act(async () => fireEvent.change(box, { target: { value: "Ada" } }));
    await settle(4);
    const agentLink = within(nav()).getByRole("link", { name: /Ada/ });
    expect(agentLink.textContent).toContain("Página do agente");
    await act(async () => fireEvent.click(agentLink));
    await settle(6);
    expect(router.state.location.pathname).toMatch(new RegExp(`^/org/${ORG_ID}/agents/`));
  });

  test("unknown search shows empty message", async () => {
    await go("settings");
    const box = screen().getByRole("searchbox", { name: "Buscar nas configurações" });
    await act(async () => fireEvent.change(box, { target: { value: "zzzzinexistente" } }));
    await settle(4);
    expect(within(nav()).getByText("Nenhum ajuste ou agente encontrado.")).toBeTruthy();
  });
});

describe("every old address opens its new home", () => {
  const homes: [section: string, entry: string, tab: string | undefined][] = [
    ["account", "Você", "Perfil"],
    ["notifications", "Você", "Notificações"],
    ["approvals", "Você", "Pedidos de autorização"],
    ["apps", "Apps e integrações", "Apps de IA"],
    ["general", "Geral", undefined],
    ["media", "Pessoas", "GIFs e figurinhas"],
    ["voice", "Modelos de IA", "Voz"],
    ["members", "Pessoas", "Membros"],
    ["invites", "Pessoas", "Convites"],
    ["roles", "Pessoas", "Cargos"],
    ["usage", "Modelos de IA", "IA e uso"],
    ["connectors", "Apps e integrações", "Apps conectados"],
    ["skills", "Regras do time", "Habilidades"],
    ["vault", "Seus dados", "Senhas e acessos"],
    ["access", "Regras do time", "Agentes e acesso"],
    ["devices", "Dispositivos", undefined],
    ["storage", "Seus dados", "Armazenamento"],
    ["import", "Seus dados", "Importar e exportar"],
    ["audit", "Avançado", undefined],
    ["about", "Você", "Sobre o ContoBot"],
  ];
  for (const [section, entry, tab] of homes)
    test(`/settings/${section} → ${entry}${tab ? ` › ${tab}` : ""}`, async () => {
      const { router } = await go(`settings/${section}`, seedState({ authConfig: { cloud: false } }));
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/${section}`);
      expect(marked()).toBe(entry);
      expect(chosen()).toBe(tab);
    });

  test("the tabs of an entry are its sections, and a tab opens that section's address", async () => {
    const { router } = await go("settings/account");
    expect(tabs()).toEqual([
      "Perfil",
      "Notificações",
      "Pedidos de autorização",
      "Apps do ContoBot",
      "Sobre o ContoBot",
    ]);
    await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: "Notificações" }), { button: 0 }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/notifications`);
    expect(marked()).toBe("Você");
    expect(screen().getByRole("heading", { level: 2, name: "Notificações" })).toBeTruthy();
  });

  for (const dev of [true, false])
    test(`billing is an entry right under Modelos de IA, Modo Dev ${dev ? "on" : "off"}; its address marks it`, async () => {
      const state = seedState({ authConfig: { cloud: true, billingUrl: "https://billing.example.com" } });
      if (state.me?.organizations[0]) state.me.organizations[0].chatPrefs = { advanced: dev };
      const { router } = await go("settings/billing", state);
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/billing`);
      expect(rows()).toEqual([
        "Geral",
        "Você",
        "Regras do time",
        "Modelos de IA",
        "Plano e cobrança",
        "Apps e integrações",
        "Dispositivos",
        "Pessoas",
        "Seus dados",
        "Avançado",
      ]);
      expect(marked()).toBe("Plano e cobrança");
      expect(tabs()).toEqual([]);
      expect(screen().getAllByRole("heading", { level: 2, name: "Plano e cobrança" })).toHaveLength(1);
      cleanup();
      await go("settings/usage", state);
      expect(marked()).toBe("Modelos de IA");
      expect(screen().queryByRole("heading", { level: 2, name: "Plano e cobrança" })).toBeNull();
      expect(screen().queryByRole("button", { name: "Abrir plano e cobrança" })).toBeNull();
    });

  test("AI accounts and Computers still open where they moved", async () => {
    for (const [old, now] of [
      ["keys", "usage"],
      ["computers", "devices"],
    ]) {
      const { router } = await go(`settings/${old}`);
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/${now}`);
      cleanup();
    }
  });

  test("the right hand left the settings: its old address opens its own page, and no entry or tab names it", async () => {
    const { router } = await go("settings/right_hand", withRightHand(seedState()));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${LODI_ID}`);
    cleanup();
    await go("settings/general", withRightHand(seedState()));
    expect(rows().join(" ")).not.toMatch(/Doug(?!Bot)|Braço direito/);
    expect(tabs().join(" ")).not.toMatch(/Doug|Braço direito/);
  });
});
