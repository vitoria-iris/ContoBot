import type { TFunction } from "i18next";
import { createContext, useMemo } from "react";
import { useAgentExchanges, useConsultations, useStopTasks, useTaskManager, useTaskSteps } from "../api/queries";
import type { TaskSteps } from "../api/types";
import { type ConversationSession, inCurrentSession } from "../conversation/types";
import { type ExchangeItem, placeExchanges } from "./agent-exchange";
import { savedStages } from "./run-steps";

/** Consultations already drawn on the timeline must not also appear under the reply or notice. */
export const TimelineExchanges = createContext<ReadonlySet<string>>(new Set());

export function useTimelineExchanges(
  orgId: string,
  channelId: string,
  agent: string | null | undefined,
  messages: readonly { createdAt: string }[] | undefined,
  session: ConversationSession | null | undefined,
  since: string | null,
) {
  const local = useConsultations(orgId, channelId, !!agent);
  const elsewhere = useAgentExchanges(orgId, channelId, !!agent);
  const here = local.isSuccess ? local.data : undefined;
  const other = elsewhere.isSuccess && elsewhere.isFetchedAfterMount ? elsewhere.data : undefined;
  return useMemo(() => {
    const items = agent
      ? [...(here ?? []), ...(other ?? [])].filter(
          (c) =>
            (c.agentId === agent || c.consultedAgentId === agent) &&
            inCurrentSession({ ...c, agentRunId: c.runId }, session),
        )
      : [];
    const rows = placeExchanges(items, messages ?? [], since);
    return { rows, ids: new Set(rows.flatMap((r) => r.exchange.items.map((i) => i.id))) };
  }, [agent, here, other, messages, session, since]);
}

/** Only mounted in an opened summary. Stop the selected request alone, with the server's task permission. */
export function useExchangeWork(orgId: string, q: ExchangeItem, following: boolean, t: TFunction, locale: string) {
  const live = q.status === "open";
  const tasks = useTaskManager(orgId, { enabled: live });
  const stop = useStopTasks(orgId);
  const task = tasks.data?.tasks.find((x) => x.runId === q.consultedRunId);
  const first = useTaskSteps(orgId, q.runId ?? null);
  const second = useTaskSteps(orgId, q.consultedRunId ?? null, live && following ? 3000 : false);
  const stages = (data: TaskSteps | undefined) => (data ? savedStages(t, data.steps, locale) : []);
  const tracks = [
    { agentId: q.agentId, steps: stages(first.data), text: q.question },
    { agentId: q.consultedAgentId, steps: stages(second.data), text: q.answer ?? q.progress?.latest },
  ];
  const cancel =
    live && task?.canStop && !stop.isPending && !stop.isSuccess
      ? () => stop.mutate({ runIds: [task.runId], chain: false })
      : null;
  return { tracks: following ? tracks.slice(1) : tracks, cancel, error: stop.isError };
}
