import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useMe, useSetChatPrefs } from "../api/queries";
import { isMeFromSnapshot } from "../api/snapshot";
import { laterSeen, type NewsPlace, type NewsRelease, newsFor, releasesFor } from "./changelog";

export interface News {
  releases: NewsRelease[];
  unseen: number;
  /** The window may open by itself now: something unseen, for someone who was already here, by a fresh answer. */
  opens: boolean;
  markSeen: () => void;
}

/**
 * Novidades for this person (docs/adr/doug-0166-novidades.md). What they saw is theirs, on every device
 * (`chatPrefs.updatesSeen`, read from any of their workspaces), with a note on this device for a server that doesn't
 * keep it. `local` reads and writes that note.
 */
export function useNews(
  orgId: string,
  place: NewsPlace,
  local: { read: () => string | null; write: (version: string) => void },
): News {
  const qc = useQueryClient();
  const me = useMe();
  const { mutate } = useSetChatPrefs(orgId);
  const [here, setHere] = useState(local.read);
  const releases = releasesFor(place);
  const kept = laterSeen(...(me.data?.organizations ?? []).map((o) => o.chatPrefs?.updatesSeen));
  const news = newsFor(releases, { seen: laterSeen(here, kept), joinedAt: me.data?.user.createdAt });
  const newest = releases[0]?.version;
  const write = local.write;
  const markSeen = useCallback(() => {
    if (!newest) return;
    write(newest);
    setHere(newest);
    if (!kept || kept < newest) mutate({ updatesSeen: newest });
  }, [newest, kept, write, mutate]);
  const fresh = me.dataUpdatedAt > 0 && !isMeFromSnapshot(qc);
  return { releases, unseen: news.unseen, opens: news.opens && fresh, markSeen };
}
