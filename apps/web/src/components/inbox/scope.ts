import type { AgentGroup, SidebarFolder, WorkspaceFolder, WorkspaceFolderTree } from "@contobot/client";
import { itemsOf, subfoldersOf } from "@contobot/client";
import { chatList, type Listed, sectorFolders, sectorTab } from "@contobot/client/lib/lab-list";

/*
 * The conversations as one list with chips over it (docs/adr/doug-0248-one-list-browser.md), as the phone app's
 * (`apps/mobile/src/features/chats/inbox.ts`): which chips there are, which conversations each shows, the pinned as a
 * strip of faces and the workspace's folders as a tree. Pure.
 */

/** The chips that aren't a sector or a category: Todas and Não lidas. */
export const ALL_TAB = "all";
export const UNREAD_TAB = "unread";

export interface InboxChip {
  tab: string;
  name: string;
}

export interface InboxParts {
  sectors: readonly AgentGroup[];
  categories: readonly SidebarFolder[];
}

/** The chips after Todas and Não lidas: the sectors, then the person's own categories. */
export const inboxChips = ({ sectors, categories }: InboxParts): InboxChip[] => [
  ...sectors.map((g) => ({ tab: sectorTab(g.id), name: g.name })),
  ...categories.map((f) => ({ tab: f.id, name: f.name })),
];

/** The chip that is on, among the ones there are now: one that went falls back to Todas. */
export const inboxTab = (tab: string, chips: readonly InboxChip[]) =>
  tab === UNREAD_TAB || chips.some((c) => c.tab === tab) ? tab : ALL_TAB;

export interface InboxRow extends Listed {
  unread: number;
  doug?: boolean;
}

/**
 * The chosen chip's conversations: what the person pinned, then the latest message on top ("Por nome" orders those by
 * their name instead). On Todas, what the strip or a folder already holds is out of it (`apart`).
 */
export function inboxRows<T extends InboxRow>(
  tab: string,
  rows: readonly T[],
  { sectors, categories }: InboxParts,
  pinned: ReadonlySet<string>,
  byName: boolean,
  apart: ReadonlySet<string> = new Set(),
): T[] {
  let shown = rows;
  let folders: readonly SidebarFolder[] = categories;
  let folderId: string | null = null;
  const sector = sectors.find((g) => sectorTab(g.id) === tab);
  if (tab === UNREAD_TAB) shown = rows.filter((r) => r.unread > 0);
  else if (sector) {
    folders = sectorFolders([sector]);
    folderId = sectorTab(sector.id);
  } else if (tab === ALL_TAB) shown = rows.filter((r) => !apart.has(r.key));
  else folderId = tab;
  const listed = chatList(shown, pinned, folders, folderId);
  if (!byName) return listed;
  return [
    ...listed.filter((r) => pinned.has(r.key)),
    ...listed
      .filter((r) => !pinned.has(r.key))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
  ];
}

/** The strip of faces on top: the ContoBot, then what the person pinned, in their own order. */
export function inboxStrip<T extends InboxRow>(rows: readonly T[], order: readonly string[]): T[] {
  const first = rows.find((r) => r.doug);
  const pinned = order.flatMap((key) => rows.find((r) => r.key === key && r !== first) ?? []);
  return first ? [first, ...pinned] : pinned;
}

export interface InboxBranch<T> {
  folder: WorkspaceFolder;
  rows: T[];
  children: InboxBranch<T>[];
  /** Its conversations and the ones in the folders inside it. */
  all: T[];
}

/** The workspace's folders with the conversations the person sees in each, in the workspace's own order. */
export function inboxTree<T extends InboxRow>(tree: WorkspaceFolderTree, rows: readonly T[]): InboxBranch<T>[] {
  const byKey = new Map<string, T>(rows.map((r) => [r.key, r]));
  const under = (parentId: string | null): InboxBranch<T>[] =>
    subfoldersOf(tree, parentId).map((folder) => {
      const own = itemsOf(tree, folder.id).flatMap(
        (i) => byKey.get(`${i.kind === "agent" ? "a" : "c"}:${i.itemId}`) ?? [],
      );
      const children = under(folder.id);
      return { folder, rows: own, children, all: [...own, ...children.flatMap((c) => c.all)] };
    });
  return under(null);
}
