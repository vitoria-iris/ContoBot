import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { Icon, Text, useTheme } from "@/ui";
import { accented } from "@/ui/accent";
import { router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { PAGE_X, PLACE_X } from "@/ui/rhythm";
import { NOTICES_ROUTE } from "../shell/places";
import { useNoticesButton } from "../shell/useMenuPlaces";

/** The band's petrol, the brand's darkest: the one solid block of the page. */
const BAND = { light: "#0B3B3C", dark: "#143634" } as const;
const BAND_INK = "#FFFFFF";
const BAND_SOFT = "#BFE0DC";

/**
 * What waits on the person, over their conversations (docs/adr/doug-0247-one-list-home.md): how many decisions and what
 * the first ones are, in a band that opens them all. Nothing waiting, nothing drawn.
 */
export function DecisionsBand({ titles }: { titles: readonly string[] }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const { count } = useNoticesButton();
  if (count === 0) return null;
  const words = t("mobile.inbox.decisions", { count });
  const what = titles.filter(Boolean).slice(0, 3).join(", ");
  return (
    <PressScale
      to={0.98}
      fill={false}
      onPress={() => router.push(NOTICES_ROUTE)}
      accessibilityRole="button"
      accessibilityLabel={what ? `${words}: ${what}` : words}
      style={styles.press}
    >
      <View style={[styles.band, { backgroundColor: accented(BAND)[scheme] }]}>
        <View style={styles.words}>
          <Text variant="title" style={styles.title}>
            {words}
          </Text>
          {what ? (
            <Text variant="small" numberOfLines={1} style={styles.what}>
              {what}
            </Text>
          ) : null}
        </View>
        <Icon name="right" size={18} color={BAND_INK} />
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  press: { marginHorizontal: PLACE_X, marginTop: 12 },
  band: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 22,
    paddingHorizontal: PAGE_X,
    paddingVertical: 16,
  },
  words: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: BAND_INK, fontFamily: DB_FONTES.titulo700, fontSize: 17, lineHeight: 23 },
  what: { color: BAND_SOFT },
});
