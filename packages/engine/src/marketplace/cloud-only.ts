import { and, type Database, eq, inArray, ne, schema, sql } from "@contobot/db";
import { ValidationError } from "../errors";
import { catalogForLocale } from "./catalog";
import { feedIdFromKey } from "./feed-keys";
import { blocksOfPage } from "./personal-data";

/**
 * What an operator made for ContoBot Cloud alone never leaves it through a copy
 * (docs/adr/doug-0259-marketplace-panel-items.md). A workspace that installed such an item uses and changes it freely and
 * publishes it inside itself; making it public, sharing it by link or sending it to the feed is refused, by where it
 * came from (`feedOrigins`, kept through a listing and its installs) and by its text, for one pasted by hand.
 * Where no such item exists, as on every self-hosted server, nothing is ever refused here.
 */

const { marketplaceFeedItems: items, marketplaceListings } = schema;

type Payload = schema.MarketplacePayload;
type Stamp = Pick<schema.AgentMarketplaceStamp, "source" | "itemKey" | "feedOrigins">;

/** The feed items installed content came from, straight or through a listing. */
export const feedOriginsOf = (...stamps: (Stamp | null | undefined)[]): string[] => [
  ...new Set(stamps.flatMap((s) => (s ? [...(s.source === "feed" ? [s.itemKey] : []), ...(s.feedOrigins ?? [])] : []))),
];

/** A text with only its words, so a changed space, accent or mark doesn't make it another. */
const wordsOf = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Shorter than this, a text is too common to say where it came from unless it is the whole of it. */
const TELLING_CHARS = 80;

/** A page's own scripts are this long; a library pasted into one is longer, and belongs to nobody here. */
const SCRIPT_CHARS = { min: 200, max: 50_000 };

/** A page whole, by what it says, by each telling paragraph and by each script: another design doesn't make it another. */
function pageTexts(html: string): string[] {
  const scripts: string[] = [];
  const lower = html.toLowerCase();
  for (let at = lower.indexOf("<script"); at >= 0; ) {
    const start = html.indexOf(">", at) + 1;
    const end = start > 0 ? lower.indexOf("</script", start) : -1;
    if (end < 0) break;
    const length = end - start;
    if (length >= SCRIPT_CHARS.min && length <= SCRIPT_CHARS.max) scripts.push(html.slice(start, end));
    at = lower.indexOf("<script", end);
  }
  const blocks = blocksOfPage(html);
  return [html, blocks.join(" "), ...blocks.filter((text) => wordsOf(text).length >= TELLING_CHARS), ...scripts];
}

function textsOf(payload: Payload): string[] {
  if ("html" in payload) return pageTexts(payload.html).map(wordsOf).filter(Boolean);
  const texts =
    "handle" in payload
      ? [payload.instructions, ...payload.skills.map((s) => s.body), ...payload.knowledge.map((k) => k.content)]
      : [payload.body];
  return texts.map(wordsOf).filter(Boolean);
}

/** The built-in catalog's texts: an item for the cloud alone that reuses one doesn't make it secret. */
let builtin: Set<string> | null = null;
function builtinTexts(): Set<string> {
  builtin ??= new Set(
    (["pt", "en"] as const).flatMap((locale) => {
      const { bots, skills } = catalogForLocale(locale);
      return [
        ...bots.flatMap((b) => [b.instructions, ...b.skills.map((s) => s.body), ...b.knowledge.map((k) => k.content)]),
        ...skills.map((s) => s.body),
      ].map(wordsOf);
    }),
  );
  return builtin;
}

/** Refuses (`marketplace.cloud_only`) content that came from an item for this server alone. */
export async function assertNotCloudOnly(
  db: Database,
  content: { origins?: readonly string[]; payload: Payload },
): Promise<void> {
  const cloud = await db
    .select({ id: items.id, payload: items.payload })
    .from(items)
    .where(eq(items.audience, "cloud"));
  if (cloud.length === 0) return;
  const refuse = () => {
    throw new ValidationError(
      "This came from an item that is only for ContoBot Cloud, so it can't be made public",
      "marketplace.cloud_only",
    );
  };
  const origins = new Set((content.origins ?? []).map(feedIdFromKey));
  if (cloud.some((i) => origins.has(i.id))) refuse();

  const mine = textsOf(content.payload);
  const suspects = cloud
    .flatMap((i) => textsOf(i.payload))
    .filter((text) =>
      text.length >= TELLING_CHARS ? mine.some((m) => m.includes(text)) : text.length > 20 && mine.includes(text),
    );
  if (suspects.length === 0) return;
  // Only now, for the few that match: a text every server already has isn't this server's alone.
  const open = await db
    .select({ payload: items.payload })
    .from(items)
    .where(and(eq(items.audience, "all"), eq(items.state, "live")));
  const known = new Set(open.flatMap((i) => textsOf(i.payload)));
  if (suspects.some((text) => !known.has(text) && !builtinTexts().has(text))) refuse();
}

/** A listing whose content no item for this server alone is behind: the only ones a public page or a link shows. */
export const notFromCloudOnly = sql`not exists (
  select 1 from ${items} where ${items.audience} = 'cloud' and 'feed-' || ${items.id}::text = any(${marketplaceListings.feedOrigins})
)`;

/** The feed items that may not be on a public page now, whatever this server's copy of the feed still says. */
export async function hiddenFeedIds(db: Database, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: items.id })
    .from(items)
    .where(and(inArray(items.id, [...ids]), sql`(${ne(items.audience, "all")} or ${ne(items.state, "live")})`));
  return new Set(rows.map((r) => r.id));
}
