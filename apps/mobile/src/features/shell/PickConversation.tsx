import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Text } from "@/ui";
import { ContoLogo } from "@/ui/ContoLogo";
import { Stage } from "@/ui/Stage";

/** The right pane before anything is open in it (two panes, `Panes`): the ContoBot and what to do. */
export function PickConversation() {
  const { t } = useTranslation();
  return (
    <View style={styles.root}>
      <Stage />
      <ContoLogo size={120} />
      <Text variant="title" tone="muted">
        {t("mobile.inbox.pick")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: "center", justifyContent: "center", gap: 20 },
});
