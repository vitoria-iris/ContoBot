import {
  createTaughtTask,
  deleteTaughtTask,
  getTaughtTask,
  listTaughtTasks,
  postTaughtTaskCard,
  runTaughtTask,
  type TaughtTaskDeps,
  updateTaughtTask,
} from "@contobot/engine";
import { createRoute, z } from "@hono/zod-openapi";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Taught tasks"];

const TaughtTaskStep = z
  .object({
    kind: z.enum(["open", "fill", "select", "check", "uncheck", "click", "press"]),
    url: z.string().max(2048).optional(),
    field: z.string().max(200).optional(),
    role: z.string().max(64).optional(),
    value: z.union([z.string().max(4000), z.boolean()]).optional(),
    inputName: z.string().max(64).optional(),
    secret: z.literal(true).optional(),
    key: z.string().max(64).optional(),
    submits: z.boolean().optional(),
  })
  .openapi("TaughtTaskStep");

const TaughtTaskInput = z
  .object({
    name: z.string().min(1).max(64),
    label: z.string().min(1).max(120),
    kind: z.enum(["text", "secret", "select", "boolean"]),
    required: z.boolean(),
    defaultValue: z.string().max(500).optional(),
  })
  .openapi("TaughtTaskInput");

const TaughtTaskSummaryLine = z
  .object({
    stepIndex: z.number().int(),
    kind: z.enum(["open", "fill", "select", "check", "uncheck", "click", "press"]),
    field: z.string(),
    value: z.string().optional(),
    masked: z.boolean().optional(),
    submits: z.boolean().optional(),
    status: z.enum(["done", "stopped"]),
    reason: z.string().optional(),
  })
  .openapi("TaughtTaskSummaryLine");

