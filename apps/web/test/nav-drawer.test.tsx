import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY } from "@/components/NavDrawer";
import { createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Narrow viewport: only the compact query matches (the rest goes to the real `matchMedia`). */
let restore: (() => void) | null = null;
function onCompact(desktop = false) {
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    query === COMPACT_QUERY
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as unknown as MediaQueryList)
      : real(query)) as typeof window.matchMedia;
  const win = window as { __agentesDesktop?: unknown };
  const prevDesktop = win.__agentesDesktop;
  if (desktop) win.__agentesDesktop = { platform: "mac", renderer: "gpu" };
  else delete win.__agentesDesktop;
  restore = () => {
    window.matchMedia = real;
    if (prevDesktop === undefined) delete win.__agentesDesktop;
    else win.__agentesDesktop = prevDesktop;
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  restore?.();
  restore = null;
});

const click = (el: Element) => act(async () => fireEvent.click(el));

const go = async (path: string, personal = true) => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org && personal) org.mode = "personal";
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(6);
  return r;
};
const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const menuButton = () => document.querySelector(".nav-toggle[aria-controls]") as HTMLElement;

describe("the sidebar drawer in a narrow desktop window", () => {
  test("wide screens have no menu button: the sidebar is always there", async () => {
    await go(`c/${GENERAL_ID}`);
    expect(screen().queryByRole("button", { name: "Abrir menu" })).toBeNull();
    expect(nav().getAttribute("data-open")).toBe("false");
  });

  test("the menu button opens it; Esc closes it and focus goes back", async () => {
    onCompact(true);
    await go(`c/${GENERAL_ID}`);
    const button = menuButton();
    expect(button.getAttribute("aria-controls")).toBe(nav().id);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    button.focus();
    await click(button);
    expect(nav().getAttribute("data-open")).toBe("true");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement === nav()).toBe(true);
    // The page behind can't be reached while it's open.
    const main = document.querySelector(".shell__work") as HTMLElement;
    expect(main.inert).toBe(true);

    await act(async () => {
      fireEvent.keyDown(nav(), { key: "Escape" });
    });
    expect(nav().getAttribute("data-open")).toBe("false");
    expect(main.inert).toBe(false);
    expect(document.activeElement === button).toBe(true);
  });

  test("a tap on the dimmed page closes it", async () => {
    onCompact(true);
    await go(`c/${GENERAL_ID}`);
    await click(menuButton());
    expect(nav().getAttribute("data-open")).toBe("true");
    await click(document.querySelector(".shell__scrim") as HTMLElement);
    expect(nav().getAttribute("data-open")).toBe("false");
    expect(document.querySelector(".shell__scrim")).toBeNull();
  });

  test("following a link closes it, and the new page has the menu in its top bar", async () => {
    onCompact(true);
    const { router } = await go(`c/${GENERAL_ID}`);
    await click(menuButton());
    await click(within(nav()).getByRole("link", { name: "Drive" }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/drive`);
    expect(nav().getAttribute("data-open")).toBe("false");
    const bar = document.querySelector(".shell__bar") as HTMLElement;
    expect(within(bar).getByRole("button", { name: "Abrir menu" })).toBeTruthy();
  });

  test("a link to the page already open closes it too", async () => {
    onCompact(true);
    await go("drive");
    await click(menuButton());
    expect(nav().getAttribute("data-open")).toBe("true");
    await click(within(nav()).getByRole("link", { name: "Drive" }));
    await settle();
    expect(nav().getAttribute("data-open")).toBe("false");
  });
});

describe("phone browser navigation (doug-0248)", () => {
  test("a conversation's header has the back arrow to Conversas, not a menu button", async () => {
    onCompact(false);
    const { router } = await go(`c/${GENERAL_ID}`, false);
    const header = document.querySelector(".channel__header") as HTMLElement;
    expect(within(header).queryByRole("button", { name: "Abrir menu" })).toBeNull();
    await click(within(header).getByRole("button", { name: "Voltar" }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/home`);
  });

  test("a page's top bar has the way back and Decisões (/waiting) with Modo Dev, no drawer button", async () => {
    onCompact(false);
    await go("tools", false);
    const top = document.querySelector(".shell__bar") as HTMLElement;
    expect(within(top).queryByRole("button", { name: "Abrir menu" })).toBeNull();
    expect(within(top).getByRole("button", { name: "Voltar" })).toBeTruthy();
    expect(
      within(top)
        .getByRole("link", { name: /^Decisões/ })
        .getAttribute("href"),
    ).toBe(`/org/${ORG_ID}/waiting`);
  });
});
