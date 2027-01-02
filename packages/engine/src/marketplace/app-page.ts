import type { schema } from "@contobot/db";
import { holdsSecret } from "../context/items";
import { ValidationError } from "../errors";
import { parseUsesFromHtml } from "../local-apps/sync";
import { LOCAL_APP_HTML_MAX_BYTES } from "../local-apps/types";

/**
 * The page of a mini-app in the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md): what may be published, sent,
 * reviewed and installed. Checked at each of those steps, by whoever runs it.
 */

export const MARKETPLACE_APP_HTML_BYTES = LOCAL_APP_HTML_MAX_BYTES;

/** The page's own call that keeps a person's value. */
const SAVES = /\bstate\.set\b/;

/** More than a page declares its `uses` (once); past it, it isn't read, so a crafted page costs nothing. */
const DECLARATIONS_MAX = 20;

/** Refuses (`marketplace_app.uses_services`) a page that calls a connected service, as declared beside it or in it. */
function checkUses(raw: unknown, html: string): string[] {
  const refuse = (services: string[]) => {
    throw new ValidationError(
      "A mini-app that reads connected services can't go to the Marketplace",
      "marketplace_app.uses_services",
      { field: "content.uses", services: services.slice(0, 10).join(", ") },
    );
  };
  const declared = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  const services = declared.filter((u) => u !== "state").map((u) => String(u).slice(0, 200));
  if (services.length > 0) refuse(services);
  const mentions = html.toLowerCase().split("dougbot-uses").length - 1;
  if (mentions > DECLARATIONS_MAX) refuse(["dougbot-uses"]);
  const written = mentions > 0 ? parseUsesFromHtml(html) : [];
  const inside = written.filter((u) => u !== "state");
  if (inside.length > 0) refuse(inside);
  // Pages from before `uses` keep values without declaring it: whoever adds one reads that it does.
  return declared.includes("state") || written.includes("state") || SAVES.test(html) ? ["state"] : [];
}

/** Reads a page into the only shape the Marketplace takes. With `secrets`, one that holds a password or a key is refused. */
export function checkAppPage(
  raw: Record<string, unknown>,
  options: { secrets: boolean },
): schema.MarketplaceAppPayload {
  const { html } = raw;
  const invalid = (message: string, what = "html") =>
    new ValidationError(message, "marketplace_feed.invalid", { what, field: `content.${what}` });
  if (typeof html !== "string" || !html.trim()) throw invalid("The mini-app has no page");
  // As JSON too, which is how it travels: a page of nothing but characters JSON escapes would be several times larger.
  if (
    Buffer.byteLength(html) > MARKETPLACE_APP_HTML_BYTES ||
    Buffer.byteLength(JSON.stringify(html)) > MARKETPLACE_APP_HTML_BYTES * 2.5
  ) {
    throw new ValidationError("The mini-app's page is too large", "local_app.too_large", { field: "content.html" });
  }
  // Text the database can't keep as it is.
  if (html.includes("\0") || /\p{Surrogate}/u.test(html))
    throw invalid("The mini-app's page has characters that can't be kept");
  const uses = checkUses(raw.uses, html);
  if (options.secrets && holdsSecret(Buffer.from(html))) {
    throw new ValidationError("The page appears to contain a secret", "marketplace.contains_secret", {
      field: "content.html",
    });
  }
  return { html, uses };
}
