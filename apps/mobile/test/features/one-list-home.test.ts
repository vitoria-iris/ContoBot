import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentGroup, SidebarPins } from "@contobot/client";
import { ownMessage } from "../../src/features/chat/bubble-glass";
import {
  ALL_TAB,
  branchRows,
  type InboxInput,
  type InboxScope,
  inboxRows,
  inboxScope,
  UNREAD_TAB,
} from "../../src/features/chats/inbox";
import type { ConversationRow } from "../../src/features/chats/logic";
import { TAB_ROOT_GAP, tabRootEnd } from "../../src/features/shell/places";
import { contrastRatio } from "../../src/lib/nav";
import { SIDE_WIDTH, SPLIT_FROM, splits } from "../../src/ui/pane-width";

const app = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(app, path), "utf8");

const NO_PINS: SidebarPins = { agents: [], people: [], channels: [] };
const agent = (id: string, at: string | null, unread = 0) =>
  ({
    kind: "dm",
    key: `dm:${id}`,
    channelId: `d-${id}`,
    with: { type: "agent", id, name: id },
    at,
    unread,
  }) as never as ConversationRow;
const channel = (id: string, at: string, unread = 0) =>
  ({ kind: "channel", key: `ch:${id}`, channelId: id, name: id, at, unread, mentions: 0 }) as never as ConversationRow;

const conto = agent("conto", "2026-12-30T08:00:00Z");
const nina = agent("nina", "2026-12-30T09:38:00Z", 2);
const theo = agent("theo", "2026-12-30T09:35:00Z");
const bento = agent("bento", null);
const fiscal = channel("fiscal", "2026-12-30T09:12:00Z", 1);
const rows = [conto, nina, theo, bento, fiscal];

const input: InboxInput = {
  rows,
  pins: NO_PINS,
  pinOrder: [],
  categories: [{ id: "c1", name: "Clientes", items: ["c:fiscal"] }],
  rightHandId: "conto",
  nameOf: (r) => (r.kind === "channel" ? r.name : r.kind === "dm" ? r.with.name : r.title),
  byName: false,
};
const branch = (id: string, own: ConversationRow[], children: never[] = []) =>
  ({ folder: { id, name: id }, rows: own, children, count: own.length }) as never;
const sector = { id: "s1", name: "Contábil", agentIds: ["theo"] } as never as AgentGroup;
const keys = (scope: InboxScope, over: Partial<InboxInput> = {}) => {
  const { pinned, rest } = inboxRows(scope, { ...input, ...over });
  return [pinned.map((r) => r.key), rest.map((r) => r.key)];
};

describe("the conversations as one list (doug-0247)", () => {
  test("Todas: the ContoBot, what is pinned, then the latest message first and who never spoke at the end", () => {
    expect(keys({ kind: "all", tab: ALL_TAB })).toEqual([["a:conto"], ["a:nina", "a:theo", "c:fiscal", "a:bento"]]);
    expect(keys({ kind: "all", tab: ALL_TAB }, { pins: { ...NO_PINS, channels: ["fiscal"] } })).toEqual([
      ["a:conto", "c:fiscal"],
      ["a:nina", "a:theo", "a:bento"],
    ]);
    // By name, what is pinned stays where it was.
    expect(keys({ kind: "all", tab: ALL_TAB }, { byName: true })).toEqual([
      ["a:conto"],
      ["a:bento", "c:fiscal", "a:nina", "a:theo"],
    ]);
  });

  test("Não lidas, a sector and a category show only their conversations", () => {
    expect(keys({ kind: "unread", tab: UNREAD_TAB })).toEqual([[], ["a:nina", "c:fiscal"]]);
    expect(keys({ kind: "sector", tab: "group:s1", sector })).toEqual([[], ["a:theo"]]);
    expect(keys({ kind: "category", tab: "c1", id: "c1" })).toEqual([[], ["c:fiscal"]]);
  });

  test("the pinned and the folders are on the first page, and a closed folder counts what is inside it", () => {
    expect(branchRows(branch("qg", [nina], [branch("sub", [fiscal])]))).toEqual([nina, fiscal]);
    const screen = read("src/features/chats/ChatsScreen.tsx");
    expect(screen).toContain("<FavoritesStrip");
    expect(screen).toContain("{onTodas ? tree?.folders.map(folderView) : null}");
  });

  test("a chip that went falls back to Todas", () => {
    const has = { sectors: [sector], categories: input.categories };
    expect(inboxScope(null, has).kind).toBe("all");
    expect(inboxScope(UNREAD_TAB, has).kind).toBe("unread");
    expect(inboxScope("c1", has).kind).toBe("category");
    expect(inboxScope("gone", has)).toEqual({ kind: "all", tab: ALL_TAB });
  });

  test("no tab bar: the conversations are `/`, and what left the bar is pushed with its way back", () => {
    expect(read("app/(app)/(tabs)/_layout.tsx")).not.toContain("NativeTabs");
    expect(existsSync(join(app, "app/(app)/(tabs)/_layout.web.tsx"))).toBe(false);
    const layout = read("app/(app)/_layout.tsx");
    for (const name of ["menu", "today", "portal/index", "reviews", "tools"])
      expect(layout).toContain(`<Stack.Screen name="${name}" options={place} />`);
    expect(tabRootEnd(34)).toBe(34 + TAB_ROOT_GAP);
    expect(tabRootEnd(Number.NaN)).toBe(TAB_ROOT_GAP);
  });

  test("my message in light: white on petrol, read at 4.5:1 or more, its time too", () => {
    const mine = ownMessage("light");
    expect(contrastRatio(mine.ink ?? "", mine.base)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(mine.stamp ?? "", mine.base)).toBeGreaterThanOrEqual(4.5);
    expect(ownMessage("dark").ink).toBeNull();
  });
});

describe("two panes on a wide window (doug-0247)", () => {
  test("from an iPad mini held upright; phones and Slide Over keep one column", () => {
    for (const width of [744, 820, 1024, 1180, 1366]) expect(splits(width)).toBe(true);
    for (const width of [320, 375, 390, 440, 507]) expect(splits(width)).toBe(false);
    // What is left on the right is never narrower than a phone.
    expect(SPLIT_FROM - SIDE_WIDTH).toBeGreaterThanOrEqual(390);
  });

  test("the iPad is a device of the build, and no pushed screen measures the whole window", () => {
    expect(read("app.config.ts")).toContain("supportsTablet: true");
    for (const file of ["chat/ChatScreen", "chat/ChatTitle", "kanban/BoardScreen", "home/HomeWidgets"])
      expect(read(`src/features/${file}.tsx`)).not.toContain("useWindowDimensions(");
  });
});
