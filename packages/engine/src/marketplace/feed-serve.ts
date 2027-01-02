import { and, asc, count, type Database, desc, eq, ne, or, schema, sql } from "@contobot/db";
import { sha256 } from "../crypto";
import { ConflictError, NotFoundError, TooManyError, ValidationError } from "../errors";
import { enqueue } from "../outbox";
import { canonicalJson } from "../tools/json-schema";
import { assertNotCloudOnly } from "./cloud-only";
import {
  appsRevision,
  checkFeedContent,
  FEED_LIMITS,
  feedKeyHash,
  feedRevision,
  MARKETPLACE_FEED_FORMAT,
  type MarketplaceAppBody,
  type MarketplaceAppEntry,
  type MarketplaceAppsBody,
  type MarketplaceFeedBody,
  type MarketplaceFeedContent,
  type MarketplaceFeedItem,
  type MarketplaceFeedLinkBody,
  releaseHashOf,
} from "./feed";
import { isReservedAuthor } from "./reserved-author";
import { newShareId, SHARE_ID_PATTERN } from "./share-id";
import { MARKETPLACE_SYNC_LISTING_JOB } from "./sync";
import type { MarketplaceLinkKind } from "./types";

/**
 * The serving side of the Marketplace feed (docs/adr/doug-0151-marketplace-feed.md), on ContoBot's own site
 * (`MARKETPLACE_FEED_SERVE`): the queue of listings other servers send, the people's review through the operator API,
 * and the feed built from what they approved.
 */

const { marketplaceFeedItems: items, marketplaceFeedSubmissions: submissions, marketplaceListings: listings } = schema;

/** Pending submissions at most: past it, a new one is refused until the reviewers catch up. */
export const FEED_PENDING_MAX = 500;

/** What the feed and the public links may ever serve: a live item for every server, never one for this server alone. */
const isPublic = and(eq(items.state, "live"), eq(items.audience, "all"));

/** A bot or a skill: what the feed and the public links hold. A mini-app has its own list (doug-0263). */
const notAnApp = ne(items.kind, "app");

/**
 * In the catalog, and not reached through a link alone. A mini-app always is: it has no link, and is stored `unlisted`
 * only so that a version of this server from before it serves it nowhere.
 */
export const inCatalog = or(eq(items.unlisted, false), eq(items.kind, "app"));
export const isInCatalog = (item: Pick<typeof items.$inferSelect, "unlisted" | "kind">) =>
  !item.unlisted || item.kind === "app";

/**
 * How a submission reaches the feed: `auto`, live at once once its checks pass (a person can still withdraw it);
 * `people`, held for a reviewer (`MARKETPLACE_FEED_REVIEW`, docs/adr/doug-0151-marketplace-feed.md, addendum 2026-12-09).
 */
export type FeedReview = "auto" | "people";

export interface FeedSubmissionInput {
  /** The publisher's key: the same one sends the item's later versions. */
  key: string;
  content: unknown;
  /** The sending server's address, as it says it. */
  fromUrl?: string | null;
  /** Default `people`. */
  review?: FeedReview;
  /** Sent by a workspace of this server. */
  local?: boolean;
  /**
   * For a public link alone (addendum 2026-12-10): live at once while the item is a link alone (or new), out of the
   * feed itself. An item already listed takes it as any other version.
   */
  unlisted?: boolean;
  /** The sending server's own link id, kept when no other item has it, so both addresses name the same thing. */
  shareId?: string | null;
  /** Whether this server has mini-apps (`LOCAL_APPS`): without, one is refused. */
  apps?: boolean;
}

export interface FeedSubmissionStatus {
  id: string;
  state: "pending" | "approved" | "rejected" | "superseded";
  itemId: string | null;
  note: string | null;
  /** The live item's version, once one was approved. */
  version: number | null;
  /** The item's public link id, once one was approved. */
  shareId?: string | null;
}

function checkKey(key: unknown): string {
  if (typeof key !== "string" || key.length < FEED_LIMITS.keyMin || key.length > FEED_LIMITS.keyMax) {
    throw new ValidationError("A submission needs its publisher's key", "marketplace_feed.key");
  }
  return key;
}

function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin.slice(0, 200) : null;
  } catch {
    return null;
  }
}

/**
 * Takes a listing sent to the feed into the review queue. A key that already has a live item makes this the item's
 * next version; an older submission of the same key still pending is superseded by this one.
 */
