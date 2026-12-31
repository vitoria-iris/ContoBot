import { useCallback, useState } from "react";
import { useMe, useSetChatPrefs } from "../api/queries";
import { laterSeen, type NewsPlace, type NewsRelease, newsFor, releasesFor } from "./changelog";

/** Since this page or app started: an answer older than that came from the device's own copy of the last visit. */
const STARTED_AT = Date.now();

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
  return { releases, unseen: news.unseen, opens: news.opens && me.dataUpdatedAt >= STARTED_AT, markSeen };
}
