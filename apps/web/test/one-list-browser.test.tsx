import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentGroup, ApiClient, VideoReviewSummary } from "@contobot/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ALL_TAB,
  type InboxRow,
  inboxChips,
  inboxRows,
  inboxStrip,
  inboxTab,
  inboxTree,
  UNREAD_TAB,
} from "@/components/inbox/scope";
import { COMPACT_QUERY, TOUCH_TABLET_QUERY } from "@/components/nav-id";
import { countToSchedule, mobileTabBadge, phoneNotices } from "@/components/phone-places";
import { PRIMARY_TOOLS, toolsPageTiles } from "@/pages/ToolsPage";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, settle } from "./render";

let restore: (() => void) | null = null;
/** The browser at a phone's width, or a tablet held in the hand. */
function on(queries: readonly string[]) {
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    queries.includes(query)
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
  const desktop = win.__agentesDesktop;
  delete win.__agentesDesktop;
  restore = () => {
    window.matchMedia = real;
    if (desktop !== undefined) win.__agentesDesktop = desktop;
  };
}
const onPhone = () => on([COMPACT_QUERY, "(max-width: 640px)"]);
const onTablet = () => on([TOUCH_TABLET_QUERY]);

afterEach(() => {
  cleanup();
  localStorage.clear();
  restore?.();
  restore = null;
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const screen = () => within(document.body);
const names = (root: ParentNode = document) =>
  [...root.querySelectorAll(".inbox__name")].map((el) => el.textContent ?? "");

/** A workspace with two decisions waiting, a video to review and unread messages in one channel. */
function busy() {
  const now = new Date().toISOString();
  const state = withChatPrefs(
    seedState({
      authConfig: { approvalPortal: true, zimMedia: true },
      notifications: [
        notification({
          id: "n-1",
          kind: "agent_question",
          waiting: true,
          actors: [{ type: "agent", id: ADA_ID }],
          source: { channelId: ENG_ID, messageId: "m-1" },
          latest: { title: "Pergunta", text: "Posso seguir?" },
          createdAt: now,
        }),
        notification({
          id: "n-2",
          kind: "secret_request",
          waiting: true,
          actors: [{ type: "agent", id: ADA_ID }],
          source: { channelId: GENERAL_ID, messageId: "m-2" },
          latest: { title: "Senha", text: "Preciso da chave." },
          createdAt: now,
        }),
      ],
    }),
    {},
  );
  const general = state.channels.find((c) => c.id === GENERAL_ID);
  if (general) {
    general.unreadCount = 4;
    general.lastMessage = {
      id: "m-last",
      authorType: "person",
      authorId: null,
      authorName: "Ana",
      preview: "Oi!",
      createdAt: now,
    };
  }
  const api = createFakeApi(state) as ApiClient;
  const reviews: VideoReviewSummary[] = [
    {
      id: "r1",
      medium: "video",
      title: "Teaser",
      client: "aurora",
      status: "in_review",
      version: 1,
      artifactId: null,
      cover: null,
      agent: { id: ADA_ID, name: "Ada", handle: "ada" },
      channelId: ENG_ID,
      threadId: null,
      openNotes: 0,
      updatedAt: now,
      createdAt: now,
    },
  ];
  api.videoReviews = { ...api.videoReviews, list: async () => ({ reviews }) } as ApiClient["videoReviews"];

  return { api, state };
}

describe("the list's chips and order (doug-0248)", () => {
  const row = (key: string, at: string | null, over: Partial<InboxRow> = {}): InboxRow =>
    ({ key, name: key.slice(2), at, unread: 0, ...over }) as InboxRow;
  const rows = [
    row("a:conto", "2026-12-30T08:00:00Z", { doug: true }),
    row("a:nina", "2026-12-30T09:38:00Z", { unread: 2 }),
    row("a:theo", "2026-12-30T09:35:00Z"),
    row("a:bento", null),
    row("c:fiscal", "2026-12-30T09:12:00Z", { unread: 1 }),
  ];
  const tree = {
    folders: [
      { id: "qg", parentId: null, name: "QG Fiscal", color: null, position: 0 },
      { id: "sub", parentId: "qg", name: "Guias", color: null, position: 0 },
    ],
    items: [
      { kind: "agent" as const, itemId: "nina", folderId: "qg", position: 0 },
      { kind: "channel" as const, itemId: "fiscal", folderId: "sub", position: 0 },
      { kind: "agent" as const, itemId: "hidden", folderId: "sub", position: 1 },
    ],
  };
  const parts = {
    sectors: [{ id: "s1", name: "Contábil", agentIds: ["theo"] } as unknown as AgentGroup],
    categories: [{ id: "c1", name: "Clientes", items: ["c:fiscal" as const] }],
  };
  const shown = (tab: string, pinned: string[] = [], byName = false, apart: string[] = []) =>
    inboxRows(tab, rows, parts, new Set(pinned), byName, new Set(apart)).map((r) => r.key);

  test("the strip on top: the ContoBot, then the pins in the person's order", () => {
    expect(inboxStrip(rows, ["c:fiscal", "a:gone", "a:theo", "a:conto"]).map((r) => r.key)).toEqual([
      "a:conto",
      "c:fiscal",
      "a:theo",
    ]);
  });

  test("the folders as a tree: each with its own conversations, and all the ones inside it for the count", () => {
    const [qg, ...others] = inboxTree(tree, rows);
    expect(others).toEqual([]);
    expect(qg?.rows.map((r) => r.key)).toEqual(["a:nina"]);
    expect(qg?.children.map((c) => [c.folder.name, c.rows.map((r) => r.key)])).toEqual([["Guias", ["c:fiscal"]]]);
    expect(qg?.all.map((r) => r.key)).toEqual(["a:nina", "c:fiscal"]);
  });

  test("Todas: the latest message first, who never spoke at the end, without what the strip and the folders hold", () => {
    const apart = ["a:conto", "c:fiscal"];
    expect(shown(ALL_TAB, ["c:fiscal"], false, apart)).toEqual(["a:nina", "a:theo", "a:bento"]);
    expect(shown(ALL_TAB, ["c:fiscal"], true, apart)).toEqual(["a:bento", "a:nina", "a:theo"]);
  });

  test("a chip per sector and category, each with its conversations alone, the pinned and foldered too", () => {
    const chips = inboxChips(parts);
    expect(chips.map((c) => c.name)).toEqual(["Contábil", "Clientes"]);
    expect(shown(UNREAD_TAB, [], false, ["a:nina"])).toEqual(["a:nina", "c:fiscal"]);
    expect(shown(chips[0]?.tab ?? "")).toEqual(["a:theo"]);
    expect(shown("c1", [], false, ["c:fiscal"])).toEqual(["c:fiscal"]);
    // A chip that went falls back to Todas.
    expect(inboxTab("gone", chips)).toBe(ALL_TAB);
    expect(inboxTab("c1", chips)).toBe("c1");
  });
});

describe("a phone's browser", () => {
  test("opens on the conversations, with what waits on the person over them and no tab bar", async () => {
    onPhone();
    const { api } = busy();
    const { router } = await renderApp(`/org/${ORG_ID}/home`, { api });
    await settle(10);
    expect(document.querySelector(".vd-tabbar")).toBeNull();
    expect(document.querySelector(".sidebar")).toBeNull();
    expect(names()).toContain("Ada");
    const band = document.querySelector(".inbox__band") as HTMLElement;
    expect(band.textContent).toContain("2 decisões esperando você");
    expect(band.getAttribute("href")).toBe(`/org/${ORG_ID}/notifications`);
    // Não lidas narrows the list to what is unread.
    const all = names().length;
    await click(screen().getByRole("button", { name: /^Não lidas/ }));
    expect(names().length).toBeGreaterThan(0);
    expect(names().length).toBeLessThan(all);
    // The old address of the conversations is the same list.
    await act(async () => void router.navigate({ to: "/org/$orgId/conversations", params: { orgId: ORG_ID } }));
    await settle(6);
    expect(document.querySelector(".inbox")).not.toBeNull();
  });

  test("the pinned stay on top, and a folder opens and closes over the other conversations", async () => {
    onPhone();
    const { api, state } = busy();
    state.sidebarView = {
      agentSort: "recent",
      showAllAgents: false,
      pins: { agents: [ADA_ID], channels: [], people: [] },
    };
    const qg = await api.workspaceFolders.create(ORG_ID, { name: "QG Fiscal", parentId: null });
    await api.workspaceFolders.place(ORG_ID, {
      kind: "channel",
      itemId: GENERAL_ID,
      folderId: qg.id,
      position: 0,
    });
    await renderApp(`/org/${ORG_ID}/home`, { api });
    await settle(10);
    expect(document.querySelector(".inbox__strip")?.textContent).toContain("Ada");
    expect(names()).not.toContain("Ada");
    const head = () => screen().getByRole("button", { name: /QG Fiscal/ });
    const inside = () => names(document.querySelector(".inbox__folder") as HTMLElement);
    expect(head().getAttribute("aria-expanded")).toBe("true");
    expect(inside().length).toBe(1);
    // What is in the folder isn't listed again under it.
    const [general] = inside();
    expect(names().filter((n) => n === general).length).toBe(1);
    await click(head());
    expect(head().getAttribute("aria-expanded")).toBe("false");
    expect(inside()).toEqual([]);
    expect(within(head()).getByRole("img", { name: /^4/ }).textContent).toBe("4");
  });

  test("the face opens the menu: the places with what waits in each, and each page's way back", async () => {
    onPhone();
    const { api } = busy();
    const { router } = await renderApp(`/org/${ORG_ID}/home`, { api });
    await settle(10);
    await click(screen().getByRole("link", { name: "Abrir menu" }));
    await settle(8);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/menu`);
    const menu = within(document.querySelector(".inbox-menu") as HTMLElement);
    const link = (name: RegExp) => menu.getByRole("link", { name });
    expect(link(/^Resumo/).getAttribute("href")).toBe(`/org/${ORG_ID}/today`);
    expect(link(/^Gestão/).getAttribute("href")).toBe(`/org/${ORG_ID}/portal`);
    expect(link(/^Revisão/).textContent).toContain("1");
    expect(link(/^Notificações/).textContent).toContain("2");
    expect(link(/^Computador/).getAttribute("href")).toBe(`/org/${ORG_ID}/settings/devices`);
    await click(link(/^Resumo/));
    await settle(8);
    expect(document.querySelector(".lab-home__title")).not.toBeNull();
    // The bell stays on every page's top bar, and the arrow goes back to the menu it came from.
    const top = within(document.querySelector(".shell__bar") as HTMLElement);
    expect(top.getByRole("link", { name: /^Notificações/ }).querySelector(".shell__bar-count")?.textContent).toBe("2");
    await click(top.getByRole("button", { name: "Voltar" }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/menu`);
    await click(screen().getByRole("link", { name: "Fechar" }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/home`);
  });

  test("a conversation with an agent is its name, one menu and the words: no tabs, no faces, scheduling in the +", async () => {
    onPhone();
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(withChatPrefs(seedState(), {})) });
    await settle(12);
    const head = document.querySelector(".lab-head") as HTMLElement;
    expect(head.textContent).toBe("Ada");
    expect(head.querySelector(".lab-sessions")).toBeNull();
    expect(head.querySelectorAll(".lab-head__end button").length).toBe(1);
    expect(document.querySelector(".channel__messages")?.getAttribute("data-faces")).toBe("false");
    const open = (el: Element) => act(async () => fireEvent.pointerDown(el, { button: 0, ctrlKey: false }));
    await open(head.querySelector(".vd-convpill__btn") as HTMLElement);
    const items = () =>
      screen()
        .getAllByRole("menuitem")
        .map((el) => el.textContent);
    expect(items()).toEqual(expect.arrayContaining(["Nova sessão", "Sessões anteriores", "Detalhes"]));
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    expect(document.querySelector(".ac-composer__tool")).toBeNull();
    await open(document.querySelector(".ac-composer__plus") as HTMLElement);
    await click(screen().getByRole("menuitem", { name: "Agendar mensagem" }));
    await settle(4);
    expect(screen().getByRole("dialog")).toBeTruthy();
  });

  test("a personal workspace has the same list and menu", async () => {
    onPhone();
    const state = withChatPrefs(seedState(), {});
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    await renderApp(`/org/${ORG_ID}/home`, { api: createFakeApi(state) });
    await settle(8);
    expect(document.querySelector(".inbox")).not.toBeNull();
    expect(screen().getByRole("link", { name: "Abrir menu" })).toBeTruthy();
  });

  test("the badge's words, what is ready to schedule and the bell", () => {
    expect([0, -3, 1, 99, 100].map(mobileTabBadge)).toEqual([undefined, undefined, "1", "99", "99+"]);
    expect(
      countToSchedule([
        { status: "approved", released: false },
        { status: "approved", released: true },
        { status: "adjusting", released: false },
      ]),
    ).toBe(1);
    const t = ((key: string, o?: { count?: number }) =>
      key === "notifications.summaryWaiting" ? `${o?.count} esperando` : key) as never;
    expect(phoneNotices(t, ORG_ID, `/org/${ORG_ID}/home`, 2, true)).toEqual({
      href: `/org/${ORG_ID}/notifications`,
      icon: "bell",
      label: "notifications.title, 2 esperando",
      badge: "2",
      active: false,
    });
    expect(phoneNotices(t, ORG_ID, `/org/${ORG_ID}/waiting`, 0, false)).toEqual({
      href: `/org/${ORG_ID}/waiting`,
      icon: "decide",
      label: "places.decisions",
      active: true,
    });
  });

  test("ToolsPage primary grid matches the 10 iPhone app tools in order", () => {
    expect(PRIMARY_TOOLS).toEqual([
      "issues",
      "routines",
      "drive",
      "calendar",
      "whatsapp",
      "dashboards",
      "media",
      "team",
      "vault",
      "computer",
    ]);
    const all = toolsPageTiles([], { media: true, whatsapp: true, member: true });
    expect(all.first).toEqual([...PRIMARY_TOOLS]);
  });
});

describe("a tablet's browser", () => {
  test("the list stands beside the page, in the sidebar's and the rail's place", async () => {
    onTablet();
    const { api } = busy();
    const { router } = await renderApp(`/org/${ORG_ID}/home`, { api });
    await settle(10);
    const side = document.querySelector(".inbox-side") as HTMLElement;
    expect(names(side)).toContain("Ada");
    expect(document.querySelector(".sidebar")).toBeNull();
    expect(document.querySelector(".lab-rail")).toBeNull();
    expect(document.querySelector(".inbox-pick")?.textContent).toContain("Escolha uma conversa");
    // A conversation opens on the right, the list still there with its row marked.
    const ada = [...side.querySelectorAll<HTMLElement>(".inbox__row")].find((r) => r.textContent?.includes("Ada"));
    await click(ada as HTMLElement);
    await settle(8);
    expect(router.state.location.pathname).toContain("/dm/agent/");
    expect(document.querySelector('.inbox-side .inbox__row[aria-current="page"]')?.textContent).toContain("Ada");
    expect(document.querySelector(".inbox-pick")).toBeNull();
  });

  test("it goes by the finger, not by the width: a computer's window of that size keeps its sidebar", async () => {
    expect(TOUCH_TABLET_QUERY).toBe("(min-width: 761px) and (max-width: 1400px) and (pointer: coarse)");
    await renderApp(`/org/${ORG_ID}/home`, { api: createFakeApi(withChatPrefs(seedState(), {})) });
    await settle(8);
    expect(document.querySelector(".inbox-side")).toBeNull();
    expect(document.querySelector(".sidebar")).not.toBeNull();
  });
});

test("the list and the menu draw their own top on a phone, and the settings have one way back", () => {
  const css = readFileSync(join(import.meta.dir, "../src/responsive.css"), "utf8");
  expect(css).toContain(".shell__main .inbox, .inbox-menu)) .shell__bar {");
  expect(css).toContain(".shell:has(> .shell__bar .shell__bar-back) .settings__back {");
});