export async function receiveFeedSubmission(db: Database, input: FeedSubmissionInput): Promise<FeedSubmissionStatus> {
  const key = checkKey(input.key);
  const content = checkFeedContent(input.content, { secrets: true });
  if (isReservedAuthor(content.authorName)) {
    throw new ValidationError("That author name is reserved", "marketplace.reserved_author");
  }
  const isApp = content.kind === "app";
  if (isApp && !input.apps) throw new ValidationError("Mini-apps are off on this server", "local_apps.off");
  // A link is live with no reviewer, and a page is code: nobody gets one before a person read it.
  if (isApp && input.unlisted) {
    throw new ValidationError("A mini-app has no public link", "marketplace_app.no_link");
  }
  await assertNotCloudOnly(db, { payload: content.payload });
  const keyHash = feedKeyHash(key);
  const releaseHash = releaseHashOf(content);

  return db.transaction(async (tx) => {
    // One key at a time, so two sends of the same listing never both stay pending.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`marketplace-feed:${keyHash}`}, 0))`);
    const [pending] = await tx.select({ n: count() }).from(submissions).where(eq(submissions.state, "pending"));
    if (Number(pending?.n ?? 0) >= FEED_PENDING_MAX) {
      throw new TooManyError("The Marketplace's review queue is full: try again later", "marketplace_feed.queue_full");
    }
    const [live] = await tx.select().from(items).where(eq(items.keyHash, keyHash));
    if (live && (live.kind === "app") !== isApp) {
      throw new ValidationError("This key is another item's", "marketplace_feed.key");
    }
    const unlisted = input.unlisted === true;
    if (
      live &&
      live.state === "live" &&
      live.releaseHash === releaseHash &&
      sameListing(live, content) &&
      (unlisted || isInCatalog(live))
    ) {
      // Nothing changed since what the feed serves: nothing to review.
      return { ...liveStatus(live), id: live.id };
    }
    const [waiting] = await tx
      .select()
      .from(submissions)
      .where(and(eq(submissions.keyHash, keyHash), eq(submissions.state, "pending")))
      .orderBy(desc(submissions.createdAt))
      .limit(1);
    if (
      waiting &&
      (isApp || input.review !== "auto") &&
      waiting.unlisted === unlisted &&
      waiting.releaseHash === releaseHash &&
      contentKey(waiting) === contentKey(content)
    ) {
      // The same content is already in the queue: it keeps its place, and the reviewer the one they opened.
      return { id: waiting.id, state: "pending", itemId: live?.id ?? null, note: null, version: live?.version ?? null };
    }
    await tx
      .update(submissions)
      .set({ state: "superseded", reviewedAt: new Date() })
      .where(and(eq(submissions.keyHash, keyHash), eq(submissions.state, "pending")));
    const [row] = await tx
      .insert(submissions)
      .values({
        keyHash,
        itemId: live?.id ?? null,
        ...contentColumns(content),
        releaseHash,
        fromUrl: cleanUrl(input.fromUrl),
        local: input.local === true,
        unlisted,
        shareId:
          !isApp && typeof input.shareId === "string" && SHARE_ID_PATTERN.test(input.shareId) ? input.shareId : null,
      })
      .returning({ id: submissions.id });
    if (!row) throw new Error("feed submission insert returned nothing");
    // An item the operator withdrew comes back only through a person: its next version waits for review. One its
    // publisher withdrew (ending the link) comes back when they share it again.
    const heldByOperator = live?.state === "withdrawn" && live.withdrawnBy !== "publisher";
    // A link alone is public by the publisher's choice: no reviewer, the same checks (secrets refused above); an item
    // already in the catalog changes only as the catalog's items do.
    const linkAlone = unlisted && (!live || live.unlisted);
    // A mini-app waits for a person even under `auto`: its page is code.
    if (!isApp && !heldByOperator && (input.review === "auto" || linkAlone)) {
      const approved = await approveIn(tx, row.id, null);
      return {
        id: row.id,
        state: "approved",
        itemId: approved.itemId,
        note: null,
        version: approved.version,
        shareId: approved.shareId,
      } as const;
    }
    return { id: row.id, state: "pending", itemId: live?.id ?? null, note: null, version: live?.version ?? null };
  });
}

