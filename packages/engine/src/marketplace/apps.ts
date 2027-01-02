import { and, type Database, desc, eq, schema, sql } from "@contobot/db";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { looksLikeSecret } from "../context/items";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishListChanged } from "../events";
import { getLocalApp, type LocalAppsDeps, newLocalAppId } from "../local-apps/service";
import { addLocalAppRevision } from "../local-apps/sync";
import {
  LOCAL_APPS_MAX,
  type LocalAppSubmissionView,
  type LocalAppView,
  normalizeLocalAppName,
} from "../local-apps/types";
import { can, requirePermission } from "../organizations";
import { appInstallCounts, appViewOf, copiesSeen } from "./app-catalog";
import { checkAppPage } from "./app-page";
import { assertNotCloudOnly } from "./cloud-only";
import { FeedError, type MarketplaceFeedItem, releaseHashOf } from "./feed";
import {
  feedOfSubmission,
  feedReadSoon,
  fetchMarketplaceApp,
  type MarketplaceFeedSource,
  submitListingToFeed,
  withdrawSharedFeedItem,
} from "./feed-client";
import { feedIdFromKey } from "./feed-keys";
import { type DataAlert, personalDataIn } from "./personal-data";
import {
  defaultAuthorName,
  nextListingSlug,
  normalizeCategory,
  normalizeTags,
  slugify,
  validatePublishAuthor,
} from "./service";
import type { MarketplaceAppView } from "./types";

/**
 * Mini-apps in the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md): one opened, added as a copy and updated
 * by a person's choice, and one of a workspace's sent to the review. What leaves is the one page its author saw and
 * confirmed: never what people saved in it, its other revisions, its conversation or the file it came from.
 */

const {
  localApps,
  localAppVersions,
  marketplaceFeedRemote,
  marketplaceInstalls,
  marketplaceListings: listings,
} = schema;

export interface MarketplaceAppsDeps extends LocalAppsDeps {
  /** Where this server's Marketplace comes from; null or without `apps`: no mini-app is read, added or sent. */
  feed: MarketplaceFeedSource | null;
}

function appsFeed(deps: MarketplaceAppsDeps): MarketplaceFeedSource {
  if (!deps.feed) throw new ValidationError("This server reads no Marketplace feed", "marketplace_feed.off");
  if (!deps.feed.apps) throw new NotFoundError("Mini-apps are disabled on this server", "local_apps.off");
  return deps.feed;
}

const gone = () => new NotFoundError("This mini-app is no longer in the Marketplace", "marketplace_app.gone");
const changed = (message: string) => new ConflictError(message, "marketplace_app.changed");

/** The app's item as it is served now, its page checked again: nothing that calls a service is ever opened or added. */
async function appNow(deps: MarketplaceAppsDeps, itemKey: string) {
  const feed = appsFeed(deps);
  const id = feedIdFromKey(itemKey);
  if (!id) throw gone();
  let item: MarketplaceFeedItem | null;
  try {
    item = await fetchMarketplaceApp(deps.db, feed, id);
  } catch (error) {
    if (!(error instanceof FeedError)) throw error;
    throw new ValidationError("The Marketplace couldn't be reached: try again later", "marketplace_feed.unreachable");
  }
  if (!item || !("html" in item.payload)) throw gone();
  return { item, page: checkAppPage({ ...item.payload }, { secrets: false }) };
}

/** One mini-app with its page, to be looked at before it is added. */
export async function getMarketplaceApp(
  deps: MarketplaceAppsDeps,
  actorId: string,
  orgId: string,
  itemKey: string,
): Promise<MarketplaceAppView & { html: string; canInstall: boolean; canShare: boolean; canUpdate: boolean }> {
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const { item, page } = await appNow(deps, itemKey);
  const [copies, installs] = await Promise.all([
    copiesSeen(deps.db, actorId, orgId, [itemKey]),
    appInstallCounts(deps.db, [itemKey]),
  ]);
  const row: typeof marketplaceFeedRemote.$inferSelect = {
    ...item,
    payload: { htmlBytes: Buffer.byteLength(page.html), uses: page.uses },
    publishedAt: new Date(item.publishedAt),
    fetchedAt: new Date(),
    unlisted: true,
    shareId: null,
    audience: "all",
    suggestedModel: null,
  };
  const view = appViewOf(row, copies.get(itemKey), installs.get(itemKey) ?? 0);
  if (!view) throw gone();
  const copy = view.installedAppId ? await getLocalApp(deps, actorId, orgId, view.installedAppId) : null;
  return {
    ...view,
    canUpdate: view.updateAvailable && copy?.canChange === true && can(membership, "post"),
    html: page.html,
    canInstall: can(membership, "post"),
    canShare: can(membership, "post") && can(membership, "manage_agents"),
  };
}

