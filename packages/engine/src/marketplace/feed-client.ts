import { randomBytes } from "node:crypto";
import { and, asc, type Database, eq, isNotNull, lt, ne, notInArray, or, schema, sql } from "@contobot/db";
import { recordAudit } from "../audit";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { can, requirePermission } from "../organizations";
import { assertNotCloudOnly } from "./cloud-only";
import {
  builtInFeedKey,
  DOUGBOT_FEED_SITE,
  FEED_LIMITS,
  FeedError,
  MARKETPLACE_FEED_PATH,
  type MarketplaceAppEntry,
  type MarketplaceAppsBody,
  type MarketplaceFeedBody,
  type MarketplaceFeedContent,
  type MarketplaceFeedItem,
  openApp,
  openApps,
  openFeed,
  openFeedLink,
} from "./feed";
import {
  buildLocalApps,
  buildLocalFeed,
  type FeedReview,
  type FeedSubmissionStatus,
  feedLinkBody,
  feedSubmissionStatus,
  type LocalAppEntry,
  type LocalFeedItem,
  localApp,
  receiveFeedSubmission,
  reportFeedItem,
  withdrawOwnFeedItem,
} from "./feed-serve";
import { releaseOf } from "./listing-reach";
import { isAppPayload, isBotPayload, isSkillPayload, type MarketplaceDeps, UUID_RE } from "./service";
import { SHARE_ID_PATTERN } from "./share-id";
import { runMarketplaceFeedItemSync } from "./sync";

/**
 * The reading side of the Marketplace feed (docs/adr/doug-0151-marketplace-feed.md): every server reads the catalog
 * ContoBot's site serves, checks its signature and keeps a copy its workspaces' Marketplace offers; and sends a
 * workspace's listing there to be reviewed.
 */

const { instanceMarketplaceFeed: state, marketplaceFeedRemote: remote, marketplaceListings: listings } = schema;

/**
 * Where this server's feed comes from: `local` on the server that serves it (its own database, no request), `remote`
 * everywhere else (`MARKETPLACE_FEED_URL`, checked with `publicKey`).
 */
export type MarketplaceFeedSource = (
  | { kind: "local"; review?: FeedReview }
  | { kind: "remote"; url: string; publicKey: string; publicUrl?: string; fetch?: typeof fetch }
) & {
  /** Whether this server has mini-apps (`LOCAL_APPS`): without, none is read, shown or sent (doug-0263). */
  apps?: boolean;
};

/** Which feed a submission went to, as kept on its listing (`MarketplaceFeedSubmissionState.site`). */
export const feedSiteOf = (source: MarketplaceFeedSource) => (source.kind === "local" ? "local" : source.url);

/** Whether a listing's submission is on the feed this server reads now. */
export const onThisFeed = (sent: schema.MarketplaceFeedSubmissionState, source: MarketplaceFeedSource) =>
  (sent.site ?? DOUGBOT_FEED_SITE) === feedSiteOf(source);

/** The feed a listing's submission went to, which may not be the one this server reads now. */
export function feedOfSubmission(
  sent: schema.MarketplaceFeedSubmissionState,
  source: MarketplaceFeedSource,
): MarketplaceFeedSource {
  if (onThisFeed(sent, source)) return source;
  const site = sent.site ?? DOUGBOT_FEED_SITE;
  if (site === "local") return { kind: "local" };
  return {
    kind: "remote",
    url: site,
    publicKey: builtInFeedKey(site),
    ...(source.kind === "remote" && source.fetch ? { fetch: source.fetch } : {}),
  };
}

/** How often the feed is read. A new item shows up within this; a person's "check now" reads it at once. */
export const FEED_READ_EVERY_MS = 60 * 60_000;
/** After a failed read, sooner. */
export const FEED_RETRY_MS = 10 * 60_000;
const FEED_TIMEOUT_MS = 20_000;

export type FeedReadOutcome =
  | "not_due"
  | "unchanged"
  | "updated"
  | "unreachable"
  | "bad_signature"
  | "invalid"
  | "stale";