function liveStatus(live: typeof items.$inferSelect): FeedSubmissionStatus {
  return {
    id: live.id,
    state: "approved",
    itemId: live.id,
    note: null,
    version: live.version,
    shareId: live.shareId,
  };
}

function sameListing(live: typeof items.$inferSelect, content: MarketplaceFeedContent) {
  return (
    live.name === content.name &&
    live.summary === content.summary &&
    live.description === content.description &&
    live.category === content.category &&
    live.authorName === content.authorName &&
    live.tags.join("\n") === content.tags.join("\n")
  );
}

/** Everything a submission would publish, as one string to compare. */
const contentKey = (c: MarketplaceFeedContent | typeof submissions.$inferSelect) =>
  canonicalJson(contentColumns({ ...c, locale: c.locale ?? null }));

/** The publisher took the listing back: what of it still waits is never approved. */
export async function dropPendingSubmission(db: Database, key: string): Promise<void> {
  await db
    .update(submissions)
    .set({ state: "superseded", reviewedAt: new Date() })
    .where(and(eq(submissions.keyHash, feedKeyHash(key)), eq(submissions.state, "pending")));
}

/**
 * The listing of this server a submission came from hears the answer at once. One that was public before reviews began
 * keeps reaching other workspaces as it was (`publicRelease`): approved, the version they see becomes this one.
 */
async function tellListing(
  tx: Database,
  s: typeof submissions.$inferSelect,
  answer: { state: "approved" | "rejected"; note: string | null; itemId?: string; shareId?: string | null },
) {
  const [row] = await tx.select().from(listings).where(sql`${listings.feedSubmission}->>'id' = ${s.id}`).for("update");
  const sent = row?.feedSubmission;
  if (!row || !sent) return;
  const moves = answer.state === "approved" && !s.unlisted && row.publicRelease && row.publicRelease.version !== null;
  await tx
    .update(listings)
    .set({
      feedSubmission: {
        ...sent,
        state: answer.state,
        note: answer.note,
        checkedAt: new Date().toISOString(),
        ...(answer.itemId ? { itemId: answer.itemId } : {}),
        ...(answer.shareId ? { shareId: answer.shareId } : {}),
      },
      ...(moves
        ? {
            publicRelease: {
              version: sent.version,
              name: s.name,
              summary: s.summary,
              description: s.description,
              category: s.category,
              tags: s.tags,
              authorName: s.authorName,
              payload: s.payload,
              releaseHash: s.releaseHash,
            },
          }
        : {}),
    })
    .where(eq(listings.id, row.id));
  if (moves) {
    await enqueue(tx, {
      orgId: row.orgId,
      kind: MARKETPLACE_SYNC_LISTING_JOB,
      payload: { listingId: row.id },
      dedupeKey: `marketplace-sync:${row.id}:approved:${s.id}`,
    });
  }
}

function contentColumns(content: MarketplaceFeedContent) {
  return {
    kind: content.kind,
    slug: content.slug,
    name: content.name,
    summary: content.summary,
    description: content.description,
    category: content.category,
    tags: content.tags,
    locale: content.locale,
    authorName: content.authorName,
    payload: content.payload,
  };
}

/** Where the last submission of a key stands, for the server that sent it. Null: that key sent nothing. */
export async function feedSubmissionStatus(db: Database, rawKey: unknown): Promise<FeedSubmissionStatus | null> {
  const keyHash = feedKeyHash(checkKey(rawKey));
  const [last] = await db
    .select()
    .from(submissions)
    .where(eq(submissions.keyHash, keyHash))
    .orderBy(desc(submissions.createdAt))
    .limit(1);
  const [live] = await db.select().from(items).where(eq(items.keyHash, keyHash));
  if (!last) return live ? liveStatus(live) : null;
  const isLive = live && live.state === "live";
  return {
    id: last.id,
    state: last.state,
    itemId: live?.id ?? last.itemId,
    note: last.note,
    version: isLive ? live.version : null,
    shareId: isLive ? live.shareId : null,
  };
}