/**
 * Adds a copy of a mini-app to the workspace. For everyone (`shared`): whoever manages agents, as a team skill; for
 * oneself: whoever may save an app. The copy has no agent, conversation or source, and keeps where it came from. One
 * already there is given back. `version`: the one the person looked at.
 */
export async function installMarketplaceApp(
  deps: MarketplaceAppsDeps,
  actorId: string,
  orgId: string,
  itemKey: string,
  input: { shared: boolean; version: number },
): Promise<{ app: LocalAppView; created: boolean }> {
  const { db } = deps;
  const membership = await requirePermission(db, actorId, orgId, "post");
  if (input.shared && !can(membership, "manage_agents")) {
    throw new ForbiddenError("Only people who manage agents can add a mini-app for everyone");
  }
  const { item, page } = await appNow(deps, itemKey);
  if (item.version !== input.version) throw changed("This mini-app has a newer version: look at it before adding it");

  const made = await db.transaction(async (tx) => {
    // One install at a time in a workspace: two clicks make one copy, and the limit holds.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`marketplace-app:${orgId}`}, 0))`);
    const copy = (await copiesSeen(tx, actorId, orgId, [itemKey])).get(itemKey);
    if (copy && (copy.shared || !input.shared)) return { id: copy.appId, created: false };
    const kept = await tx
      .select({ id: localApps.id })
      .from(localApps)
      .where(and(eq(localApps.orgId, orgId), eq(localApps.sample, false)));
    if (kept.length >= LOCAL_APPS_MAX) {
      throw new ConflictError(`Workspace limit of ${LOCAL_APPS_MAX} mini-apps reached`, "local_app.limit");
    }
    const id = newLocalAppId();
    const at = new Date().toISOString();
    await tx.insert(localApps).values({
      orgId,
      id,
      name: normalizeLocalAppName(item.name) || "Mini-app",
      ownerUserId: actorId,
      manifest: { uses: page.uses, ...(item.summary ? { description: item.summary } : {}) },
      marketplace: {
        itemKey,
        version: item.version,
        releaseHash: item.releaseHash,
        authorName: item.authorName,
        shared: input.shared,
        installedAt: at,
        updatedAt: at,
      },
    });
    await tx.insert(localAppVersions).values({ orgId, appId: id, rev: 1, html: page.html, uses: page.uses });
    await tx.insert(marketplaceInstalls).values({
      orgId,
      itemKey,
      kind: "app",
      installedByUserId: actorId,
      version: item.version,
      releaseHash: item.releaseHash,
    });
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "marketplace.app_installed",
      target: { type: "local_app", id },
      details: { itemKey, version: item.version, shared: input.shared },
    });
    return { id, created: true };
  });
  if (made.created) await publishListChanged(deps.pubsub, orgId, "local_apps");
  return { app: await getLocalApp(deps, actorId, orgId, made.id), created: made.created };
}

/**
 * Gives an installed copy the Marketplace's current version, because a person looked at it and chose to: a page is
 * code, so none changes by itself. What people saved stays, the version before can be opened and pinned again, and the
 * name they gave it is theirs.
 */
export async function updateMarketplaceApp(
  deps: MarketplaceAppsDeps,
  actorId: string,
  orgId: string,
  appId: string,
  input: { version: number },
): Promise<LocalAppView> {
  const { db } = deps;
  await requirePermission(db, actorId, orgId, "post");
  const app = await getLocalApp(deps, actorId, orgId, appId);
  if (!app.marketplace) throw new ValidationError("This mini-app didn't come from the Marketplace");
  if (!app.canChange) throw new ForbiddenError("Only an admin or whoever added the mini-app can update it");
  const { item, page } = await appNow(deps, app.marketplace.itemKey);
  if (item.version !== input.version) throw changed("This mini-app changed again: look at it before updating");

  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(localApps)
      .where(and(eq(localApps.orgId, orgId), eq(localApps.id, appId)))
      .for("update");
    if (!row?.marketplace || row.marketplace.version >= item.version) return;
    const versions = await tx
      .select({ rev: localAppVersions.rev })
      .from(localAppVersions)
      .where(and(eq(localAppVersions.orgId, orgId), eq(localAppVersions.appId, appId)))
      .orderBy(desc(localAppVersions.rev));
    await addLocalAppRevision(
      tx,
      row,
      versions,
      { ...page, sourceVersion: null },
      {
        pinnedRev: null,
        manifest: { uses: page.uses, ...(item.summary ? { description: item.summary } : {}) },
        marketplace: {
          ...row.marketplace,
          version: item.version,
          releaseHash: item.releaseHash,
          authorName: item.authorName,
          updatedAt: new Date().toISOString(),
        },
      },
    );
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "marketplace.app_updated",
      target: { type: "local_app", id: appId },
      details: { itemKey: row.marketplace.itemKey, from: row.marketplace.version, to: item.version },
    });
  });
  await publishListChanged(deps.pubsub, orgId, "local_apps");
  return getLocalApp(deps, actorId, orgId, appId);
}

