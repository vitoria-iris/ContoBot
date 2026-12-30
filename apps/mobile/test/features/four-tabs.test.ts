import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LEGACY_REDIRECTS } from "../../app.config";
import {
  ALL_TAB,
  categoryOfTab,
  categoryTab,
  folderOfTab,
  folderTab,
  kindTabs,
  rowsInFolder,
  UNREAD_TAB,
} from "../../src/features/chats/chat-tabs";
import type { ConversationRow } from "../../src/features/chats/logic";
import type { FolderBranch } from "../../src/features/chats/workspace-tree";
import { widgetHref } from "../../src/features/home/widgets";
import { moreColumns, moreGroups } from "../../src/features/shell/more-rows";
import { PLACES } from "../../src/features/shell/places";
import { isTabHref } from "../../src/lib/nav";

const root = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Every screen of the app as the address that opens it, groups and `index` left out, a parameter as `*`. */
const screens = (() => {
  const walk = (dir: string, at: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.isDirectory()) return walk(join(dir, e.name), /^\(.*\)$/.test(e.name) ? at : `${at}/${e.name}`);
      if (!e.name.endsWith(".tsx") || e.name.startsWith("_layout") || e.name.startsWith("+")) return [];
      const name = e.name.replace(/(\.web)?\.tsx$/, "");
      return [name === "index" ? at || "/" : `${at}/${name}`];
    });
  return walk(join(root, "app"), "").map((p) => new RegExp(`^${p.replace(/\[[^\]]+\]/g, "[^/]+")}$`));
})();
const opens = (href: string) => {
  const path = href.split("?")[0] ?? href;
  const to = LEGACY_REDIRECTS.find((r) => r.source === path)?.destination ?? path;
  return screens.some((s) => s.test(to));
};

describe("addresses already out open the right place", () => {
  test("the old tabs, settings and the bell's page", () => {
    for (const href of [
      "/",
      "/home",
      "/chats",
      "/portal",
      "/reviews",
      "/tools",
      "/you",
      "/settings",
      "/settings-sheet",
      "/me",
      "/activity",
      "/activity?filter=waiting",
      "/agents",
      "/usage-sheet",
      "/workspaces-sheet",
      "/me/account",
      "/settings/devices",
    ])
      expect({ href, opens: opens(href) }).toEqual({ href, opens: true });
  });

  test("every widget opens a screen the app has", () => {
    for (const id of ["decisions", "changes", "working", "deliveries", "agenda", "tasks", "review", "aiUsage"] as const)
      expect({ id, opens: opens(widgetHref(id, [])) }).toEqual({ id, opens: true });
  });

  test("a place of the bar is gone to, never stacked over another; a page that left it is pushed", () => {
    for (const href of ["/", "/agents", "/activity", "/activity?filter=waiting", "/tools"])
      expect({ href, tab: isTabHref(href) }).toEqual({ href, tab: true });
    for (const href of ["/portal", "/reviews", "/me", "/settings/general", "/agent/a1", "/activity-log"])
      expect({ href, tab: isTabHref(href) }).toEqual({ href, tab: false });
  });

  test("each place of the bar has its screen, and no page of the stack takes its address", () => {
    for (const p of PLACES) {
      expect(existsSync(join(root, "app/(app)/(tabs)", p.route, "index.tsx"))).toBe(true);
      expect(existsSync(join(root, "app/(app)", `${p.route}.tsx`))).toBe(false);
    }
  });
});

const dm = (type: "agent" | "person", id: string): ConversationRow =>
  ({ kind: "dm", key: `d:${id}`, channelId: id, with: { type, id, name: id, handle: null } }) as ConversationRow;
const group = (id: string): ConversationRow => ({ kind: "channel", key: `c:${id}`, channelId: id }) as ConversationRow;

