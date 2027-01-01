import type { PubSub } from "@contobot/adapters";
import { and, type Database, desc, eq, isNull, schema, sql } from "@contobot/db";
import { getAgent } from "../agents";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { requireBrowserAccess } from "../browser/handoff";
import { type BrowserLink, browserSurface } from "../browser/surface";
import { requireChannelAccess } from "../channels";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { publishMessageCreated } from "../events";
import { insertMessage, messageView } from "../messages";
import { getMembership } from "../organizations";
import type { ScreenSurface } from "../screen";
import { replayTaughtTask } from "./replay";
import {
  formatTaughtTaskRunText,
  MAX_TAUGHT_TASK_DESC,
  MAX_TAUGHT_TASK_NAME,
  normalizeTaughtTaskSlug,
  sanitizeTaughtTaskDefinition,
  type TaughtTaskInput,
  type TaughtTaskRunStatus,
  type TaughtTaskRunView,
  type TaughtTaskStep,
  type TaughtTaskStopReason,
  type TaughtTaskView,
} from "./types";

const { taughtTasks, taughtTaskRuns } = schema;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TaughtTaskBrowserResolution =
  | { ok: true; surface: ScreenSurface; checkUrl?: (url: string) => Promise<string | null> | string | null }
  | { ok: true; link: BrowserLink; checkUrl?: (url: string) => Promise<string | null> | string | null }
  | { ok: false; reason: string };

export interface TaughtTaskDeps {
  db: Database;
  pubsub?: PubSub;
  /** Resolves the agent's browser surface or link for zero-model replay. */
  resolveBrowser?: (opts: {
    orgId: string;
    agentId: string;
    userId?: string | null;
    channelId?: string | null;
    signal?: AbortSignal;
  }) => Promise<TaughtTaskBrowserResolution>;
}

