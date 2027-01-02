import { categoryName, marketplaceWords } from "@contobot/client/lib/marketplace-words";
import {
  AGENT_LOOK,
  createPanelItem,
  DATA_ALERT_KINDS,
  deletePanelItem,
  FEED_LIMITS,
  getPanelItem,
  HANDLE_PATTERN,
  listPanelItems,
  MARKETPLACE_CATEGORIES,
  type MarketplaceKind,
  NotFoundError,
  type PanelContent,
  SKILL_NAME,
  setPanelItemState,
  updatePanelItem,
  ValidationError,
} from "@contobot/engine";
import { isRetiredModel, listedModels } from "@contobot/providers";
import { isIdHandle } from "@contobot/ui/names";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { apiError, errorResponse, issueParams } from "../http/errors";
import { body, json } from "../routes/app/context";
import type { OperatorDeps } from "./app";

const tags = ["Operator"];
const errors = {
  400: errorResponse("Invalid request: `message` and `params.field` name the field"),
  401: errorResponse("Missing or wrong token"),
  403: errorResponse("The read-only token opens nothing of the Marketplace"),
  404: errorResponse(
    "`marketplace_feed.off`: this server serves no Marketplace feed. `marketplace_item.not_found`: no item with this key, or a mini-app the request didn't ask for. `local_apps.off`: this server has no mini-apps",
  ),
  409: errorResponse(
    "`marketplace_item.builtin`: built in, read only. `marketplace_item.stale`: saved by someone else since (`params.revision`). `marketplace_item.taken`: another item has this handle or slug (`params.field`). `marketplace_item.published`: once published, never a draft again. `marketplace_item.not_draft`: only a draft never published is deleted. `marketplace_item.community`: someone else's, only its state changes",
  ),
};

const Kind = z.enum(["bot", "skill", "app"]);

/**
 * The kinds a reader knows. Without it, bots and skills alone, as before mini-apps
 * (docs/adr/doug-0263-marketplace-mini-apps.md): a panel that has no screen for one never gets one.
 */
export const Kinds = z
  .string()
  .max(60)
  .optional()
  .transform((raw, ctx): MarketplaceKind[] => {
    const asked = [...new Set((raw ?? "bot,skill").split(",").map((k) => k.trim()))];
    const kinds = asked.filter((k): k is MarketplaceKind => Kind.options.some((o) => o === k));
    if (kinds.length !== asked.length) ctx.addIssue({ code: "custom", message: "One or more of bot, skill, app" });
    return kinds;
  })
  .openapi({
    type: "string",
    description:
      "The kinds to read, by comma: `bot,skill,app`. Without it, `bot,skill`: mini-apps come only to who asks for them, and never where the server has none (`LOCAL_APPS`).",
    example: "bot,skill,app",
  });

/** What was asked for and this server has. */
export const kindsRead = (asked: readonly MarketplaceKind[], config: OperatorDeps["config"]) =>
  config.LOCAL_APPS ? asked : asked.filter((k) => k !== "app");

/** What a mini-app's page seems to hold of people's data. */
export const Alerts = z
  .array(
    z.object({
      kind: z.enum(DATA_ALERT_KINDS),
      count: z.number().int().openapi({ description: "How many different ones" }),
      examples: z.array(z.string()).openapi({ description: "The first ones, as they are in the page" }),
    }),
  )
  .optional()
  .openapi({
    description:
      "Only for `app`: what its page or its code seems to hold of people's data. Empty: nothing found, which proves nothing. Read the page whole.",
  });
const Audience = z.enum(["all", "cloud"]).openapi({
  description:
    "`all`: every ContoBot server, through the feed. `cloud`: only this server's workspaces; never in the feed, a link or a public page.",
});
/** The `revision` the writer last read: 409 `marketplace_item.stale` when it moved. */
const Revision = z.number().int().min(1);
const State = z.enum(["draft", "live", "withdrawn"]);

const line = (max: number) => z.string().trim().min(1).max(max);
/** A longer text, kept as it was written. */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => s.trim().length > 0, "Required");

