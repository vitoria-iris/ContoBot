import {
  MARKETPLACE_CATEGORIES,
  type MarketplaceBotView,
  type MarketplaceCategory,
  type MarketplaceSkillView,
  type PublishMarketplaceVersionInput,
} from "../marketplace/types";

/**
 * Correcting a listing's own words (docs/adr/doug-0259-marketplace-panel-items.md): what its form opens with and what it
 * sends, the same on the web and the phone. The next version carries them to the review.
 */
export interface ListingWords {
  name: string;
  summary: string;
  description: string;
  category: MarketplaceCategory;
  /** As it is typed: "vendas, e-mails". */
  tags: string;
}

/** What the server takes of each. */
export const LISTING_LIMITS = { name: 120, summary: 300, description: 4000 } as const;

/** "vendas, e-mails" as the server takes it: at most ten, each once and up to 32 characters. */
export const tagsOf = (text: string) =>
  [...new Set(text.split(",").map((tag) => tag.trim().slice(0, 32).trim()))].filter(Boolean).slice(0, 10);

/** The listing's words as its form opens. */
export function listingWordsOf(item: MarketplaceBotView | MarketplaceSkillView): ListingWords {
  return {
    name: item.name.slice(0, LISTING_LIMITS.name),
    summary: item.summary.slice(0, LISTING_LIMITS.summary),
    // A bot's description starts as a copy of its summary and follows it: blank, as the form that published it had it.
    description:
      "role" in item && item.description === item.summary ? "" : item.description.slice(0, LISTING_LIMITS.description),
    category: MARKETPLACE_CATEGORIES.find((c) => c === item.category) ?? "productivity",
    tags: item.tags.join(", "),
  };
}

/**
 * The version those words make. The name always goes, since with none the server takes the agent's own and the form
 * showed this one. The rest goes only when it changed: what the author wrote stays, what was only copied from the bot or
 * the skill goes on following it. Emptied, a text is asked of its source again.
 */
export function listingVersionOf(
  item: MarketplaceBotView | MarketplaceSkillView,
  words: ListingWords,
): PublishMarketplaceVersionInput {
  const was = listingWordsOf(item);
  const summary = words.summary.trim();
  const description = words.description.trim();
  const tags = tagsOf(words.tags);
  return {
    name: words.name.trim(),
    ...(summary !== was.summary.trim() ? { summary } : {}),
    ...(description !== was.description.trim() ? { description } : {}),
    ...(words.category !== was.category ? { category: words.category } : {}),
    ...(tags.join("\n") !== tagsOf(was.tags).join("\n") ? { tags } : {}),
  };
}
