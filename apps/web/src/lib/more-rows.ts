import type { AuthConfig, OrgSummary } from "@contobot/client";
import { settingsSectionNameKey } from "@contobot/client/lib/personal-view";
import { settingsNav } from "@contobot/client/lib/settings-nav";
import { showsAdvanced } from "@contobot/client/lib/simple-mode";
import { isPersonal } from "@contobot/client/lib/workspace-mode";
import type { IconName } from "@contobot/ui";
import { SETTINGS_SECTIONS, type SettingsSection, settingsParts, settingsShort } from "@/pages/settings-sections";

/*
 * Every setting of the phone browser, once, in the app's three groups (docs/adr/doug-0045-simple-mode.md, addendum
 * 2026-12-30): what is the person's, what every agent shares, and the company. Pure, so what each person sees is
 * unit-tested. Who may open what is the settings' own rule (`SETTINGS_SECTIONS`): this only says where each row stands,
 * and a section the settings' list gains stands under the company until it is placed.
 */
export type MoreGroupId = "you" | "agents" | "company" | "end";

export interface MoreRow {
  id: SettingsSection | "workspaces" | "memory";
  icon: IconName;
  /** The i18n key of its name. */
  label: string;
  section?: SettingsSection;
  /** A page of the workspace that is no settings section. */
  to?: string;
}

/** The sections with a row of their own here though the settings' page keeps them inside another. */
const OWN_ROWS: readonly SettingsSection[] = ["notifications", "skills", "vault", "support", "about"];

const GROUP: Partial<Record<SettingsSection, MoreGroupId>> = {
  notifications: "you",
  apps: "you",
  usage: "agents",
  connectors: "agents",
  skills: "agents",
  vault: "agents",
  support: "end",
  about: "end",
};

/** The names the app gives them; any other keeps the settings' own. */
const NAME: Partial<Record<SettingsSection, string>> = {
  notifications: "phoneNav.row.notices",
  start: "phoneNav.row.company",
  members: "phoneNav.row.people",
  skills: "phoneNav.row.skills",
  vault: "phoneNav.row.vault",
  devices: "phoneNav.row.computers",
  usage: "places.settings.entry.usage",
  connectors: "places.settings.entry.connectors",
  governance: "places.settings.entry.governance",
  developer: "places.settings.entry.developer",
};

const ORDER: readonly string[] = [
  "workspaces",
  "notifications",
  "usage",
  "connectors",
  "skills",
  "memory",
  "vault",
  "start",
  "general",
  "members",
  "governance",
  "devices",
  "billing",
];

/** The rows of Mais this person has, group by group; an empty group is left out. Sua conta is the card over them. */
export function moreGroups(
  org: OrgSummary,
  server: AuthConfig | undefined,
  others: number | undefined,
): { id: MoreGroupId; rows: MoreRow[] }[] {
  const personal = isPersonal(org);
  const advanced = showsAdvanced(org);
  const open = SETTINGS_SECTIONS.filter((s) => s.allowed(org, server));
  const nav = settingsNav(open, settingsShort(org, server, others, advanced), settingsParts(org, advanced));
  const listed = new Set<SettingsSection>([
    ...nav.main.map((s) => s.id),
    // A team's other sections open inside their entries; a personal workspace lists them all.
    ...(personal ? nav.advanced.map((s) => s.id) : []),
    ...OWN_ROWS,
  ]);
  listed.delete("account");
  const rows: Record<MoreGroupId, MoreRow[]> = {
    you: [{ id: "workspaces", icon: "grid", label: "places.workspaces.title" }],
    agents: [{ id: "memory", icon: "star", label: "phoneNav.row.memory", to: "/org/$orgId/memory" }],
    company: [],
    end: [],
  };
  for (const s of open)
    if (listed.has(s.id))
      rows[GROUP[s.id] ?? "company"].push({
        id: s.id,
        icon: s.icon,
        label: (personal ? undefined : NAME[s.id]) ?? settingsSectionNameKey(org, s.id),
        section: s.id,
      });
  const rank = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  return (["you", "agents", "company", "end"] as const)
    .map((id) => ({ id, rows: rows[id].sort((a, b) => rank(a.id) - rank(b.id)) }))
    .filter((g) => g.rows.length > 0);
}
