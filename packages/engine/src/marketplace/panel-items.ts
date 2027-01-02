import { and, count, type Database, desc, eq, inArray, schema, sql } from "@contobot/db";
import { looksLikeSecret } from "../context/items";
import { sha256 } from "../crypto";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { canonicalJson } from "../tools/json-schema";
import { catalogForLocale } from "./catalog";
import { checkFeedContent, FEED_LIMITS, type MarketplaceFeedContent, releaseHashOf } from "./feed";
import { feedReadSoon } from "./feed-client";
import { feedIdFromKey, feedItemKey } from "./feed-keys";
import { CURATED_ITEM_VERSION } from "./parts";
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
  skills: { slug: string; name: string; description: string; body: string }[];
  suggestedModel: schema.MarketplaceSuggestedModel | null;
}

export interface PanelSkillContent extends CommonContent {
  slug: string;
  skillDescription: string;
  body: string;
  suggestedModel: null;
}

export type PanelContent = PanelBotContent | PanelSkillContent;

export interface PanelItemSummary {
  key: string;
  source: "builtin" | "panel";
  editable: boolean;
  kind: "bot" | "skill";
  name: string;
  summary: string;
  category: string;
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

export type PanelItem = PanelItemSummary & { content: PanelContent };

type Row = typeof items.$inferSelect;

const isPanelBot = (content: PanelContent): content is PanelBotContent => "handle" in content;

/** What an operator wrote, as the feed keeps it, checked like anything else that goes into the feed. */
function columnsOf(content: PanelContent) {
  for (const [field, value] of Object.entries(content)) {
    if (looksLikeSecret(JSON.stringify(value))) {
      throw new ValidationError(`content.${field}: seems to hold a password or a key`, "marketplace.contains_secret", {
        field: `content.${field}`,
      });
    }
  }
  if (Buffer.byteLength(JSON.stringify(content)) > FEED_LIMITS.submissionBytes) {
    throw new ValidationError(
      `content: too large (max ${FEED_LIMITS.submissionBytes} bytes)`,
      "marketplace_feed.invalid",
      {
        field: "content",
      },
    );
  }
  const { name, summary, description, category, tags } = content;
  const payload: MarketplaceFeedContent["payload"] = isPanelBot(content)
    ? {
        handle: content.handle,
        role: content.role,
        instructions: content.instructions,
        appearance: content.appearance,
        knowledge: content.knowledge,
        skills: content.skills,
      }
    : { slug: content.slug, description: content.skillDescription, body: content.body };
  const checked = checkFeedContent(
    {
      kind: isPanelBot(content) ? "bot" : "skill",
      slug: isPanelBot(content) ? slugify(name, "bot") : content.slug,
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

function contentOf(
  r: Pick<Row, "name" | "summary" | "description" | "category" | "tags" | "payload" | "suggestedModel">,
) {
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
      skills: p.skills.map((s) => ({ slug: s.slug, name: s.name, description: s.description, body: s.body })),
      suggestedModel: r.suggestedModel ?? null,
    } satisfies PanelBotContent;
  }
  return {
    ...common,
    slug: p.slug,
    skillDescription: p.description,
    body: p.body,
    suggestedModel: null,
  } satisfies PanelSkillContent;
}

const summaryOf = (r: Row, installCount: number): PanelItemSummary => ({
  key: feedItemKey(r.id),
  source: "panel",
  editable: true,
  kind: r.kind,
  name: r.name,
  summary: r.summary,
  category: r.category,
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
  const head = (i: { id: string; name: string; summary: string; category: string }) => ({
    key: i.id,
    name: i.name,
    summary: i.summary,
    category: i.category,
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

/** What the operator sees: their own items, newest change first, then the built-in ones. */
export async function listPanelItems(db: Database): Promise<PanelItemSummary[]> {
  const rows = await db.select().from(items).where(eq(items.origin, "panel")).orderBy(desc(items.updatedAt));
  const builtin = builtinItems();
  const installs = await installsOf(db, [...rows.map((r) => feedItemKey(r.id)), ...builtin.map((b) => b.key)]);
  return [
    ...rows.map((r) => summaryOf(r, installs.get(feedItemKey(r.id)) ?? 0)),
    ...builtin.map(({ content: _, ...b }) => ({ ...b, installCount: installs.get(b.key) ?? 0 })),
  ];
}

const notFound = () => new NotFoundError("No Marketplace item with this key", "marketplace_item.not_found");

async function full(db: Database, r: Row): Promise<PanelItem> {
  const key = feedItemKey(r.id);
  return { ...summaryOf(r, (await installsOf(db, [key])).get(key) ?? 0), content: contentOf(r) };
}

export async function getPanelItem(db: Database, key: string): Promise<PanelItem> {
  const builtin = builtinItems().find((b) => b.key === key);
  if (builtin) return { ...builtin, installCount: (await installsOf(db, [key])).get(key) ?? 0 };
  const id = feedIdFromKey(key);
  const [row] = id
    ? await db
        .select()
        .from(items)
        .where(and(eq(items.id, id), eq(items.origin, "panel")))
    : [];
  if (!row) throw notFound();
  return full(db, row);
}

/** An operator's item held for a change: a built-in one is refused, anything else isn't theirs. */
async function editable(tx: Database, key: string): Promise<Row> {
  if (builtinItems().some((b) => b.key === key)) {
    throw new ConflictError("A built-in item can't be changed", "marketplace_item.builtin");
  }
  const id = feedIdFromKey(key);
  const [row] = id
    ? await tx
        .select()
        .from(items)
        .where(and(eq(items.id, id), eq(items.origin, "panel")))
        .for("update")
    : [];
  if (!row) throw notFound();
  return row;
}

/** Refuses a save made from a copy someone else has changed since. */
function assertFresh(row: Row, expectedRevision: number | undefined) {
  if (expectedRevision === undefined || row.revision === expectedRevision) return;
  throw new ConflictError("Someone saved this item after you opened it", "marketplace_item.stale", {
    revision: row.revision,
  });
}

/** What people call an item by in a workspace: a bot's handle, a skill's slug. */
const calledBy = (payload: Row["payload"]) => ("handle" in payload ? payload.handle : payload.slug);

/** One handle per bot and one slug per skill among the operator's items, in any state, and the built-in ones. */
async function assertFree(tx: Database, kind: "bot" | "skill", word: string) {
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

/** `cloud` is `unlisted` as well, so no version of this server ever serves it (`marketplaceFeedItems.audience`). */
const audienceColumns = (audience: schema.MarketplaceAudience) => ({ audience, unlisted: audience === "cloud" });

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
        ...audienceColumns(input.audience),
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
        ...audienceColumns(input.audience),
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
    const was = await editable(tx, key);
    assertFresh(was, expectedRevision);
    if (was.state === state) return { row: was, was };
    if (state === "draft" && was.version > 0) {
      throw new ConflictError("This item was already published: withdraw it instead", "marketplace_item.published");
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
