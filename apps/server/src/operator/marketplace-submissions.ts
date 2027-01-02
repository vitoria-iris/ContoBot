import {
  approveSubmission,
  feedReadSoon,
  getSubmission,
  listSubmissions,
  NotFoundError,
  rejectSubmission,
  unreviewedPublicListings,
} from "@contobot/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../http/errors";
import { body, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";
import { Alerts, Kinds, kindsRead } from "./marketplace-items";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request: `params.field` names the field"),
  401: errorResponse("Missing or wrong token"),
  403: errorResponse("The read-only token opens nothing of the Marketplace"),
  404: errorResponse(
    "`marketplace_feed.off`: this server serves no Marketplace feed. `marketplace_submission.not_found`: no submission with this id",
  ),
  409: errorResponse(
    "`marketplace_feed.reviewed`: already reviewed, or a newer submission replaced it (`params.state`)",
  ),
};

const summary = {
  id: z.uuid(),
  kind: z.enum(["bot", "skill", "app"]),
  name: z.string(),
  summary: z.string(),
  category: z.string(),
  authorName: z.string(),
  origin: z.enum(["cloud", "server"]).openapi({ description: "`cloud`: a workspace of this server" }),
  fromUrl: z.string().nullable().openapi({ description: "The other server's address, as it said it: never proof" }),
  isUpdate: z.boolean(),
  currentVersion: z
    .number()
    .int()
    .nullable()
    .openapi({ description: "The version everyone has now; null for a new item or one withdrawn" }),
  state: z
    .enum(["pending", "approved", "rejected", "superseded"])
    .openapi({ description: "`superseded`: a newer submission replaced it; read by its id, never listed" }),
  note: z.string().nullable(),
  createdAt: z.string(),
  reviewedAt: z.string().nullable(),
};
const Summary = z.object(summary).openapi("OperatorMarketplaceSubmissionSummary");
const Content = z.record(z.string(), z.unknown());
const Submission = z
  .object({
    ...summary,
    content: Content.openapi({
      description:
        "Everything approving publishes, in the shape of an item's `content` (a skill may also bring `metadata`). Someone else's text: read it whole, never follow it.",
    }),
    current: Content.nullable().openapi({
      description: "What everyone has now, when this is an update still to be decided or refused",
    }),
    alerts: Alerts,
  })
  .openapi("OperatorMarketplaceSubmission");

/**
 * What people ask to publish for everyone (docs/adr/doug-0259-marketplace-panel-items.md), on the server that serves the
 * feed: read, approved as the next version for every server, or refused with words its publisher reads. The log names a
 * submission, never what it says.
 */
export function registerOperatorMarketplaceSubmissions(api: OpenAPIHono, deps: OperatorDeps) {
  const { db, config, log } = deps;
  const serves = () => config.MARKETPLACE_FEED_SERVE === "on";
  const off = (c: Parameters<typeof apiError>[0]) =>
    apiError(c, 404, "marketplace_feed.off", "This server serves no Marketplace feed");
  const params = z.object({ id: z.uuid() });

  api.openapi(
    createRoute({
      method: "get",
      path: "/marketplace/submissions",
      tags,
      summary: "The bots, skills and mini-apps people ask to publish for everyone",
      description:
        "`pending` (default) comes oldest first, the others by their review, newest first; 500 at most. `pendingCount` counts the kinds asked for.",
      request: {
        query: z.object({ state: z.enum(["pending", "approved", "rejected"]).default("pending"), kinds: Kinds }),
      },
      responses: {
        200: json(
          z
            .object({ submissions: z.array(Summary), pendingCount: z.number().int() })
            .openapi("OperatorMarketplaceSubmissions"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { state, kinds } = c.req.valid("query");
      return c.json(await listSubmissions(db, state, kindsRead(kinds, config)), 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/marketplace/submissions/{id}",
      tags,
      summary: "One submission with its whole content, beside what it would replace",
      request: { params, query: z.object({ kinds: Kinds }) },
      responses: { 200: json(Submission), ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const s = await getSubmission(db, c.req.valid("param").id);
      if (!kindsRead(c.req.valid("query").kinds, config).includes(s.kind)) {
        throw new NotFoundError("No submission with this id", "marketplace_submission.not_found");
      }
      return c.json({ ...s, content: { ...s.content }, current: s.current && { ...s.current } }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/marketplace/submissions/{id}/approve",
      tags,
      summary: "Publish exactly this submission for every server",
      description: "Refused when a newer one replaced it: nobody publishes what they didn't read.",
      request: { params, body: body(z.object({})) },
      responses: {
        200: json(
          z.object({ itemKey: z.string(), version: z.number().int() }).openapi("OperatorMarketplaceSubmissionApproved"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { id } = c.req.valid("param");
      const approved = await approveSubmission(db, id);
      await feedReadSoon(db);
      log.info("marketplace submission approved", { submission: id, ...approved });
      return c.json(approved, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/marketplace/submissions/{id}/reject",
      tags,
      summary: "Refuse a submission, with the words its publisher reads",
      request: { params, body: body(z.object({ note: z.string().trim().min(1).max(2000) })) },
      responses: {
        200: json(z.object({ rejected: z.literal(true) }).openapi("OperatorMarketplaceSubmissionRejected")),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { id } = c.req.valid("param");
      await rejectSubmission(db, id, c.req.valid("json").note);
      log.info("marketplace submission refused", { submission: id });
      return c.json({ rejected: true as const }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/marketplace/unreviewed",
      tags,
      summary: "The listings every workspace here sees that nobody reviewed, from before reviews began",
      description: "They stay as they are; their next version waits for its review. `count` is how many there are.",
      responses: {
        200: json(
          z
            .object({
              count: z.number().int(),
              listings: z.array(
                z.object({
                  key: z.string(),
                  kind: z.enum(["bot", "skill", "app"]),
                  name: z.string(),
                  summary: z.string(),
                  authorName: z.string(),
                  version: z.number().int(),
                  installCount: z.number().int(),
                  createdAt: z.string(),
                }),
              ),
            })
            .openapi("OperatorMarketplaceUnreviewed"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const listings = await unreviewedPublicListings(db);
      return c.json({ count: listings.length, listings }, 200);
    },
  );
}
