/**
 * What browsers say the reported policy would have stopped (`http/content-policy.ts`,
 * docs/adr/doug-0249-content-policy-report-only.md), counted in memory and written to the log once an hour. Anyone can
 * send a report, so nothing of one is kept but three things: the directive, from our own list; the origin, cut down to
 * scheme and registered domain; and how many. Never an address, a path, a query, a piece of code or who sent it.
 */
import { registeredDomain } from "@contobot/adapters";

export const CONTENT_REPORTS_PATH = "/api/content-reports";

/** The most a report may weigh: a browser's is about 1 to 3 KB, more when an address in it is long. */
export const CONTENT_REPORT_BYTES = 16 * 1024;
export const CONTENT_REPORTS_PER_IP = { limit: 60, windowMs: 60_000 };
export const CONTENT_REPORTS_TOTAL = { limit: 1200, windowMs: 60_000 };
/** Lines kept between two writes; past it, a new one counts under `(other)`, whatever anyone sends. */
export const MAX_CONTENT_REPORTS = 100;

const DIRECTIVES = new Set([
  "default-src",
  "script-src",
  "script-src-elem",
  "script-src-attr",
  "style-src",
  "style-src-elem",
  "style-src-attr",
  "img-src",
  "font-src",
  "media-src",
  "connect-src",
  "worker-src",
  "manifest-src",
  "frame-src",
  "object-src",
  "base-uri",
  "form-action",
]);
/** What a browser says in place of an address: a kind of code, or a scheme alone. */
const WORDS = new Set(["inline", "eval", "wasm-eval", "self", "data", "blob", "about", "filesystem"]);
/** A browser's own add-ons load into the page too: never which one. */
const EXTENSION = /^(?:chrome|moz|safari|safari-web|ms-browser)-extension(?::|$)/;

export interface ContentReport {
  directive: string;
  origin: string;
  count: number;
}

const parsed = (value: unknown) => {
  try {
    return typeof value === "string" ? new URL(value) : null;
  } catch {
    return null;
  }
};
const web = (url: URL | null) => (url && /^(?:https?|wss?):$/.test(url.protocol) ? url : null);

/**
 * `https://*.example.com` of anything under it. A name below the registered domain is often a customer's
 * (`acme.sharepoint.com`), and an address with no domain is somebody's own network: neither is written.
 */
export function reducedOrigin(blocked: unknown, page: URL | null): string {
  if (typeof blocked !== "string") return "(other)";
  if (WORDS.has(blocked)) return blocked;
  if (EXTENSION.test(blocked)) return "extension";
  const url = parsed(blocked);
  const at = web(url);
  if (!at) return url && WORDS.has(url.protocol.slice(0, -1)) ? url.protocol.slice(0, -1) : "(other)";
  if (page && at.host === page.host) return at.protocol.startsWith("ws") ? "self (socket)" : "self";
  const domain = registeredDomain(at.hostname);
  if (!domain) return `${at.protocol}//(no domain)`;
  return `${at.protocol}//${at.hostname === domain ? "" : "*."}${domain}${at.port ? `:${at.port}` : ""}`;
}

/** The report cut down to what may be kept; null for one that isn't a report of ours, or that isn't counted. */
export function readContentReport(body: unknown): Omit<ContentReport, "count"> | "invalid" | null {
  const report = (body as { "csp-report"?: unknown } | null)?.["csp-report"];
  if (typeof report !== "object" || report === null) return "invalid";
  const said = report as Record<string, unknown>;
  const named = said["effective-directive"] || said["violated-directive"];
  const directive = typeof named === "string" ? (named.trim().split(/\s+/, 1)[0] ?? "") : "";
  if (!DIRECTIVES.has(directive)) return "invalid";
  // A page an agent wrote runs in a frame made from the app's page (blob:, data:, srcdoc), which hands it this policy.
  // Its own policy already keeps it off the network (`isolatedPage`), and its inline code would hide the app's. A PDF
  // shows in such a frame too, and only there can `object-src` stop it.
  const page = web(parsed(said["document-uri"]));
  if (!page && directive !== "object-src") return null;
  return { directive, origin: reducedOrigin(said["blocked-uri"], page) };
}

export function createContentReports() {
  let counts = new Map<string, ContentReport>();
  return {
    add({ directive, origin }: Omit<ContentReport, "count">) {
      let key = `${directive} ${origin}`;
      const full = !counts.has(key) && counts.size >= MAX_CONTENT_REPORTS;
      if (full) key = "(other)";
      const line = counts.get(key);
      if (line) line.count++;
      else counts.set(key, full ? { directive: key, origin: key, count: 1 } : { directive, origin, count: 1 });
    },
    /** What came since the last time, most first; empties it. */
    take(): ContentReport[] {
      const taken = [...counts.values()].sort((a, b) => b.count - a.count);
      counts = new Map();
      return taken;
    },
  };
}

/** This process's, as `clientVitals`: `start.ts` writes it to the log. */
export const contentReports = createContentReports();
