import { Text as RNText, StyleSheet } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { useTheme } from "@/ui";
import { glassInk } from "@/ui/glass-look";
import { SCREEN_X } from "@/ui/rhythm";

/** A section's tiny label of the redesign (`.lbl`: "FIXADO", "CLIENTES"), quiet and spaced. */
export function SectionLabel({
  text,
  flush = false,
}: {
  text: string /** Inside a page that has its own sides. */;
  flush?: boolean;
}) {
  const { scheme } = useTheme();
  return (
    <RNText
      accessibilityRole="header"
      maxFontSizeMultiplier={1.3}
      style={[styles.label, flush ? styles.flush : null, { color: glassInk(scheme).ink3 }]}
    >
      {text.toUpperCase()}
    </RNText>
  );
}

const styles = StyleSheet.create({
  label: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 10.5,
    letterSpacing: 1.5,
    paddingHorizontal: SCREEN_X + 6,
    paddingTop: 14,
    paddingBottom: 4,
  },
  flush: { paddingHorizontal: 6, paddingTop: 18, paddingBottom: 6 },
});
