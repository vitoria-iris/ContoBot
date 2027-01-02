import {
  useAgents,
  useComputerSetup,
  useConnections,
  useInvitations,
  useJoinRequests,
  useMachines,
  useOverview,
  useSkills,
  useStorage,
  useWorkspaceUsesApi,
} from "@contobot/client";
import { computerEdition } from "@contobot/client/lib/computer";
import { can } from "@contobot/client/lib/permissions";
import { settingsSectionNameKey } from "@contobot/client/lib/personal-view";
import { searchSettingsAndAgents } from "@contobot/client/lib/settings-search";
import { Fragment, type ReactElement, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, haptics, SearchField } from "@/ui";
import { router } from "@/ui/navigation";
import { AgentFace } from "../shared/Face";
import { OrgAvatar } from "../shared/OrgAvatar";
import { usePersonalView } from "./hooks";
import {
  areaValues,
  GROUP_LABEL,
  PERSONAL_ICON,
  personalSections,
  SETTINGS_GROUPS,
  type SettingsEntry,
  type SettingsGroup,
  type SettingsSection,
  visibleSections,
} from "./logic";
import { Gap, SettingsPage } from "./parts";

/** Maps web section ids used by `searchSettingsAndAgents` to real mobile routes. */
const MOBILE_SECTION_HREF: Partial<Record<string, string>> = {
  account: "/me/account",
  notifications: "/me/notifications",
  approvals: "/me/approvals",
  general: "/settings/general",
  privacy: "/settings/general",
  governance: "/settings/governance",
  access: "/settings/access",
  skills: "/settings/skills",
  usage: "/usage",
  voice: "/settings/voice",
  connectors: "/connectors",
  integrations: "/settings/integrations",
  apps: "/settings/apps",
  devices: "/settings/devices",
  members: "/me/members",
  invites: "/settings/invites",
  roles: "/settings/roles",
  media: "/settings/media",
  storage: "/settings/storage",
  vault: "/settings/vault",
  import: "/settings/import",
  audit: "/settings/audit",
  developer: "/settings/advanced",
};

/** Maps a mobile `SettingsSection` id to the corresponding web section id for permission checks. */
const MOBILE_TO_WEB_SECTION: Record<SettingsSection, string> = {
  apps: "apps",
  integrations: "integrations",
  general: "general",
  governance: "governance",
  members: "members",
  invites: "invites",
  roles: "roles",
  audit: "audit",
  media: "media",
  voice: "voice",
  access: "access",
  connectors: "connectors",
  skills: "skills",
  storage: "storage",
  computers: "devices",
  usage: "usage",
  import: "import",
  vault: "vault",
};

