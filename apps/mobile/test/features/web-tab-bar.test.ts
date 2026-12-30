import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  resolvedPlaces,
  TAB_INDICATOR,
  TAB_LIME,
  TAB_ROOT_GAP,
  tabRootEnd,
  usesWebBottomTabBar,
  WEB_TAB_BAR_HEIGHT,
  WEB_TAB_BAR_SIDE_INSET,
  webTabBarBottom,
  webTabBarClearance,
} from "../../src/features/shell/places";
import { translator } from "./fixtures";

const mobileRoot = join(import.meta.dir, "../..");
const readMobile = (path: string) => readFileSync(join(mobileRoot, path), "utf8");

describe("shared tab places for native and web layouts", () => {
  test("resolves the four places in order with labels, icons and badges", async () => {
    const t = await translator("pt-BR");
    const standard = resolvedPlaces(t, { chats: 2, agents: 0, pending: 120, more: 1 });
    expect(standard.map((p) => p.route)).toEqual(["(home)", "agents", "activity", "tools"]);
    expect(standard.map((p) => p.label)).toEqual(["Conversas", "Agentes", "Pendências", "Mais"]);
    expect(standard.map((p) => p.glyph)).toEqual(["chat", "agents", "decisions", "tools"]);
    expect(standard.map((p) => p.sf)).toEqual([
      "bubble.left.and.bubble.right",
      "person.2",
      "checkmark.circle",
      "square.grid.2x2",
    ]);
    expect(standard.map((p) => p.badge)).toEqual(["2", undefined, "99+", "1"]);
    expect(standard[0]?.a11y).toBe("2 esperando");
  });

  test("active colors are shared constants", () => {
    expect(TAB_LIME.dark).toBe("#7ADBD1");
    expect(TAB_LIME.light).toBe("#0E7C7B");
    expect(TAB_INDICATOR.dark).toContain("122, 219, 209");
    expect(TAB_INDICATOR.light).toContain("14, 124, 123");
  });
});

describe("web bottom tab bar layout choice and safe-area geometry", () => {
  test("selects the custom bottom tab bar strictly on web, leaving iOS and Android on native tabs", () => {
    expect(usesWebBottomTabBar("web")).toBe(true);
    expect(usesWebBottomTabBar("ios")).toBe(false);
    expect(usesWebBottomTabBar("android")).toBe(false);
  });

  test("places the floating web tab bar clear of the bottom safe area and reserves matching scroll padding", () => {
    // 390x844 iPhone frame (34pt bottom safe area, home indicator at bottom 8..13): pill floats at 20pt.
    expect(webTabBarBottom(34)).toBe(20);
    expect(webTabBarClearance(34)).toBe(20 + WEB_TAB_BAR_HEIGHT);
    expect(tabRootEnd("web", 34)).toBe(20 + WEB_TAB_BAR_HEIGHT + TAB_ROOT_GAP);

    // Desktop browser (0 bottom safe area) or invalid inset: pill rests at 14px from bottom.
    expect(webTabBarBottom(0)).toBe(14);
    expect(webTabBarBottom(-10)).toBe(14);
    expect(webTabBarBottom(Number.NaN)).toBe(14);
    expect(tabRootEnd("web", 0)).toBe(14 + WEB_TAB_BAR_HEIGHT + TAB_ROOT_GAP);

    // Native platforms stay untouched: iOS uses its tab safe area, Android sits above its bar.
    expect(tabRootEnd("ios", 83)).toBe(83 + TAB_ROOT_GAP);
    expect(tabRootEnd("android", 24)).toBe(TAB_ROOT_GAP);
    expect(WEB_TAB_BAR_SIDE_INSET).toBe(12);
  });

  test("platform split keeps _layout.tsx native and wires _layout.web.tsx to the shared hook and WebTabBar", () => {
    const nativeLayout = readMobile("app/(app)/(tabs)/_layout.tsx");
    const webLayout = readMobile("app/(app)/(tabs)/_layout.web.tsx");
    const webBar = readMobile("src/features/shell/WebTabBar.tsx");

    // Native layout stays strictly NativeTabs and reuses the shared tab hook and constants.
    expect(nativeLayout).toContain('from "expo-router/native-tabs"');
    expect(nativeLayout).toContain("<NativeTabs");
    expect(nativeLayout).toContain("useTabPlaces()");
    expect(nativeLayout).not.toContain("WebTabBar");
    expect(nativeLayout).not.toContain('from "expo-router/tabs"');

    // Web layout uses expo-router Tabs + WebTabBar, reusing the exact same places and listeners.
    expect(webLayout).toContain('from "expo-router/tabs"');
    expect(webLayout).toContain("<Tabs");
    expect(webLayout).toContain("<WebTabBar");
    expect(webLayout).toContain("useTabPlaces()");
    expect(webLayout).toContain('recordAction("Tabs", "select")');
    expect(webLayout).toContain("haptics.selection()");
    expect(webLayout).not.toContain("<NativeTabs");
    expect(webLayout).not.toContain('from "expo-router/native-tabs"');

    // WebTabBar floats at the bottom, uses shared glyph SVG, badges, active colors and bottom safe area.
    expect(webBar).toContain('position: "absolute"');
    expect(webBar).toContain("bottom: 0");
    expect(webBar).toContain("webTabBarBottom(insets.bottom)");
    expect(webBar).toContain("<TabGlyphSvg");
    expect(webBar).toContain("TAB_BADGE");
    expect(webBar).toContain("TAB_LIME");
    expect(webBar).toContain("TAB_INDICATOR");
    expect(webBar).toContain("backdropFilter");
  });
});
