import {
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
import { Fragment, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, haptics } from "@/ui";
import { router } from "@/ui/navigation";
import { OrgAvatar } from "../shared/OrgAvatar";
import {
  areaValues,
  GROUP_LABEL,
  SETTINGS_GROUPS,
  type SettingsEntry,
  type SettingsGroup,
  sectionLabelKey,
} from "./logic";
import { Gap } from "./parts";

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
                    label={t(sectionLabelKey(s.id))}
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
