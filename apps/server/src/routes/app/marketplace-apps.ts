import {
  DATA_ALERT_KINDS,
  FEED_LIMITS,
  getMarketplaceApp,
  installMarketplaceApp,
  LOCAL_APP_NAME_MAX,
  MARKETPLACE_CATEGORIES,
  type MarketplaceAppsDeps,
  previewAppPublish,
  publishApp,
  unpublishApp,
  updateMarketplaceApp,
} from "@contobot/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError } from "../../http/errors";
import { marketplaceFeedSourceOf } from "../../marketplace-feed";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";
import { AppParams, LocalAppSchema, LocalAppSubmission } from "./local-apps";
import { MarketplaceAppView } from "./marketplace";

/**
 * Mini-apps in the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md): looked at and added as a copy, updated by
 * choice, and a workspace's own sent to the review once its author saw and confirmed the page. All of it 404
 * `local_apps.off` on a server without mini-apps (`LOCAL_APPS`).
 */
const tags = ["Marketplace"];

const ItemParams = OrgParams.extend({ itemId: z.string().min(1).max(120) });
const Version = z.number().int().min(1).openapi({ description: "The version the person looked at" });

const MarketplaceAppPage = MarketplaceAppView.extend({
  html: z.string(),
  canInstall: z.boolean().openapi({ description: "This person may add a copy for themselves" }),
  canUpdate: z.boolean().openapi({ description: "There is a newer version, and they may give it to the copy here" }),
  canShare: z.boolean().openapi({ description: "They may add it for everyone in the workspace" }),
}).openapi("MarketplaceAppPage");

const Preview = z
  .object({
    appId: z.string(),
    rev: z.number().int(),
    html: z.string(),
    savesData: z.boolean(),
    pageHash: z.string().openapi({ description: "Names exactly this page: sent back with the confirmation" }),
    alerts: z.array(
      z.object({ kind: z.enum(DATA_ALERT_KINDS), count: z.number().int(), examples: z.array(z.string()) }),
    ),
    card: z.object({
      name: z.string(),
      summary: z.string(),
      description: z.string(),
      category: z.string(),
      tags: z.array(z.string()),
      authorName: z.string(),
    }),
    submission: LocalAppSubmission.nullable(),
  })
  .openapi("MarketplaceAppPublishPreview");

export function marketplaceAppRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.use("/organizations/:orgId/marketplace/apps/*", async (c, next) =>
    deps.config.LOCAL_APPS ? next() : apiError(c, 404, "local_apps.off", "Mini-apps are disabled on this server"),
  );
  app.use("/organizations/:orgId/local-apps/:appId/marketplace/*", async (c, next) =>
    deps.config.LOCAL_APPS ? next() : apiError(c, 404, "local_apps.off", "Mini-apps are disabled on this server"),
  );

  const feed = marketplaceFeedSourceOf(deps.config, deps.extras?.marketplaceFeedFetch);
  const appsDeps = (): MarketplaceAppsDeps => ({
    db: deps.db,
    pubsub: deps.adapters.pubsub,
    artifacts: deps.extras?.artifacts,
    feed,
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/marketplace/apps/{itemId}",
      tags,
      security,
      summary: "One Marketplace mini-app with its page, to be looked at before it is added",
      request: { params: ItemParams },
      responses: { 200: json(MarketplaceAppPage), ...errors },
    }),
    async (c) => {
      const { orgId, itemId } = c.req.valid("param");
      c.header("cache-control", "private, no-store");
      return c.json(await getMarketplaceApp(appsDeps(), c.get("user").id, orgId, itemId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/marketplace/apps/{itemId}/install",
      tags,
      security,
      summary: "Add a copy of a Marketplace mini-app to the workspace",
      description:
        "`shared`: everyone in the workspace sees it, and it takes `manage_agents`; else only who adds it. 409 `marketplace_app.changed` when the version isn't the one looked at; a copy already there is given back with 200.",
      request: { params: ItemParams, body: body(z.object({ shared: z.boolean(), version: Version })) },
      responses: {
        200: json(z.object({ app: LocalAppSchema, created: z.literal(false) }), "Already there"),
        201: json(z.object({ app: LocalAppSchema, created: z.literal(true) }), "Added"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, itemId } = c.req.valid("param");
      const done = await installMarketplaceApp(appsDeps(), c.get("user").id, orgId, itemId, c.req.valid("json"));
      if (done.created) return c.json({ app: done.app, created: true as const }, 201);
      return c.json({ app: done.app, created: false as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/local-apps/{appId}/marketplace/update",
      tags,
      security,
      summary: "Give an installed mini-app the Marketplace's current version",
      request: { params: AppParams, body: body(z.object({ version: Version })) },
      responses: { 200: json(z.object({ app: LocalAppSchema })), ...errors },
    }),
    async (c) => {
      const { orgId, appId } = c.req.valid("param");
      const item = await updateMarketplaceApp(appsDeps(), c.get("user").id, orgId, appId, c.req.valid("json"));
      return c.json({ app: item }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/local-apps/{appId}/marketplace/preview",
      tags,
      security,
      summary: "The page a mini-app would make public, with what it seems to hold of people's data",
      request: { params: AppParams },
      responses: { 200: json(Preview), ...errors },
    }),
    async (c) => {
      const { orgId, appId } = c.req.valid("param");
      c.header("cache-control", "private, no-store");
      return c.json(await previewAppPublish(appsDeps(), c.get("user").id, orgId, appId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/local-apps/{appId}/marketplace/submission",
      tags,
      security,
      summary: "Send a mini-app to the Marketplace's review",
      description:
        "Only the page its author confirmed (`pageHash`) and its card. Nobody else sees it before a person approves it.",
      request: {
        params: AppParams,
        body: body(
          z.object({
            confirmedPublic: z
              .literal(true)
              .openapi({ description: "The author saw the page and that it becomes public" }),
            pageHash: z.string().regex(/^[0-9a-f]{64}$/),
            name: z.string().trim().min(1).max(LOCAL_APP_NAME_MAX),
            summary: z.string().trim().min(1).max(FEED_LIMITS.summary),
            description: z.string().trim().max(FEED_LIMITS.description).optional(),
            category: z.enum(MARKETPLACE_CATEGORIES).optional(),
            tags: z.array(z.string().max(32)).max(10).optional(),
            authorName: z.string().trim().max(FEED_LIMITS.authorName).optional(),
          }),
        ),
      },
      responses: { 200: json(z.object({ app: LocalAppSchema })), ...errors },
    }),
    async (c) => {
      const { orgId, appId } = c.req.valid("param");
      const { confirmedPublic: _, ...input } = c.req.valid("json");
      return c.json({ app: await publishApp(appsDeps(), c.get("user").id, orgId, appId, input) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/local-apps/{appId}/marketplace/submission",
      tags,
      security,
      summary: "Take a mini-app back from the Marketplace, waiting or published; copies already added stay",
      request: { params: AppParams },
      responses: { 200: json(z.object({ app: LocalAppSchema })), ...errors },
    }),
    async (c) => {
      const { orgId, appId } = c.req.valid("param");
      return c.json({ app: await unpublishApp(appsDeps(), c.get("user").id, orgId, appId) }, 200);
    },
  );

  return app;
}
