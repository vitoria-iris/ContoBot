import type { Database } from "@contobot/db";
import { isValidTimeZone, localDate, routineTimezone } from "@contobot/engine";
import { z } from "@hono/zod-openapi";

/** The zone of who downloads, for a file whose name has a day. */
export const DownloadZone = z.object({
  tz: z.string().max(64).optional().openapi({
    description:
      "The person's IANA time zone (`America/Sao_Paulo`): the day in the file's name is theirs. Without it, or with an unknown one, their own zone in this workspace, else the workspace's.",
  }),
});

/**
 * The day (`YYYY-MM-DD`) in a downloaded file's name: the one it is where the person is, never UTC's, which in Brazil
 * is already tomorrow at night. An unknown zone never refuses the download.
 */
export async function downloadDay(
  db: Database,
  userId: string,
  orgId: string,
  tz: string | undefined,
  now = new Date(),
): Promise<string> {
  const zone = tz && isValidTimeZone(tz) ? tz : await routineTimezone(db, userId, orgId);
  return localDate(now, zone);
}
