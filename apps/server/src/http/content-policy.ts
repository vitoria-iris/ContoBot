/**
 * Where the app's pages may load from, sent for browsers to report on and never to block
 * (`Content-Security-Policy-Report-Only`, docs/adr/doug-0249-content-policy-report-only.md). The policy that blocks
 * stays the one of `app.ts`. It leaves only on the app's own pages: what the API answers with, and a page that brings
 * its own policy, keep theirs alone.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "@contobot/config";
import { CONTENT_REPORTS_PATH } from "../content-reports";

/** Every frame the app shows: our own pages and files, the bot check and YouTube's player (doug-0150). */
export const APP_FRAME_SRC =
  "frame-src 'self' blob: data: https://challenges.cloudflare.com https://www.youtube-nocookie.com";

const originOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
};

/**
 * The policy the app is to have. Nothing in it is private, since anyone can read a header: no bucket's address, no other
 * address of this server (`EXTRA_TRUSTED_ORIGINS`), nothing of a workspace.
 */
export function reportedPolicy(
  config: Pick<Config, "PUBLIC_URL" | "BILLING_URL"> | undefined,
  scripts: readonly string[],
): string {
  const socket = originOf(config?.PUBLIC_URL)?.replace(/^http/, "ws");
  const billing = originOf(config?.BILLING_URL);
  return [
    "default-src 'self'",
    // blob: the microphone's worklet in a call, made in the page. The hashes: the built pages' own inline scripts.
    ["script-src 'self' blob: https://challenges.cloudflare.com", ...scripts].join(" "),
    // The app sets styles on elements, and a few screens write a sheet of their own.
    "style-src 'self' 'unsafe-inline'",
    // https: a site's icon comes from the site itself (`SiteIcon`). Reporting each would tell which sites people open.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    // The socket by name: not every browser takes 'self' for it.
    ["connect-src 'self'", socket, billing].filter(Boolean).join(" "),
    "worker-src 'self'",
    "manifest-src 'self'",
    APP_FRAME_SRC,
    // Not in the policy that blocks yet: a browser may draw a PDF in its frame as a plug-in.
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // No `report-to`: a browser that knows it stops reading `report-uri`, and only reports over HTTPS.
    `report-uri ${CONTENT_REPORTS_PATH}`,
  ].join("; ");
}

const INLINE_SCRIPT = /<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

/** `'sha256-…'` of each inline script in a page, as a policy names it. */
export function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(INLINE_SCRIPT)].map(
    ([, code = ""]) => `'sha256-${new Bun.CryptoHasher("sha256").update(code).digest("base64")}'`,
  );
}

/** The inline scripts of every page of the build, read once: a build doesn't change while its server runs. */
export function createReportedPolicy(config: Parameters<typeof reportedPolicy>[0], webDir: string) {
  let made: Promise<string> | null = null;
  const make = async () => {
    const pages = (await readdir(webDir)).filter((name) => name.endsWith(".html"));
    const texts = await Promise.all(pages.map((name) => readFile(join(webDir, name), "utf8")));
    return reportedPolicy(config, [...new Set(texts.flatMap(inlineScriptHashes))].sort());
  };
  return (): Promise<string | null> => {
    made ??= make();
    // The page never waits on this nor fails for it: a folder that couldn't be read is tried again by the next one.
    return made.catch(() => {
      made = null;
      return null;
    });
  };
}
