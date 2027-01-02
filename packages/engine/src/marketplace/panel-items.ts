import { and, count, type Database, desc, eq, getTableColumns, inArray, or, schema, sql } from "@contobot/db";
import { looksLikeSecret } from "../context/items";
import { sha256 } from "../crypto";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { canonicalJson } from "../tools/json-schema";
import { catalogForLocale } from "./catalog";
import { checkFeedContent, FEED_LIMITS, type MarketplaceFeedContent, releaseHashOf } from "./feed";
import { feedReadSoon } from "./feed-client";
import { feedIdFromKey, feedItemKey } from "./feed-keys";
import { inCatalog, setFeedItemState } from "./feed-serve";
import { CURATED_ITEM_VERSION } from "./parts";
import { appAlerts, type DataAlert } from "./personal-data";
import { CONTOBOT_AUTHOR } from "./reserved-author";
import { slugify } from "./service";
import type { MarketplaceAppearance } from "./types";

/**
 * The items the serving server's operator makes (docs/adr/doug-0259-marketplace-panel-items.md): bots and skills signed
 * "ContoBot", for every server (`all`, in the feed) or for this server's own workspaces alone (`cloud`). They live in
 * the feed's own table beside what other servers sent. The built-in catalog is listed with them, read only.
 */

const { marketplaceFeedItems: items, marketplaceInstalls } = schema;

export type PanelItemState = "draft" | "live" | "withdrawn";

interface CommonContent {
  name: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
}

export interface PanelBotContent extends CommonContent {
  handle: string;
  role: string;
  instructions: string;
  appearance: MarketplaceAppearance | null;
  knowledge: schema.MarketplaceKnowledgeItem[];
  skills: { slug: string; name: string; description: string; body: string; metadata?: Record<string, unknown> }[];
  suggestedModel: schema.MarketplaceSuggestedModel | null;
}

export interface PanelSkillContent extends CommonContent {
  slug: string;
  skillDescription: string;
  body: string;
  metadata?: Record<string, unknown>;
  suggestedModel: null;
}

/** A mini-app's page and what its card says (docs/adr/doug-0263-marketplace-mini-apps.md). */
export interface PanelAppContent extends CommonContent {
  html: string;
  /** `state`, when it keeps values for each person; nothing else is taken. */
  uses: string[];
  suggestedModel: null;
}

export type PanelContent = PanelBotContent | PanelSkillContent | PanelAppContent;

export const EVERY_KIND = ["bot", "skill", "app"] as const satisfies readonly schema.MarketplaceKind[];

export interface PanelItemSummary {
  key: string;
  /** `community`: someone else made it and a person approved it (`submissions.ts`). */
  source: "builtin" | "panel" | "community";
  editable: boolean;
  kind: schema.MarketplaceKind;
  name: string;
  summary: string;
  category: string;
  authorName: string;
  audience: schema.MarketplaceAudience;
  state: PanelItemState;
  /** What servers have: 0 until it is first published. */
  version: number;
  /** Up by one on every save. */
  revision: number;
  /** Installs on this server: another server never says what it installed. */
  installCount: number;
  suggestedModel: schema.MarketplaceSuggestedModel | null;
  /** Null for a built-in item. */
  updatedAt: string | null;
}

export type PanelItem = PanelItemSummary & {
  content: PanelContent;
  /** A mini-app's: what its page seems to hold of people's data. */
  alerts?: DataAlert[];
};

type Row = typeof items.$inferSelect;

const kindOf = (content: PanelContent): schema.MarketplaceKind =>
  "handle" in content ? "bot" : "html" in content ? "app" : "skill";

/** What an operator wrote, as the feed keeps it, checked like anything else that goes into the feed. */
function columnsOf(content: PanelContent) {
  for (const [field, value] of Object.entries(content)) {
    // A page is code, and is checked as code (`checkAppPage`).
    if (field === "html") continue;
    if (looksLikeSecret(JSON.stringify(value))) {
      throw new ValidationError(`content.${field}: seems to hold a password or a key`, "marketplace.contains_secret", {
        field: `content.${field}`,
      });
    }
  }
  const kind = kindOf(content);
  const most = kind === "app" ? FEED_LIMITS.appSubmissionBytes : FEED_LIMITS.submissionBytes;
  if (Buffer.byteLength(JSON.stringify(content)) > most) {
    throw new ValidationError(`content: too large (max ${most} bytes)`, "marketplace_feed.invalid", {
      field: "content",
    });
  }
  const { name, summary, description, category, tags } = content;
  let payload: MarketplaceFeedContent["payload"];
  let slug = slugify(name, kind);
  if ("handle" in content) {
    payload = {
      handle: content.handle,
      role: content.role,
      instructions: content.instructions,
      appearance: content.appearance,
      knowledge: content.knowledge,
      skills: content.skills,
    };
  } else if ("html" in content) {
    payload = { html: content.html, uses: content.uses };
  } else {
    slug = content.slug;
    payload = { slug, description: content.skillDescription, body: content.body };
  }
  const checked = checkFeedContent(
    {
      kind,
      slug,
      name,
      summary,
      description,
      category,
      tags,
      locale: "pt",
      authorName: CONTOBOT_AUTHOR,
      payload,
    },
    { secrets: true },
  );
  return { ...checked, suggestedModel: content.suggestedModel, releaseHash: releaseHashOf(checked) };
}