/** Shared live search results list (settings + agents) shown whenever the user types in `SearchField`. */
function SettingsSearchResults({
  query,
  open,
  onPick,
}: {
  query: string;
  open: readonly SettingsEntry[];
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const agents = useAgents(orgId).data ?? [];
  const allowed = new Set<string>(["account", "notifications", "approvals", "developer"]);
  for (const s of open) {
    allowed.add(MOBILE_TO_WEB_SECTION[s.id]);
    if (s.id === "general") allowed.add("privacy");
  }
  const results = searchSettingsAndAgents({
    query,
    allowedSections: allowed,
    agents,
    t: (key, opts) => t(key, { defaultValue: opts.defaultValue }),
    groupLabel: (gId) => t(`places.settings.entry.${gId}`, { defaultValue: gId }),
    sectionLabel: (secId) =>
      secId === "general"
        ? t("settings.search.companyTab")
        : t(settingsSectionNameKey(org, secId), { defaultValue: secId }),
    sectionText: (secId) => t(`settings.sectionText.${secId}`, { defaultValue: "" }),
  });
  const byId = new Map(open.map((s) => [MOBILE_TO_WEB_SECTION[s.id], s]));
  if (results.settings.length === 0 && results.agents.length === 0) {
    return (
      <>
        <Gap />
        <GroupedFooter>{t("settings.search.empty")}</GroupedFooter>
      </>
    );
  }
  return (
    <>
      {results.settings.length > 0 ? (
        <>
          <GroupedHeader>{t("settings.search.settingsGroup")}</GroupedHeader>
          <GroupedList>
            {results.settings.map((hit) => {
              const href = MOBILE_SECTION_HREF[hit.section];
              if (!href) return null;
              const entry = byId.get(hit.section);
              return (
                <GroupedRow
                  key={hit.id}
                  icon={
                    entry?.icon ?? (hit.section === "account" || hit.section === "approvals" ? "person" : "sliders")
                  }
                  label={hit.label}
                  sub={hit.context}
                  chevron
                  onPress={() => {
                    onPick();
                    router.push(href as never);
                  }}
                />
              );
            })}
          </GroupedList>
        </>
      ) : null}
      {results.agents.length > 0 ? (
        <>
          <GroupedHeader>{t("settings.search.agentsGroup")}</GroupedHeader>
          <GroupedList>
            {results.agents.map(({ agent: a }) => (
              <GroupedRow
                key={a.id}
                leading={<AgentFace agentId={a.id} size={28} />}
                label={a.name}
                sub={t("settings.search.agentPage")}
                chevron
                onPress={() => {
                  onPick();
                  router.push(`/agent/${a.id}` as never);
                }}
              />
            ))}
          </GroupedList>
        </>
      ) : null}
    </>
  );
}

/** The rows whose group already says the rest get a shorter name (`mobile.settings.section.*`). */
const SHORT: Partial<Record<SettingsSection, string>> = {
  computers: "mobile.devices.title",
  members: "mobile.settings.section.members",
  invites: "settings.section.invites",
  roles: "mobile.settings.section.roles",
  access: "mobile.settings.section.access",
  connectors: "mobile.settings.section.connectors",
};

/**
 * The workspace's settings, a screen pushed from Você on the grouped gray, as the phone's own settings: the web's
 * entries as groups, each thing once. Workspace: the workspace itself (its mark, its name, what Geral holds) and GIFs.
 * Pessoas, IA e uso, Conectores, Avançado: one neutral tile and one short value per row (a count or a state), the
 * area's own screen says the rest. Owners get "Apagar <nome>" alone in red at the end, behind the
 * system's alert (one firm haptic as it confirms), then the proof and the hold. Opened often, so nothing animates
 * here beyond the rows' press highlight and the platform's push. A personal workspace gets its short list instead
 * (ADR 0159 §3, `PersonalSettingsList`), and a team's in simple mode its four entries (doug-0045, `SimpleSettingsList`).
 */
export function WorkspaceScreen() {
  const { personal, others } = usePersonalView();
  if (personal) return <PersonalSettingsList others={others} />;
  return <TeamSettingsList />;
}

/**
 * A team's lean 9-page settings on mobile: Geral, Você, Regras do time, Modelos de IA, Apps e integrações,
 * Dispositivos, Pessoas, Seus dados, Avançado — plus a unified search for settings and agents.
 */
function TeamSettingsList() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [query, setQuery] = useState("");
  const open = visibleSections(org);
  const values = useAreaValues(open);
  const firstOf = (ids: readonly SettingsSection[]) => ids.find((id) => open.some((s) => s.id === id));
  const company = firstOf(["general"]);
  const rulesEntry = firstOf(["governance", "access", "skills"]);
  const dataEntry = firstOf(["storage", "vault", "import"]);
  const entryFor = (id: SettingsSection | undefined) => (id ? open.find((s) => s.id === id) : undefined);
  const rows: {
    key: string;
    icon: SettingsEntry["icon"];
    label: string;
    value?: string | undefined;
    href: string;
  }[] = [];
  if (company) {
    rows.push({
      key: "start",
      icon: "home",
      label: t("places.settings.entry.start"),
      href: "/settings/general",
    });
  }
  rows.push({
    key: "account",
    icon: "person",
    label: t("places.settings.entry.account"),
    href: "/me/account",
  });
  const rules = entryFor(rulesEntry);
  if (rules) {
    rows.push({
      key: "governance",
      icon: "shield",
      label: t("places.settings.entry.governance"),
      value: values[rules.id],
      href: rules.href,
    });
  }
  const usage = entryFor(firstOf(["usage", "voice"]));
  if (usage) {
    rows.push({
      key: "usage",
      icon: "chart",
      label: t("places.settings.entry.usage"),
      value: values[usage.id],
      href: usage.href,
    });
  }
  const connectors = entryFor(firstOf(["connectors", "integrations", "apps"]));
  if (connectors) {
    rows.push({
      key: "connectors",
      icon: "join",
      label: t("places.settings.entry.connectors"),
      value: values[connectors.id],
      href: connectors.href,
    });
  }
  const devices = entryFor(firstOf(["computers"]));
  if (devices) {
    rows.push({
      key: "devices",
      icon: devices.icon,
      label: t("places.settings.entry.devices"),
      value: values.computers,
      href: devices.href,
    });
  }
  const people = entryFor(firstOf(["members", "invites", "roles", "media"]));
  if (people) {
    rows.push({
      key: "members",
      icon: "members",
      label: t("places.settings.entry.members"),
      value: values.members,
      href: people.href,
    });
  }
  const data = entryFor(dataEntry);
  if (data) {
    rows.push({
      key: "storage",
      icon: "archive",
      label: t("places.settings.entry.storage"),
      value: values[data.id],
      href: data.href,
    });
  }
  rows.push({
    key: "developer",
    icon: "sliders",
    label: t("places.settings.entry.developer"),
    href: "/settings/advanced",
  });
  return (
    <SettingsPage title={t("settings.title")}>
      <Gap />
      <SearchField
        raised
        value={query}
        onChangeText={setQuery}
        placeholder={t("settings.search.placeholder")}
        accessibilityLabel={t("settings.search.label")}
      />
      {query.trim() ? (
        <SettingsSearchResults query={query} open={open} onPick={() => setQuery("")} />
      ) : (
        <>
          <Gap />
          <GroupedList>
            {rows.map((r) => (
              <GroupedRow
                key={r.key}
                icon={r.icon}
                label={r.label}
                {...(r.value ? { value: r.value } : {})}
                chevron
                onPress={() => router.push(r.href as never)}
              />
            ))}
          </GroupedList>
        </>
      )}
    </SettingsPage>
  );
}

