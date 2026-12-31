import type { TFunction } from "i18next";
import { tabBadge } from "@/lib/nav";
import type { IconName } from "@/ui";

/**
 * The places the menu behind the person's face opens, in its order (docs/adr/doug-0247-one-list-home.md): Resumo (the
 * old Início), Gestão, Revisão and Ferramentas. They left the tab bar, which is gone: the app opens on the conversations
 * and these are pushed over them. Pure, so the order and the badges are unit-tested. The routes stay what links already
 * open (`/reviews` is Revisão); Conversas itself is `/`.
 */
export type Place = "today" | "portal" | "review" | "tools";

export const PLACES: readonly { place: Place; href: string; icon: IconName }[] = [
  { place: "today", href: "/today", icon: "sun" },
  { place: "portal", href: "/portal", icon: "home" },
  { place: "review", href: "/reviews", icon: "play" },
  { place: "tools", href: "/tools", icon: "grid" },
];

/**
 * What waits on the person, a pushed page (`app/(app)/activity.tsx`, with the way back) opened from the conversations'
 * first line (`DecisionsBand`), the menu and every pushed place's bell.
 */
export const NOTICES_ROUTE = "/activity";

/**
 * The top bar's button for what waits: the bell for Notificações in the lab's shape (a decision is made on its card in
 * the conversation, docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26, §3), the check for Decisões with Modo Dev;
 * the count of what waits as the tab's badge was (nothing at zero), and what a screen reader hears of both.
 */
export function noticesButton(
  t: TFunction,
  count: number,
  lab: boolean,
): { icon: "bell" | "checkc"; word: string; label: string; count: number; badge?: string } {
  const n = Math.max(0, Math.floor(count || 0));
  const word = lab ? t("notifications.title") : t("mobile.vidro.place.decisions");
  const badge = tabBadge(n);
  return {
    icon: lab ? "bell" : "checkc",
    word,
    label: badge ? `${word}, ${t("mobile.vidro.waiting", { count: n })}` : word,
    count: n,
    ...(badge ? { badge } : {}),
  };
}

/** Gap kept between the last row of a place's list and the bottom of the screen. */
export const TAB_ROOT_GAP = 16;

/** The room a place keeps at its list's end: the phone's own bottom (the home bar) and a little more. */
export const tabRootEnd = (safeBottom: number) =>
  (Number.isFinite(safeBottom) && safeBottom > 0 ? safeBottom : 0) + TAB_ROOT_GAP;

/** A place of the menu: where it opens, its icon, its word and what waits there (nothing at zero). */
export interface ResolvedPlace {
  place: Place;
  href: string;
  icon: IconName;
  label: string;
  badge?: string;
}

/**
 * The menu's places with their words and counts. A server with an approval portal has Gestão in every workspace: where
 * the portal isn't this one's (`portalOn` false) it opens "Em breve", with no count. A server with none (`portalPlaced`
 * false) has no such place.
 */
export function resolvedPlaces(
  t: TFunction,
  counts: Record<Place, number>,
  portalOn: boolean,
  portalPlaced = true,
): ResolvedPlace[] {
  return PLACES.filter((p) => p.place !== "portal" || portalPlaced).map((p) => {
    const count = p.place === "portal" && !portalOn ? 0 : Math.max(0, Math.floor(counts[p.place] || 0));
    const badge = tabBadge(count);
    return {
      ...p,
      label: p.place === "today" ? t("mobile.homeTools.summary") : t(`mobile.vidro.place.${p.place}`),
      ...(badge ? { badge } : {}),
    };
  });
}
