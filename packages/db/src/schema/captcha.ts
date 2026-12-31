import { boolean, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/*
 * Agents that may answer a captcha in their own browser (docs/adr/doug-0252-agents-answer-captchas.md). The switch is
 * `organization_settings.captcha_enabled`, off by default. All three tables are created by `EXTRA_COLUMNS`
 * (`packages/db/src/client.ts`), not by a numbered migration. A row is only ever written for a person's choice or
 * approval, so a new, copied or agent-made agent has none.
 */

/** The agents a person chose. Never cached: read before every step in a captcha. */
export const captchaAgents = pgTable(
  "captcha_agents",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    addedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.agentId] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

/** The sites (host names, never an address) a person approved for one agent on the first captcha there. */
export const captchaSites = pgTable(
  "captcha_sites",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    site: text().notNull(),
    approvedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.agentId, t.site] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

/**
 * `open`: being answered. `passed`: the site let the agent through. `person`: handed to a person (three wrong answers,
 * or no way on). `refused`: the site turned the agent away. `stopped`: switched off meanwhile.
 */
export type CaptchaResult = "open" | "passed" | "person" | "refused" | "stopped";

/** Every captcha an agent took on: who, where, when and how it ended. Never its picture, the answer or the address. */
export const captchaAttempts = pgTable(
  "captcha_attempts",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    /** No foreign key: history. */
    runId: uuid(),
    site: text().notNull(),
    result: text().$type<CaptchaResult>().notNull().default("open"),
    /** Its box was ticked: once per captcha. */
    ticked: boolean().notNull().default(false),
    /** Answers given, counted before each is pressed: at the third the site turned down, a person is called. */
    tries: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.orgId, t.createdAt),
    index().on(t.orgId, t.agentId, t.site, t.createdAt),
  ],
);