const contentHash = (c: ReturnType<typeof columnsOf> | Row) =>
  sha256(
    canonicalJson({
      slug: c.slug,
      name: c.name,
      summary: c.summary,
      description: c.description,
      category: c.category,
      tags: c.tags,
      authorName: c.authorName,
      payload: c.payload,
      suggestedModel: c.suggestedModel ?? null,
    }),
  );

/**
 * A feed payload as the operator reads it. `metadata`: a skill's extra fields too, where there are any, for content
 * someone else wrote: the reviewer sees all of what an install would get.
 */
export function contentOf(
  r: Pick<Row, "name" | "summary" | "description" | "category" | "tags" | "payload" | "suggestedModel">,
  options: { metadata?: boolean } = {},
): PanelContent {
  const extra = (metadata: Record<string, unknown> | undefined) =>
    options.metadata && metadata && Object.keys(metadata).length > 0 ? { metadata } : {};
  const common = {
    name: r.name,
    summary: r.summary,
    description: r.description,
    category: r.category,
    tags: r.tags,
  };
  const p = r.payload;
  if ("handle" in p) {
    return {
      ...common,
      handle: p.handle,
      role: p.role,
      instructions: p.instructions,
      appearance: p.appearance,
      knowledge: p.knowledge,
      skills: p.skills.map((s) => ({
        slug: s.slug,
        name: s.name,
        description: s.description,
        body: s.body,
        ...extra(s.metadata),
      })),
      suggestedModel: r.suggestedModel ?? null,
    } satisfies PanelBotContent;
  }
  if ("html" in p) {
    return { ...common, html: p.html, uses: p.uses, suggestedModel: null } satisfies PanelAppContent;
  }
  return {
    ...common,
    slug: p.slug,
    skillDescription: p.description,
    body: p.body,
    ...extra(p.metadata),
    suggestedModel: null,
  } satisfies PanelSkillContent;
}

const summaryOf = (r: Omit<Row, "payload">, installCount: number): PanelItemSummary => ({
  key: feedItemKey(r.id),
  source: r.origin === "panel" ? "panel" : "community",
  editable: r.origin === "panel",
  kind: r.kind,
  name: r.name,
  summary: r.summary,
  category: r.category,
  authorName: r.authorName,
  audience: r.audience,
  state: r.state,
  version: r.version,
  revision: r.revision,
  installCount,
  suggestedModel: r.suggestedModel ?? null,
  updatedAt: r.updatedAt.toISOString(),
});

/** The built-in catalog in Portuguese, as the operator reads it. */
function builtinItems(): PanelItem[] {
  const { bots, skills } = catalogForLocale("pt");
  const fixed = {
    source: "builtin" as const,
    editable: false,
    audience: "all" as const,
    state: "live" as const,
    version: CURATED_ITEM_VERSION,
    revision: 1,
    installCount: 0,
    suggestedModel: null,
    updatedAt: null,
  };
  const head = (i: { id: string; name: string; summary: string; category: string; authorName: string }) => ({
    key: i.id,
    name: i.name,
    summary: i.summary,
    category: i.category,
    authorName: i.authorName,
  });
  return [
    ...bots.map((b) => ({
      ...fixed,
      ...head(b),
      kind: "bot" as const,
      content: contentOf({ ...b, payload: { ...b, appearance: b.appearance }, suggestedModel: null }),
    })),
    ...skills.map((s) => ({
      ...fixed,
      ...head(s),
      kind: "skill" as const,
      content: contentOf({
        ...s,
        payload: { slug: s.slug, description: s.description, body: s.body },
        suggestedModel: null,
      }),
    })),
  ];
}

async function installsOf(db: Database, keys: readonly string[]): Promise<Map<string, number>> {
  if (keys.length === 0) return new Map();
  const rows = await db
    .select({ key: marketplaceInstalls.itemKey, n: count() })
    .from(marketplaceInstalls)
    .where(inArray(marketplaceInstalls.itemKey, [...keys]))
    .groupBy(marketplaceInstalls.itemKey);
  return new Map(rows.map((r) => [r.key, Number(r.n)]));
}

