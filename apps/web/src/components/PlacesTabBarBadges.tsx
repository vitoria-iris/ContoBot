import { MISSIONS_WAITING_COUNT, useMissionList, useUnreadThreads } from "@contobot/client";
import { useChannels, useDms, useSidebarView } from "@contobot/client/core-queries";
import { hiddenAgentIds } from "@contobot/client/lib/audience";
import { useEffect, useMemo } from "react";
import { useDirectory } from "@/hooks/useDirectory";
import { usePendingCount, useWorkCounts } from "@/hooks/usePendingCount";
import { countUnreadConversations, type MobileTabId } from "./mobile-tab-items";
import { useOrg } from "./org-context";

/** Lazy badge fetcher for `PlacesTabBar` so query definitions never enter initial mobile/desktop chunks. */
export function PlacesTabBarBadges({
  orgId,
  onCounts,
}: {
  orgId: string;
  onCounts: (counts: Record<MobileTabId, number>) => void;
}) {
  const { org } = useOrg();
  const dir = useDirectory(orgId);
  const channels = useChannels(orgId).data ?? [];
  const dms = useDms(orgId).data ?? [];
  const sidebarView = useSidebarView(orgId);
  const threadMarks = useUnreadThreads(orgId, true).data;
  const missions = useMissionList(orgId, MISSIONS_WAITING_COUNT, true).data;
  const pending = usePendingCount();
  const work = useWorkCounts();

  const hiddenAgents = useMemo(() => {
    const all = hiddenAgentIds(org, dir.agents);
    for (const id of sidebarView.hiddenAgents ?? []) all.add(id);
    return all;
  }, [org, dir.agents, sidebarView.hiddenAgents]);

  const unreadConversations = dir.loading ? 0 : countUnreadConversations({ channels, dms, hiddenAgents });
  const waitingThreads = (threadMarks?.waiting ?? 0) + (missions?.counts.waitingYou ?? 0);
  const conversations = unreadConversations + waitingThreads;
  const more = work.portal + work.review;

  useEffect(() => {
    onCounts({ conversations, agents: 0, pending, more });
  }, [onCounts, conversations, pending, more]);

  return null;
}