/** What sending an app would make public, for its author to look at and confirm. */
export interface MarketplaceAppPreview {
  appId: string;
  /** The revision that opens now, the one that goes. */
  rev: number;
  html: string;
  savesData: boolean;
  /** Names exactly this page: sent back with the confirmation. */
  pageHash: string;
  alerts: DataAlert[];
  /** What its card said the last time, else the app's own name. */
  card: { name: string; summary: string; description: string; category: string; tags: string[]; authorName: string };
  submission: LocalAppSubmissionView | null;
}

async function listingOfApp(db: Database, orgId: string, appId: string) {
  const [row] = await db
    .select()
    .from(listings)
    .where(and(eq(listings.orgId, orgId), eq(listings.kind, "app"), eq(listings.sourceAppId, appId)))
    .orderBy(desc(listings.updatedAt))
    .limit(1);
  return row ?? null;
}

const pageHashOf = (page: schema.MarketplaceAppPayload) =>
  releaseHashOf({
    kind: "app",
    slug: "",
    name: "",
    summary: "",
    description: "",
    category: "",
    tags: [],
    locale: null,
    authorName: "",
    payload: page,
  });

/** An app its author may send, and its page as it opens now. */
async function sendableApp(deps: MarketplaceAppsDeps, actorId: string, orgId: string, appId: string) {
  const { db } = deps;
  await requirePermission(db, actorId, orgId, "post");
  const app = await getLocalApp(deps, actorId, orgId, appId);
  if (!app.canChange) throw new ForbiddenError("Only an admin or the mini-app's creator can send it");
  if (app.sample) throw new ValidationError("A sample is already on every server", "marketplace_app.sample");
  // Someone else's work, and it may be for this server alone: a copy is never sent, whatever it came from.
  if (app.marketplace) {
    await assertNotCloudOnly(db, { origins: [app.marketplace.itemKey], payload: { html: "", uses: [] } });
    throw new ValidationError("A mini-app that came from the Marketplace can't be sent to it", "marketplace_app.copy");
  }
  const [version] = await db
    .select({ html: localAppVersions.html, uses: localAppVersions.uses })
    .from(localAppVersions)
    .where(
      and(
        eq(localAppVersions.orgId, orgId),
        eq(localAppVersions.appId, appId),
        eq(localAppVersions.rev, app.activeRev),
      ),
    );
  if (!version) throw new NotFoundError("Mini-app version not found", "local_app.version_not_found");
  const page = checkAppPage({ html: version.html, uses: version.uses }, { secrets: true });
  await assertNotCloudOnly(db, { payload: page });
  return { app, page, pageHash: pageHashOf(page) };
}

export async function previewAppPublish(
  deps: MarketplaceAppsDeps,
  actorId: string,
  orgId: string,
  appId: string,
): Promise<MarketplaceAppPreview> {
  appsFeed(deps);
  const { app, page, pageHash } = await sendableApp(deps, actorId, orgId, appId);
  const last = await listingOfApp(deps.db, orgId, appId);
  return {
    appId,
    rev: app.activeRev,
    html: page.html,
    savesData: page.uses.includes("state"),
    pageHash,
    alerts: personalDataIn(page.html),
    card: last
      ? {
          name: last.name,
          summary: last.summary,
          description: last.description,
          category: last.category,
          tags: last.tags,
          authorName: last.authorName,
        }
      : {
          name: app.name,
          summary: app.description ?? "",
          description: "",
          category: normalizeCategory(null),
          tags: [],
          authorName: await defaultAuthorName(deps.db, actorId, orgId),
        },
    submission: app.submission,
  };
}

export interface PublishAppInput {
  /** The page its author looked at (`MarketplaceAppPreview.pageHash`): any other is refused. */
  pageHash: string;
  name: string;
  summary: string;
  description?: string;
  category?: string;
  tags?: string[];
  authorName?: string;
}