const common = {
  summary: z.string().trim().max(FEED_LIMITS.summary).default(""),
  description: z.string().trim().max(FEED_LIMITS.description).default(""),
  category: z.enum(MARKETPLACE_CATEGORIES),
  tags: z.array(line(32)).max(10).default([]),
};

const SkillSlug = z
  .string()
  .max(64)
  .regex(SKILL_NAME, "Lowercase letters, numbers and single hyphens, such as `fechamento-mensal`");

const SuggestedModel = z
  .object({
    provider: line(FEED_LIMITS.modelId).nullable().default(null),
    model: line(FEED_LIMITS.modelId).nullable().default(null),
    label: line(FEED_LIMITS.modelLabel),
    reason: z
      .string()
      .trim()
      .max(FEED_LIMITS.modelReason)
      .nullable()
      .default(null)
      .transform((r) => r || null),
  })
  .openapi("OperatorMarketplaceSuggestedModel", {
    description:
      "The AI the item was made for. Words for whoever adds it: the new agent keeps the workspace's default model.",
  });

const Appearance = z.object({
  color: z.union([z.enum(AGENT_LOOK.colors), z.string().regex(/^#[0-9a-f]{6}$/i, "A color such as #2f6fed")]),
  eyes: z.enum(AGENT_LOOK.eyes),
  accessory: z.enum(AGENT_LOOK.accessories).default("none"),
  shape: z.enum(AGENT_LOOK.shapes).optional(),
});

const Knowledge = z.object({
  kind: z.enum(["rule", "lesson", "fact", "preference", "note"]),
  title: line(200),
  content: text(FEED_LIMITS.knowledgeText),
  pinned: z.boolean().optional(),
});

const BundledSkill = z.object({
  slug: SkillSlug,
  name: line(FEED_LIMITS.name),
  description: line(1024),
  body: text(FEED_LIMITS.body),
});

const BotContent = z
  .object({
    name: line(80),
    ...common,
    handle: z
      .string()
      .regex(HANDLE_PATTERN, "2 to 32 lowercase letters, numbers, hyphens or underscores")
      .refine((h) => !isIdHandle(h), "Looks like an id: use a name"),
    role: line(200),
    instructions: text(50_000),
    appearance: Appearance.nullable().default(null),
    knowledge: z.array(Knowledge).max(FEED_LIMITS.knowledge).default([]),
    skills: z
      .array(BundledSkill)
      .max(FEED_LIMITS.skills)
      .default([])
      .refine((all) => new Set(all.map((s) => s.slug)).size === all.length, "Two skills have the same slug"),
    suggestedModel: SuggestedModel.nullable().default(null),
  })
  .openapi("OperatorMarketplaceBotContent");

const SkillContent = z
  .object({
    name: line(FEED_LIMITS.name),
    ...common,
    slug: SkillSlug,
    skillDescription: line(1024),
    body: text(FEED_LIMITS.body),
    suggestedModel: z.null().default(null),
  })
  .openapi("OperatorMarketplaceSkillContent");

const AppContent = z
  .object({
    name: line(80),
    ...common,
    html: text(FEED_LIMITS.html).openapi({
      description: "The page whole, 512 KB at most. Shown to anyone, only inside a sandboxed frame with no network.",
    }),
    uses: z
      .array(z.string().max(200))
      .max(32)
      .default([])
      .openapi({ description: '`["state"]` when it keeps values for each person. Any connected service is refused.' }),
    suggestedModel: z.null().default(null),
  })
  .openapi("OperatorMarketplaceAppContent");

/** The document names every shape; `readContent` checks the one of the item's kind, so a 400 names its field. */
const ContentInput = z.record(z.string(), z.unknown()).openapi("OperatorMarketplaceContentInput", {
  description:
    "An `OperatorMarketplaceBotContent`, an `OperatorMarketplaceSkillContent` or an `OperatorMarketplaceAppContent`, by the item's `kind`.",
});

const summary = {
  key: z.string().openapi({ example: "feed-01941f29-7c00-7aaa-8000-3b1f0c9d2e11" }),
  source: z.enum(["builtin", "panel", "community"]),
  editable: z.boolean(),
  kind: Kind,
  name: z.string(),
  summary: z.string(),
  category: z.string(),
  authorName: z.string(),
  audience: Audience,
  state: State,
  version: z.number().int().openapi({ description: "What servers have; 0 until first published" }),
  revision: z.number().int().openapi({ description: "Up by one on every save: send it back as `expectedRevision`" }),
  installCount: z.number().int().openapi({ description: "Installs on this server; others never report theirs" }),
  suggestedModel: z
    .object({
      provider: z.string().nullable(),
      model: z.string().nullable(),
      label: z.string(),
      reason: z.string().nullable(),
    })
    .nullable(),
  updatedAt: z.string().nullable().openapi({ description: "Null for a built-in item" }),
};
const Summary = z.object(summary).openapi("OperatorMarketplaceItemSummary");
/** As read: a built-in item may hold what the input refuses, such as an accessory no longer offered. */
const Item = z
  .object({
    ...summary,
    content: z.record(z.string(), z.unknown()).openapi({
      description:
        "An `OperatorMarketplaceBotContent`, an `OperatorMarketplaceSkillContent` or an `OperatorMarketplaceAppContent`, by `kind`",
    }),
    alerts: Alerts,
  })
  .openapi("OperatorMarketplaceItem");

function readContent(kind: MarketplaceKind, raw: unknown): PanelContent {
  const shape = { bot: BotContent, skill: SkillContent, app: AppContent }[kind];
  const read = shape.safeParse(raw);
  if (read.success) return read.data;
  const issues = read.error.issues.map((i) => ({ ...i, path: ["content", ...i.path] }));
  const { max, ...params } = issueParams(issues[0]) ?? { field: "content", issue: "invalid" };
  throw new ValidationError(
    issues.map((i) => `${i.path.map(String).join(".")}: ${i.message}`).join(". "),
    "invalid_request",
    max === undefined ? params : { ...params, max },
  );
}

/**
 * The Marketplace items this server's operator makes (docs/adr/doug-0259-marketplace-panel-items.md), on the server that
 * serves the feed (`MARKETPLACE_FEED_SERVE`): for every ContoBot server or for this one's workspaces alone, with the
 * built-in catalog read only beside them. These answers are content, so the read-only token opens none of them.
 * The log names an item, never what it says.
 */
export function registerOperatorMarketplaceItems(api: OpenAPIHono, deps: OperatorDeps) {
  const { db, config, log } = deps;
  const serves = () => config.MARKETPLACE_FEED_SERVE === "on";
  const off = (c: Parameters<typeof apiError>[0]) =>
    apiError(c, 404, "marketplace_feed.off", "This server serves no Marketplace feed");
  // The registry holds the contents by name, though each request names only the generic one.
  api.openAPIRegistry.register("OperatorMarketplaceBotContent", BotContent);
  api.openAPIRegistry.register("OperatorMarketplaceSkillContent", SkillContent);
  api.openAPIRegistry.register("OperatorMarketplaceAppContent", AppContent);
  const has = (kind: MarketplaceKind) => kind !== "app" || config.LOCAL_APPS;
  const noApps = (c: Parameters<typeof apiError>[0]) =>
    apiError(c, 404, "local_apps.off", "This server has no mini-apps");
  const params = z.object({ key: z.string().min(1).max(200) });

  api.openapi(
    createRoute({
      method: "get",
      path: "/marketplace/options",
      tags,
      summary: "The categories and the models an item may name, in Brazilian Portuguese",
      responses: {
        200: json(
          z
            .object({
              categories: z.array(z.object({ id: z.string(), label: z.string() })),
              kinds: z.array(Kind).openapi({
                description: "The kinds this server takes: `app` only where it has mini-apps",
              }),
              models: z.array(z.object({ provider: z.string(), model: z.string(), label: z.string() })),
            })
            .openapi("OperatorMarketplaceOptions"),
        ),
        ...errors,
      },
    }),
    (c) => {
      if (!serves()) return off(c);
      const words = marketplaceWords("pt-BR");
      return c.json(
        {
          categories: MARKETPLACE_CATEGORIES.map((id) => ({ id, label: categoryName(words, id) })),
          kinds: Kind.options.filter(has),
          models: listedModels()
            .filter(([id, info]) => info.pick !== false && !isRetiredModel(id))
            .map(([model, info]) => ({ provider: info.provider, model, label: info.label })),
        },
        200,
      );
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/marketplace/items",
      tags,
      summary:
        "The operator's Marketplace items and the approved ones others sent, newest change first, then the built-in ones",
      request: { query: z.object({ kinds: Kinds }) },
      responses: { 200: json(z.object({ items: z.array(Summary) }).openapi("OperatorMarketplaceItems")), ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      return c.json({ items: await listPanelItems(db, kindsRead(c.req.valid("query").kinds, config)) }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/marketplace/items/{key}",
      tags,
      summary: "One Marketplace item with its whole content",
      request: { params, query: z.object({ kinds: Kinds }) },
      responses: { 200: json(Item), ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const item = await getPanelItem(db, c.req.valid("param").key);
      if (!kindsRead(c.req.valid("query").kinds, config).includes(item.kind)) {
        throw new NotFoundError("No Marketplace item with this key", "marketplace_item.not_found");
      }
      return c.json({ ...item, content: { ...item.content } }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/marketplace/items",
      tags,
      summary: "Make a Marketplace item, signed ContoBot",
      description: "`live` is out at once; `draft` is seen here alone.",
      request: {
        body: body(
          z
            .object({ kind: Kind, audience: Audience, state: z.enum(["draft", "live"]), content: ContentInput })
            .openapi("OperatorMarketplaceItemNew"),
        ),
      },
      responses: { 201: json(Item, "Made"), ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { kind, audience, state, content } = c.req.valid("json");
      if (!has(kind)) return noApps(c);
      const item = await createPanelItem(db, { audience, state, content: readContent(kind, content) });
      log.info("marketplace item made", { key: item.key, kind, audience, state });
      return c.json({ ...item, content: { ...item.content } }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/marketplace/items/{key}",
      tags,
      summary: "Save a Marketplace item whole",
      description:
        "Live, a changed content is out at once as the next `version`; a change of `audience` alone makes none. From `all` to `cloud` it leaves the feed at its next read, and what was installed stays.",
      request: {
        params,
        body: body(
          z
            .object({ expectedRevision: Revision, audience: Audience, content: ContentInput })
            .openapi("OperatorMarketplaceItemEdit"),
        ),
      },
      responses: { 200: json(Item), ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { key } = c.req.valid("param");
      const { expectedRevision, audience, content } = c.req.valid("json");
      // The stored item's kind decides which content this is, and a built-in or unknown key answers before its fields do.
      const { kind } = await getPanelItem(db, key);
      if (!has(kind)) return noApps(c);
      const builtin = !key.startsWith("feed-");
      const item = await updatePanelItem(db, key, {
        expectedRevision,
        audience,
        content: builtin ? (content as unknown as PanelContent) : readContent(kind, content),
      });
      log.info("marketplace item saved", { key, audience, state: item.state, version: item.version });
      return c.json({ ...item, content: { ...item.content } }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/marketplace/items/{key}/state",
      tags,
      summary: "Publish a Marketplace item, withdraw it, or put one never published back to a draft",
      description: "Withdrawn, it leaves every Marketplace at the next read; nothing installed is deleted.",
      request: {
        params,
        body: body(
          z
            .object({
              state: State,
              expectedRevision: Revision.optional(),
            })
            .openapi("OperatorMarketplaceItemStateEdit"),
        ),
      },
      responses: { 200: json(Item), ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { key } = c.req.valid("param");
      const { state, expectedRevision } = c.req.valid("json");
      const item = await setPanelItemState(db, key, state, expectedRevision);
      log.info("marketplace item state", { key, state: item.state, audience: item.audience, version: item.version });
      return c.json({ ...item, content: { ...item.content } }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "delete",
      path: "/marketplace/items/{key}",
      tags,
      summary: "Delete a draft that was never published",
      request: {
        params,
        query: z.object({ expectedRevision: z.coerce.number().int().min(1).optional() }),
      },
      responses: { 204: { description: "Deleted" }, ...errors },
    }),
    async (c) => {
      if (!serves()) return off(c);
      const { key } = c.req.valid("param");
      await deletePanelItem(db, key, c.req.valid("query").expectedRevision);
      log.info("marketplace item deleted", { key });
      return c.body(null, 204);
    },
  );
}
