import type { Approval } from "@contobot/client";
import { accessOffer, useApprovalAccess } from "@contobot/client/lib/approval-access";
import { accessName } from "@contobot/client/lib/approval-words";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Locked, Segmented, Text } from "@/ui";

/**
 * What a connector's access request will be given, for whoever decides it: read only, or read and write, with what
 * each does in one line. An app that can't separate the two says so instead of offering a level it wouldn't keep.
 */
export function ApprovalAccess({ approval, disabled = false }: { approval: Approval; disabled?: boolean }) {
  const { t } = useTranslation();
  const offer = accessOffer(approval);
  if (!offer) return null;
  if (offer === "choose") return <AccessPicker approval={approval} disabled={disabled} />;
  return (
    <Text variant="footnote" tone="ink2">
      {t(`approval.access.${offer}`, { name: accessName(approval.title) })}
    </Text>
  );
}

function AccessPicker({ approval, disabled }: { approval: Approval; disabled: boolean }) {
  const { t } = useTranslation();
  const { level, differs, pick } = useApprovalAccess(approval);
  return (
    <View style={styles.box} accessibilityLabel={t("approval.access.label")}>
      <Locked when={disabled}>
        <Segmented
          wide
          value={level}
          onChange={(next) => pick(next === "read" ? "read" : "write")}
          items={[
            { key: "read", label: t("approval.access.read") },
            { key: "write", label: t("approval.access.write") },
          ]}
        />
      </Locked>
      <Text variant="footnote" tone="ink2" accessibilityLiveRegion="polite">
        {[
          t(`approval.access.${level}Text`),
          approval.access?.connector === "google-workspace" ? t("approval.access.gmail") : null,
          differs ? t(`approval.access.${differs}`) : null,
        ]
          .filter(Boolean)
          .join(" ")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({ box: { gap: 8 } });
