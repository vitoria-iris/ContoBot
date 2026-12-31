import type { AgentGroup, SidebarFolder, WorkspaceFolderTree } from "@contobot/client";
import { folderAndBelow, subfoldersOf } from "@contobot/client";
import { type ConversationKey, chatList, type Listed, sectorFolders, sectorTab } from "@contobot/client/lib/lab-list";

/*
 * The conversations as one list with chips over it (docs/adr/doug-0248-one-list-browser.md), as the phone app's
 * (`apps/mobile/src/features/chats/inbox.ts`): which chips there are, and which conversations each shows. Pure.
 */

/** The chips that aren't a folder, a sector or a category: Todas and Não lidas. */
export const ALL_TAB = "all";
export const UNREAD_TAB = "unread";

/** A workspace folder's chip (a QG). */
export const branchTab = (folderId: string) => `folder:${folderId}`;

export interface InboxChip {
  tab: string;
  name: string;
}

export interface InboxParts {
  tree: WorkspaceFolderTree;
  sectors: readonly AgentGroup[];
  categories: readonly SidebarFolder[];
}

/** The chips after Todas and Não lidas: the workspace's top folders, the sectors, then the person's own categories. */
export const inboxChips = ({ tree, sectors, categories }: InboxParts): InboxChip[] => [
  ...subfoldersOf(tree, null).map((f) => ({ tab: branchTab(f.id), name: f.name })),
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
 * The chosen chip's conversations: on Todas the ContoBot first, then what the person pinned, then the latest message on
 * top ("Por nome" orders those by their name instead). A folder's chip shows what is in the folders inside it too.
 */
export function inboxRows<T extends InboxRow>(
  tab: string,
  rows: readonly T[],
  { tree, sectors, categories }: InboxParts,
  pinned: ReadonlySet<string>,
  byName: boolean,
): T[] {
  let shown = rows;
  let folders: readonly SidebarFolder[] = categories;
  let folderId: string | null = null;
  const branch = tree.folders.find((f) => branchTab(f.id) === tab);
  const sector = sectors.find((g) => sectorTab(g.id) === tab);
  if (tab === UNREAD_TAB) shown = rows.filter((r) => r.unread > 0);
  else if (branch) {
    const under = folderAndBelow(tree, branch.id);
    const inside = new Set<string>(
      tree.items
        .filter((i) => under.has(i.folderId))
        .map((i): ConversationKey => (i.kind === "agent" ? `a:${i.itemId}` : `c:${i.itemId}`)),
    );
    shown = rows.filter((r) => inside.has(r.key));
  } else if (sector) {
    folders = sectorFolders([sector]);
    folderId = sectorTab(sector.id);
  } else if (tab !== ALL_TAB) folderId = tab;
  const first = tab === ALL_TAB ? shown.find((r) => r.doug) : undefined;
  const listed = chatList(
    shown.filter((r) => r !== first),
    pinned,
    folders,
    folderId,
  );
  const ordered = byName
    ? [
        ...listed.filter((r) => pinned.has(r.key)),
        ...listed
          .filter((r) => !pinned.has(r.key))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
      ]
    : listed;
  return first ? [first, ...ordered] : ordered;
}
