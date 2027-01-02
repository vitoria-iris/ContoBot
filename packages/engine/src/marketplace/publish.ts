import type { Database } from "@contobot/db";
import { TooManyError, ValidationError } from "../errors";
import { type MarketplaceFeedSource, submitListingToFeed } from "./feed-client";
import { publishBotToMarketplace, publishSkillToMarketplace } from "./service";
import { publishMarketplaceListingVersion } from "./sync";
import type {
  MarketplaceListingSummary,
  PublishListingVersionInput,
  PublishMarketplaceBotInput,
  PublishMarketplaceSkillInput,
} from "./types";

/**
 * Publishing as every screen, route and tool does it. On the server that serves the feed with a person reviewing it
 * (docs/adr/doug-0259-marketplace-panel-items.md), what goes public is kept to its own workspace and sent to that
 * review; anywhere else a public listing is on its whole server at once.
 */

export interface PublishDeps {
  db: Database;
  /** Where this server's Marketplace feed comes from: required, so no caller publishes past the review by omission. */
  feed: MarketplaceFeedSource | null;
}

/** Whether a public listing of this server waits for a person: anything but an explicit `auto`. */
export const reviewsPublic = (feed: MarketplaceFeedSource | null): boolean =>
  feed?.kind === "local" && feed.review !== "auto";

/**
 * A public listing kept back goes to the review at once. One the review can't take (a full queue, a limit) stays in its workspace, unsent:
 * its details offer to send it.
 */
async function toReview(
  deps: PublishDeps,
  actorId: string,
  orgId: string,
  listing: MarketplaceListingSummary,
): Promise<MarketplaceListingSummary> {
  if (listing.visibility !== "public" || !reviewsPublic(deps.feed)) return listing;
  try {
    const sent = await submitListingToFeed({ db: deps.db }, deps.feed, actorId, orgId, listing.id, new Date(), {
      unlisted: false,
    });
    return { ...listing, review: sent.state };
  } catch (error) {
    if (!(error instanceof TooManyError || error instanceof ValidationError)) throw error;
    return { ...listing, review: "unsent" };
  }
}

export async function publishBot(
  deps: PublishDeps,
  actorId: string,
  orgId: string,
  input: PublishMarketplaceBotInput,
  options: { via?: string; runId?: string } = {},
): Promise<MarketplaceListingSummary> {
  const held = reviewsPublic(deps.feed);
  const listing = await publishBotToMarketplace(deps.db, actorId, orgId, input, { ...options, held });
  return toReview(deps, actorId, orgId, listing);
}

export async function publishSkill(
  deps: PublishDeps,
  actorId: string,
  orgId: string,
  input: PublishMarketplaceSkillInput,
  options: { via?: string; runId?: string } = {},
): Promise<MarketplaceListingSummary> {
  const held = reviewsPublic(deps.feed);
  const listing = await publishSkillToMarketplace(deps.db, actorId, orgId, input, { ...options, held });
  return toReview(deps, actorId, orgId, listing);
}

export async function publishListingVersion(
  deps: PublishDeps,
  actorId: string,
  orgId: string,
  listingId: string,
  input: PublishListingVersionInput = {},
): Promise<MarketplaceListingSummary> {
  const held = reviewsPublic(deps.feed);
  const listing = await publishMarketplaceListingVersion(deps.db, actorId, orgId, listingId, input, { held });
  return toReview(deps, actorId, orgId, listing);
}
