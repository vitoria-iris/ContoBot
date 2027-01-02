/**
 * The settings list (web): a few entries, each a page whose tabs are the sections it holds, then Advanced with the
 * rest. Pure: which section is listed where, never who may open it. Ids are the settings sections'
 * (`/settings/{id}`), and every section keeps its own address, which opens its entry on that tab.
 */

/** The section whose page shows each of these as a tab. */
export const SETTINGS_PARTS: Readonly<Record<string, string>> = {
  invites: "members",
  notifications: "account",
  download: "account",
  approvals: "account",
  apps: "account",
  support: "account",
  media: "general",
  privacy: "general",
  // The voice of calls and messages is an AI setting: a tab of AI and usage.
  voice: "usage",
  skills: "connectors",
  vault: "connectors",
  access: "connectors",
  integrations: "connectors",
  mcps: "connectors",
};

/**
 * A team's entries, in order: Your account, Workspace, People, Roles, Governance (docs/adr/doug-0136, for who may open
 * it), AI and usage, Plan and billing (only where a billing service runs, for who may open it), Connectors.
 */
export const TEAM_SETTINGS = [
  "account",
  "general",
  "members",
  "roles",
  "governance",
  "usage",
  "billing",
  "connectors",
] as const;

/**
 * A team's short list: its entries, and Devices where the workspace's computers are the product's (Cloud). Where
 * people bring their own machines (self-host) Devices stays under Advanced.
 */
export const teamSettings = (cloud: boolean): readonly string[] =>
  cloud ? [...TEAM_SETTINGS, "devices"] : TEAM_SETTINGS;

/** Which section's page holds which as a tab: `SETTINGS_PARTS`, or simple mode's (`SIMPLE_SETTINGS_PARTS`). */
export type SettingsParts = Readonly<Record<string, string>>;

/**
 * The entry whose page shows `id`: the section that holds it, when the person may open that one (`open`) and `id` has
 * no line of its own in the short list; else `id` itself.
 */
export function settingsEntry(
  id: string,
  open: ReadonlySet<string>,
  short: readonly string[],
  parts: SettingsParts = SETTINGS_PARTS,
): string {
  const host = parts[id];
  return host && open.has(host) && !short.includes(id) ? host : id;
}

/**
 * The list from the sections the person may open (`open`, in their usual order): the short list, then Advanced with
 * every other one that no entry holds.
 */
export function settingsNav<T extends { id: string }>(
  open: readonly T[],
  short: readonly string[],
  parts: SettingsParts = SETTINGS_PARTS,
): { main: T[]; advanced: T[] } {
  const ids = new Set(open.map((s) => s.id));
  return {
    main: short.flatMap((id) => open.filter((s) => s.id === id)),
    advanced: open.filter((s) => !short.includes(s.id) && settingsEntry(s.id, ids, short, parts) === s.id),
  };
}

/**
 * The lean 9-page settings structure for a team workspace (10 when a billing service is configured). Every existing
 * section id stays valid and keeps its URL (`/settings/{id}`), and every person only sees the groups and tabs their
 * permissions open. If a group's first section isn't open for that person (e.g. a member without `configure` opening
 * `vault` under `storage`), the first open section in the group becomes that page's entry so no section is lost.
 */
export interface TeamSettingsGroupDef {
  /** Stable group id, also used as the i18n key under `places.settings.entry.<id>`. */
  id: string;
  /** Ordered section ids that belong to this page; the first open one is the nav link target. */
  sections: readonly string[];
}

export const TEAM_SETTINGS_GROUPS: readonly TeamSettingsGroupDef[] = [
  { id: "start", sections: ["start", "general", "privacy"] },
  { id: "account", sections: ["account", "notifications", "approvals", "download", "support", "about"] },
  { id: "governance", sections: ["governance", "access", "skills"] },
  { id: "usage", sections: ["usage", "voice"] },
  { id: "billing", sections: ["billing"] },
  { id: "connectors", sections: ["connectors", "integrations", "apps", "mcps", "portal"] },
  { id: "devices", sections: ["devices"] },
  { id: "members", sections: ["members", "invites", "roles", "media"] },
  { id: "storage", sections: ["storage", "vault", "import"] },
  { id: "developer", sections: ["developer", "audit", "companies"] },
] as const;

export interface ResolvedTeamSettingsGroup {
  /** Group id (`start`, `account`, `governance`, `usage`, `billing`, `connectors`, `devices`, `members`, `storage`, `developer`). */
  id: string;
  /** The open section id that this nav row links to. */
  entry: string;
  /** All open section ids belonging to this group, in display order. */
  sections: string[];
}

/** Resolves the visible team settings pages and their open sections from the caller's allowed section ids. */
export function resolveTeamSettingsGroups(open: readonly string[]): ResolvedTeamSettingsGroup[] {
  const openSet = new Set(open);
  const groups: ResolvedTeamSettingsGroup[] = [];
  for (const g of TEAM_SETTINGS_GROUPS) {
    const sections = g.sections.filter((id) => openSet.has(id));
    const entry = sections[0];
    if (entry) groups.push({ id: g.id, entry, sections });
  }
  return groups;
}

/** Returns the team settings group id that owns `sectionId`, or null for unknown sections. */
export function teamSettingsGroupOf(sectionId: string): string | null {
  return TEAM_SETTINGS_GROUPS.find((g) => g.sections.includes(sectionId))?.id ?? null;
}

/**
 * The tabs of `entry`'s page: itself first, then the sections it holds that the person may open. One tab alone is no
 * tab strip (an empty list).
 */
export function settingsTabs(
  entry: string,
  open: readonly string[],
  short: readonly string[],
  parts: SettingsParts = SETTINGS_PARTS,
): string[] {
  const ids = new Set(open);
  const held = open.filter((id) => id !== entry && settingsEntry(id, ids, short, parts) === entry);
  return held.length > 0 ? [entry, ...held] : [];
}
