import type { RateLimiter } from "@contobot/adapters";
import type { Database } from "@contobot/db";
import {
  appBody,
  buildAppsBody,
  buildFeedBody,
  FEED_LIMITS,
  type FeedReview,
  feedLinkBody,
  feedStamp,
  feedSubmissionStatus,
  receiveFeedSubmission,
  reportFeedItem,
  SHARE_ID_PATTERN,
  type SignedMarketplaceFeed,
  signApp,
  signApps,
  signFeed,
  signFeedLink,
  TooManyError,
  UUID_RE,
  ValidationError,
  withdrawOwnFeedItem,
} from "@contobot/engine";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import type { Logger } from "../logger";

/** Submissions a sending address may make: a listing is sent once, then once per version. */
const SUBMISSIONS_PER_IP_DAY = { limit: 30, windowMs: 24 * 3600_000 };
const SUBMISSIONS_PER_IP_MINUTE = { limit: 5, windowMs: 60_000 };
/** Status asks: a server asks once an hour per listing waiting for review. */
const STATUS_PER_IP_MINUTE = { limit: 120, windowMs: 60_000 };
/** Links read, per address: each server reads a link it keeps once an hour, a person's page once per visit. */
const LINKS_PER_IP_MINUTE = { limit: 300, windowMs: 60_000 };
/** Mini-apps' pages read, per address: a server reads one when a person there opens it. */
const APPS_PER_IP_MINUTE = { limit: 120, windowMs: 60_000 };
/** Reports from one address, an hour. */
const REPORTS_PER_IP_HOUR = { limit: 10, windowMs: 60 * 60_000 };
/** While nothing changed (`feedStamp`), the signed feed is built at most this often; every server reads it once an hour. */
const FEED_CACHE_MS = 60_000;

export interface MarketplaceFeedRouteDeps {
  db: Database;
  /** `MARKETPLACE_FEED_SIGNING_KEY`; absent: the feed answers 503 `feed_unsigned`. */
  signingKey: string | undefined;
  rateLimiter: RateLimiter;
  /** `MARKETPLACE_FEED_REVIEW`: `auto` puts a submission that passes its checks live at once. */
  review?: FeedReview;
  /** `LOCAL_APPS`: without, this site has no mini-apps (404) and takes none. */
  apps?: boolean;
  trustedProxies?: readonly string[];
  log?: Logger;
}

const tooLarge = (c: Context) =>
  apiError(c, 413, "too_large", `The request is too large (max ${FEED_LIMITS.submissionBytes} bytes)`);

/**
 * The Marketplace feed for every other server (docs/adr/doug-0151-marketplace-feed.md), mounted at
 * `/api/marketplace-feed/v1` only with `MARKETPLACE_FEED_SERVE=on`: ContoBot's own site. Public, JSON, no session:
 *
 * - `GET feed`: the approved items, signed (`{body, signature, keyId}`; the signature covers the body's bytes).
 *   Never an item the operator keeps to this server (docs/adr/doug-0259-marketplace-panel-items.md).
 * - `GET apps`: the approved mini-apps without their pages, signed apart from the feed, which never names one, so that
 *   servers from before them read the same feed (docs/adr/doug-0263-marketplace-mini-apps.md). `GET apps/{id}`: one
 *   whole, signed; 404 when it isn't there, was withdrawn or is this server's alone.
 * - `POST submissions {key, content, fromUrl?}`: a listing into the feed (live at once with `review: "auto"`) or the
 *   review queue; 202 with where it stands.
 * - `POST submissions/status {key}`: where a key's last submission stands; 404 when it sent none.
 * - `POST submissions/withdraw {key}`: the publisher ends its link (an unlisted item); 204 either way.
 * - `GET links/{shareId}`: one live item through its public link, listed or not, signed like the feed (addendum
 *   2026-12-10); 404 when the link is wrong or withdrawn.
 * - `POST links/{shareId}/report`: somebody reported it from its page; counted for the operator.
 *
 * Review, and withdrawing a live item, happen in the operator API (`/api/operator/v1/review/marketplace-feed/*`).
 */
