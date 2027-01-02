import type { Config } from "@contobot/config";
import { builtInFeedKey, type MarketplaceFeedSource } from "@contobot/engine";

/**
 * Where this server's Marketplace feed comes from (docs/adr/doug-0151-marketplace-feed.md): its own database where it
 * serves the feed (`MARKETPLACE_FEED_SERVE`), `MARKETPLACE_FEED_URL` checked with its public key everywhere else, none
 * when that is `off` or names this server itself.
 */
export function marketplaceFeedSourceOf(
  config: Pick<
    Config,
    | "MARKETPLACE_FEED_URL"
    | "MARKETPLACE_FEED_PUBLIC_KEY"
    | "MARKETPLACE_FEED_SERVE"
    | "MARKETPLACE_FEED_REVIEW"
    | "MARKETPLACE_FEED_SIGNING_KEY"
    | "PUBLIC_URL"
    | "LOCAL_APPS"
  >,
  fetchImpl?: typeof fetch,
): MarketplaceFeedSource | null {
  const apps = config.LOCAL_APPS;
  if (config.MARKETPLACE_FEED_SERVE === "on") return { kind: "local", review: config.MARKETPLACE_FEED_REVIEW, apps };
  if (config.MARKETPLACE_FEED_URL === "off") return null;
  if (new URL(config.MARKETPLACE_FEED_URL).host === new URL(config.PUBLIC_URL).host) return null;
  return {
    kind: "remote",
    apps,
    url: config.MARKETPLACE_FEED_URL,
    publicKey: config.MARKETPLACE_FEED_PUBLIC_KEY ?? builtInFeedKey(config.MARKETPLACE_FEED_URL),
    publicUrl: config.PUBLIC_URL,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  };
}
