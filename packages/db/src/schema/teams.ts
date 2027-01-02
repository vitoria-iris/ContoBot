import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { channels } from "./chat";
import { organizations } from "./tenancy";

/**
 * Microsoft 365 organization connection for the Teams bot channel (docs/adr/doug-0259-teams-bot-channel.md).
 * One connection per workspace: an admin connects Microsoft 365 once, and every agent can then be toggled
 * individually to live as its own bot in that organization's Teams catalog.
 */
export const teamsConnections = pgTable(
  "teams_connections",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Microsoft Entra ID / Microsoft 365 tenant GUID. Every inbound Bot Framework activity is checked against this. */
    tenantId: text().notNull(),
    /** Display name of the Microsoft 365 organization from Graph. */
    tenantName: text().notNull().default(""),
    /** Primary verified domain of the Microsoft 365 organization (e.g. `contoso.com`), when known. */
    tenantDomain: text(),
    status: text().$type<"connected" | "needs_reconnect" | "disconnected">().notNull().default("connected"),
    /** Envelope-encrypted JSON `{ accessToken, refreshToken, scopes }` bound to `orgId`. */
    tokensCiphertext: text().notNull(),
    wrappedDataKey: text().notNull(),
    kekId: text().notNull(),
    tokenExpiresAt: timestamp({ withTimezone: true }),
    connectedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastRefreshedAt: timestamp({ withTimezone: true }),
    lastError: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("teams_connections_org_uniq").on(t.orgId), index("teams_connections_tenant_idx").on(t.tenantId)],
);

/**
 * Shareable admin handoff links for connecting Microsoft 365: opening the link shows the workspace's name
 * before sending the Teams admin to Microsoft's consent screen.
 */
export const teamsConnectLinks = pgTable(
  "teams_connect_links",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** SHA-256 hex digest of the raw link token. */
    tokenHash: text().notNull(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("teams_connect_links_token_uniq").on(t.tokenHash),
    index("teams_connect_links_org_idx").on(t.orgId),
  ],
);

/**
 * Per-agent bot registration in Microsoft Entra ID / Azure Bot Service and the org's Teams App Catalog.
 * Tracks every remote identifier so partial provisioning failures and interrupted removals leave zero leftovers.
 */
export const teamsBots = pgTable(
  "teams_bots",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    connectionId: uuid()
      .notNull()
      .references(() => teamsConnections.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    status: text().$type<"provisioning" | "active" | "removing" | "failed">().notNull().default("provisioning"),
    /** Entra ID application (client) ID — also the Bot Framework `aud` claim and Teams `botId`. */
    entraAppId: text(),
    /** Entra ID application object ID (used for Graph updates, secret rotation, and deletion). */
    entraObjectId: text(),
    /** Current client secret keyId on the Entra application (used when rotating secrets). */
    entraSecretKeyId: text(),
    /** Envelope-encrypted bot client secret bound to `orgId` and this bot row. */
    secretCiphertext: text(),
    wrappedDataKey: text(),
    kekId: text(),
    secretExpiresAt: timestamp({ withTimezone: true }),
    /** Azure Bot Service resource name when provisioned via ARM; null in Entra-only self-hosted mode. */
    azureBotName: text(),
    /** Teams App Catalog ID (`appCatalogs/teamsApps/{id}`) for clean deletion and manifest updates. */
    teamsCatalogAppId: text(),
    /** Stable GUID written as `id` inside `manifest.json` (`externalId` in Teams App Catalog). */
    teamsExternalId: text(),
    /** Semver string bumped whenever the bot's name or photo is synced with the platform. */
    manifestVersion: text().notNull().default("1.0.0"),
    /** Last agent name and photo path pushed to Teams, to avoid redundant catalog updates. */
    syncedName: text(),
    syncedPhoto: text(),
    lastError: text(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("teams_bots_org_agent_uniq").on(t.orgId, t.agentId),
    index("teams_bots_app_idx").on(t.entraAppId),
    index("teams_bots_status_idx").on(t.status),
  ],
);

/**
 * Mapping between a Teams chat or channel thread and its ContoBot conversation/thread.
 * Rows are created ONLY for messages addressed to the bot (DMs or @mentions); unaddressed messages are never stored.
 */
export const teamsConversations = pgTable(
  "teams_conversations",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    botId: uuid()
      .notNull()
      .references(() => teamsBots.id, { onDelete: "cascade" }),
    /** Teams Bot Framework `conversation.id` (for channel threads, includes `;messageid=...`). */
    teamsConversationId: text().notNull(),
    conversationType: text().$type<"personal" | "channel" | "groupChat">().notNull().default("personal"),
    /** Validated Bot Framework `serviceUrl` for replies in this conversation. */
    serviceUrl: text().notNull(),
    teamId: text(),
    teamsChannelId: text(),
    /** Latest inbound Teams activity id to reply to in the same chat/thread. */
    replyToActivityId: text(),
    /** ContoBot channel (DM or channel) hosting the mirrored conversation. */
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    /** ContoBot thread root message id, keeping replies in the same Teams thread grouped. */
    threadId: uuid(),
    /** The member talking here: several who mention the bot in one Teams thread have a row, and a DM, each. */
    memberUserId: text().notNull(),
    /** Teams sender's Microsoft Entra ID object id, when provided. */
    senderAadId: text(),
    senderName: text(),
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("teams_conversations_bot_conv_member_uniq").on(t.botId, t.teamsConversationId, t.memberUserId),
    index("teams_conversations_channel_idx").on(t.orgId, t.channelId),
  ],
);

/**
 * Interactive Adaptive Cards posted to Teams for ContoBot questions (`ask_user`) and approvals.
 * Enables clicking buttons in Teams to resume the paused agent run and updates the card in place once resolved.
 */
export const teamsCards = pgTable(
  "teams_cards",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    botId: uuid()
      .notNull()
      .references(() => teamsBots.id, { onDelete: "cascade" }),
    kind: text().$type<"question" | "approval">().notNull(),
    /** `agent_questions.id` or `approvals.id`. */
    targetId: uuid().notNull(),
    teamsConversationId: text().notNull(),
    serviceUrl: text().notNull(),
    /** Activity ID returned by Teams when posting the Adaptive Card, used for in-place updates. */
    activityId: text().notNull(),
    status: text().$type<"open" | "resolved">().notNull().default("open"),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex("teams_cards_bot_kind_target_uniq").on(t.botId, t.kind, t.targetId),
    index("teams_cards_target_idx").on(t.orgId, t.kind, t.targetId),
  ],
);
