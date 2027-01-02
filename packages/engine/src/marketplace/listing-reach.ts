import { eq, isNotNull, or, schema, sql } from "@contobot/db";

const { marketplaceListings } = schema;

type ListingRow = typeof marketplaceListings.$inferSelect;

/**
 * Public, and with something other workspaces may see: where a person reviews what goes public
 * (docs/adr/doug-0259-marketplace-panel-items.md), a listing waiting for its first approval has nothing yet. Whoever
 * reads a listing through this shows it through `asOthersSee`.
 */
export const publicListing = sql`(${marketplaceListings.visibility} = 'public' and (
  ${marketplaceListings.publicRelease} is null or ${marketplaceListings.publicRelease}->>'version' is not null
))`;

/** `publicListing`, on a row already read. */
export const isPublicListing = (row: Pick<ListingRow, "visibility" | "publicRelease">) =>
  row.visibility === "public" && (!row.publicRelease || row.publicRelease.version !== null);

/**
 * A listing as a workspace may see it: its own always as it is, and so is the one whose link it opened; another
 * workspace's with the content last let through, while a newer one waits for review.
 */
export function asOthersSee(row: ListingRow, orgId: string | null, shareId?: string): ListingRow {
  if (row.orgId === orgId || (shareId && row.shareId === shareId)) return row;
  const release = row.publicRelease;
  return release && release.version !== null ? { ...row, ...release } : row;
}

/** What of a listing other workspaces keep seeing while its next version waits for review. */
export const releaseOf = (row: ListingRow): schema.MarketplacePublicRelease => ({
  version: row.version,
  name: row.name,
  summary: row.summary,
  description: row.description,
  category: row.category,
  tags: row.tags,
  authorName: row.authorName,
  payload: row.payload,
  releaseHash: row.releaseHash,
});

/**
 * The listings a workspace may import: its own, the instance's public ones, and the one whose public link the person
 * opened (doug-0114 addendum 2026-12-10). The link's id must match: a listing's own id is never enough.
 */
export function reachableListing(orgId: string, shareId?: string) {
  return or(
    eq(marketplaceListings.orgId, orgId),
    publicListing,
    shareId ? eq(marketplaceListings.shareId, shareId) : undefined,
  );
}

/**
 * The listings whose new versions reach what a workspace installed: as `reachableListing`, and any listing still shared
 * by link, since the install's stamp names it only because the person had the link. A revoked link stops the updates.
 */
export function followedListing(orgId: string) {
  return or(eq(marketplaceListings.orgId, orgId), publicListing, isNotNull(marketplaceListings.shareId));
}
