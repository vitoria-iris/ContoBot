import { type ReactNode, useMemo } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SIDE_WIDTH, splits } from "./pane-width";
import { useTheme } from "./theme";

/*
 * Two panes on a wide window (an iPad, an Android tablet, a phone unfolded): the conversations stay on the left and
 * everything the app opens is pushed on the right (docs/adr/doug-0247-one-list-home.md). A narrow window, an iPad's
 * Slide Over among them, is the phone's one column.
 */

/** Whether the window holds the two panes. */
export const useSplit = () => splits(useWindowDimensions().width);

/**
 * `useWindowDimensions` for a screen that lays itself out by the window's width: in two panes, the width of the pane
 * the screen is in. Never for a full-screen modal or a sheet, which cover the window itself.
 */
export function usePaneDimensions() {
  const window = useWindowDimensions();
  return useMemo(() => (splits(window.width) ? { ...window, width: window.width - SIDE_WIDTH } : window), [window]);
}

/** The app's screens, with `side` beside them while the window is wide. The screens keep their place in the tree. */
export function Panes({ side, children }: { side: ReactNode; children: ReactNode }) {
  const split = useSplit();
  const { colors } = useTheme();
  const { left } = useSafeAreaInsets();
  return (
    <View style={styles.root}>
      {split ? (
        <View style={[styles.side, { width: SIDE_WIDTH, paddingLeft: left, borderRightColor: colors.line }]}>
          {side}
        </View>
      ) : null}
      <View key="screens" style={styles.screens}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: "row" },
  side: { borderRightWidth: StyleSheet.hairlineWidth },
  screens: { flex: 1, overflow: "hidden" },
});