describe("Conversas' chips", () => {
  test("a kind has a chip while there are two or more to tell apart", () => {
    expect(kindTabs([dm("agent", "a"), group("g"), dm("person", "p")])).toEqual(["agents", "channels", "people"]);
    expect(kindTabs([dm("agent", "a"), dm("agent", "b")])).toEqual([]);
    expect(kindTabs([])).toEqual([]);
  });

  test("a folder's and a category's chip never read as each other, nor as Todas or Não lidas", () => {
    expect(folderOfTab(folderTab("x"))).toBe("x");
    expect(categoryOfTab(categoryTab("x"))).toBe("x");
    expect(folderOfTab(categoryTab("x"))).toBeNull();
    for (const tab of [ALL_TAB, UNREAD_TAB, null]) expect([folderOfTab(tab), categoryOfTab(tab)]).toEqual([null, null]);
  });

  test("a folder counts what is inside its folders too", () => {
    const inner = { rows: [group("b")], children: [] } as unknown as FolderBranch;
    const outer = { rows: [group("a")], children: [inner] } as unknown as FolderBranch;
    expect(rowsInFolder(outer).map((r) => r.key)).toEqual(["c:a", "c:b"]);
  });
});

describe("Mais", () => {
  const org = (over: object) =>
    ({ id: "o", name: "Acme", role: "owner", permissions: [], chatPrefs: {}, ...over }) as never;
  const ids = (o: never, others = 3, end = { outdated: true, support: true, about: true }) =>
    moreGroups({ org: o, others, ...end }).map((g) => [g.id, g.rows.map((r) => r.id)] as const);
  const every = [
    "read",
    "invite_people",
    "view_audit",
    "view_usage",
    "manage_agents",
    "configure",
    "create_agents",
    "manage_roles",
  ];

  test("yours, what every agent shares, the company, then help: each row once", () => {
    const groups = ids(org({ permissions: every }));
    expect(groups).toEqual([
      ["you", ["status", "workspaces", "notices", "appLock", "look"]],
      ["agents", ["usage", "connectors", "skills", "memory", "vault"]],
      ["company", ["outdated", "general", "members", "governance", "computers"]],
      ["end", ["support", "about"]],
    ]);
  });

  test("a group with nothing to open is left out; alone in a personal workspace there are no people", () => {
    expect(
      ids(org({ role: "member", permissions: ["post"] }), 3, { outdated: false, support: false, about: false }).map(
        ([g]) => g,
      ),
    ).toEqual(["you", "agents"]);
    const alone = ids(org({ mode: "personal", permissions: every }), 0).flatMap(([, rows]) => rows);
    expect(alone).not.toContain("members");
    expect(alone).toContain("developer");
  });

  test("every row's page exists", () => {
    const rows = moreGroups({
      org: org({ permissions: every, chatPrefs: { advanced: true } }),
      others: 3,
      outdated: true,
      support: true,
      about: true,
    }).flatMap((g) => g.rows);
    for (const r of rows) if (r.href) expect({ id: r.id, opens: opens(r.href) }).toEqual({ id: r.id, opens: true });
  });

  test("four icons a row on a phone, fewer as the text grows", () => {
    expect(moreColumns(358, 1)).toBe(4);
    expect(moreColumns(288, 1)).toBe(3);
    expect(moreColumns(358, 1.4)).toBe(3);
    expect(moreColumns(288, 3)).toBe(2);
  });
});

describe("the agent's page and its conversation", () => {
  test("the name opens the profile; Nova sessão and the earlier ones stay in the conversation's menu", () => {
    const chat = read("src/features/chat/ChatScreen.tsx");
    expect(chat).toContain("router.push(`/agent/${dmAgentId}`)");
    expect(chat).toContain('t("mobile.vidro.chat.newSession")');
    expect(chat).toContain('t("mobile.vidro.chat.earlierSessions")');
    expect(chat).toContain('t("mobile.vidro.chat.mainChat")');
  });

  test("a routine is turned on and off on its row, held at what was chosen until the answer is read", () => {
    const rows = read("src/features/agents/AgentRoutines.tsx");
    expect(rows).toContain("setActive(!on, () => setHeld(null))");
    expect(rows).toContain("toggle: on,");
  });
});