function toTaskView(row: typeof taughtTasks.$inferSelect): TaughtTaskView {
  return {
    id: row.id,
    orgId: row.orgId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    agentId: row.agentId,
    startUrl: row.startUrl ?? null,
    steps: row.steps ?? [],
    inputs: row.inputs ?? [],
    createdByUserId: row.createdByUserId ?? null,
    useCount: row.useCount,
    lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
    lastRunStatus: row.lastRunStatus ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRunView(
  row: typeof taughtTaskRuns.$inferSelect,
  task: { slug: string; name: string },
  pageReason: string | null = null,
): TaughtTaskRunView {
  return {
    id: row.id,
    taskId: row.taskId,
    slug: task.slug,
    name: task.name,
    agentId: row.agentId,
    triggeredBy: row.triggeredBy as TaughtTaskRunView["triggeredBy"],
    channelId: row.channelId ?? null,
    messageId: row.messageId ?? null,
    status: row.status,
    submitted: row.submitted,
    stoppedReason: (row.stoppedReason as TaughtTaskStopReason | null) ?? null,
    stoppedField: row.stoppedField ?? null,
    stoppedStepIndex: row.stoppedStepIndex ?? null,
    pageReason,
    summaryLines: row.summaryLines ?? [],
    durationMs: row.durationMs,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listTaughtTasks(
  db: Database,
  userId: string | null,
  orgId: string,
  opts?: { agentId?: string },
): Promise<TaughtTaskView[]> {
  if (userId) await getMembership(db, userId, orgId);
  const rows = await db
    .select()
    .from(taughtTasks)
    .where(
      and(
        eq(taughtTasks.orgId, orgId),
        isNull(taughtTasks.deletedAt),
        opts?.agentId ? eq(taughtTasks.agentId, opts.agentId) : undefined,
      ),
    )
    .orderBy(desc(taughtTasks.updatedAt));
  return rows.map(toTaskView);
}

export async function findTaughtTaskRow(db: Database, orgId: string, slugOrId: string) {
  const key = slugOrId.trim();
  if (!key) return null;
  const [row] = await db
    .select()
    .from(taughtTasks)
    .where(
      and(
        eq(taughtTasks.orgId, orgId),
        isNull(taughtTasks.deletedAt),
        UUID_RE.test(key) ? eq(taughtTasks.id, key) : eq(taughtTasks.slug, normalizeTaughtTaskSlug(key)),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getTaughtTask(
  db: Database,
  userId: string | null,
  orgId: string,
  slugOrId: string,
): Promise<{ task: TaughtTaskView; runs: TaughtTaskRunView[] }> {
  if (userId) await getMembership(db, userId, orgId);
  const row = await findTaughtTaskRow(db, orgId, slugOrId);
  if (!row) throw new NotFoundError("Taught task not found", "taught_task.not_found");
  const runs = await db
    .select()
    .from(taughtTaskRuns)
    .where(and(eq(taughtTaskRuns.orgId, orgId), eq(taughtTaskRuns.taskId, row.id)))
    .orderBy(desc(taughtTaskRuns.createdAt))
    .limit(20);
  return {
    task: toTaskView(row),
    runs: runs.map((r) => toRunView(r, row)),
  };
}

export async function createTaughtTask(
  db: Database,
  userId: string,
  orgId: string,
  input: {
    name: string;
    slug?: string;
    description?: string;
    agentId: string;
    startUrl?: string | null;
    steps: TaughtTaskStep[];
    inputs?: TaughtTaskInput[];
  },
): Promise<TaughtTaskView> {
  await requireBrowserAccess(db, userId, orgId, input.agentId, undefined, "browser");
  const name = input.name.trim().slice(0, MAX_TAUGHT_TASK_NAME);
  if (!name) throw new ValidationError("Task name is required", "taught_task.name_required");
  const slug = normalizeTaughtTaskSlug(input.slug?.trim() || name);
  if (!slug) throw new ValidationError("Valid task slug is required", "taught_task.slug_invalid");

  const agent = await getAgent(db, orgId, input.agentId);
  if (!agent) throw new NotFoundError("Agent not found");

  const existing = await findTaughtTaskRow(db, orgId, slug);
  if (existing) throw new ConflictError(`A taught task named "${slug}" already exists`, "taught_task.slug_taken");

  // Always strip secrets and normalize steps/inputs before touching the DB.
  const { steps, inputs } = sanitizeTaughtTaskDefinition(input.steps, input.inputs);
  const startUrl = input.startUrl?.trim().slice(0, 2048) || steps.find((s) => s.kind === "open" && s.url)?.url || null;

  const [created] = await db
    .insert(taughtTasks)
    .values({
      orgId,
      slug,
      name,
      description: (input.description ?? "").trim().slice(0, MAX_TAUGHT_TASK_DESC),
      agentId: input.agentId,
      startUrl,
      steps,
      inputs,
      createdByUserId: userId,
    })
    .returning();

  await recordAudit(db, {
    orgId,
    ...actingFor(userId),
    action: "taught_task.created",
    target: { type: "taught_task", id: (created as typeof taughtTasks.$inferSelect).id },
    details: { slug, agentId: input.agentId, stepCount: steps.length, inputCount: inputs.length },
  });

  return toTaskView(created as typeof taughtTasks.$inferSelect);
}

export async function updateTaughtTask(
  db: Database,
  userId: string,
  orgId: string,
  slugOrId: string,
  patch: {
    name?: string;
    description?: string;
    steps?: TaughtTaskStep[];
    inputs?: TaughtTaskInput[];
  },
): Promise<TaughtTaskView> {
  await getMembership(db, userId, orgId);
  const row = await findTaughtTaskRow(db, orgId, slugOrId);
  if (!row) throw new NotFoundError("Taught task not found", "taught_task.not_found");
  await requireBrowserAccess(db, userId, orgId, row.agentId, undefined, "browser");

  const nextName = patch.name !== undefined ? patch.name.trim().slice(0, MAX_TAUGHT_TASK_NAME) : row.name;
  if (!nextName) throw new ValidationError("Task name is required", "taught_task.name_required");
  const nextDesc =
    patch.description !== undefined ? patch.description.trim().slice(0, MAX_TAUGHT_TASK_DESC) : row.description;
  const sanitized =
    patch.steps !== undefined
      ? sanitizeTaughtTaskDefinition(patch.steps, patch.inputs ?? row.inputs)
      : {
          steps: row.steps,
          inputs: patch.inputs ? sanitizeTaughtTaskDefinition(row.steps, patch.inputs).inputs : row.inputs,
        };

  const [updated] = await db
    .update(taughtTasks)
    .set({
      name: nextName,
      description: nextDesc,
      steps: sanitized.steps,
      inputs: sanitized.inputs,
      updatedAt: new Date(),
    })
    .where(and(eq(taughtTasks.orgId, orgId), eq(taughtTasks.id, row.id)))
    .returning();

  return toTaskView(updated as typeof taughtTasks.$inferSelect);
}

export async function deleteTaughtTask(db: Database, userId: string, orgId: string, slugOrId: string): Promise<void> {
  await getMembership(db, userId, orgId);
  const row = await findTaughtTaskRow(db, orgId, slugOrId);
  if (!row) throw new NotFoundError("Taught task not found", "taught_task.not_found");
  await requireBrowserAccess(db, userId, orgId, row.agentId, undefined, "browser");

  await db
    .update(taughtTasks)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(taughtTasks.orgId, orgId), eq(taughtTasks.id, row.id)));

  await recordAudit(db, {
    orgId,
    ...actingFor(userId),
    action: "taught_task.deleted",
    target: { type: "taught_task", id: row.id },
    details: { slug: row.slug },
  });
}

/**
 * Posts a Taught Task Card into a conversation so anyone with access can fill variable values and click Run.
 */
export async function postTaughtTaskCard(
  deps: Pick<TaughtTaskDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  slugOrId: string,
  channelId: string,
  threadId?: string | null,
) {
  await requireChannelAccess(deps.db, userId, orgId, channelId);
  const row = await findTaughtTaskRow(deps.db, orgId, slugOrId);
  if (!row) throw new NotFoundError("Taught task not found", "taught_task.not_found");
  const task = toTaskView(row);

  const message = await insertMessage(deps.db, {
    orgId,
    channelId,
    threadId: threadId ?? null,
    author: { type: "person", userId },
    body: `Tarefa mostrada: ${task.name}`,
    meta: {
      taughtTaskCard: {
        taskId: task.id,
        slug: task.slug,
        name: task.name,
        description: task.description,
        agentId: task.agentId,
        startUrl: task.startUrl,
        inputs: task.inputs,
        stepCount: task.steps.length,
      },
    },
  });
  const view = messageView(message);
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, view);
  return view;
}

export interface RunTaughtTaskOptions {
  orgId: string;
  slugOrId: string;
  triggeredBy: "person" | "agent" | "routine" | "api";
  userId?: string | null;
  /** Override the agent whose browser executes the task; defaults to the task's own agent. */
  agentId?: string;
  /** Variable input values (non-secret). */
  inputs?: Record<string, string | boolean>;
  /** Ephemeral secret input values (never logged or persisted). */
  secrets?: Record<string, string>;
  /** Optional channel/thread where the line-by-line masked result card is posted. */
  channelId?: string | null;
  threadId?: string | null;
  /** Direct surface override (used by tests or callers holding a browser surface). */
  surface?: ScreenSurface;
  /** Optional URL policy check. */
  checkUrl?: (url: string) => Promise<string | null> | string | null;
  signal?: AbortSignal;
}

export interface RunTaughtTaskOutcome {
  run: TaughtTaskRunView;
  text: string;
}

/**
 * Executes a taught task deterministically with ZERO model calls.
 * Records the run (with secrets masked), updates task stats, and optionally posts the result card in chat.
 */
export async function runTaughtTask(deps: TaughtTaskDeps, opts: RunTaughtTaskOptions): Promise<RunTaughtTaskOutcome> {
  const { db } = deps;
  if (opts.userId) {
    await getMembership(db, opts.userId, opts.orgId);
    if (opts.channelId) await requireChannelAccess(db, opts.userId, opts.orgId, opts.channelId);
  }
  const row = await findTaughtTaskRow(db, opts.orgId, opts.slugOrId);
  if (!row) throw new NotFoundError("Taught task not found", "taught_task.not_found");

  const agentId = opts.agentId ?? row.agentId;
  if (opts.userId) {
    await requireBrowserAccess(db, opts.userId, opts.orgId, agentId, undefined, "browser");
  }

  let surface = opts.surface;
  let checkUrl = opts.checkUrl;
  let unavailableReason: string | null = null;

  if (!surface) {
    if (!deps.resolveBrowser) {
      unavailableReason = "Browser runner is not available for this workspace";
    } else {
      const resolved = await deps.resolveBrowser({
        orgId: opts.orgId,
        agentId,
        userId: opts.userId,
        channelId: opts.channelId,
        signal: opts.signal,
      });
      if (!resolved.ok) {
        unavailableReason = resolved.reason;
      } else {
        surface = "surface" in resolved ? resolved.surface : browserSurface({ link: resolved.link });
        checkUrl = checkUrl ?? resolved.checkUrl;
      }
    }
  }

  const replayed = surface
    ? await replayTaughtTask({
        surface,
        steps: row.steps,
        inputs: opts.inputs,
        secrets: opts.secrets,
        checkUrl,
        signal: opts.signal,
      })
    : {
        status: "stopped" as TaughtTaskRunStatus,
        submitted: false,
        stoppedReason: "browser_unavailable" as TaughtTaskStopReason,
        stoppedField: null,
        stoppedStepIndex: 0,
        pageReason: unavailableReason ?? "Browser is not available",
        summaryLines: [],
        durationMs: 0,
        lastUrl: null,
      };

  const text = formatTaughtTaskRunText({
    name: row.name,
    status: replayed.status,
    submitted: replayed.submitted,
    stoppedReason: replayed.stoppedReason,
    stoppedField: replayed.stoppedField,
    pageReason: replayed.pageReason,
    summaryLines: replayed.summaryLines,
  });

  const runId = Bun.randomUUIDv7();
  let messageId: string | null = null;
  if (opts.channelId) {
    const message = await insertMessage(db, {
      orgId: opts.orgId,
      channelId: opts.channelId,
      threadId: opts.threadId ?? null,
      author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
      body: text,
      meta: {
        taughtTaskRun: {
          runId,
          taskId: row.id,
          slug: row.slug,
          name: row.name,
          status: replayed.status,
          submitted: replayed.submitted,
          stoppedReason: replayed.stoppedReason,
          stoppedField: replayed.stoppedField,
          stoppedStepIndex: replayed.stoppedStepIndex,
          pageReason: replayed.pageReason,
          summaryLines: replayed.summaryLines,
          durationMs: replayed.durationMs,
        },
      },
    });
    messageId = message.id;
    const view = messageView(message);
    if (deps.pubsub) await publishMessageCreated(deps.pubsub, view);
  }

  const [savedRun] = await db
    .insert(taughtTaskRuns)
    .values({
      id: runId,
      orgId: opts.orgId,
      taskId: row.id,
      agentId,
      triggeredBy: opts.triggeredBy,
      triggeredByUserId: opts.userId ?? null,
      channelId: opts.channelId ?? null,
      messageId,
      status: replayed.status,
      submitted: replayed.submitted,
      stoppedReason: replayed.stoppedReason,
      stoppedField: replayed.stoppedField,
      stoppedStepIndex: replayed.stoppedStepIndex,
      summaryLines: replayed.summaryLines,
      durationMs: replayed.durationMs,
    })
    .returning();

  await db
    .update(taughtTasks)
    .set({
      useCount: sql`${taughtTasks.useCount} + 1`,
      lastRunAt: new Date(),
      lastRunStatus: replayed.status,
      updatedAt: new Date(),
    })
    .where(and(eq(taughtTasks.orgId, opts.orgId), eq(taughtTasks.id, row.id)));

  // Audit records only counts & status — NEVER input values or secrets.
  await recordAudit(db, {
    orgId: opts.orgId,
    ...(opts.userId ? actingFor(opts.userId) : { actor: { type: "agent" as const, id: agentId } }),
    action: "taught_task.ran",
    target: { type: "taught_task", id: row.id },
    details: {
      slug: row.slug,
      triggeredBy: opts.triggeredBy,
      status: replayed.status,
      submitted: replayed.submitted,
      ...(replayed.stoppedReason ? { stoppedReason: replayed.stoppedReason } : {}),
    },
  });

  return {
    run: toRunView(savedRun as typeof taughtTaskRuns.$inferSelect, row, replayed.pageReason),
    text,
  };
}