/**
 * A personal workspace's settings (ADR 0159 §3): one list with no group names, plus live search for settings and
 * agents.
 */
function PersonalSettingsList({ others }: { others: number | undefined }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [query, setQuery] = useState("");
  const open = visibleSections(org);
  const { main } = personalSections(org, others);
  const values = useAreaValues(main);
  return (
    <SettingsPage title={t("settings.title")}>
      <Gap />
      <SearchField
        raised
        value={query}
        onChangeText={setQuery}
        placeholder={t("settings.search.placeholder")}
        accessibilityLabel={t("settings.search.label")}
      />
      {query.trim() ? (
        <SettingsSearchResults query={query} open={open} onPick={() => setQuery("")} />
      ) : (
        <>
          <Gap />
          <GroupedList>
            <GroupedRow
              key="account"
              icon="person"
              label={t("settings.section.account")}
              chevron
              onPress={() => router.push("/me/account")}
            />
            {main.map((s) => (
              <GroupedRow
                key={s.id}
                icon={PERSONAL_ICON[s.id] ?? s.icon}
                label={t(settingsSectionNameKey(org, s.id))}
                {...(values[s.id] ? { value: values[s.id] } : {})}
                chevron
                onPress={() => router.push(s.href as never)}
              />
            ))}
          </GroupedList>
          <Gap />
          <GroupedList>
            <GroupedRow
              key="advanced"
              icon="list"
              label={t("settings.advanced")}
              chevron
              onPress={() => router.push("/settings/advanced")}
            />
          </GroupedList>
        </>
      )}
    </SettingsPage>
  );
}

/**
 * Sections in the phone's groups, each with its header: the workspace itself by its mark and name, the rest by a
 * neutral tile, a short name and one value. `extra`: rows a group ends with (a
 * personal workspace's delegated approvals under People); a group with none of either draws nothing.
 */
