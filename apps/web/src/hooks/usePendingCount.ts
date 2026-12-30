import { useNotificationCount, usePortalToSchedule, useVideoReviews } from "@contobot/client";
import { can } from "@contobot/client/lib/permissions";
import { labShape } from "@contobot/client/lib/simple-mode";
import { useOrg } from "@/components/org-context";
import { readyToSchedule } from "@/components/phone-places";
import { usePortalOn } from "@/components/sidebar-setup-hooks";
import { useDecisionsCount } from "./useDecisionsCount";

/** The approved posts ready to schedule, for who may schedule them. */
export function useReadyToSchedule(on = true) {
  const { org } = useOrg();
  const portalOn = usePortalOn();
  const asks = on && portalOn && can(org, "assign_work");
  const items = usePortalToSchedule(org.id, asks).data?.items;
  return asks && items ? readyToSchedule(items) : [];
}

/**
 * What waits on the person, at a phone's width: the inbox's own count (Decisões' with Modo Dev) and the posts ready to
 * schedule. The one number of Pendências: its tab's badge and its list's heading both read it here.
 */
export function usePendingCount(): number {
  const { org } = useOrg();
  const waiting = useNotificationCount(org.id).data?.waiting ?? 0;
  const decisions = useDecisionsCount() ?? 0;
  return (labShape(org) ? waiting : decisions) + useReadyToSchedule().length;
}

/** What waits in Gestão and in Revisão: each on its own icon in Mais, their sum on the tab. */
export function useWorkCounts(): { portal: number; review: number } {
  const { org } = useOrg();
  const reviews = useVideoReviews(org.id, true).data ?? [];
  return { portal: useReadyToSchedule().length, review: reviews.filter((r) => r.status === "in_review").length };
}
