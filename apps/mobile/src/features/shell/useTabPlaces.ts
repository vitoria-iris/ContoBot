import { useVideoReviews } from "@contobot/client";
import { useTranslation } from "react-i18next";
import { usePortalOn, useToSchedule } from "@/features/portal/hooks";
import { pendingBadge } from "@/features/portal/schedule";
import { useUnreadConversations, useUnreadThreads, useWaitingCount } from "@/features/shared/queries";
import { useOrg } from "@/providers/org";
import { type ResolvedPlace, resolvedPlaces } from "./places";

/**
 * The places of the tab bar resolved with live unread and waiting counts. Shared by both
 * `app/(app)/(tabs)/_layout.tsx` (native iOS/Android) and `app/(app)/(tabs)/_layout.web.tsx` (web) so order, labels,
 * icons and badges can never drift across platforms.
 */
export function useTabPlaces(): ResolvedPlace[] {
  const { t } = useTranslation();
  const chats = useUnreadConversations() + useUnreadThreads();
  const pending = usePendingCount();
  const work = useWorkCounts();
  return resolvedPlaces(t, { chats, agents: 0, pending, more: work.portal + work.review });
}

/**
 * What waits on the person: the inbox's own count and the posts ready to schedule. The one number of Pendências: its
 * tab's badge and its list's heading both read it here.
 */
export function usePendingCount(): number {
  return pendingBadge(useWaitingCount(), useToSchedule().items.length);
}

/**
 * What waits in Gestão (posts to schedule) and in Revisão (videos and pieces to see): each on its own icon in Mais,
 * their sum on the tab.
 */
export function useWorkCounts(): { portal: number; review: number } {
  const portalOn = usePortalOn();
  const toSchedule = useToSchedule().items.length;
  const review = (useVideoReviews(useOrg().orgId).data ?? []).filter((r) => r.status === "in_review").length;
  return { portal: portalOn ? toSchedule : 0, review };
}
