import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { AuthConfig } from "@contobot/client";
import { showsAdvanced } from "@contobot/client/lib/simple-mode";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY, PHONE_QUERY } from "@/components/NavDrawer";
import { MOBILE_TABS } from "@/components/Places";
import {
  SETTINGS_SECTIONS,
  type SettingsSection,
  settingsNavEntry,
  settingsParts,
  settingsShort,
} from "@/pages/settings-sections";
import { createFakeApi, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Mais on a phone browser (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): everything the menu, the face's
 * sheet and Ferramentas had is here, once.
 */

let media: ReturnType<typeof spyOn> | null = null;
const phone = () => {
  media = spyOn(window, "matchMedia").mockImplementation(
    (q: string) =>
      ({
        matches: q === COMPACT_QUERY || q === PHONE_QUERY || q.includes("max-width"),
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
};
afterEach(() => {
  cleanup();
  media?.mockRestore();
  media = null;
  localStorage.clear();
});

const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error("nothing to press");
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const more = async (
  state: ReturnType<typeof seedState>,
  path = "tools",
  prepare = async (_: ReturnType<typeof createFakeApi>) => {},
) => {
  phone();
  const api = createFakeApi(state);
  await prepare(api);
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(8);
  return r;
};
const page = () => document.querySelector(".more-page") as HTMLElement;
const hrefs = () =>
  [...page().querySelectorAll("a")].map((a) => (a.getAttribute("href") ?? "").replace(`/org/${ORG_ID}/`, ""));
const row = (name: string) => within(page()).getByRole("link", { name: new RegExp(`^${name}`) });

describe("Mais on a phone browser", () => {
  test("the person, the tools as icons, every setting in its group, and Sair", async () => {
    await more(withChatPrefs(seedState({ authConfig: { approvalPortal: true } })));
    expect(page().querySelector(".more-page__me")?.textContent).toContain("Walter");
    expect([...page().querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
      "Você",
      "Todos os agentes",
      "Empresa",
    ]);
    for (const to of [
      "settings/account",
      "settings/notifications",
      "settings/usage",
      "settings/connectors",
      "settings/skills",
      "memory",
      "settings/vault",
      "settings/start",
      "settings/members",
      "settings/devices",
    ])
      expect(hrefs()).toContain(to);
    expect(within(page()).getByRole("button", { name: "Sair" })).toBeTruthy();
    // One way to each: no address twice.
    await click(within(page()).getByRole("button", { name: "Ver todas" }));
    expect(hrefs().filter((h, i, all) => all.indexOf(h) !== i)).toEqual([]);
  });

  test("Ver todas opens every tool of before, Gestão and Revisão first", async () => {
    await more(withChatPrefs(seedState({ authConfig: { approvalPortal: true, zimMedia: true } })));
    expect(hrefs().slice(1, 3)).toEqual(["portal", "review"]);
    await click(within(page()).getByRole("button", { name: "Ver todas" }));
    for (const to of ["issues", "routines", "drive", "calendar", "dashboards", "media"]) expect(hrefs()).toContain(to);
    expect(within(page()).getByRole("button", { name: "Mostrar menos" }).getAttribute("aria-expanded")).toBe("true");
  });

  for (const dev of [false, true])
    test(`no section of the settings is out of reach${dev ? ", with Modo Dev too" : ""}: a row of its own, or a tab of one`, async () => {
      const seed = seedState({ authConfig: { billingUrl: "https://billing.example.com" } });
      const state = dev ? seed : withChatPrefs(seed);
      await more(state);
      const org = state.me?.organizations[0];
      if (!org) throw new Error("no workspace");
      const server = state.authConfig as AuthConfig;
      const here = new Set(hrefs());
      const open = SETTINGS_SECTIONS.filter((s) => s.allowed(org, server)).map((s) => s.id);
      const advanced = showsAdvanced(org);
      const entry = (id: SettingsSection) =>
        settingsNavEntry(id, open, settingsShort(org, server, 0, advanced), settingsParts(org, advanced));
      expect(open.length).toBeGreaterThan(10);
      expect(open.filter((id) => !here.has(`settings/${id}`) && !here.has(`settings/${entry(id)}`))).toEqual([]);
    });

  test("the counts beside people and apps, a server connected by address too", async () => {
    const state = withChatPrefs(seedState());
    await more(state, "tools", async (api) => {
      await api.customConnectors.connect(ORG_ID, {
        serverUrl: "https://mcp.canva.com/mcp",
        apiKey: "k-1234567890",
        returnTo: "/settings/connectors",
      });
    });
    expect(row("Apps conectados").querySelector(".vd-acct__count")?.textContent).toBe(
      String(state.connections.filter((c) => !c.revokedAt).length + 1),
    );
    expect(row("Pessoas e cargos").querySelector(".vd-acct__count")?.textContent).toMatch(/^\d+$/);
  });

  test("Plano e cobrança only for who manages it", async () => {
    const state = withChatPrefs(seedState({ authConfig: { billingUrl: "https://billing.example.com" } }));
    await more(state);
    expect(hrefs()).toContain("settings/billing");
    cleanup();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await more(state);
    expect(hrefs()).not.toContain("settings/billing");
  });

  test("the old addresses: /settings opens Mais, a section opens itself, and its way back is Mais", async () => {
    const state = withChatPrefs(seedState());
    const { router } = await more(state, "settings");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/tools`);
    cleanup();
    const { router: at } = await more(state, "settings/members");
    expect(at.state.location.pathname).toBe(`/org/${ORG_ID}/settings/members`);
    const bar = document.querySelector(".vd-tabbar") as HTMLElement;
    expect(within(bar).getByRole("link", { name: /^Mais/ }).getAttribute("aria-current")).toBe("page");
  });

  test("the old decisions' address opens Pendências", async () => {
    const { router } = await more(withChatPrefs(seedState(), {}), "waiting");
    expect(router.state.location.pathname).toBe(MOBILE_TABS[2]?.to(true).replace("$orgId", ORG_ID) ?? "");
    expect(screen().getByRole("heading", { level: 1, name: "Pendências" })).toBeTruthy();
  });

  test("a widget's link (/home?widget=) opens Conversas with Hoje open", async () => {
    await more(withChatPrefs(seedState(), {}), "home?widget=usage");
    expect(document.querySelector(".vd-today__head")?.getAttribute("aria-expanded")).toBe("true");
  });
});
