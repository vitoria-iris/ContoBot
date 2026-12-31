import { sql } from "drizzle-orm";
import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * Waiting follow-ups for workspace changes (docs/adr/doug-0255-change-followups.md): records who is waiting for a
 * change (a product arriving, a card moving, an issue closing, a webhook) so the responsible agent wakes when a
 * matching event occurs and prepares an approval-gated message instead of sending automatically.
 */
export type ChangeFollowupStatus = "waiting" | "triggered" | "resolved" | "canceled" | "expired";
export type FollowupRecipientKind = "whatsapp" | "email" | "channel" | "person";

export const changeFollowups = pgTable(
  "change_followups",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Conversation where the agent wakes and posts the ready-to-approve message card. */
    channelId: uuid().notNull(),
    threadId: uuid(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    status: text().$type<ChangeFollowupStatus>().notNull().default("waiting"),
    recipientKind: text().$type<FollowupRecipientKind>().notNull(),
    recipientRef: text().notNull(),
    recipientName: text().notNull(),
    waitingFor: text().notNull(),
    /** Optional routine event types (`ROUTINE_EVENTS`); empty matches any workspace event. */
    events: text().array().notNull().default(sql`'{}'::text[]`),
    /** Normalized keywords that must all appear in the incoming event before waking the agent. */
    matchTerms: text().array().notNull(),
    draftTemplate: text(),
    matchedEvent: text(),
    matchedSummary: text(),
    matchedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("change_followups_org_status_idx").on(t.orgId, t.status),
    index("change_followups_org_agent_idx").on(t.orgId, t.agentId),
  ],
);