export interface FeedSubmissionReview extends Omit<MarketplaceFeedContent, "kind"> {
  kind: MarketplaceLinkKind;
  id: string;
  state: "pending" | "approved" | "rejected" | "superseded";
  /** The live item this would update, with its version: the reviewer compares. */
  updates: { itemId: string; version: number; name: string } | null;
  fromUrl: string | null;
  note: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

/**
 * The review queue, oldest first: the whole content, for a person to read before it reaches every server. Mini-apps
 * aside: they are reviewed in the panel alone (`submissions.ts`), with what their page seems to hold.
 */
export async function listFeedSubmissions(
  db: Database,
  options: { state?: "pending" | "approved" | "rejected" | "superseded"; limit?: number } = {},
): Promise<FeedSubmissionReview[]> {
  const state = options.state ?? "pending";
  const rows = await db
    .select({ submission: submissions, item: items })
    .from(submissions)
    .leftJoin(items, eq(items.id, submissions.itemId))
    .where(and(eq(submissions.state, state), ne(submissions.kind, "app")))
    .orderBy(state === "pending" ? asc(submissions.createdAt) : desc(submissions.createdAt))
    .limit(Math.min(Math.max(options.limit ?? 50, 1), 200));
  return rows.map(({ submission: s, item }) => ({
    id: s.id,
    state: s.state,
    kind: linkKindOf(s.kind),
    slug: s.slug,
    name: s.name,
    summary: s.summary,
    description: s.description,
    category: s.category,
    tags: s.tags,
    locale: s.locale,
    authorName: s.authorName,
    payload: s.payload,
    updates: item ? { itemId: item.id, version: item.version, name: item.name } : null,
    fromUrl: s.fromUrl,
    note: s.note,
    createdAt: s.createdAt.toISOString(),
    reviewedAt: s.reviewedAt?.toISOString() ?? null,
  }));
}

async function pendingSubmission(tx: Database, id: string) {
  const [row] = await tx.select().from(submissions).where(eq(submissions.id, id)).for("update");
  if (!row) throw new NotFoundError("No submission with this id");
  if (row.state !== "pending") {
    throw new ConflictError("This submission was already reviewed", "marketplace_feed.reviewed", { state: row.state });
  }
  return row;
}

/**
 * Approves a submission: its key's item takes it as its next version (or is made, version 1), and every server that
 * reads the feed offers it at its next read.
 */
export async function approveFeedSubmission(
  db: Database,
  id: string,
  note?: string | null,
): Promise<{ itemId: string; version: number; shareId: string | null }> {
  return db.transaction((tx) => approveIn(tx, id, note));
}

/** The version of a key's item that is in the catalog now, null when none is. */
async function listedVersion(tx: Database, keyHash: string): Promise<number | null> {
  const [item] = await tx
    .select({ version: items.version })
    .from(items)
    .where(and(eq(items.keyHash, keyHash), eq(items.state, "live"), inCatalog));
  return item?.version ?? null;
}

/** The link id an approved submission's item gets: the proposed one unless another item has it, else a new one. */
async function shareIdFor(tx: Database, proposed: string | null, keyHash: string): Promise<string> {
  if (proposed) {
    const [taken] = await tx.select({ keyHash: items.keyHash }).from(items).where(eq(items.shareId, proposed));
    if (!taken || taken.keyHash === keyHash) return proposed;
  }
  return newShareId();
}

async function approveIn(tx: Database, id: string, note: string | null | undefined) {
  const s = await pendingSubmission(tx, id);
  const content = {
    kind: s.kind,
    slug: s.slug,
    name: s.name,
    summary: s.summary,
    description: s.description,
    category: s.category,
    tags: s.tags,
    locale: s.locale,
    authorName: s.authorName,
    payload: s.payload,
  };
  // Again here: what it copies may have become this server's alone while it waited for its review.
  await assertNotCloudOnly(tx, { payload: s.payload });
  const now = new Date();
  const replacedVersion = await listedVersion(tx, s.keyHash);
  const isApp = s.kind === "app";
  const shareId = isApp ? null : await shareIdFor(tx, s.shareId, s.keyHash);
  const [item] = await tx
    .insert(items)
    .values({
      keyHash: s.keyHash,
      ...content,
      releaseHash: s.releaseHash,
      version: 1,
      publishedAt: now,
      shareId,
      unlisted: isApp || s.unlisted,
    })
    .onConflictDoUpdate({
      target: items.keyHash,
      set: {
        ...content,
        releaseHash: s.releaseHash,
        version: sql`${items.version} + 1`,
        revision: sql`${items.revision} + 1`,
        state: "live",
        withdrawnBy: null,
        // An item made before links had none, and one whose publisher ended its link gets a new one (the old address
        // stays dead); once listed, it stays listed.
        shareId: sql`case when ${items.withdrawnBy} = 'publisher' then excluded.share_id else coalesce(${items.shareId}, excluded.share_id) end`,
        unlisted: sql`${items.unlisted} and excluded.unlisted`,
        updatedAt: now,
      },
    })
    .returning({ id: items.id, version: items.version, shareId: items.shareId });
  if (!item) throw new Error("feed item upsert returned nothing");
  await tx
    .update(submissions)
    .set({ state: "approved", itemId: item.id, note: note?.trim() || null, reviewedAt: now, replacedVersion })
    .where(eq(submissions.id, id));
  await tellListing(tx, s, {
    state: "approved",
    note: note?.trim() || null,
    itemId: item.id,
    shareId: item.shareId,
  });
  return { itemId: item.id, version: item.version, shareId: item.shareId };
}

/** Refuses a submission, with what its publisher is told. */
export async function rejectFeedSubmission(db: Database, id: string, note: string): Promise<void> {
  const reason = note.trim();
  if (!reason) throw new ValidationError("Say why, for the publisher", "marketplace_feed.note");
  await db.transaction(async (tx) => {
    const s = await pendingSubmission(tx, id);
    const note = reason.slice(0, 2000);
    await tx
      .update(submissions)
      .set({
        state: "rejected",
        note,
        reviewedAt: new Date(),
        replacedVersion: await listedVersion(tx, s.keyHash),
      })
      .where(eq(submissions.id, id));
    await tellListing(tx, s, { state: "rejected", note });
  });
}

/** A row read without the mini-apps. */
const linkKindOf = (kind: schema.MarketplaceKind): MarketplaceLinkKind => (kind === "skill" ? "skill" : "bot");

export interface FeedItemFacts {
  id: string;
  kind: MarketplaceLinkKind;
  slug: string;
  name: string;
  authorName: string;
  version: number;
  state: "live" | "withdrawn";
  /** Reached only through its link, never served in the feed. */
  unlisted: boolean;
  shareId: string | null;
  /** Reports from its page, and the last one's time. */
  reportCount: number;
  reportedAt: string | null;
  publishedAt: string;
  updatedAt: string;
}

/** The feed's items other servers sent, live and withdrawn, newest first; the operator's own are `panel-items.ts`'s. */
export async function listFeedItems(db: Database): Promise<FeedItemFacts[]> {
  const rows = await db
    .select()
    .from(items)
    .where(and(eq(items.origin, "submission"), notAnApp))
    .orderBy(desc(items.updatedAt));
  return rows.map((r) => ({
    id: r.id,
    kind: linkKindOf(r.kind),
    slug: r.slug,
    name: r.name,
    authorName: r.authorName,
    version: r.version,
    state: r.state === "live" ? "live" : "withdrawn",
    unlisted: r.unlisted,
    shareId: r.shareId,
    reportCount: r.reportCount,
    reportedAt: r.reportedAt?.toISOString() ?? null,
    publishedAt: r.publishedAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/** Takes an item out of the feed (or puts a withdrawn one back): servers see its source removed at their next read. */
export async function setFeedItemState(db: Database, id: string, state: "live" | "withdrawn"): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(items)
      .set({
        state,
        withdrawnBy: state === "withdrawn" ? "operator" : null,
        revision: sql`${items.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(items.id, id), eq(items.origin, "submission")))
      .returning({ id: items.id, payload: items.payload });
    if (!row) throw new NotFoundError("No feed item with this id");
    if (state === "live") {
      // What it copies may have become this server's alone since.
      await assertNotCloudOnly(tx, { payload: row.payload });
      return;
    }
    // A listing of this server's behind it stops reaching other workspaces by itself too: back live, the item does.
    await tx
      .update(listings)
      .set({ publicRelease: { version: null } })
      .where(and(eq(listings.visibility, "public"), sql`${listings.feedSubmission}->>'itemId' = ${id}`));
  });
}

/**
 * The publisher ends an item's link with its key (addendum 2026-12-10): an unlisted item leaves at once and comes back
 * when they share it again; a listed one stays in the catalog (only the operator withdraws it). False: nothing to end.
 * A mini-app's publisher takes back both the version waiting and the one in the catalog: its page may hold what they
 * didn't mean to show. Sent again, it waits for a person like any other.
 */
export async function withdrawOwnFeedItem(db: Database, rawKey: unknown): Promise<boolean> {
  const keyHash = feedKeyHash(checkKey(rawKey));
  const now = new Date();
  return db.transaction(async (tx) => {
    const waiting = await tx
      .update(submissions)
      .set({ state: "superseded", reviewedAt: now })
      .where(and(eq(submissions.keyHash, keyHash), eq(submissions.state, "pending"), eq(submissions.kind, "app")))
      .returning({ id: submissions.id });
    const rows = await tx
      .update(items)
      .set({ state: "withdrawn", withdrawnBy: "publisher", updatedAt: now })
      .where(and(eq(items.keyHash, keyHash), eq(items.state, "live"), eq(items.unlisted, true)))
      .returning({ id: items.id });
    return waiting.length + rows.length > 0;
  });
}

function feedItemOf(r: typeof items.$inferSelect): MarketplaceFeedItem {
  return {
    id: r.id,
    kind: r.kind,
    slug: r.slug,
    name: r.name,
    summary: r.summary,
    description: r.description,
    category: r.category,
    tags: r.tags,
    locale: r.locale,
    authorName: r.authorName,
    payload: r.payload,
    version: r.version,
    releaseHash: r.releaseHash,
    publishedAt: r.publishedAt.toISOString(),
    // Left out when there is none: the feed reads as it did before the field.
    ...(r.suggestedModel ? { suggestedModel: r.suggestedModel } : {}),
  };
}

/** A live item by its link, listed or not, as its signed link body; null for a link that is wrong or withdrawn. */
export async function feedLinkBody(
  db: Database,
  shareId: string,
  now = new Date(),
): Promise<MarketplaceFeedLinkBody | null> {
  if (!SHARE_ID_PATTERN.test(shareId)) return null;
  const [row] = await db
    .select()
    .from(items)
    .where(and(eq(items.shareId, shareId), isPublic, notAnApp));
  if (!row) return null;
  return {
    format: MARKETPLACE_FEED_FORMAT,
    kind: "link",
    issuedAt: now.toISOString(),
    shareId,
    unlisted: row.unlisted,
    item: feedItemOf(row),
  };
}

/** Somebody reported a live item from its page: counted for the operator, who withdraws it. False: no such item. */
export async function reportFeedItem(db: Database, shareId: string, now = new Date()): Promise<boolean> {
  if (!SHARE_ID_PATTERN.test(shareId)) return false;
  const rows = await db
    .update(items)
    .set({ reportCount: sql`${items.reportCount} + 1`, reportedAt: now })
    .where(and(eq(items.shareId, shareId), isPublic))
    .returning({ id: items.id });
  return rows.length > 0;
}

/**
 * What the served feed is made from, as one short string: the signed copy kept for a minute is used only while this
 * stays the same, so an item withdrawn, or kept to this server from now on, is out of the very next read.
 */
export async function feedStamp(db: Database): Promise<string> {
  const [row] = await db
    .select({
      n: count(),
      last: sql<string | null>`max(${items.updatedAt})::text`,
      saves: sql<string | null>`sum(${items.revision} + ${items.version})::text`,
    })
    .from(items);
  return `${row?.n ?? 0}:${row?.last ?? ""}:${row?.saves ?? ""}`;
}

/** An item as this server's own workspaces read it: who it is for never goes over the wire. */
export type LocalFeedItem = MarketplaceFeedItem & { audience: schema.MarketplaceAudience };

/**
 * The catalog of the serving server's own workspaces: the feed and the items kept to them. Read from the database and
 * never signed or sent (`buildFeedBody` is what leaves).
 */
export async function buildLocalFeed(
  db: Database,
  now = new Date(),
): Promise<Omit<MarketplaceFeedBody, "items"> & { items: LocalFeedItem[] }> {
  const rows = await db
    .select()
    .from(items)
    .where(and(eq(items.state, "live"), notAnApp, or(eq(items.unlisted, false), eq(items.audience, "cloud"))))
    .orderBy(asc(items.publishedAt));
  const feedItems = rows.map((r) => ({ ...feedItemOf(r), audience: r.audience }));
  const cloud = feedItems.filter((i) => i.audience === "cloud").map((i) => i.id);
  const revision = feedRevision(feedItems);
  return {
    format: MARKETPLACE_FEED_FORMAT,
    issuedAt: now.toISOString(),
    revision: cloud.length > 0 ? sha256(`${revision}:${cloud.join(",")}`) : revision,
    items: feedItems,
  };
}

/** The feed as served: every live item for every server, oldest first, unsigned. */
export async function buildFeedBody(db: Database, now = new Date()): Promise<MarketplaceFeedBody> {
  const rows = await db
    .select()
    .from(items)
    .where(and(isPublic, notAnApp, eq(items.unlisted, false)))
    .orderBy(asc(items.publishedAt));
  const feedItems = rows.map(feedItemOf);
  return {
    format: MARKETPLACE_FEED_FORMAT,
    issuedAt: now.toISOString(),
    revision: feedRevision(feedItems),
    items: feedItems,
  };
}

/** Everything about a mini-app but its page, which is measured where it is and never read for a list. */
const appColumns = {
  id: items.id,
  slug: items.slug,
  name: items.name,
  summary: items.summary,
  description: items.description,
  category: items.category,
  tags: items.tags,
  locale: items.locale,
  authorName: items.authorName,
  version: items.version,
  releaseHash: items.releaseHash,
  publishedAt: items.publishedAt,
  audience: items.audience,
  htmlBytes: sql<number>`octet_length(${items.payload}->>'html')`.mapWith(Number),
  savesData: sql<boolean>`coalesce(${items.payload}->'uses' @> '["state"]'::jsonb, false)`,
};

async function appEntries(db: Database, options: { cloud: boolean }) {
  const rows = await db
    .select(appColumns)
    .from(items)
    .where(and(eq(items.kind, "app"), options.cloud ? eq(items.state, "live") : isPublic))
    .orderBy(asc(items.publishedAt));
  return rows.map(({ audience, savesData, publishedAt, ...row }) => {
    const entry: MarketplaceAppEntry = {
      ...row,
      uses: savesData ? ["state"] : [],
      publishedAt: publishedAt.toISOString(),
    };
    return { entry, audience };
  });
}

/** The mini-apps every server may offer, without their pages, unsigned (doug-0263). Never one for this server alone. */
export async function buildAppsBody(db: Database, now = new Date()): Promise<MarketplaceAppsBody> {
  const apps = (await appEntries(db, { cloud: false })).map((a) => a.entry);
  return {
    format: MARKETPLACE_FEED_FORMAT,
    kind: "apps",
    issuedAt: now.toISOString(),
    revision: appsRevision(apps),
    apps,
  };
}

/** One mini-app every server may have, whole, unsigned; null when there is none, or it is this server's alone. */
export async function appBody(db: Database, id: string, now = new Date()): Promise<MarketplaceAppBody | null> {
  const [row] = await db
    .select()
    .from(items)
    .where(and(eq(items.id, id), eq(items.kind, "app"), isPublic));
  return row
    ? { format: MARKETPLACE_FEED_FORMAT, kind: "app", issuedAt: now.toISOString(), item: feedItemOf(row) }
    : null;
}

/** A mini-app in the list this server's own workspaces read: who it is for never goes over the wire. */
export type LocalAppEntry = MarketplaceAppEntry & { audience: schema.MarketplaceAudience };

/** The serving server's own list: every live mini-app, the ones for it alone included. Never signed or sent. */
export async function buildLocalApps(
  db: Database,
  now = new Date(),
): Promise<Omit<MarketplaceAppsBody, "apps"> & { apps: LocalAppEntry[] }> {
  const apps = (await appEntries(db, { cloud: true })).map(({ entry, audience }) => ({ ...entry, audience }));
  const cloud = apps.filter((a) => a.audience === "cloud").map((a) => a.id);
  return {
    format: MARKETPLACE_FEED_FORMAT,
    kind: "apps",
    issuedAt: now.toISOString(),
    revision: sha256(`${appsRevision(apps)}:${cloud.join(",")}`),
    apps,
  };
}

/** One live mini-app for this server's own workspaces, whole, the ones for it alone included. */
export async function localApp(db: Database, id: string): Promise<MarketplaceFeedItem | null> {
  const [row] = await db
    .select()
    .from(items)
    .where(and(eq(items.id, id), eq(items.kind, "app"), eq(items.state, "live")));
  return row ? feedItemOf(row) : null;
}
