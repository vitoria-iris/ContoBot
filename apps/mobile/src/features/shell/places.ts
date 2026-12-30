import type { TFunction } from "i18next";
import { tabBadge } from "@/lib/nav";
import type { SFSymbolName } from "@/ui/headerActions";
import type { TabGlyph } from "@/ui/tabGlyphs";

/**
 * The places of the system's tab bar, in its order, with their routes under `(tabs)`. Pure, so the order and the
 * badges are unit-tested. Four (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): Conversas (the app's home,
 * `/`, with "Hoje" on top), Agentes, Pendências (what waits on the person) and Mais (the tools and every setting).
 * Four leave room for iOS 26's round search beside the bar (`searchTabShown`). The addresses links already open stay:
 * `/agents`, `/activity`, `/tools`. Each has its SF Symbol (iOS's tab bar; the selected one is its `.fill`) and our
 * glyph (Android's, docs/adr/doug-0070-native-chrome.md).
 */
export type Place = "chats" | "agents" | "pending" | "more";

export const PLACES: readonly { place: Place; route: string; sf: SFSymbolName; glyph: TabGlyph }[] = [
  { place: "chats", route: "(home)", sf: "bubble.left.and.bubble.right", glyph: "chat" },
  { place: "agents", route: "agents", sf: "person.2", glyph: "agents" },
  { place: "pending", route: "activity", sf: "checkmark.circle", glyph: "decisions" },
  { place: "more", route: "tools", sf: "square.grid.2x2", glyph: "tools" },
];

/** What waits on the person: the Pendências tab. Links, notices and widgets that open `/activity` land on it. */
export const PENDING_ROUTE = "/activity";

/** Every tool and every setting: the Mais tab. The old Ferramentas', Ajustes' and Você's addresses lead here. */
export const MORE_ROUTE = "/tools";

/** A place in the system's tab bar: its word, its badge (nothing at zero) and what a screen reader hears of it. */
export interface PlaceItem {
  key: string;
  label: string;
  badge?: string;
  a11y?: string;
}

/**
 * Buscar's tab (the owner, 4 December 2026): on iOS 26 the system's search tab, a round button apart beside the tab
 * bar that grows into the search field across the bar's place; hidden where there is none (Android's bar takes five
 * places at most, the web has its own search), where the tools' Buscar and the top bar's button stay.
 */
export const SEARCH_TAB_ROUTE = "find";

/**
 * The most places the bar holds beside the search tab: a phone's bar takes five items with it, and a sixth goes into
 * the system's "More" (seen on iOS 27 with five places and the search). Apple's own apps with the round search keep
 * four places (Music, App Store, Phone).
 */
export const PLACES_WITH_SEARCH = 4;

/** Whether Buscar is the round search tab beside the bar: the system's Liquid Glass, and room for it. */
export const searchTabShown = (liquid: boolean, places: number) => liquid && places <= PLACES_WITH_SEARCH;

/** The size Android's bar writes a place's word in, in sp, and the smallest a word is ever drawn at, in dp. */
const TAB_LABEL = 12;
const TAB_LABEL_FLOOR = 10;
/** The room kept on each side of a word inside its place, in dp. */
const TAB_LABEL_SIDE = 4;

