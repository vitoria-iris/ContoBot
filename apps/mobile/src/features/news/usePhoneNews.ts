import { type News, useNews } from "@contobot/client/lib/use-news";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { useOrg } from "@/providers/org";

const local = {
  read: () => readValueSync(STORED.newsSeen),
  write: (version: string) => writeValueSync(STORED.newsSeen, version),
};

/** Novidades for this person on the phone (docs/adr/doug-0166-novidades.md). */
export const usePhoneNews = (): News => useNews(useOrg().orgId, "phone", local);
