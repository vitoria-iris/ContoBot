import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import type { MarketplacePartHashes } from "./marketplace-stamp";
import { skills } from "./skills";
import { organizations } from "./tenancy";

export * from "./marketplace-feed";
export * from "./marketplace-stamp";

/**
 * Marketplace of Bots and Skills (docs/adr/doug-0114-marketplace-bots-skills.md): workspace and instance listings and
 * their install records. Created by `EXTRA_COLUMNS` (`packages/db/src/client.ts`), outside the numbered migrations.
 */

export interface MarketplaceKnowledgeItem {
  kind: "rule" | "lesson" | "fact" | "preference" | "note";
  title: string;
  content: string;
  pinned?: boolean;
}

export interface MarketplaceBundledSkill {
  slug: string;
  name: string;
  description: string;
  body: string;
  metadata?: Record<string, unknown>;
}

export interface MarketplaceBotPayload {
  handle: string;
  role: string;
  instructions: string;
  appearance: { color: string; eyes: string; accessory: string; shape?: string } | null;
  knowledge: MarketplaceKnowledgeItem[];
  skills: MarketplaceBundledSkill[];
}

export interface MarketplaceSkillPayload {
  slug: string;
  description: string;
  body: string;
  metadata?: Record<string, unknown>;
}

/**
 * A mini-app's page (docs/adr/doug-0263-marketplace-mini-apps.md): the one revision its author saw and confirmed, never
 * what people saved in it, its other revisions or where it came from.
 */
export interface MarketplaceAppPayload {
  html: string;
  /** `state` when it keeps values for each person. Never a connected service. */
  uses: string[];
}

/** A mini-app of the feed as a server keeps it until someone opens it: its page stays where it is served. */
export interface MarketplaceAppSummary {
  htmlBytes: number;
  uses: string[];
}

export type MarketplacePayload = MarketplaceBotPayload | MarketplaceSkillPayload | MarketplaceAppPayload;

/** What an item or a listing is. */
export type MarketplaceKind = "bot" | "skill" | "app";

/** A listing's last submission to the Marketplace feed, as the feed answered (docs/adr/doug-0151-marketplace-feed.md). */
export interface MarketplaceFeedSubmissionState {
  /** The submission's id on the feed's server. */
  id: string;
  state: "pending" | "approved" | "rejected" | "superseded";
  /** The listing's version that was sent. */
  version: number;
  /** The feed item, once one was approved. */
  itemId: string | null;
  /** What the reviewer said, when they did. */
  note: string | null;
  sentAt: string;
  checkedAt: string;
  /** Sent for the listing's public link alone, not the catalog (doug-0151 addendum 2026-12-10). */
  unlisted?: boolean;
  /** The link's id on the feed's site, once it has one. */
  shareId?: string | null;
  /** Which feed it went to: its site's address, or `local`. Absent: the original project's, from before the field. */
  site?: string;
}

/**
 * What other workspaces see of a public listing on a server where a person reviews what goes public
 * (docs/adr/doug-0259-marketplace-panel-items.md): the last content that may reach them, or nothing (`version` null).
 */
export type MarketplacePublicRelease =
  | { version: null }
  | {
      version: number;
      name: string;
      summary: string;
      description: string;
      category: string;
      tags: string[];
      authorName: string;
      payload: MarketplacePayload;
      releaseHash: string;
    };

export const marketplaceListings = pgTable(
  "marketplace_listings",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text().$type<MarketplaceKind>().notNull(),
    slug: text().notNull(),
    name: text().notNull(),
    summary: text().notNull().default(""),
    description: text().notNull().default(""),
    category: text().notNull().default("productivity"),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    visibility: text().$type<"org" | "public">().notNull().default("org"),
    payload: jsonb().$type<MarketplacePayload>().notNull(),
    authorName: text().notNull().default(""),
    sourceAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    sourceSkillId: uuid().references(() => skills.id, { onDelete: "set null" }),
    /** The mini-app (`la_…`) a listing of kind `app` is of. Such a listing is only its author's way to the feed. */
    sourceAppId: text(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    installCount: integer().notNull().default(0),
    version: integer().notNull().default(1),
    releaseHash: text().notNull().default(""),
    /**
     * The key this listing goes to the Marketplace feed with (docs/adr/doug-0151-marketplace-feed.md): made on its first
     * submission, sent again with every later version. Never leaves this server but to the feed.
     */
    feedKey: text(),
    /** Where its last submission to the feed stands. */
    feedSubmission: jsonb().$type<MarketplaceFeedSubmissionState | null>(),
    /**
     * The listing's public link (doug-0114 addendum 2026-12-10): `<PUBLIC_URL>/s/<shareId>` shows it to anyone and lets
     * any signed-in person add it to a workspace of theirs. Null while it isn't shared; a new one is drawn after a revoke.
     */
    shareId: text(),
    /**
     * Null: other workspaces see a public listing as it is. Set while its content waits for a person's review: they see
     * this instead, the listing's own workspace always sees the row.
     */
    publicRelease: jsonb().$type<MarketplacePublicRelease | null>(),
    /**
     * The feed items (`feed-<id>`) this listing's content came from, so a copy of an item for ContoBot Cloud alone never
     * goes public (docs/adr/doug-0259-marketplace-panel-items.md).
     */
    feedOrigins: text().array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("marketplace_listings_org_kind_slug").on(t.orgId, t.kind, t.slug),
    index("marketplace_listings_org_idx").on(t.orgId),
    index("marketplace_listings_public_idx").on(t.visibility, t.kind),
    uniqueIndex("marketplace_listings_share_id").on(t.shareId),
  ],
);

export const marketplaceInstalls = pgTable(
  "marketplace_installs",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    itemKey: text().notNull(),
    kind: text().$type<MarketplaceKind>().notNull(),
    listingId: uuid().references(() => marketplaceListings.id, { onDelete: "set null" }),
    agentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    skillId: uuid().references(() => skills.id, { onDelete: "set null" }),
    targetAgentIds: text().array().notNull().default(sql`'{}'::text[]`),
    installedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    version: integer().notNull().default(1),
    releaseHash: text().notNull().default(""),
    partHashes: jsonb().$type<MarketplacePartHashes | null>(),
    syncedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("marketplace_installs_org_idx").on(t.orgId),
    index("marketplace_installs_item_idx").on(t.orgId, t.itemKey),
  ],
);