export function SectionGroups({
  areas,
  extra,
  untitled,
}: {
  areas: readonly SettingsEntry[];
  extra?: Partial<Record<SettingsGroup, ReactElement>>;
  /** The group the screen's own title already names (Advanced on the Advanced screen): its rows, no header. */
  untitled?: SettingsGroup;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const values = useAreaValues(areas);
  const name = org?.name ?? "";
  return (
    <>
      {SETTINGS_GROUPS.map((group) => {
        const rows = areas.filter((s) => s.group === group);
        const more = extra?.[group];
        if (rows.length === 0 && !more) return null;
        return (
          <Fragment key={group}>
            {group === untitled ? <Gap /> : <GroupedHeader>{t(GROUP_LABEL[group])}</GroupedHeader>}
            <GroupedList>
              {rows.map((s) =>
                s.id === "general" ? (
                  <GroupedRow
                    key={s.id}
                    leading={<OrgAvatar logo={org?.logo} size={36} />}
                    label={name}
                    sub={t("mobile.settings.editSub")}
                    chevron
                    onPress={() => router.push(s.href as never)}
                  />
                ) : (
                  <GroupedRow
                    key={s.id}
                    icon={s.icon}
                    label={t(SHORT[s.id] ?? `settings.section.${s.id}`)}
                    {...(values[s.id] ? { value: values[s.id] } : {})}
                    chevron
                    onPress={() => router.push(s.href as never)}
                  />
                ),
              )}
              {more}
            </GroupedList>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * Owners: "Recomeçar o workspace", then "Delete <name>" in red, each behind the system's alert (one firm haptic as it
 * confirms), then the proof (and for a deletion the hold) on a screen of its own (ADR 0201, 0088). Nothing for anyone
 * else, nor while it is being deleted.
 */
export function DeleteWorkspaceRow() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const name = org?.name ?? "";
  if (org?.role !== "owner" || org.deletion) return null;
  const confirmDelete = () =>
    Alert.alert(t("deleteOrg.title", { name }), t("mobile.settings.deleteAlert"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("mobile.settings.deleteAction"),
        style: "destructive",
        onPress: () => {
          // One firm tap as the destructive step is taken, in the same moment the next screen comes.
          haptics.medium();
          router.push("/settings/delete");
        },
      },
    ]);
  const confirmReset = () =>
    Alert.alert(t("resetOrg.title", { name }), t("resetOrg.now"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("resetOrg.submit"),
        style: "destructive",
        onPress: () => {
          haptics.medium();
          router.push("/settings/reset");
        },
      },
    ]);
  return (
    <>
      <Gap />
      <Gap />
      <GroupedList>
        <GroupedRow label={t("resetOrg.row.title")} danger onPress={confirmReset} />
      </GroupedList>
      <GroupedFooter>{t("resetOrg.row.text")}</GroupedFooter>
      <Gap />
      <GroupedList>
        <GroupedRow label={t("mobile.settings.deleteName", { name })} danger onPress={confirmDelete} />
      </GroupedList>
      <GroupedFooter>{t("mobile.settings.deleteFoot")}</GroupedFooter>
    </>
  );
}

/** Each area's value, as the web's tiles count (`areaValues`): asked only for the areas shown. */
export function useAreaValues(areas: readonly SettingsEntry[]) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const shown = (id: string) => areas.some((s) => s.id === id);
  const overview = useOverview(orgId);
  const invitations = useInvitations(orgId, can(org, "invite_people"));
  const waiting = useJoinRequests(orgId, shown("invites"));
  const connections = useConnections(orgId);
  const skills = useSkills(orgId, shown("skills"));
  const machines = useMachines(orgId, shown("computers"));
  const storage = useStorage(orgId, shown("storage"));
  const edition = computerEdition(useComputerSetup(orgId, shown("storage")).data);
  const usesApi = useWorkspaceUsesApi(orgId);
  return areaValues(t, i18n.language, {
    overview: overview.data,
    usesApi,
    invitations: invitations.data?.length,
    waiting: waiting.data?.length,
    connectors: connections.data?.filter((x) => !x.revokedAt).map((x) => x.label),
    skills: skills.data?.length,
    computers: machines.data
      ? { count: machines.data.length, online: machines.data.filter((m) => m.online).length }
      : undefined,
    storage: storage.data && edition ? { kind: storage.data.kind, edition } : undefined,
  });
}