/**
 * Sends the page an app's author confirmed to the review, where a person reads it before anyone else sees it, on every
 * server and whatever `MARKETPLACE_FEED_REVIEW` says. The listing it leaves here is only the way back to the same item:
 * no Marketplace shows it. One the review couldn't take is as if never sent.
 */
export async function publishApp(
  deps: MarketplaceAppsDeps,
  actorId: string,
  orgId: string,
  appId: string,
  input: PublishAppInput,
): Promise<LocalAppView> {
  const { db } = deps;
  const feed = appsFeed(deps);
  const { page, pageHash } = await sendableApp(deps, actorId, orgId, appId);
  if (pageHash !== input.pageHash) throw changed("The page changed after you looked at it: look again before sending");

  const name = normalizeLocalAppName(input.name);
  if (!name) throw new ValidationError("Mini-app name cannot be empty", "local_app.name_invalid");
  const tags = normalizeTags(input.tags);
  const authorName = validatePublishAuthor(input.authorName) ?? (await defaultAuthorName(db, actorId, orgId));
  const card = { name, summary: input.summary.trim(), description: input.description?.trim() ?? "", authorName, tags };
  if (looksLikeSecret(Object.values(card).flat().join("\n"))) {
    throw new ValidationError("Listing details appear to contain a secret", "marketplace.contains_secret");
  }
  const values = {
    ...card,
    category: normalizeCategory(input.category),
    payload: page,
    releaseHash: pageHash,
    updatedAt: new Date(),
  };
  const was = await listingOfApp(db, orgId, appId);
  const [listing] = was
    ? await db
        .update(listings)
        .set({ ...values, version: was.version + 1 })
        .where(eq(listings.id, was.id))
        .returning({ id: listings.id })
    : await db
        .insert(listings)
        .values({
          orgId,
          kind: "app",
          slug: await nextListingSlug(db, orgId, "app", slugify(name, "app")),
          // Never `public`: what other workspaces see is the feed's item, once approved.
          visibility: "org",
          sourceAppId: appId,
          createdByUserId: actorId,
          ...values,
        })
        .returning({ id: listings.id });
  if (!listing) throw new Error("marketplace app listing write returned nothing");
  try {
    await submitListingToFeed({ db }, feed, actorId, orgId, listing.id);
  } catch (error) {
    if (was) {
      const { id, ...before } = was;
      await db.update(listings).set(before).where(eq(listings.id, id));
    } else await db.delete(listings).where(eq(listings.id, listing.id));
    throw error;
  }
  await publishListChanged(deps.pubsub, orgId, "local_apps");
  return getLocalApp(deps, actorId, orgId, appId);
}

/**
 * Takes back an app its workspace sent: the version waiting is never approved, and the one in the Marketplace leaves it.
 * Copies already added stay. Sent again, it is the same item and waits for a person again.
 */
export async function unpublishApp(
  deps: MarketplaceAppsDeps,
  actorId: string,
  orgId: string,
  appId: string,
): Promise<LocalAppView> {
  const { db } = deps;
  const feed = appsFeed(deps);
  await requirePermission(db, actorId, orgId, "post");
  const app = await getLocalApp(deps, actorId, orgId, appId);
  if (!app.canChange) throw new ForbiddenError("Only an admin or the mini-app's creator can take it back");
  const listing = await listingOfApp(db, orgId, appId);
  if (listing?.feedKey && listing.feedSubmission) {
    await withdrawSharedFeedItem(db, feedOfSubmission(listing.feedSubmission, feed), listing.feedKey);
    await db.update(listings).set({ feedSubmission: null, updatedAt: new Date() }).where(eq(listings.id, listing.id));
    await feedReadSoon(db);
    await recordAudit(db, {
      orgId,
      ...actingFor(actorId),
      action: "marketplace.unpublished",
      target: { type: "marketplace_listing", id: listing.id },
      details: { kind: "app", slug: listing.slug },
    });
    await publishListChanged(deps.pubsub, orgId, "local_apps");
  }
  return getLocalApp(deps, actorId, orgId, appId);
}

/**
 * Before an app is removed from its workspace: a page still waiting for the review is taken back, since nobody here
 * could do it after. One already published stays, and its author takes it back first when they want it gone.
 */
export async function takeBackWaitingApp(
  deps: MarketplaceAppsDeps,
  actorId: string,
  orgId: string,
  appId: string,
): Promise<void> {
  const app = await getLocalApp(deps, actorId, orgId, appId);
  if (app.canChange && app.submission?.state === "pending") await unpublishApp(deps, actorId, orgId, appId);
}
