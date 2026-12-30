import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { isRightHand } from "@contobot/client/lib/right-hand";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY } from "@/components/NavDrawer";
import { MOBILE_TABS } from "@/components/Places";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

let restore: (() => void) | null = null;
function onPhone() {
  restore?.();
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    query === COMPACT_QUERY || query === "(max-width: 640px)" || query === "(max-width: 760px)"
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
  restore = () => {
    window.matchMedia = real;
  };
}

afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
});

describe('phone: four tabs, "Hoje" and every conversation on Conversas', () => {
  test("the tab bar lists Conversas, Agentes, Pendências, Mais", () => {
    expect(MOBILE_TABS.map((t) => t.id)).toEqual(["conversations", "agents", "pending", "more"]);
  });

  test('one list with every conversation; "Hoje" opens the old Início; by type, loose agents, folders and all groups', async () => {
    onPhone();
    const state = seedState();
    const agent = state.agents.find((a) => !isRightHand(a) && a.canTalk !== false);
    const channel = state.channels.find((c) => c.isMember);
    if (!agent || !channel) throw new Error("the seed changed");
    // Give one group a recent message and add a quiet group with no messages yet: Conversas must show both.
    channel.lastMessage = {
      id: "last-1",
      authorType: "person",
      authorId: null,
      authorName: "Ana",
      preview: "Oi",
      createdAt: new Date().toISOString(),
    };
    state.channels.push({
      ...channel,
      id: "quiet-group",
      name: "planejamento",
      lastMessage: null,
    });
    const api = createFakeApi(state);
    const top = await api.workspaceFolders.create(ORG_ID, { name: "Atendimento" });
    await api.workspaceFolders.create(ORG_ID, { name: "Pasta vazia", parentId: top.id });
    await api.workspaceFolders.place(ORG_ID, { kind: "agent", itemId: agent.id, folderId: top.id });

    await renderApp(`/org/${ORG_ID}/home`, { api });
    await settle(12);
    const press = async (el: Element | null | undefined) => {
      if (!el) throw new Error("nothing to press");
      await act(async () => {
        fireEvent.click(el);
      });
      await settle(12);
    };
    // The old Início's address opens Conversas: "Hoje" closed over one list, the quiet group in it too.
    expect(document.body.textContent).not.toMatch(/Bom dia|Boa tarde|Boa noite/);
    const listed = () => [...document.querySelectorAll(".vd-list .vd-roster__row b")].map((el) => el.textContent);
    expect(listed()).toContain("planejamento");
    expect(listed().length).toBeGreaterThan(2);
    // A folder's chip narrows it to what the folder holds, its subfolders' too.
    const chip = (name: string) =>
      [...document.querySelectorAll(".vd-list__chips button")].find((b) => b.textContent === name);
    await press(chip("Atendimento"));
    expect(listed()).toEqual([agent.name]);
    await press(chip("Todas"));
    expect(listed()).toContain("planejamento");

    // "Hoje" opens what Início had, its widgets and their Personalizar.
    const today = () => document.querySelector(".vd-today__head") as HTMLElement;
    expect(today().getAttribute("aria-expanded")).toBe("false");
    await press(today());
    expect(today().getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).toContain("Personalizar");
    await press(today());

    // "Agrupar por tipo" keeps the blocks: the folders' tree, the loose agents, every group.
    await press(document.querySelector('.vd-clean__bar button[aria-label="Mais"]'));
    await press([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Agrupar por tipo"));
    const folders = () => [...document.querySelectorAll(".vd-roster .qg__name")].map((el) => el.textContent);
    expect(folders()).toEqual(["Atendimento"]);
    await press(document.querySelector(".vd-roster .qg__toggle"));
    expect(folders()).toEqual(["Atendimento", "Pasta vazia"]);
    const loose = [...document.querySelectorAll('.vd-roster section[aria-label="Agentes"] .vd-roster__row b')].map(
      (el) => el.textContent,
    );
    expect(loose.length).toBeGreaterThan(0);
    const groups = [...document.querySelectorAll('.vd-roster section[aria-label="Grupos"] .vd-roster__row b')].map(
      (el) => el.textContent,
    );
    expect(groups).toContain("planejamento");
    const bar = () => document.querySelector(".vd-tabbar.ac-tabbar") as HTMLElement;
    for (const label of ["Agentes", "Pendências", "Mais", "Conversas"]) {
      await act(async () => {
        fireEvent.click(within(bar()).getByRole("link", { name: new RegExp(`^${label}`) }));
      });
      await settle(10);
      expect(
        within(bar())
          .getByRole("link", { name: new RegExp(`^${label}`) })
          .getAttribute("aria-current"),
      ).toBe("page");
    }
  });
});
