import { and, count, type Database, desc, eq, inArray, schema, sql } from "@contobot/db";
import { feedItemKey } from "./feed-keys";
import type { MarketplaceAppView } from "./types";

/**
 * The mini-apps a workspace's Marketplace offers (docs/adr/doug-0263-marketplace-mini-apps.md), from this server's copy
 * of the signed list: no page is read for it. On the server that serves the feed it holds the ones for it alone too,
 * which is why nothing public reads from here.
 */

const { localApps, marketplaceFeedRemote: remote, marketplaceInstalls } = schema;

type RemoteRow = typeof remote.$inferSelect;
type Copy = { appId: string; version: number; shared: boolean };

/** The copies of these items a person sees in a workspace: everyone's, else their own. */
export async function copiesSeen(
  db: Database,
  actorId: string,
  orgId: string,
  itemKeys?: readonly string[],
): Promise<Map<string, Copy>> {
  const rows = await db
    .select({ id: localApps.id, ownerUserId: localApps.ownerUserId, from: localApps.marketplace })
    .from(localApps)
    .where(
      and(
        eq(localApps.orgId, orgId),
        sql`${localApps.marketplace} is not null`,
        itemKeys ? inArray(sql`${localApps.marketplace}->>'itemKey'`, [...itemKeys]) : undefined,
      ),
    );
  const seen = new Map<string, Copy>();
  for (const { id, ownerUserId, from } of rows) {
    if (!from || !(from.shared || ownerUserId === actorId)) continue;
    if (from.shared || !seen.has(from.itemKey)) {
      seen.set(from.itemKey, { appId: id, version: from.version, shared: from.shared });
    }
  }
  return seen;
}

export function appViewOf(row: RemoteRow, copy: Copy | undefined, installCount: number): MarketplaceAppView | null {
  if (row.kind !== "app" || !("htmlBytes" in row.payload)) return null;
  return {
    id: feedItemKey(row.id),
    slug: row.slug,
    name: row.name,
    summary: row.summary,
    description: row.description,
    category: row.category,
    tags: row.tags,
    authorName: row.authorName,
    version: row.version,
    savesData: row.payload.uses.includes("state"),
    htmlBytes: row.payload.htmlBytes,
    installedAppId: copy?.appId ?? null,
    installedVersion: copy?.version ?? null,
    updateAvailable: copy !== undefined && row.version > copy.version,
    installCount,
    createdAt: row.publishedAt.toISOString(),
  };
}

/** Installs on this server, of each item: others never report theirs. */
export async function appInstallCounts(db: Database, itemKeys: readonly string[]): Promise<Map<string, number>> {
  if (itemKeys.length === 0) return new Map();
  const rows = await db
    .select({ key: marketplaceInstalls.itemKey, n: count() })
    .from(marketplaceInstalls)
    .where(inArray(marketplaceInstalls.itemKey, [...itemKeys]))
    .groupBy(marketplaceInstalls.itemKey);
  return new Map(rows.map((r) => [r.key, Number(r.n)]));
}

export async function listMarketplaceApps(db: Database, actorId: string, orgId: string): Promise<MarketplaceAppView[]> {
  const rows = await db.select().from(remote).where(eq(remote.kind, "app")).orderBy(desc(remote.publishedAt));
  const keys = rows.map((r) => feedItemKey(r.id));
  const [copies, installs] = await Promise.all([copiesSeen(db, actorId, orgId), appInstallCounts(db, keys)]);
  return rows.flatMap((r) => {
    const key = feedItemKey(r.id);
    return appViewOf(r, copies.get(key), installs.get(key) ?? 0) ?? [];
  });
}
