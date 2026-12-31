import type { AgentGroup, SidebarFolder, SidebarPins } from "@contobot/client";
import { sectorFolders, sectorTab } from "@contobot/client/lib/lab-list";
import { type LabRow, labHome, labKeyOf } from "./lab-list";
import type { ConversationRow } from "./logic";
import { openSectorOf } from "./sectors";
import type { FolderBranch } from "./workspace-tree";

/*
 * The conversations as one list with chips over it (docs/adr/doug-0247-one-list-home.md): which chip is on, and which
 * conversations it shows. The order inside a list is the web's (`labHome`). Pure, so it is unit-tested.
 */

/** The chips that aren't a folder, a sector or a category: Todas and Não lidas. */
export const ALL_TAB = "all";
export const UNREAD_TAB = "unread";

/** A workspace folder's chip (a QG). */
export const branchTab = (folderId: string) => `folder:${folderId}`;

/** What the chosen chip stands for; `tab` is its key. */
export type InboxScope =
  | { kind: "all"; tab: string }
  | { kind: "unread"; tab: string }
  | { kind: "folder"; tab: string; branch: FolderBranch }
  | { kind: "sector"; tab: string; sector: AgentGroup }
  | { kind: "category"; tab: string; id: string };

/** The chip pressed, among the ones there are now: one that went falls back to Todas. */
export function inboxScope(
  tab: string | null,
  has: { branches: readonly FolderBranch[]; sectors: readonly AgentGroup[]; categories: readonly SidebarFolder[] },
): InboxScope {
  if (tab === UNREAD_TAB) return { kind: "unread", tab };
  const branch = tab ? has.branches.find((b) => branchTab(b.folder.id) === tab) : undefined;
  if (tab && branch) return { kind: "folder", tab, branch };
  const sector = openSectorOf(tab, has.sectors);
  if (sector) return { kind: "sector", tab: sectorTab(sector.id), sector };
  if (tab && has.categories.some((f) => f.id === tab)) return { kind: "category", tab, id: tab };
  return { kind: "all", tab: ALL_TAB };
}

/** Every conversation in a folder and in the folders inside it. */
export const branchRows = (branch: FolderBranch): ConversationRow[] => [
  ...branch.rows,
  ...branch.children.flatMap(branchRows),
];

export interface InboxInput {
  /** Every conversation the person can see here (`useLabSource`). */
  rows: readonly ConversationRow[];
  pins: SidebarPins;
  pinOrder: readonly string[];
  categories: readonly SidebarFolder[];
  /** The ContoBot's agent id: the first row of Todas. */
  rightHandId: string | undefined;
  nameOf: (row: ConversationRow) => string;
  /** "Por nome" in place of the latest message; what is pinned keeps its order. */
  byName: boolean;
}

/** The chosen chip's conversations: what is pinned on top, then the rest. */
export function inboxRows(scope: InboxScope, input: InboxInput): { pinned: LabRow[]; rest: LabRow[] } {
  const { pins, pinOrder, rightHandId, nameOf, categories } = input;
  let rows = input.rows;
  let folders = categories;
  let folderId: string | null = null;
  if (scope.kind === "folder") {
    const inside = new Set(branchRows(scope.branch).map(labKeyOf));
    rows = rows.filter((r) => inside.has(labKeyOf(r)));
  } else if (scope.kind === "sector") {
    folders = sectorFolders([scope.sector]);
    folderId = sectorTab(scope.sector.id);
  } else if (scope.kind === "category") {
    folderId = scope.id;
  } else if (scope.kind === "unread") {
    rows = rows.filter((r) => r.unread > 0);
  }
  const { pinned, rest } = labHome(rows, pins, folders, rightHandId, nameOf, folderId, pinOrder);
  return {
    pinned,
    rest: input.byName
      ? [...rest].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
      : rest,
  };
}
