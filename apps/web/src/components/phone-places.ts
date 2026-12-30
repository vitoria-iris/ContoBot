import type { PortalItem } from "@contobot/client";

/*
 * The phone browser's places in plain functions (1:1 with the iPhone app, `apps/mobile/src/features/shell/places.ts`):
 * the badge's words, what is ready to schedule, and where what waits on the person is
 * (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30). Apart from `Places.tsx`, so the shell reads them without
 * importing the sidebar's places.
 */

/** Where Pendências goes: the inbox in the lab's shape, the decisions with Modo Dev. */
export const pendingTo = (lab: boolean) => (lab ? "/org/$orgId/notifications" : "/org/$orgId/waiting");

/** The text of a tab's badge: nothing at zero, the count up to 99, then "99+" (matches `apps/mobile/src/lib/nav.ts`). */
export function mobileTabBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  return count > 99 ? "99+" : String(Math.floor(count));
}

/** Approved portal items ready to schedule (matches `apps/mobile/src/features/portal/schedule.ts`). */
export const readyToSchedule = <T extends Pick<PortalItem, "status" | "released">>(items: readonly T[]): T[] =>
  items.filter((item) => item.status === "approved" && !item.released);

export const countToSchedule = (items: readonly Pick<PortalItem, "status" | "released">[]): number =>
  readyToSchedule(items).length;
