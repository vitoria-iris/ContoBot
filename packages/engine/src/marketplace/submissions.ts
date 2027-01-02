import { and, asc, count, type Database, desc, eq, inArray, schema, sql } from "@contobot/db";
import { NotFoundError } from "../errors";
import { feedItemKey } from "./feed-keys";
import { approveFeedSubmission, isInCatalog, rejectFeedSubmission } from "./feed-serve";
import { publicListing } from "./listing-reach";
import { contentOf, EVERY_KIND, type PanelContent } from "./panel-items";
import { appAlerts, type DataAlert } from "./personal-data";
import { listingItemId } from "./service";

/**
 * The bots, skills and mini-apps people ask to publish for everyone, as the serving server's operator reviews them
 * (docs/adr/doug-0259-marketplace-panel-items.md): the queue of `feed-serve.ts` in the shape of the operator's own items.
 * What a submission says is someone else's text: shown to a person, never read by a model here.
 */

const { marketplaceFeedItems: items, marketplaceFeedSubmissions: submissions, marketplaceListings: listings } = schema;

export type SubmissionState = "pending" | "approved" | "rejected";

export interface SubmissionSummary {
  id: string;
  kind: schema.MarketplaceKind;
  name: string;
  summary: string;
  category: string;
  authorName: string;
  /** `cloud`: a workspace of this server; `server`: another one. */
  origin: "cloud" | "server";
  /** The other server's address, as it said it: never proof. */
  fromUrl: string | null;
  isUpdate: boolean;
  /** The version everyone has now (had, once reviewed); null for a new item or a withdrawn one. */
  currentVersion: number | null;
  /** `superseded`: a newer submission of the same item replaced it; only read by its id, never listed. */
  state: SubmissionState | "superseded";
  note: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export type Submission = SubmissionSummary & {
  content: PanelContent;
  current: PanelContent | null;
  /** A mini-app's: what its page seems to hold of people's data, for the reviewer. Never proof of any. */
  alerts?: DataAlert[];
};

/** A submission for a link alone never asks for the catalog. */
const inQueue = eq(submissions.unlisted, false);

function summaryOf(s: typeof submissions.$inferSelect, item: typeof items.$inferSelect | null): SubmissionSummary {
  const listed = item && isInCatalog(item) ? item : null;
  const pending = s.state === "pending";
  return {
    id: s.id,
    kind: s.kind,
    name: s.name,
    summary: s.summary,
    category: s.category,
    authorName: s.authorName,
    origin: s.local ? "cloud" : "server",
    fromUrl: s.fromUrl,
    isUpdate: pending ? listed !== null : s.replacedVersion !== null,
    currentVersion: pending ? (listed?.state === "live" ? listed.version : null) : s.replacedVersion,
    state: s.state,
    note: s.note,
    createdAt: s.createdAt.toISOString(),
    reviewedAt: s.reviewedAt?.toISOString() ?? null,
  };
}

/** The submissions in one state: the ones waiting oldest first, the others by their review, newest first. */
export async function listSubmissions(
  db: Database,
  state: SubmissionState = "pending",
  kinds: readonly schema.MarketplaceKind[] = EVERY_KIND,
): Promise<{ submissions: SubmissionSummary[]; pendingCount: number }> {
  const asked = and(inQueue, inArray(submissions.kind, [...kinds]));
  const [rows, [pending]] = await Promise.all([
    db
      .select({ s: submissions, item: items })
      .from(submissions)
      .leftJoin(items, eq(items.keyHash, submissions.keyHash))
      .where(and(asked, eq(submissions.state, state)))
      .orderBy(state === "pending" ? asc(submissions.createdAt) : desc(submissions.reviewedAt))
      .limit(500),
    db
      .select({ n: count() })
      .from(submissions)
      .where(and(asked, eq(submissions.state, "pending"))),
  ]);
  return { submissions: rows.map(({ s, item }) => summaryOf(s, item)), pendingCount: Number(pending?.n ?? 0) };
}

async function submissionRow(db: Database, id: string) {
  const [row] = await db
    .select({ s: submissions, item: items })
    .from(submissions)
    .leftJoin(items, eq(items.keyHash, submissions.keyHash))
    .where(and(eq(submissions.id, id), eq(submissions.unlisted, false)));
  if (!row) throw new NotFoundError("No submission with this id", "marketplace_submission.not_found");
  return row;
}

/** One submission whole, beside what it would replace. Its content never changes: new content is a new submission. */
export async function getSubmission(db: Database, id: string): Promise<Submission> {
  const { s, item } = await submissionRow(db, id);
  const live = item && item.state === "live" && isInCatalog(item) && s.state !== "approved" ? item : null;
  return {
    ...summaryOf(s, item),
    content: contentOf({ ...s, suggestedModel: null }, { metadata: true }),
    current: live ? contentOf(live, { metadata: true }) : null,
    ...("html" in s.payload ? { alerts: appAlerts({ ...s, payload: s.payload }) } : {}),
  };
}

/** Publishes exactly what this submission holds, for every server. */
export async function approveSubmission(db: Database, id: string): Promise<{ itemKey: string; version: number }> {
  await submissionRow(db, id);
  const { itemId, version } = await approveFeedSubmission(db, id);
  return { itemKey: feedItemKey(itemId), version };
}

/** Refuses it with the words its publisher reads. */
export async function rejectSubmission(db: Database, id: string, note: string): Promise<void> {
  await submissionRow(db, id);
  await rejectFeedSubmission(db, id, note);
}

export interface UnreviewedListing {
  key: string;
  kind: schema.MarketplaceKind;
  name: string;
  summary: string;
  authorName: string;
  version: number;
  installCount: number;
  createdAt: string;
}

/**
 * The listings every workspace of this server sees that nobody reviewed: public from before reviews began. They stay as
 * they are until the operator decides; their next version waits for its review like any other.
 */
export async function unreviewedPublicListings(db: Database): Promise<UnreviewedListing[]> {
  const rows = await db
    .select()
    .from(listings)
    .where(
      and(
        publicListing,
        sql`not exists (
          select 1 from ${items}
          where ${items.id}::text = ${listings.feedSubmission}->>'itemId' and ${items.state} = 'live' and not ${items.unlisted}
        )`,
      ),
    )
    .orderBy(asc(listings.createdAt));
  return rows.map((r) => ({
    key: listingItemId(r.id),
    kind: r.kind,
    name: r.name,
    summary: r.summary,
    authorName: r.authorName,
    version: r.version,
    installCount: r.installCount,
    createdAt: r.createdAt.toISOString(),
  }));
}