/** The operator's own items, and what others sent that is in the catalog: a link alone never is. */
const shown = or(eq(items.origin, "panel"), inCatalog);

/** What the operator sees: their own items and the approved ones, newest change first, then the built-in ones. */
export async function listPanelItems(
  db: Database,
  kinds: readonly schema.MarketplaceKind[] = EVERY_KIND,
): Promise<PanelItemSummary[]> {
  const rows = await db
    .select({ ...getTableColumns(items), payload: sql<null>`null` })
    .from(items)
    .where(and(shown, inArray(items.kind, [...kinds])))
    .orderBy(desc(items.updatedAt));
  const builtin = builtinItems().filter((b) => kinds.includes(b.kind));
  const installs = await installsOf(db, [...rows.map((r) => feedItemKey(r.id)), ...builtin.map((b) => b.key)]);
  return [
    ...rows.map((r) => summaryOf(r, installs.get(feedItemKey(r.id)) ?? 0)),
    ...builtin.map(({ content: _, ...b }) => ({ ...b, installCount: installs.get(b.key) ?? 0 })),
  ];
}

const notFound = () => new NotFoundError("No Marketplace item with this key", "marketplace_item.not_found");

async function full(db: Database, r: Row): Promise<PanelItem> {
  const key = feedItemKey(r.id);
  return {
    ...summaryOf(r, (await installsOf(db, [key])).get(key) ?? 0),
    content: contentOf(r, { metadata: r.origin !== "panel" }),
    ...("html" in r.payload ? { alerts: appAlerts({ ...r, payload: r.payload }) } : {}),
  };
}

export async function getPanelItem(db: Database, key: string): Promise<PanelItem> {
  const builtin = builtinItems().find((b) => b.key === key);
  if (builtin) return { ...builtin, installCount: (await installsOf(db, [key])).get(key) ?? 0 };
  const id = feedIdFromKey(key);
  const [row] = id
    ? await db
        .select()
        .from(items)
        .where(and(eq(items.id, id), shown))
    : [];
  if (!row) throw notFound();
  return full(db, row);
}

/** An item held for a change: a built-in one is refused, and so is someone else's unless only its state changes. */
async function editable(tx: Database, key: string, options: { community?: boolean } = {}): Promise<Row> {
  if (builtinItems().some((b) => b.key === key)) {
    throw new ConflictError("A built-in item can't be changed", "marketplace_item.builtin");
  }
  const id = feedIdFromKey(key);
  const [row] = id
    ? await tx
        .select()
        .from(items)
        .where(and(eq(items.id, id), shown))
        .for("update")
    : [];
  if (!row) throw notFound();
  if (row.origin !== "panel" && !options.community) {
    throw new ConflictError("Only its author changes this item", "marketplace_item.community");
  }
  return row;
}

/** Refuses a save made from a copy someone else has changed since. */
function assertFresh(row: Row, expectedRevision: number | undefined) {
  if (expectedRevision === undefined || row.revision === expectedRevision) return;
  throw new ConflictError("Someone saved this item after you opened it", "marketplace_item.stale", {
    revision: row.revision,
  });
}

/** What people call an item by in a workspace: a bot's handle, a skill's slug. A mini-app goes by its name, never unique. */
const calledBy = (payload: Row["payload"]) =>
  "handle" in payload ? payload.handle : "slug" in payload ? payload.slug : null;

/** One handle per bot and one slug per skill among the operator's items, in any state, and the built-in ones. */
async function assertFree(tx: Database, kind: schema.MarketplaceKind, word: string | null) {
  if (word === null) return;
  // Two saves of the same word at once: the second waits here, then sees the first.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('marketplace_panel_items'))`);
  const field = kind === "bot" ? "handle" : "slug";
  const rows = await tx
    .select({ payload: items.payload })
    .from(items)
    .where(and(eq(items.origin, "panel"), eq(items.kind, kind)));
  const builtin = builtinItems().some(
    (b) => b.kind === kind && (b.content as unknown as Record<string, unknown>)[field] === word,
  );
  if (builtin || rows.some((r) => calledBy(r.payload) === word)) {
    throw new ConflictError(`content.${field}: another item already has it`, "marketplace_item.taken", {
      field: `content.${field}`,
    });
  }
}

/**
 * `cloud` is `unlisted` as well, and so is a mini-app: a version of this server from before either serves it nowhere
 * (`marketplaceFeedItems.audience`).
 */
