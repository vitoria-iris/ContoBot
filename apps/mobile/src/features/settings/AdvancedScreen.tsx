import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { GroupedRow } from "@/ui";
import { router } from "@/ui/navigation";
import { usePersonalView } from "./hooks";
import { personalSections, visibleSections } from "./logic";
import { SettingsPage } from "./parts";
import { DeleteWorkspaceRow, SectionGroups } from "./WorkspaceScreen";

/**
 * Advanced, pushed from a personal workspace's settings (ADR 0159 §3) or from a team's lean settings list:
 * every section this person opens grouped cleanly so no subpage is ever unreachable on mobile, plus deleting
 * the workspace at the end for its owners. The same screens and permissions as a team's: only where they are
 * listed changes.
 */
export function AdvancedScreen() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { personal, others } = usePersonalView();
  if (!personal) return <TeamAdvanced />;
  const { advanced } = personalSections(org, others);
  return (
    <SettingsPage title={t("settings.advanced")}>
      <SectionGroups
        areas={advanced}
        untitled="advanced"
        extra={{
          people: (
            <GroupedRow
              key="approvals"
              icon="shield"
              label={t("settings.section.approvals")}
              chevron
              onPress={() => router.push("/me/approvals")}
            />
          ),
        }}
      />
      <DeleteWorkspaceRow />
    </SettingsPage>
  );
}

/**
 * A team's "Avançado": lists every section this person may open (grouped so every subpage —
 * voice, skills, access, vault, storage, import, audit, etc. — is one tap away), plus deleting
 * the workspace for its owners.
 */
function TeamAdvanced() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const all = visibleSections(org).filter((s) => s.id !== "general" && s.id !== "computers");
  return (
    <SettingsPage title={t("places.settings.entry.developer")}>
      <SectionGroups areas={all} untitled="advanced" />
      <DeleteWorkspaceRow />
    </SettingsPage>
  );
}
