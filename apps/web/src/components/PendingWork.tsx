import type { PortalItem } from "@contobot/client";
import { useAgentStatuses, useChannels } from "@contobot/client";
import { agentWork, WORK_TICK_MS, workLine } from "@contobot/client/lib/agent-work";
import { portalClientName } from "@contobot/client/lib/portal";
import { shownName } from "@contobot/client/lib/shown-name";
import { Button, GroupHeading } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AgentWorkLine } from "@/components/AgentWorkLine";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import "./pending-work.css";

const LazyScheduleDialog = lazy(() =>
  import("@/components/portal/ScheduleDialog").then((m) => ({ default: m.ScheduleDialog })),
);

/**
 * Pendências' own rows on a phone browser (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30), as the app's: the
 * approved posts ready to schedule, which the tab's number counts, and who is working now.
 */
export function PendingWork({ posts }: { posts: readonly PortalItem[] }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id).data ?? [];
  const statuses = useAgentStatuses(org.id).data ?? [];
  const clock = useNow(WORK_TICK_MS);
  const [scheduling, setScheduling] = useState<PortalItem | null>(null);
  const names = {
    agentName: (id: string) => dir.agentById.get(id)?.name,
    channelName: (id: string) => channels.find((c) => c.id === id)?.name,
  };
  const working = statuses.flatMap((s) => {
    const agent = dir.agentById.get(s.agentId);
    const line = workLine(t, i18n.language, agentWork(s), names, clock);
    return agent && line?.tone === "working" ? [{ agent, line }] : [];
  });
  if (posts.length === 0 && working.length === 0) return null;
  return (
    <div className="pend ac-groups">
      {posts.length > 0 && (
        <section aria-label={t("home.toSchedule.meta")}>
          <GroupHeading title={t("home.toSchedule.meta")} count={posts.length} />
          <ul className="pend__rows vd-card">
            {posts.map((p) => (
              <li key={`${p.client}/${p.id}`} className="pend__row">
                <span className="pend__text">
                  <b>{p.title || portalClientName(p.client)}</b>
                  {p.title ? <small>{portalClientName(p.client)}</small> : null}
                </span>
                <Button
                  size="sm"
                  aria-label={t("home.toSchedule.label", { title: p.title || portalClientName(p.client) })}
                  onClick={() => setScheduling(p)}
                >
                  {t("home.toSchedule.action")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {working.length > 0 && (
        <section aria-label={t("phoneNav.underWay")}>
          <GroupHeading title={t("phoneNav.underWay")} count={working.length} />
          <ul className="pend__rows vd-card">
            {working.map(({ agent, line }) => (
              <li key={agent.id}>
                <Link
                  to="/org/$orgId/dm/agent/$agentId"
                  params={{ orgId: org.id, agentId: agent.id }}
                  className="pend__row"
                >
                  <AgentAvatar agentId={agent.id} name={shownName(agent.name)} size="sm" />
                  <span className="pend__text">
                    <b>{shownName(agent.name)}</b>
                    <AgentWorkLine line={line} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {scheduling && (
        <Suspense fallback={null}>
          <LazyScheduleDialog item={scheduling} onClose={() => setScheduling(null)} />
        </Suspense>
      )}
    </div>
  );
}