export function marketplaceFeedRoutes(deps: MarketplaceFeedRouteDeps) {
  const app = new Hono();
  const { db, rateLimiter, trustedProxies, log } = deps;
  const cache = new Map<"feed" | "apps", { at: number; stamp: string; signed: SignedMarketplaceFeed }>();

  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("access-control-allow-origin", "*");
  });
  app.use(
    "*",
    bodyLimit({
      maxSize: (deps.apps ? FEED_LIMITS.appSubmissionBytes : FEED_LIMITS.submissionBytes) + 4096,
      onError: tooLarge,
    }),
  );

  const limited = async (c: Context, name: string, rule: { limit: number; windowMs: number }) => {
    const ip = requestLimitIp(c.req.raw.headers, trustedProxies);
    const result = await rateLimiter.consume(`marketplace-feed:${name}:${ip}`, rule);
    return !result.allowed;
  };

  const unsigned = (c: Context) => apiError(c, 503, "feed_unsigned", "This server has no key to sign the feed with");

  /** What every server reads once an hour, signed again only when something changed or a minute went by. */
  const signedCopy = async (c: Context, name: "feed" | "apps", sign: (now: Date) => Promise<SignedMarketplaceFeed>) => {
    const now = Date.now();
    const stamp = await feedStamp(db);
    let copy = cache.get(name);
    if (!copy || copy.stamp !== stamp || now - copy.at > FEED_CACHE_MS) {
      copy = { at: now, stamp, signed: await sign(new Date(now)) };
      cache.set(name, copy);
    }
    // Nothing between here and a server keeps an item that was taken out a second ago.
    c.header("cache-control", "no-store");
    return c.json(copy.signed, 200);
  };

  app.get("/feed", async (c) => {
    const key = deps.signingKey;
    if (!key) return unsigned(c);
    return signedCopy(c, "feed", async (now) => signFeed(await buildFeedBody(db, now), key));
  });

  const noApp = (c: Context) => apiError(c, 404, "marketplace_app.gone", "There is no such mini-app");

  app.get("/apps", async (c) => {
    if (!deps.apps) return noApp(c);
    const key = deps.signingKey;
    if (!key) return unsigned(c);
    return signedCopy(c, "apps", async (now) => signApps(await buildAppsBody(db, now), key));
  });

  app.get("/apps/:id{[0-9a-f-]{36}}", async (c) => {
    if (!deps.apps) return noApp(c);
    if (!deps.signingKey) return unsigned(c);
    if (await limited(c, "apps", APPS_PER_IP_MINUTE)) {
      return apiError(c, 429, "rate_limited", "Too many requests from this address: try again later");
    }
    const id = c.req.param("id");
    const body = UUID_RE.test(id) ? await appBody(db, id) : null;
    if (!body) return noApp(c);
    c.header("cache-control", "no-store");
    return c.json(signApp(body, deps.signingKey), 200);
  });

  const readJson = async (c: Context): Promise<Record<string, unknown> | null> => {
    const raw = await c.req.json().catch(() => null);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  };

  app.post("/submissions", async (c) => {
    if ((await limited(c, "minute", SUBMISSIONS_PER_IP_MINUTE)) || (await limited(c, "day", SUBMISSIONS_PER_IP_DAY))) {
      return apiError(c, 429, "rate_limited", "Too many submissions from this address: try again later");
    }
    const text = await c.req.text();
    const input = await readJson(c);
    if (!input) return apiError(c, 400, "invalid_request", "Send JSON");
    // Only a mini-app's page may be larger than a bot or a skill ever was.
    const isApp = (input.content as { kind?: unknown } | null)?.kind === "app";
    if (!isApp && Buffer.byteLength(text) > FEED_LIMITS.submissionBytes + 4096) return tooLarge(c);
    try {
      const status = await receiveFeedSubmission(db, {
        key: input.key as string,
        content: input.content,
        fromUrl: typeof input.fromUrl === "string" ? input.fromUrl : null,
        review: deps.review,
        apps: deps.apps,
        unlisted: input.unlisted === true,
        shareId: typeof input.shareId === "string" ? input.shareId : null,
      });
      log?.info("marketplace feed submission", { id: status.id, state: status.state });
      return c.json(status, 202);
    } catch (error) {
      if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
      if (error instanceof TooManyError) return apiError(c, 503, error.code, error.message);
      throw error;
    }
  });

  app.post("/submissions/status", async (c) => {
    if (await limited(c, "status", STATUS_PER_IP_MINUTE)) {
      return apiError(c, 429, "rate_limited", "Too many requests from this address: try again later");
    }
    const input = await readJson(c);
    if (!input) return apiError(c, 400, "invalid_request", "Send JSON");
    try {
      const status = await feedSubmissionStatus(db, input.key);
      if (!status) return apiError(c, 404, "not_found", "This key sent nothing");
      return c.json(status, 200);
    } catch (error) {
      if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
      throw error;
    }
  });

  app.post("/submissions/withdraw", async (c) => {
    if (await limited(c, "status", STATUS_PER_IP_MINUTE)) {
      return apiError(c, 429, "rate_limited", "Too many requests from this address: try again later");
    }
    const input = await readJson(c);
    if (!input) return apiError(c, 400, "invalid_request", "Send JSON");
    try {
      if (await withdrawOwnFeedItem(db, input.key)) log?.info("marketplace feed link ended by its publisher");
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
      throw error;
    }
  });

  app.get("/links/:shareId", async (c) => {
    if (!deps.signingKey) return apiError(c, 503, "feed_unsigned", "This server has no key to sign the feed with");
    if (await limited(c, "links", LINKS_PER_IP_MINUTE)) {
      return apiError(c, 429, "rate_limited", "Too many requests from this address: try again later");
    }
    const shareId = c.req.param("shareId");
    const body = SHARE_ID_PATTERN.test(shareId) ? await feedLinkBody(db, shareId) : null;
    if (!body) return apiError(c, 404, "marketplace.share_gone", "This link no longer works");
    c.header("cache-control", "no-store");
    return c.json(signFeedLink(body, deps.signingKey), 200);
  });

  app.post("/links/:shareId/report", async (c) => {
    if (await limited(c, "report", REPORTS_PER_IP_HOUR)) {
      return apiError(c, 429, "rate_limited", "Too many reports from this address: try again later");
    }
    if (!(await reportFeedItem(db, c.req.param("shareId")))) {
      return apiError(c, 404, "marketplace.share_gone", "This link no longer works");
    }
    log?.info("marketplace feed link reported", { shareId: c.req.param("shareId") });
    return c.body(null, 204);
  });

  return app;
}
