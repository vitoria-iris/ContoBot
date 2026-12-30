import type { Agent } from "@contobot/client";
import { useDms, useRoutines } from "@contobot/client";
import { createsRoutinesFor } from "@contobot/client/lib/audience";
import { Icon } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { SessionsDialog } from "@/components/ConversationPill";
import { useOrg } from "@/components/org-context";
import { hasFired } from "../routines-helpers";
import "./lab-profile.css";

// The routine's own line and form come with their pages: loaded once an agent has a routine to show.
const LazyRoutineLine = lazy(() =>
  import("@/components/agents/AgentSidebar").then((m) => ({ default: m.RoutineLine })),
);
const LazyRoutineDialog = lazy(() => import("../RoutinesPage").then((m) => ({ default: m.RoutineDialog })));

/**
 * An agent's routines on its page at a phone's width (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30), as the
 * app's: each with when it runs and its switch, a new one for who may make it, and the way to their runs.
 */
export function PhoneRoutines({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const list = useRoutines(org.id).data;
  const [making, setMaking] = useState(false);
  const mine = (list ?? []).filter((r) => r.agentId === agent.id && !hasFired(r));
  const creates = createsRoutinesFor(agent);
  if (!list || (mine.length === 0 && !creates)) return null;
  return (
    <section className="lab-prof__group" aria-label={t("routines.title")}>
      <h2 className="lab-prof__group-title">{t("routines.title")}</h2>
      <p className="lab-prof__lead">{t("phoneNav.agent.routinesSub")}</p>
      <ul className="lab-prof__rows lab-prof__rows--routines">
        <Suspense fallback={null}>
          {[...mine.filter((r) => r.active), ...mine.filter((r) => !r.active)].map((r) => (
            <LazyRoutineLine key={r.id} routine={r} />
          ))}
        </Suspense>
        {creates && (
          <li>
            <button type="button" className="lab-prof__row" onClick={() => setMaking(true)}>
              <Icon name="plus" size={18} />
              <span className="lab-prof__label">{t("phoneNav.agent.newRoutine")}</span>
            </button>
          </li>
        )}
        {mine.length > 0 && (
          <li>
            <Link
              to="/org/$orgId/routines"
              params={{ orgId: org.id }}
              search={{ agent: agent.id }}
              className="lab-prof__row"
            >
              <Icon name="list" size={18} />
              <span className="lab-prof__label">{t("phoneNav.agent.seeRoutines")}</span>
              <Icon name="chevronRight" size={16} className="lab-prof__chevron" />
            </Link>
          </li>
        )}
      </ul>
      {making && (
        <Suspense fallback={null}>
          <LazyRoutineDialog open startAgentId={agent.id} onClose={() => setMaking(false)} />
        </Suspense>
      )}
    </section>
  );
}

/** "Conversas anteriores" with this agent, from its page at a phone's width: the conversation's own list of sessions. */
export function PhoneSessions({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [open, setOpen] = useState(false);
  const channelId = useDms(org.id).data?.find((d) => d.with.type === "agent" && d.with.id === agent.id)?.channelId;
  if (!channelId) return null;
  return (
    <>
      <ul className="lab-prof__rows">
        <li>
          <button type="button" className="lab-prof__row" onClick={() => setOpen(true)}>
            <Icon name="clock" size={18} />
            <span className="lab-prof__label">
              {t("phoneNav.agent.sessions")}
              <small className="lab-prof__sub">{t("phoneNav.agent.sessionsSub")}</small>
            </span>
            <Icon name="chevronRight" size={16} className="lab-prof__chevron" />
          </button>
        </li>
      </ul>
      {open && <SessionsDialog channelId={channelId} onClose={() => setOpen(false)} />}
    </>
  );
}