/** Claims this replica's turn to read the feed: the due time moves on first, so replicas never read it together. */
async function claimRead(db: Database, now: Date, force: boolean) {
  await db.insert(state).values({ id: 1, dueAt: now }).onConflictDoNothing();
  const next = new Date(now.getTime() + FEED_READ_EVERY_MS);
  const [row] = await db
    .update(state)
    .set({ dueAt: next })
    .where(force ? eq(state.id, 1) : and(eq(state.id, 1), sql`${state.dueAt} <= ${now.toISOString()}::timestamptz`))
    .returning();
  return row ?? null;
}

type RemoteSource = Extract<MarketplaceFeedSource, { kind: "remote" }>;

/** A signed answer of the feed's site, still to be checked; null when it has no such thing (404). */
async function readSigned(source: RemoteSource, path: string, maxLength: number): Promise<unknown> {
  let res: Response;
  try {
    res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
  } catch {
    throw new FeedError("unreachable");
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new FeedError("unreachable");
  const text = await res.text();
  if (text.length > maxLength) throw new FeedError("invalid");
  try {
    return JSON.parse(text);
  } catch {
    throw new FeedError("invalid");
  }
}

async function fetchFeed(source: RemoteSource): Promise<MarketplaceFeedBody> {
  const signed = await readSigned(source, "/feed", FEED_LIMITS.feedBytes);
  if (signed === null) throw new FeedError("unreachable");
  return openFeed(signed, source.publicKey);
}

/**
 * Reads the feed when it is due (`force`: now), keeps its items as this server's copy and brings each changed item's
 * new version to what was installed from it with automatic updates. A feed signed before the last one read is refused
 * (`stale`): nobody puts back an older catalog. Never throws: what went wrong is the outcome, kept as `lastError`.
 */
export async function refreshMarketplaceFeed(
  deps: MarketplaceDeps,
  source: MarketplaceFeedSource,
  options: { force?: boolean; now?: Date } = {},
): Promise<{ outcome: FeedReadOutcome; items?: number; synced?: number }> {
  const now = options.now ?? new Date();
  const claimed = await claimRead(deps.db, now, options.force ?? false);
  if (!claimed) return { outcome: "not_due" };
  const read = await readFeed(deps, source, claimed, now);
  if (source.apps && read.outcome !== "unreachable") await readApps(deps.db, source, claimed, now);
  return read;
}

/** A mini-app of this server's copy, apart from the feed's items and the links' (doug-0263). */
const anApp = eq(remote.kind, "app");
const notAnApp = ne(remote.kind, "app");

const appValues = (app: MarketplaceAppEntry | LocalAppEntry, now: Date) => ({
  kind: "app" as const,
  slug: app.slug,
  name: app.name,
  summary: app.summary,
  description: app.description,
  category: app.category,
  tags: app.tags,
  locale: app.locale,
  authorName: app.authorName,
  payload: { htmlBytes: app.htmlBytes, uses: app.uses },
  version: app.version,
  releaseHash: app.releaseHash,
  publishedAt: new Date(app.publishedAt),
  fetchedAt: now,
  // On no public page and under no link, whatever version of this server reads the row.
  unlisted: true,
  audience: "audience" in app ? app.audience : ("all" as const),
});

/**
 * The mini-apps' list, read after the feed and apart from it: a site that has none (404, from before them) or can't be
 * read leaves the copy as it is. Never throws. Nothing installed changes by itself: a person updates it.
 */
async function readApps(db: Database, source: MarketplaceFeedSource, claimed: typeof state.$inferSelect, now: Date) {
  let body: Omit<MarketplaceAppsBody, "apps"> & { apps: (MarketplaceAppEntry | LocalAppEntry)[] };
  try {
    if (source.kind === "local") body = await buildLocalApps(db, now);
    else {
      const signed = await readSigned(source, "/apps", FEED_LIMITS.feedBytes);
      if (signed === null) return;
      body = openApps(signed, source.publicKey);
    }
  } catch {
    await db
      .update(state)
      .set({ dueAt: new Date(now.getTime() + FEED_RETRY_MS) })
      .where(eq(state.id, 1));
    return;
  }
  const issuedAt = new Date(body.issuedAt);
  if (claimed.appsIssuedAt && issuedAt < claimed.appsIssuedAt) return;
  await db.transaction(async (tx) => {
    if (claimed.appsRevision !== body.revision) {
      const ids = body.apps.map((a) => a.id);
      await tx.delete(remote).where(ids.length > 0 ? and(anApp, notInArray(remote.id, ids)) : anApp);
      for (const app of body.apps) {
        const values = appValues(app, now);
        await tx
          .insert(remote)
          .values({ id: app.id, ...values })
          .onConflictDoUpdate({ target: remote.id, set: values, setWhere: anApp });
      }
    }
    await tx.update(state).set({ appsRevision: body.revision, appsIssuedAt: issuedAt }).where(eq(state.id, 1));
  });
}

/**
 * A mini-app whole, as it is now where it is served: read when someone opens, adds or updates it. Null once it was
 * withdrawn. Throws `FeedError` when the site can't be read or answers with another item or an older version.
 */
export async function fetchMarketplaceApp(
  db: Database,
  source: MarketplaceFeedSource,
  id: string,
): Promise<MarketplaceFeedItem | null> {
  const mine = and(eq(remote.id, id), anApp);
  let item: MarketplaceFeedItem | null;
  if (source.kind === "local") {
    item = await localApp(db, id);
  } else {
    const [kept] = await db.select({ version: remote.version }).from(remote).where(mine);
    if (!kept) return null;
    const signed = await readSigned(source, `/apps/${id}`, FEED_LIMITS.appSubmissionBytes * 2);
    item = signed === null ? null : openApp(signed, source.publicKey, id);
    // An old signed copy never takes the place of what this server already knows of.
    if (item && item.version < kept.version) throw new FeedError("stale");
  }
  if (!item) await db.delete(remote).where(mine);
  return item;
}

async function readFeed(
  deps: MarketplaceDeps,
  source: MarketplaceFeedSource,
  claimed: typeof state.$inferSelect,
  now: Date,
): Promise<{ outcome: FeedReadOutcome; items?: number; synced?: number }> {
  const { db } = deps;
  let body: Omit<MarketplaceFeedBody, "items"> & { items: (MarketplaceFeedItem | LocalFeedItem)[] };
  try {
    body = source.kind === "local" ? await buildLocalFeed(db, now) : await fetchFeed(source);
  } catch (error) {
    const word = error instanceof FeedError ? (error.word as FeedReadOutcome) : "unreachable";
    await db
      .update(state)
      .set({ lastError: word, dueAt: new Date(now.getTime() + FEED_RETRY_MS) })
      .where(eq(state.id, 1));
    return { outcome: word };
  }

  const issuedAt = new Date(body.issuedAt);
  if (claimed.issuedAt && issuedAt < claimed.issuedAt) {
    await db.update(state).set({ lastError: "stale" }).where(eq(state.id, 1));
    return { outcome: "stale" };
  }
  if (claimed.revision === body.revision) {
    await db.update(state).set({ fetchedAt: now, issuedAt, lastError: null }).where(eq(state.id, 1));
    await checkSubmissions(db, source, now);
    await refreshSharedFeedItems(deps, source, now);
    return { outcome: "unchanged", items: body.items.length };
  }

  const changed: string[] = [];
  await db.transaction(async (tx) => {
    const before = new Map(
      (await tx.select({ id: remote.id, version: remote.version, releaseHash: remote.releaseHash }).from(remote)).map(
        (r) => [r.id, r],
      ),
    );
    const ids = body.items.map((i) => i.id);
    // What came through a link alone isn't in the feed: it is read again by itself (`refreshSharedFeedItems`).
    const listed = or(eq(remote.unlisted, false), eq(remote.audience, "cloud"));
    await tx.delete(remote).where(and(notAnApp, listed, ids.length > 0 ? notInArray(remote.id, ids) : undefined));
    for (const item of body.items) {
      // Only this server's own database says an item is its alone: a feed read over the internet has none.
      const audience = "audience" in item ? item.audience : ("all" as const);
      const values = {
        kind: item.kind,
        slug: item.slug,
        name: item.name,
        summary: item.summary,
        description: item.description,
        category: item.category,
        tags: item.tags,
        locale: item.locale,
        authorName: item.authorName,
        payload: item.payload,
        version: item.version,
        releaseHash: item.releaseHash,
        publishedAt: new Date(item.publishedAt),
        fetchedAt: now,
        // An item for this server alone stays `unlisted`, so a version from before `audience` shows it on no public page.
        unlisted: audience === "cloud",
        audience,
        suggestedModel: item.suggestedModel ?? null,
      };
      await tx
        .insert(remote)
        .values({ id: item.id, ...values })
        .onConflictDoUpdate({ target: remote.id, set: values });
      const was = before.get(item.id);
      if (was && (was.version !== item.version || was.releaseHash !== item.releaseHash)) changed.push(item.id);
    }
    await tx
      .update(state)
      .set({ revision: body.revision, issuedAt, fetchedAt: now, lastError: null })
      .where(eq(state.id, 1));
  });

  let synced = 0;
  for (const id of changed) {
    const res = await runMarketplaceFeedItemSync(deps, id);
    synced += res.syncedAgents + res.syncedSkills;
  }
  await checkSubmissions(db, source, now);
  synced += await refreshSharedFeedItems(deps, source, now);
  return { outcome: "updated", items: body.items.length, synced };
}

/** Link items read again at most this many per read of the feed, the oldest first. */
const SHARED_ITEMS_PER_READ = 100;

/**
 * One item through its public link (docs/adr/doug-0151-marketplace-feed.md, addendum 2026-12-10), checked with the
 * feed's key: listed or not. Null for a link that is wrong or withdrawn; throws `FeedError` when the feed can't be
 * read or answers wrongly.
 */
export async function fetchSharedFeedItem(
  db: Database,
  source: MarketplaceFeedSource,
  shareId: string,
  now = new Date(),
): Promise<{ item: MarketplaceFeedItem; unlisted: boolean } | null> {
  if (!SHARE_ID_PATTERN.test(shareId)) return null;
  if (source.kind === "local") {
    const body = await feedLinkBody(db, shareId, now);
    return body ? { item: body.item, unlisted: body.unlisted } : null;
  }
  const signed = await readSigned(source, `/links/${shareId}`, FEED_LIMITS.submissionBytes * 2);
  if (signed === null) return null;
  const body = openFeedLink(signed, source.publicKey, shareId);
  return { item: body.item, unlisted: body.unlisted };
}

/**
 * Keeps an item read through its link as this server's copy, so it can be added and kept up to date like any feed
 * item. A copy the feed itself lists stays listed. Returns whether its version changed.
 */
export async function keepSharedFeedItem(
  db: Database,
  shared: { item: MarketplaceFeedItem; unlisted: boolean },
  shareId: string,
  now = new Date(),
): Promise<boolean> {
  const { item } = shared;
  const [was] = await db
    .select({ version: remote.version, releaseHash: remote.releaseHash })
    .from(remote)
    .where(eq(remote.id, item.id));
  const values = {
    kind: item.kind,
    slug: item.slug,
    name: item.name,
    summary: item.summary,
    description: item.description,
    category: item.category,
    tags: item.tags,
    locale: item.locale,
    authorName: item.authorName,
    payload: item.payload,
    version: item.version,
    releaseHash: item.releaseHash,
    publishedAt: new Date(item.publishedAt),
    fetchedAt: now,
    shareId,
    suggestedModel: item.suggestedModel ?? null,
  };
  await db
    .insert(remote)
    .values({ id: item.id, ...values, unlisted: true })
    .onConflictDoUpdate({ target: remote.id, set: values });
  return Boolean(was && (was.version !== item.version || was.releaseHash !== item.releaseHash));
}

/**
 * The link items this server keeps, read again once per feed read: a new version reaches what was added from it with
 * automatic updates, a withdrawn one leaves (what came from it reads its source removed). Never throws.
 */
export async function refreshSharedFeedItems(
  deps: MarketplaceDeps,
  source: MarketplaceFeedSource,
  now = new Date(),
): Promise<number> {
  const { db } = deps;
  const due = await db
    .select({ id: remote.id, shareId: remote.shareId })
    .from(remote)
    .where(
      and(
        eq(remote.unlisted, true),
        notAnApp,
        eq(remote.audience, "all"),
        lt(remote.fetchedAt, new Date(now.getTime() - FEED_READ_EVERY_MS + FEED_RETRY_MS)),
      ),
    )
    .orderBy(asc(remote.fetchedAt))
    .limit(SHARED_ITEMS_PER_READ);
  let synced = 0;
  for (const row of due) {
    try {
      const shared = row.shareId ? await fetchSharedFeedItem(db, source, row.shareId, now) : null;
      if (!shared || shared.item.id !== row.id) {
        await db.delete(remote).where(and(eq(remote.id, row.id), eq(remote.unlisted, true)));
        continue;
      }
      if (await keepSharedFeedItem(db, shared, row.shareId as string, now)) {
        const res = await runMarketplaceFeedItemSync(deps, row.id);
        synced += res.syncedAgents + res.syncedSkills;
      }
    } catch {
      // The feed couldn't be read: asked again at the next read.
    }
  }
  return synced;
}

/** Ends a listing's link on the feed's site, with its key. */
export async function withdrawSharedFeedItem(db: Database, source: MarketplaceFeedSource, key: string): Promise<void> {
  if (source.kind === "local") {
    await withdrawOwnFeedItem(db, key);
    return;
  }
  let res: Response;
  try {
    res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/submissions/withdraw`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ key }),
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
  } catch {
    throw new ValidationError("The Marketplace couldn't be reached: try again later", "marketplace_feed.unreachable");
  }
  if (!res.ok && res.status !== 404) {
    throw new ValidationError("The Marketplace couldn't be reached: try again later", "marketplace_feed.unreachable");
  }
}

/** Tells the feed's site somebody reported an item from its page. False: the feed knows no such link. */
export async function reportSharedFeedItem(
  db: Database,
  source: MarketplaceFeedSource,
  shareId: string,
): Promise<boolean> {
  if (source.kind === "local") return reportFeedItem(db, shareId);
  try {
    const res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/links/${shareId}/report`, {
      method: "POST",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Makes the feed due now: the workers read it at their next look (after a review on the server that serves it). */
export async function feedReadSoon(db: Database, now = new Date()) {
  await db
    .insert(state)
    .values({ id: 1, dueAt: now })
    .onConflictDoUpdate({ target: state.id, set: { dueAt: now } });
}

/** What this server knows of the feed, for its people. */
export async function marketplaceFeedState(db: Database) {
  const [row] = await db.select().from(state).where(eq(state.id, 1));
  return {
    fetchedAt: row?.fetchedAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
  };
}

async function askStatus(
  source: MarketplaceFeedSource,
  db: Database,
  key: string,
): Promise<FeedSubmissionStatus | null> {
  if (source.kind === "local") return feedSubmissionStatus(db, key);
  const res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/submissions/status`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ key }),
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`feed status ${res.status}`);
  return statusOf(await res.json());
}

const STATES = new Set(["pending", "approved", "rejected", "superseded"]);

/** What the feed's server answered, only as the shape it should have. */
function statusOf(raw: unknown): FeedSubmissionStatus {
  const s = (raw ?? {}) as Record<string, unknown>;
  if (typeof s.id !== "string" || typeof s.state !== "string" || !STATES.has(s.state)) {
    throw new Error("feed status: unexpected answer");
  }
  return {
    id: s.id.slice(0, 64),
    state: s.state as FeedSubmissionStatus["state"],
    itemId: typeof s.itemId === "string" ? s.itemId.slice(0, 64) : null,
    note: typeof s.note === "string" ? s.note.slice(0, 2000) : null,
    version: typeof s.version === "number" ? s.version : null,
    shareId: typeof s.shareId === "string" && SHARE_ID_PATTERN.test(s.shareId) ? s.shareId : null,
  };
}

const EMPTY_SUBMISSION: schema.MarketplaceFeedSubmissionState = {
  id: "",
  state: "superseded",
  version: 0,
  itemId: null,
  note: null,
  sentAt: "",
  checkedAt: "",
};

/** Listings whose submission waits for review hear how it went. */
async function checkSubmissions(db: Database, source: MarketplaceFeedSource, now: Date) {
  const waiting = await db
    .select({ id: listings.id, feedKey: listings.feedKey, feedSubmission: listings.feedSubmission })
    .from(listings)
    .where(and(isNotNull(listings.feedKey), sql`${listings.feedSubmission}->>'state' = 'pending'`))
    .limit(50);
  for (const row of waiting) {
    if (!row.feedKey || !row.feedSubmission) continue;
    try {
      const status = await askStatus(feedOfSubmission(row.feedSubmission, source), db, row.feedKey);
      if (!status) continue;
      await db
        .update(listings)
        .set({
          feedSubmission: {
            ...row.feedSubmission,
            id: status.id,
            state: status.state,
            itemId: status.itemId,
            note: status.note,
            checkedAt: now.toISOString(),
            ...(status.shareId ? { shareId: status.shareId } : {}),
          },
        })
        .where(eq(listings.id, row.id));
    } catch {
      // Asked again at the next read.
    }
  }
}

/**
 * Sends a workspace's listing to the Marketplace feed, to be reviewed and then offered on every server that reads the
 * feed. Its publisher or whoever manages agents; the listing's key is made on its first send and goes with every later
 * version (`MARKETPLACE_FEED_SUBMIT_JOB` sends those). `actorId` null: the job, already allowed.
 */
export async function submitListingToFeed(
  deps: Pick<MarketplaceDeps, "db">,
  source: MarketplaceFeedSource | null,
  actorId: string | null,
  orgId: string,
  listingId: string,
  now = new Date(),
  options: { unlisted?: boolean; shareId?: string | null } = {},
): Promise<schema.MarketplaceFeedSubmissionState> {
  const { db } = deps;
  if (!source) throw new ValidationError("This server reads no Marketplace feed", "marketplace_feed.off");
  if (!UUID_RE.test(listingId)) throw new NotFoundError("Marketplace listing not found");
  const membership = actorId ? await requirePermission(db, actorId, orgId, "read") : null;
  const [listing] = await db
    .select()
    .from(listings)
    .where(and(eq(listings.id, listingId), eq(listings.orgId, orgId)));
  if (!listing) throw new NotFoundError("Marketplace listing not found");
  // The job sends later versions only of what is on the feed: a link ended (no submission left) sends nothing.
  // Nor does one whose listing went to another site than this server's feed: a person sends it to the new one.
  if (!actorId && !(listing.feedSubmission && onThisFeed(listing.feedSubmission, source))) {
    return listing.feedSubmission ?? { ...EMPTY_SUBMISSION, sentAt: now.toISOString() };
  }
  if (actorId && membership && !can(membership, "manage_agents") && listing.createdByUserId !== actorId) {
    throw new ForbiddenError("Only the publisher or an agent manager can send this listing");
  }
  const payload = listing.payload;
  const isApp = listing.kind === "app";
  if (isApp && !source.apps) throw new NotFoundError("Mini-apps are disabled on this server", "local_apps.off");
  if (isApp && options.unlisted) throw new ValidationError("A mini-app has no public link", "marketplace_app.no_link");
  const whole = { bot: isBotPayload, skill: isSkillPayload, app: isAppPayload }[listing.kind];
  if (!whole(payload)) {
    throw new ValidationError("This listing can't be sent", "marketplace_feed.invalid");
  }
  await assertNotCloudOnly(db, { origins: listing.feedOrigins, payload });

  const key = listing.feedKey ?? randomBytes(32).toString("base64url");
  if (!listing.feedKey) {
    await db.update(listings).set({ feedKey: key }).where(eq(listings.id, listing.id));
  }
  const content: MarketplaceFeedContent = {
    kind: listing.kind,
    slug: listing.slug,
    name: listing.name,
    summary: listing.summary,
    description: listing.description,
    category: listing.category,
    tags: listing.tags,
    locale: null,
    authorName: listing.authorName,
    payload,
  };

  // Once in the catalog, a listing stays there; a link alone until someone sends it to the catalog.
  const here = listing.feedSubmission && onThisFeed(listing.feedSubmission, source) ? listing.feedSubmission : null;
  const wasUnlisted = here ? here.unlisted === true : true;
  const unlisted = !isApp && (options.unlisted ?? here?.unlisted === true);
  const sendUnlisted = unlisted && wasUnlisted;
  const proposedShareId = isApp ? null : (options.shareId ?? listing.shareId ?? null);

  let status: FeedSubmissionStatus;
  if (source.kind === "local") {
    status = await receiveFeedSubmission(db, {
      key,
      content,
      fromUrl: null,
      review: source.review,
      apps: source.apps,
      local: true,
      unlisted: sendUnlisted,
      shareId: proposedShareId,
    });
  } else {
    let res: Response;
    try {
      res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/submissions`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          key,
          content,
          fromUrl: source.publicUrl ?? null,
          unlisted: sendUnlisted,
          shareId: proposedShareId,
        }),
        signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      });
    } catch {
      throw new ValidationError(
        "The Marketplace feed couldn't be reached: try again later",
        "marketplace_feed.unreachable",
      );
    }
    if (!res.ok) {
      const error = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      const code = error?.error?.code;
      // A site from before mini-apps doesn't know the kind, or takes nothing as large; one may have them off.
      const tookNone =
        res.status === 413 ||
        code === "local_apps.off" ||
        (code === "marketplace_feed.invalid" && error?.error?.message?.includes("item's kind"));
      if (isApp && tookNone) {
        throw new ValidationError("The Marketplace doesn't take mini-apps yet", "marketplace_app.not_taken");
      }
      throw new ValidationError(
        error?.error?.message ?? "The Marketplace feed refused this listing",
        code?.startsWith("marketplace") ? code : "marketplace_feed.refused",
      );
    }
    try {
      status = statusOf(await res.json());
    } catch {
      throw new ValidationError("The Marketplace feed answered unexpectedly", "marketplace_feed.unreachable");
    }
  }

  const submission: schema.MarketplaceFeedSubmissionState = {
    id: status.id,
    state: status.state,
    version: listing.version,
    itemId: status.itemId,
    note: status.note,
    sentAt: now.toISOString(),
    checkedAt: now.toISOString(),
    unlisted: sendUnlisted,
    shareId: status.shareId ?? here?.shareId ?? null,
    site: feedSiteOf(source),
  };
  // Approved on the spot (`auto`, or the content the feed already has): other workspaces see this version of it too.
  const moves =
    source.kind === "local" &&
    status.state === "approved" &&
    !sendUnlisted &&
    listing.publicRelease &&
    listing.publicRelease.version !== null;
  await db
    .update(listings)
    .set({ feedSubmission: submission, ...(moves ? { publicRelease: releaseOf(listing) } : {}) })
    .where(eq(listings.id, listing.id));
  // Live at once: this server's own Marketplace shows it at the workers' next look, not an hour later.
  if (status.state === "approved") await feedReadSoon(db, now);
  await recordAudit(db, {
    orgId,
    actor: actorId ? { type: "person", id: actorId } : { type: "system", id: "marketplace.feed_submit" },
    action: "marketplace.feed_submitted",
    target: { type: "marketplace_listing", id: listing.id },
    details: {
      kind: listing.kind,
      slug: listing.slug,
      version: listing.version,
      state: status.state,
      unlisted: sendUnlisted,
    },
  });
  return submission;
}