const audienceColumns = (audience: schema.MarketplaceAudience, kind: schema.MarketplaceKind) => ({
  audience,
  unlisted: audience === "cloud" || kind === "app",
});

/** Makes an item, a draft nobody sees or live at once. */
export async function createPanelItem(
  db: Database,
  input: { audience: schema.MarketplaceAudience; state: "draft" | "live"; content: PanelContent },
): Promise<PanelItem> {
  const columns = columnsOf(input.content);
  const id = Bun.randomUUIDv7();
  const live = input.state === "live";
  const row = await db.transaction(async (tx) => {
    await assertFree(tx, columns.kind, calledBy(columns.payload));
    const [made] = await tx
      .insert(items)
      .values({
        id,
        // No publisher's key hashes to this: nobody sends, withdraws or asks about it from outside.
        keyHash: `panel:${id}`,
        origin: "panel",
        ...columns,
        ...audienceColumns(input.audience, columns.kind),
        state: input.state,
        version: live ? 1 : 0,
        publishedHash: live ? contentHash(columns) : null,
        revision: 1,
      })
      .returning();
    if (!made) throw new Error("panel item insert returned nothing");
    return made;
  });
  if (live) await feedReadSoon(db);
  return full(db, row);
}

/** Saves an item whole. Live, the new content is out at once, as its next version. */
export async function updatePanelItem(
  db: Database,
  key: string,
  input: { expectedRevision: number; audience: schema.MarketplaceAudience; content: PanelContent },
): Promise<PanelItem> {
  const row = await db.transaction(async (tx) => {
    const was = await editable(tx, key);
    assertFresh(was, input.expectedRevision);
    const columns = columnsOf(input.content);
    if (columns.kind !== was.kind) throw new ValidationError(`content: this item is a ${was.kind}`);
    const word = calledBy(columns.payload);
    if (word !== calledBy(was.payload)) await assertFree(tx, was.kind, word);
    const hash = contentHash(columns);
    const publishes = was.state === "live" && hash !== was.publishedHash;
    const [saved] = await tx
      .update(items)
      .set({
        ...columns,
        ...audienceColumns(input.audience, columns.kind),
        revision: was.revision + 1,
        ...(publishes ? { version: was.version + 1, publishedHash: hash } : {}),
        updatedAt: new Date(),
      })
      .where(eq(items.id, was.id))
      .returning();
    if (!saved) throw notFound();
    return saved;
  });
  if (row.state === "live") await feedReadSoon(db);
  return full(db, row);
}

/** Publishes an item, takes it out (what was installed stays) or puts one nobody ever had back to a draft. */
export async function setPanelItemState(
  db: Database,
  key: string,
  state: PanelItemState,
  expectedRevision?: number,
): Promise<PanelItem> {
  const { row, was } = await db.transaction(async (tx) => {
    const was = await editable(tx, key, { community: true });
    assertFresh(was, expectedRevision);
    if (was.state === state) return { row: was, was };
    if (state === "draft" && was.version > 0) {
      throw new ConflictError("This item was already published: withdraw it instead", "marketplace_item.published");
    }
    if (was.origin !== "panel" && state !== "draft") {
      await setFeedItemState(tx, was.id, state);
      const [row] = await tx.select().from(items).where(eq(items.id, was.id));
      if (!row) throw notFound();
      return { row, was };
    }
    const hash = contentHash(was);
    const now = new Date();
    const publishes = state === "live" && hash !== was.publishedHash;
    const [saved] = await tx
      .update(items)
      .set({
        state,
        withdrawnBy: state === "withdrawn" ? "operator" : null,
        revision: was.revision + 1,
        ...(publishes ? { version: was.version + 1, publishedHash: hash } : {}),
        ...(publishes && was.version === 0 ? { publishedAt: now } : {}),
        updatedAt: now,
      })
      .where(eq(items.id, was.id))
      .returning();
    if (!saved) throw notFound();
    return { row: saved, was };
  });
  if (row !== was && (row.state === "live" || was.state === "live")) await feedReadSoon(db);
  return full(db, row);
}

/** Deletes a draft nobody ever had; anything published is withdrawn instead, so its installs keep what they name. */
export async function deletePanelItem(db: Database, key: string, expectedRevision?: number): Promise<void> {
  await db.transaction(async (tx) => {
    const was = await editable(tx, key);
    assertFresh(was, expectedRevision);
    if (was.state !== "draft" || was.version > 0) {
      throw new ConflictError("Only a draft that was never published can be deleted", "marketplace_item.not_draft");
    }
    await tx.delete(items).where(eq(items.id, was.id));
  });
}
