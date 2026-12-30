import { cardsInto, keys, MESSAGES_PAGE, type Message, type OlderPages } from "@contobot/client";
import { rowsReread } from "@contobot/client/lib/timeline";
import { QueryObserver, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useApi } from "@/api/context";

const PAGE = MESSAGES_PAGE * 2;

/**
 * The older pages on screen are read again once events may have been missed (ADR 0268): the reconnect reads the latest
 * page alone. A query stands for them, so they are read with the other queries on screen, and only then. `spans`: they
 * hold what a session tab carries, with gaps between, so only the rows already there are brought up to date.
 */
export function useOlderReread(orgId: string, channelId: string, on: boolean, spans: boolean) {
  const api = useApi();
  const qc = useQueryClient();
  useEffect(() => {
    if (!on) return;
    const olderKey = keys.olderPages(orgId, channelId);
    return new QueryObserver(qc, {
      queryKey: keys.olderReread(orgId, channelId),
      initialData: null,
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnReconnect: false,
      queryFn: async ({ signal }) => {
        // The latest page first: what left it for the older rows is known by then.
        await qc.refetchQueries(
          { queryKey: keys.messages(orgId, channelId), exact: true, fetchStatus: "fetching" },
          { cancelRefetch: false },
        );
        const kept = qc.getQueryData<OlderPages>(olderKey);
        const first = kept?.pages[0];
        const last = kept?.pages.at(-1);
        if (!kept || !first || !last) return null;
        const read: Message[] = [];
        let after = new Date(kept.done ? 0 : Date.parse(first.createdAt) - 1).toISOString();
        while (!signal.aborted) {
          const page = await api.chat.messages(orgId, channelId, { after, limit: PAGE, onCards: cardsInto(qc, orgId) });
          read.push(...page);
          const end = page.at(-1)?.createdAt;
          if (page.length < PAGE || !end || end >= last.createdAt || end === after) break;
          after = end;
        }
        if (signal.aborted) return null;
        const held = new Set(kept.pages.map((m) => m.id));
        const theirs = read.filter((m) => m.createdAt <= last.createdAt && (!spans || held.has(m.id)));
        qc.setQueryData<OlderPages>(
          olderKey,
          (cur) => cur && { ...cur, pages: rowsReread(cur.pages, kept.pages, theirs) },
        );
        return null;
      },
    }).subscribe(() => {});
  }, [api, qc, orgId, channelId, on, spans]);
}