const TaughtTask = z
  .object({
    id: z.uuid(),
    orgId: z.uuid(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    agentId: z.uuid(),
    startUrl: z.string().nullable(),
    steps: z.array(TaughtTaskStep),
    inputs: z.array(TaughtTaskInput),
    createdByUserId: z.string().nullable(),
    useCount: z.number().int(),
    lastRunAt: z.string().nullable(),
    lastRunStatus: z.enum(["ok", "stopped", "failed"]).nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("TaughtTask");

const TaughtTaskRun = z
  .object({
    id: z.uuid(),
    taskId: z.uuid(),
    slug: z.string(),
    name: z.string(),
    agentId: z.uuid(),
    triggeredBy: z.enum(["person", "agent", "routine", "api"]),
    channelId: z.uuid().nullable(),
    messageId: z.uuid().nullable(),
    status: z.enum(["ok", "stopped", "failed"]),
    submitted: z.boolean(),
    stoppedReason: z
      .enum(["field_renamed", "page_refused", "missing_input", "domain_blocked", "browser_unavailable", "empty_steps"])
      .nullable(),
    stoppedField: z.string().nullable(),
    stoppedStepIndex: z.number().int().nullable(),
    pageReason: z.string().nullable(),
    summaryLines: z.array(TaughtTaskSummaryLine),
    durationMs: z.number().int(),
    createdAt: z.string(),
  })
  .openapi("TaughtTaskRun");

const TaskParams = OrgParams.extend({ slugOrId: z.string().min(1).max(64) });
const SlugParams = OrgParams.extend({ slug: z.string().min(1).max(64) });

/**
 * Taught browser tasks: record once in the agent's browser by field name, then replay deterministically
 * with different inputs and zero model calls.
 */
export function taughtTaskRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const taskDeps: TaughtTaskDeps = {
    ...(deps.extras?.taughtTasks ?? {}),
    db: deps.extras?.taughtTasks?.db ?? db,
    pubsub: deps.extras?.taughtTasks?.pubsub ?? adapters.pubsub,
  };
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/taught-tasks",
      tags,
      security,
      summary: "List taught browser tasks in this workspace",
      request: {
        params: OrgParams,
        query: z.object({ agentId: z.uuid().optional() }),
      },
      responses: { 200: json(z.object({ tasks: z.array(TaughtTask) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { agentId } = c.req.valid("query");
      const tasks = await listTaughtTasks(db, c.get("user").id, orgId, { agentId });
      return c.json({ tasks }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/taught-tasks",
      tags,
      security,
      summary: "Save a recorded browser task (secrets are stripped and never stored)",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: z.string().min(1).max(120),
            slug: z.string().max(64).optional(),
            description: z.string().max(500).optional(),
            agentId: z.uuid(),
            startUrl: z.string().max(2048).nullable().optional(),
            steps: z.array(TaughtTaskStep).min(1).max(80),
            inputs: z.array(TaughtTaskInput).optional(),
          }),
        ),
      },
      responses: { 201: json(TaughtTask, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const created = await createTaughtTask(db, c.get("user").id, orgId, c.req.valid("json"));
      return c.json(created, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/taught-tasks/{slugOrId}",
      tags,
      security,
      summary: "Get a taught task and its recent runs",
      request: { params: TaskParams },
      responses: { 200: json(z.object({ task: TaughtTask, runs: z.array(TaughtTaskRun) })), ...errors },
    }),
    async (c) => {
      const { orgId, slugOrId } = c.req.valid("param");
      return c.json(await getTaughtTask(db, c.get("user").id, orgId, slugOrId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/taught-tasks/{slugOrId}",
      tags,
      security,
      summary: "Update a taught task",
      request: {
        params: TaskParams,
        body: body(
          z.object({
            name: z.string().min(1).max(120).optional(),
            description: z.string().max(500).optional(),
            steps: z.array(TaughtTaskStep).min(1).max(80).optional(),
            inputs: z.array(TaughtTaskInput).optional(),
          }),
        ),
      },
      responses: { 200: json(TaughtTask), ...errors },
    }),
    async (c) => {
      const { orgId, slugOrId } = c.req.valid("param");
      const updated = await updateTaughtTask(db, c.get("user").id, orgId, slugOrId, c.req.valid("json"));
      return c.json(updated, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/taught-tasks/{slugOrId}",
      tags,
      security,
      summary: "Delete a taught task",
      request: { params: TaskParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, slugOrId } = c.req.valid("param");
      await deleteTaughtTask(db, c.get("user").id, orgId, slugOrId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/taught-tasks/{slug}/run",
      tags,
      security,
      summary: "Replay a taught task with other values and zero model calls",
      request: {
        params: SlugParams,
        body: body(
          z.object({
            inputs: z.record(z.string(), z.union([z.string(), z.boolean()])).optional(),
            secrets: z.record(z.string(), z.string()).optional(),
            agentId: z.uuid().optional(),
            channelId: z.uuid().nullable().optional(),
            threadId: z.uuid().nullable().optional(),
          }),
        ),
      },
      responses: { 200: json(z.object({ run: TaughtTaskRun, text: z.string() })), ...errors },
    }),
    async (c) => {
      const { orgId, slug } = c.req.valid("param");
      const input = c.req.valid("json");
      const outcome = await runTaughtTask(taskDeps, {
        orgId,
        slugOrId: slug,
        triggeredBy: "person",
        userId: c.get("user").id,
        agentId: input.agentId,
        inputs: input.inputs,
        secrets: input.secrets,
        channelId: input.channelId ?? null,
        threadId: input.threadId ?? null,
      });
      return c.json(outcome, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/taught-tasks/{slug}/card",
      tags,
      security,
      summary: "Post an interactive taught task card into a conversation",
      request: {
        params: SlugParams,
        body: body(
          z.object({
            channelId: z.uuid(),
            threadId: z.uuid().nullable().optional(),
          }),
        ),
      },
      responses: { 201: json(z.object({ messageId: z.uuid() }), "Posted"), ...errors },
    }),
    async (c) => {
      const { orgId, slug } = c.req.valid("param");
      const { channelId, threadId } = c.req.valid("json");
      const msg = await postTaughtTaskCard(
        { db, pubsub: adapters.pubsub },
        c.get("user").id,
        orgId,
        slug,
        channelId,
        threadId ?? null,
      );
      return c.json({ messageId: msg.id }, 201);
    },
  );

  return app;
}
