import { useVideoReviews } from "@contobot/client";
import { labShape } from "@contobot/client/lib/simple-mode";
import { useTranslation } from "react-i18next";
import { usePortalOn, usePortalPlaced, useToSchedule } from "@/features/portal/hooks";
import { pendingBadge } from "@/features/portal/schedule";
import { useWaitingCount } from "@/features/shared/queries";
import { useOrg } from "@/providers/org";
import { noticesButton, type ResolvedPlace, resolvedPlaces } from "./places";

/** The menu's places with what waits in each now, and Gestão only where the server has a portal. */
export function useMenuPlaces(): ResolvedPlace[] {
  const { t } = useTranslation();
  const toSchedule = useToSchedule().items.length;
  const toReview = (useVideoReviews(useOrg().orgId).data ?? []).filter((r) => r.status === "in_review").length;
  const portalOn = usePortalOn();
  const portalPlaced = usePortalPlaced();
  return resolvedPlaces(t, { today: 0, portal: toSchedule, review: toReview, tools: 0 }, portalOn, portalPlaced);
}

/**
 * The top bar's button for what waits on the person (`noticesButton`): what waits on their decision and what is ready to
 * schedule, the count the bar's fifth place carried; the bell in the lab's shape, Decisões' check with Modo Dev.
 */
export function useNoticesButton() {
  const { t } = useTranslation();
  const count = pendingBadge(useWaitingCount(), useToSchedule().items.length);
  return noticesButton(t, count, labShape(useOrg().org));
}
