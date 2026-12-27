import { useSetChatPrefs } from "@contobot/client";
import { ACCENT_TONES, ACCENTS, accentOf } from "@contobot/client/lib/accent";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Text, useTheme, useToast } from "@/ui";

/**
 * The highlight color of the whole app, one dot per ready palette, in the theme on screen. It is the person's choice in
 * this workspace (`chatPrefs.accent`), on every device. A server from before the choice can't keep one: nothing shows.
 */
export function AccentChoice() {
  const { t } = useTranslation();
  const { org, orgId } = useOrg();
  const { colors, scheme } = useTheme();
  const toast = useToast();
  const set = useSetChatPrefs(orgId);
  if (org?.chatPrefs === undefined) return null;
  const chosen = accentOf(org.chatPrefs);
  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Text variant="body" style={styles.title}>
          {t("accent.title")}
        </Text>
        <Text variant="body" style={{ color: colors.muted }}>
          {t(`accent.${chosen}`)}
        </Text>
      </View>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel={t("accent.title")}>
        {ACCENTS.map((accent) => (
          <Pressable
            key={accent}
            testID={`accent-${accent}`}
            accessibilityRole="radio"
            accessibilityLabel={t(`accent.${accent}`)}
            accessibilityState={{ checked: chosen === accent }}
            onPress={() =>
              set.mutate(
                { accent },
                { onError: () => toast({ title: t("settings.account.activityFailed"), icon: "x" }) },
              )
            }
            style={styles.option}
          >
            <View style={[styles.ring, { borderColor: chosen === accent ? colors.ink : "transparent" }]}>
              <View style={[styles.dot, { backgroundColor: ACCENT_TONES[accent][scheme].primaria }]} />
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  head: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 12 },
  title: { flexShrink: 1 },
  row: { flexDirection: "row", justifyContent: "space-between" },
  option: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  ring: { width: 36, height: 36, borderRadius: 18, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  dot: { width: 26, height: 26, borderRadius: 13 },
});
