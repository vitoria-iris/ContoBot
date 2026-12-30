import type { OrgSummary } from "@contobot/client";
import { settingsSectionNameKey } from "@contobot/client/lib/personal-view";
import { isPersonal } from "@contobot/client/lib/workspace-mode";
import type { IconName } from "@/ui/Icon";
import {
  PERSONAL_ICON,
  personalSections,
  type SettingsSection,
  sectionLabelKey,
  simpleSections,
  visibleSections,
} from "../settings/logic";
import { devSectionShown } from "./dev-section";

/**
 * Every setting of the phone, once, in three groups (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): what is
 * the person's, what every agent shares, and the company. Pure, so what each person sees is unit-tested. Who may open
 * what is the settings' own rule (`visibleSections`): this only says where each row stands.
 */
export type MoreRowId =
  | "status"
  | "workspaces"
  | "notices"
  | "appLock"
  | "look"
  | "usage"
  | "connectors"
  | "skills"
  | "memory"
  | "vault"
  | "outdated"
  | "general"
  | "members"
  | "governance"
  | "computers"
  | "developer"
  | "support"
  | "about";

export interface MoreRow {
  id: MoreRowId;
  icon: IconName;
  /** The i18n key of its name. */
  label: string;
  /** Its page; none for a row that does something else (Status' own opening, Suporte, the server's notice). */
  href?: string;
  /** The i18n keys of what its page holds: Mais' search finds the row by them too. */
  finds?: readonly string[];
}

export type MoreGroupId = "you" | "agents" | "company" | "end";

export interface MoreGroup {
  id: MoreGroupId;
  rows: MoreRow[];
}

export interface MoreFacts {
  org: OrgSummary | null | undefined;
  /** Other members of a personal workspace (unknown while loading). */
  others: number | undefined;
  /** A newer server is out and this person is told of it. */
  outdated: boolean;
  support: boolean;
  about: boolean;
}

const LOOK_FINDS = [
  "mobile.me.appearance",
  "mobile.me.sounds",
  "mobile.me.language",
  "mobile.me.start",
  "mobile.me.activity",
  "mobile.me.agentStyle",
  "mobile.shortcuts.title",
  "settings.section.approvals",
  "settings.account.chat.title",
  "appIcon.title",
] as const;

const YOU_ROWS: readonly MoreRow[] = [
  { id: "status", icon: "smile", label: "phoneNav.row.status" },
  { id: "workspaces", icon: "grid", label: "mobile.vidro.workspaces.title", href: "/me/workspaces" },
  { id: "notices", icon: "bell", label: "phoneNav.row.notices", href: "/me/notifications" },
  { id: "appLock", icon: "lock", label: "mobile.appLock.title", href: "/me/app-lock" },
  { id: "look", icon: "sliders", label: "phoneNav.row.look", href: "/me", finds: LOOK_FINDS },
];

/** The rows of Mais this person has, group by group; an empty group is left out. */
export function moreGroups({ org, others, outdated, support, about }: MoreFacts): MoreGroup[] {
  const open = visibleSections(org);
  const personal = isPersonal(org);
  const section = (id: SettingsSection, label: string, icon?: IconName, finds?: readonly string[]): MoreRow[] => {
    const s = open.find((x) => x.id === id);
    if (!s) return [];
    return [{ id: id as MoreRowId, icon: icon ?? s.icon, label, href: s.href, ...(finds?.length ? { finds } : {}) }];
  };
  const alone = personal && !others;
  // What the team's page holds (Convites, Cargos).
  const team = personal ? [] : simpleSections(org).team.map((s) => sectionLabelKey(s.id));
  const technical = (personal ? personalSections(org, others) : simpleSections(org)).advanced;
  const developer: MoreRow[] =
    technical.length > 0 && (personal || devSectionShown(org))
      ? [
          {
            id: "developer",
            icon: "list",
            label: personal ? "settings.advanced" : "mobile.vidro.sheet.developer",
            href: "/settings/advanced",
            finds: technical.filter((s) => s.id !== "general").map((s) => sectionLabelKey(s.id)),
          },
        ]
      : [];
  const groups: MoreGroup[] = [
    { id: "you", rows: [...YOU_ROWS] },
    {
      id: "agents",
      rows: [
        ...section("usage", "mobile.vidro.sheet.usage", "sparkle"),
        ...section("connectors", "mobile.vidro.sheet.connectors", "link"),
        ...section("skills", "phoneNav.row.skills", "bolt"),
        { id: "memory", icon: "brain", label: "phoneNav.row.memory", href: "/memory" },
        ...section("vault", "phoneNav.row.vault"),
      ],
    },
    {
      id: "company",
      rows: [
        ...(outdated ? [{ id: "outdated" as const, icon: "sparkle" as const, label: "serverOutdated.label" }] : []),
        ...section(
          "general",
          personal ? settingsSectionNameKey(org, "general") : "phoneNav.row.company",
          personal ? PERSONAL_ICON.general : undefined,
        ),
        ...(alone
          ? []
          : section(
              "members",
              personal ? settingsSectionNameKey(org, "members") : "phoneNav.row.people",
              undefined,
              team,
            )),
        // A personal workspace lists it under Avançado, as it always did.
        ...(personal ? [] : section("governance", "places.settings.entry.governance")),
        ...section("computers", "phoneNav.row.computers"),
        ...developer,
      ],
    },
    {
      id: "end",
      rows: [
        ...(support ? [{ id: "support" as const, icon: "help" as const, label: "settings.section.support" }] : []),
        ...(about
          ? [{ id: "about" as const, icon: "info" as const, label: "settings.section.about", href: "/me/about" }]
          : []),
      ],
    },
  ];
  return groups.filter((g) => g.rows.length > 0);
}

/** How many icons a row of Mais holds: four, fewer on large text so a name keeps its words. */
export const moreColumns = (width: number, fontScale: number): number => {
  const room = width / Math.max(1, Math.min(fontScale, 2));
  return room >= 300 ? 4 : room >= 210 ? 3 : 2;
};
