import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * One step recorded by a person in the agent's browser, stored by field/control name (never by coordinates).
 * Sensitive fields (`secret: true`) never store a value here.
 */
export interface StoredTaughtTaskStep {
  kind: "open" | "fill" | "select" | "check" | "uncheck" | "click" | "press";
  /** Target URL for `open`. */
  url?: string;
  /** Accessible name / label of the field or control (never coordinates). */
  field?: string;
  /** Expected ARIA/HTML role hint (textbox, combobox, checkbox, button, link...). */
  role?: string;
  /** Fixed value when not variable; omitted when `inputName` or `secret` is set. */
  value?: string | boolean;
  /** Variable parameter key when the value changes on each run. */
  inputName?: string;
  /** True when the field held a password, card number or other secret: value is never stored. */
  secret?: true;
  /** Keyboard key for `press` steps (e.g. `Enter`, `Tab`). */
  key?: string;
  /** Explicit submission marker: filling never submits unless a submit step was recorded. */
  submits?: boolean;
}

/** A variable input parameter declared by a taught task. */
export interface StoredTaughtTaskInput {
  name: string;
  label: string;
  kind: "text" | "secret" | "select" | "boolean";
  required: boolean;
  /** Optional non-secret default value (never populated for `kind === "secret"`). */
  defaultValue?: string;
}

/** One line of the replay summary shown in chat (secrets are always masked). */
export interface StoredTaughtTaskSummaryLine {
  stepIndex: number;
  kind: StoredTaughtTaskStep["kind"];
  field: string;
  value?: string;
  masked?: boolean;
  submits?: boolean;
  status: "done" | "stopped";
  reason?: string;
}

/**
 * Taught browser tasks: recorded once by a person in the agent's browser by field name and replayed
 * deterministically without model calls. Secrets typed during recording are never stored here.
 */
export const taughtTasks = pgTable(
  "taught_tasks",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Unique per workspace among active tasks (kebab-case). */
    slug: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    agentId: uuid().notNull(),
    startUrl: text(),
    steps: jsonb().$type<StoredTaughtTaskStep[]>().notNull().default([]),
    inputs: jsonb().$type<StoredTaughtTaskInput[]>().notNull().default([]),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    useCount: integer().notNull().default(0),
    lastRunAt: timestamp({ withTimezone: true }),
    lastRunStatus: text().$type<"ok" | "stopped" | "failed">(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    uniqueIndex("taught_tasks_org_slug_active").on(t.orgId, t.slug).where(sql`${t.deletedAt} is null`),
    index().on(t.orgId, t.agentId),
  ],
);

/**
 * Execution ledger for taught tasks (manual, card, agent tool, routine or API).
 * Records whether anything was submitted and the masked line-by-line summary; never stores secrets.
 */
export const taughtTaskRuns = pgTable(
  "taught_task_runs",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    taskId: uuid()
      .notNull()
      .references(() => taughtTasks.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    /** `person` | `agent` | `routine` | `api` */
    triggeredBy: text().notNull(),
    triggeredByUserId: text().references(() => users.id, { onDelete: "set null" }),
    channelId: uuid(),
    messageId: uuid(),
    status: text().$type<"ok" | "stopped" | "failed">().notNull(),
    submitted: boolean().notNull().default(false),
    stoppedReason: text(),
    stoppedField: text(),
    stoppedStepIndex: integer(),
    summaryLines: jsonb().$type<StoredTaughtTaskSummaryLine[]>().notNull().default([]),
    durationMs: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.taskId, t.createdAt)],
);
