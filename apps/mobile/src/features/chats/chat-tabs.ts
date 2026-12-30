import type { ConversationRow } from "./logic";
import type { FolderBranch } from "./workspace-tree";

/**
 * The chips over Conversas' one list (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30), pure so they are
 * unit-tested: Todas and Não lidas, then what the conversations are (agents, groups or clients, people), the team's
 * folders, its sectors and the person's own categories. A chip only narrows the list: Todas always holds every one.
 */
export const ALL_TAB = "all";
export const UNREAD_TAB = "unread";

export type KindTab = "agents" | "channels" | "people";

export const kindOf = (r: ConversationRow): KindTab | null =>
  r.kind === "channel" ? "channels" : r.kind === "dm" ? (r.with.type === "agent" ? "agents" : "people") : null;

/** The kinds that have a conversation here, while there are two or more to tell apart. */
export function kindTabs(rows: readonly ConversationRow[]): KindTab[] {
  const here = new Set(rows.map(kindOf));
  const kinds = (["agents", "channels", "people"] as const).filter((k) => here.has(k));
  return kinds.length > 1 ? kinds : [];
}

export const isKindTab = (tab: string | null): tab is KindTab =>
  tab === "agents" || tab === "channels" || tab === "people";

const FOLDER = "team-folder:";
const CATEGORY = "channel-category:";
export const folderTab = (id: string) => `${FOLDER}${id}`;
export const categoryTab = (id: string) => `${CATEGORY}${id}`;
export const folderOfTab = (tab: string | null) => (tab?.startsWith(FOLDER) ? tab.slice(FOLDER.length) : null);
export const categoryOfTab = (tab: string | null) => (tab?.startsWith(CATEGORY) ? tab.slice(CATEGORY.length) : null);

/** Every conversation in a folder, the ones in the folders inside it too. */
export const rowsInFolder = (b: FolderBranch): ConversationRow[] => [...b.rows, ...b.children.flatMap(rowsInFolder)];