/** A letter's width in ems in the system's face, on the generous side: a size picked by it never cuts a word. */
const emsOf = (letter: string) => {
  if (/[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFF60]/.test(letter)) return 1;
  if (/[mwMWшщюмжы]/.test(letter)) return 0.9;
  if (/[ijlIJİıfrt.,' -]/.test(letter)) return 0.42;
  return /\p{Lu}/u.test(letter) ? 0.72 : 0.6;
};

const labelEms = (label: string) => [...label].reduce((ems, letter) => ems + emsOf(letter), 0);

/**
 * Android's tab bar grows its words with the phone's text size and then cuts them ("Conv…", "Ferra…" at 200%): four
 * places share the screen's width and a word has one line. So the words grow only as far as the longest one fits its
 * place, never less than a floor. The answer is the `fontSize` to give the bar, in sp (which the system scales by
 * `fontScale`), or undefined at the system's normal text size and under, where the bar keeps its own. iOS's bar doesn't
 * grow its words, so only Android asks here.
 */
export function tabLabelSize(labels: readonly string[], width: number, fontScale: number): number | undefined {
  if (!(fontScale > 1) || !(width > 0) || labels.length === 0) return undefined;
  const room = width / labels.length - 2 * TAB_LABEL_SIDE;
  const widest = Math.max(1, ...labels.map((label) => labelEms(label)));
  const drawn = Math.max(TAB_LABEL_FLOOR, Math.min(TAB_LABEL * fontScale, room / widest));
  return Math.floor((drawn / fontScale) * 100) / 100;
}

/** Default and minimum font sizes (in pt) for iOS 26 Liquid Glass tab labels beside the detached search button. */
const IOS_TAB_LABEL = 10;
const IOS_TAB_LABEL_FLOOR = 8;
/** Horizontal space outside the floating tab pill's inner track (side margins + inner capsule insets, in pt). */
const IOS_TAB_BAR_OUTER_INSET = 46;
/** Horizontal width consumed by iOS 26's detached round search tab and its gap from the main pill, in pt. */
const IOS_SEARCH_TAB_WIDTH = 70;
/** Horizontal padding iOS 26's Liquid Glass active selection capsule adds around a tab's label (~21 pt per side). */
const IOS_TAB_PILL_PAD = 42;
/** Modest per-slot slack (in pt) so one slightly wider label does not over-shrink the bar when total width fits. */
const IOS_TAB_SLOT_SLACK = 8;
/** Minimum content footprint in ems (~26 pt SF Symbol icon width at 10 pt) so short labels still account for icons. */
const IOS_TAB_MIN_CONTENT_EMS = 2.6;
/**
 * Picks a compact label `fontSize` (in pt, within `[8, 10)`) for iOS 26 Liquid Glass tabs when default 10 pt labels
 * would expand active selection capsules past adjacent tab slots and overlap badges. Returns `undefined` when 10 pt
 * already fits cleanly.
 */
export function iosTabLabelSize(labels: readonly string[], width: number, withSearch: boolean): number | undefined {
  if (!Number.isFinite(width) || !(width > 0) || labels.length === 0) return undefined;
  const track = width - IOS_TAB_BAR_OUTER_INSET - (withSearch ? IOS_SEARCH_TAB_WIDTH : 0);
  if (track <= 0) return IOS_TAB_LABEL_FLOOR;
  const emsList = labels.map((label) => Math.max(IOS_TAB_MIN_CONTENT_EMS, labelEms(label)));
  const totalEms = emsList.reduce((sum, ems) => sum + ems, 0);
  const widestEms = Math.max(...emsList);
  const byTotal = (track - labels.length * IOS_TAB_PILL_PAD) / totalEms;
  const bySlot = (track / labels.length + IOS_TAB_SLOT_SLACK - IOS_TAB_PILL_PAD) / widestEms;
  const fit = Math.min(byTotal, bySlot);
  if (fit >= IOS_TAB_LABEL) return undefined;
  return Math.floor(Math.max(IOS_TAB_LABEL_FLOOR, fit) * 100) / 100;
}

/**
 * Native tab bar chrome props by platform: iOS 26 Liquid Glass owns its background and capsule selection material
 * (`backgroundColor` and Android's `indicatorColor` stay `undefined`); older iOS and Android keep `stage`, and
 * Android keeps its Material active indicator pill color.
 */
export function nativeTabBarChrome(
  os: string,
  liquid: boolean,
  stage: string,
  indicator: string,
): { backgroundColor: string | undefined; indicatorColor: string | undefined } {
  return {
    backgroundColor: liquid ? undefined : stage,
    indicatorColor: os === "android" ? indicator : undefined,
  };
}

/** What a screen reader hears of a tab whose badge says something waits; without one, the bar's own word. */
export function tabTriggerAccessibilityLabel(label: string, a11y?: string): string | undefined {
  return a11y ? `${label}, ${a11y}` : undefined;
}

/** The selected tab in the brand's lime, readable on each theme's bar. */
export const TAB_LIME = { dark: "#7ADBD1", light: "#0E7C7B" } as const;

/** The active tab's soft lime pill highlight, shared between the native and web bars. */
export const TAB_INDICATOR = {
  dark: "rgba(122, 219, 209, 0.16)",
  light: "rgba(14, 124, 123, 0.12)",
} as const;

/** Floating bottom tab bar metrics on web, matching iOS 26's floating pill proportions. */
export const WEB_TAB_BAR_HEIGHT = 62;
export const WEB_TAB_BAR_SIDE_INSET = 12;

/** Distance from the screen's bottom edge to the floating web tab bar, respecting the bottom safe area (e.g. home indicator). */
export function webTabBarBottom(safeBottom: number): number {
  const inset = Number.isFinite(safeBottom) && safeBottom > 0 ? safeBottom : 0;
  return Math.max(14, inset - 14);
}

/** Total height occupied from the bottom edge of the screen by the floating web tab bar, for scroll content clearance. */
export function webTabBarClearance(safeBottom: number): number {
  return webTabBarBottom(safeBottom) + WEB_TAB_BAR_HEIGHT;
}

/** Gap kept between the last row of a tab root list and the bottom bar (or screen bottom). */
export const TAB_ROOT_GAP = 16;

/** Only web replaces `NativeTabs` (which falls back to a top strip on web) with the floating bottom tab bar. */
export function usesWebBottomTabBar(os: string): boolean {
  return os === "web";
}

/**
 * The room a tab root keeps at its list's end (docs/adr/doug-0070-native-chrome.md). iOS: the system's tab bar floats
 * over the list, and the tab's own safe area (`NativeTabs` gives each tab one) already counts it, so the list ends
 * that far up and a little more. Web: our floating bottom tab bar (`WebTabBar`) floats over the list just like iOS 26
 * without modifying safe area insets, so the list reserves the bar's clearance plus the gap. Android: the tab sits
 * above its bar already, so only the gap.
 */
export function tabRootEnd(os: string, safeBottom: number): number {
  if (os === "ios") return safeBottom + TAB_ROOT_GAP;
  if (usesWebBottomTabBar(os)) return webTabBarClearance(safeBottom) + TAB_ROOT_GAP;
  return TAB_ROOT_GAP;
}

/** A fully resolved place in the tab bar: route, icons, localized label, badge and screen-reader detail. */
export interface ResolvedPlace extends PlaceItem {
  place: Place;
  route: string;
  sf: SFSymbolName;
  glyph: TabGlyph;
}

/** The bar's items: each place's word, its badge (what waits there) and what a screen reader hears of it. */
export function placeItems(t: TFunction, counts: Record<Place, number>): PlaceItem[] {
  return PLACES.map((p) => {
    const count = Math.max(0, Math.floor(counts[p.place] || 0));
    const badge = tabBadge(count);
    return {
      key: p.route,
      label: t(`phoneNav.${p.place}`),
      ...(badge ? { badge, a11y: t("mobile.vidro.waiting", { count }) } : {}),
    };
  });
}

/** Resolves the places in bar order with their icons, labels, badges and a11y copy for both native and web bars. */
export function resolvedPlaces(t: TFunction, counts: Record<Place, number>): ResolvedPlace[] {
  const items = placeItems(t, counts);
  return PLACES.map((p, i) => {
    const item = items[i] ?? { key: p.route, label: "" };
    return { ...item, place: p.place, route: p.route, sf: p.sf, glyph: p.glyph };
  });
}
