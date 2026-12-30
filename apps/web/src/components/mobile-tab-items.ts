import type { Channel, ThreadInfo } from "@contobot/client";
import { placeOfPath } from "@contobot/client/lib/places";
import type { MobilePlaceGlyph, MobileTabItem } from "@contobot/ui";
import type { TFunction } from "i18next";
import { mobileTabBadge, pendingTo } from "./phone-places";

export { countToSchedule, mobileTabBadge } from "./phone-places";

const looksUnread = (c: Pick<Channel, "isMember" | "unreadCount" | "muted">) =>
  c.isMember && !c.muted && (c.unreadCount ?? 0) > 0;

/** A place of the phone browser's tab bar. */
export type MobileTabId = "conversations" | "agents" | "pending" | "more";

/**
 * The four places of the mobile tab bar, in the exact order of `apps/mobile/src/features/shell/places.ts`: Conversas
 * (with "Hoje" on top), Agentes, Pendências (what waits on the person) and Mais (the tools and every setting).
 */
export const MOBILE_TABS: readonly {
  id: MobileTabId;
  mobilePlace: "chats" | "agents" | "pending" | "more";
  to: (lab: boolean) => string;
  glyph: MobilePlaceGlyph;
}[] = [
  { id: "conversations", mobilePlace: "chats", to: () => "/org/$orgId/conversations", glyph: "chat" },
  { id: "agents", mobilePlace: "agents", to: () => "/org/$orgId/team", glyph: "agents" },
  { id: "pending", mobilePlace: "pending", to: pendingTo, glyph: "decisions" },
  { id: "more", mobilePlace: "more", to: () => "/org/$orgId/tools", glyph: "tools" },
];

/** Channels and DMs with unread messages, leaving out muted channels and hidden agents (matches `apps/mobile`). */
export function countUnreadConversations(input: {
  channels: readonly Pick<Channel, "isMember" | "unreadCount" | "muted">[];
  dms: readonly { unread: number; with: { type: string; id: string } }[];
  hiddenAgents?: ReadonlySet<string>;
}): number {
  const unreadChannels = input.channels.filter(looksUnread).length;
  const unreadDms = input.dms.filter(
    (d) => d.unread > 0 && !(d.with.type === "agent" && input.hiddenAgents?.has(d.with.id)),
  ).length;
  return unreadChannels + unreadDms;
}

/** Thread and mission rows with unread replies (matches `apps/mobile`). */
export function countUnreadThreads(threads: readonly Pick<ThreadInfo, "unread">[]): number {
  return threads.filter((thread) => (thread.unread ?? 0) > 0).length;
}

/**
 * Which tab is active for a workspace path in the phone browser: a conversation's is Conversas (the old Início too), an
 * agent's page Agentes, what waits on the person Pendências, and every tool and setting Mais.
 */
export function mobilePlaceOfPath(pathname: string): MobileTabId | null {
  const first = /^\/org\/[^/]+\/?([^/?#]*)/.exec(pathname)?.[1];
  if (first === undefined) return null;
  if (first === "conversations") return "conversations";
  if (first === "team" || first === "agents") return "agents";
  if (first === "notifications" || first === "waiting") return "pending";
  if (first === "settings" || first === "members") return "more";
  const place = placeOfPath(pathname);
  if (!place) return null;
  return place === "conversations" ? "conversations" : "more";
}

/** Builds the four mobile tab bar items with labels, glyphs, routes, and badges matching `apps/mobile`. */
export function mobileTabItems(
  t: TFunction,
  orgId: string,
  pathname: string,
  counts: Record<MobileTabId, number>,
  lab: boolean,
): MobileTabItem[] {
  const active = mobilePlaceOfPath(pathname);
  return MOBILE_TABS.map((tab) => {
    const count = Math.max(0, Math.floor(counts[tab.id] || 0));
    const badge = mobileTabBadge(count);
    return {
      id: tab.id,
      label: t(`phoneNav.${tab.mobilePlace}`),
      glyph: tab.glyph,
      href: tab.to(lab).replace("$orgId", orgId),
      active: active === tab.id,
      ...(badge ? { badge, badgeLabel: t("notifications.summaryWaiting", { count }) } : {}),
    };
  });
}
