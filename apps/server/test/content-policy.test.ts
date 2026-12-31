import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import {
  CONTENT_REPORT_BYTES,
  CONTENT_REPORTS_PER_IP,
  CONTENT_REPORTS_TOTAL,
  contentReports,
  createContentReports,
  MAX_CONTENT_REPORTS,
} from "../src/content-reports";
import { inlineScriptHashes, reportedPolicy } from "../src/http/content-policy";
import { createTestServer } from "./harness";

/** docs/adr/doug-0249-content-policy-report-only.md: a policy browsers only report on, and what is kept of a report. */

const HEADER = "content-security-policy-report-only";
const PAGE = '<!doctype html><script>boot("ficticio")</script><script type="module" src="/assets/app.js"></script>';
/** The policy that blocks, as it was before the reported one: this change must not move it. */
const REST =
  "base-uri 'self'; frame-src 'self' blob: data: https://challenges.cloudflare.com https://www.youtube-nocookie.com";
const EXTENSION = "abcdefghijklmnopabcdefghijklmnop";

type Server = Awaited<ReturnType<typeof createTestServer>>;
let dir: string;
let on: Server;
let off: Server;
const appOf = ({ db, auth, config, adapters }: Server) =>
  createApp({
    edition: "selfhost",
    version: "test",
    modules: [],
    pingDatabase: async () => {},
    webDir: dir,
    services: { db, auth, config, adapters },
  });
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "contobot-policy-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), PAGE);
  writeFileSync(join(dir, "human-check.html"), "<!doctype html><script>check()</script>");
  writeFileSync(join(dir, "assets", "app.js"), "1");
  on = await createTestServer({ env: { BROWSER_EXTENSION_IDS: EXTENSION } });
  off = await createTestServer({ env: { CONTENT_POLICY_REPORTS: "off" } });
  app = appOf(on);
});
afterAll(async () => {
  await Promise.all([on.close(), off.close()]);
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => void contentReports.take());

describe("the header", () => {
  test("goes on the app's pages, with what the build's own inline scripts are, and names nobody", async () => {
    for (const path of ["/", "/org/abc/c/def", "/human-check.html"]) {
      const res = await app.request(path);
      const policy = res.headers.get(HEADER) ?? "";
      expect(policy).toContain("default-src 'self'");
      expect(policy).toContain("object-src 'none'");
      expect(policy).toEndWith("report-uri /api/content-reports");
      for (const hash of [...inlineScriptHashes(PAGE), ...inlineScriptHashes("<script>check()</script>")])
        expect(policy).toContain(hash);
      expect(policy).not.toContain("report-sample");
    }
    expect(inlineScriptHashes(PAGE)).toHaveLength(1);
  });

  test("never on a file, an answer of the API or a page with its own policy", async () => {
    expect((await app.request("/assets/app.js")).headers.has(HEADER)).toBe(false);
    expect((await app.request("/api/health")).headers.has(HEADER)).toBe(false);
    const refused = await app.request("/api/app/me", {
      headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", accept: "text/html" },
    });
    expect(refused.headers.get("content-type")).toContain("text/html");
    expect(refused.headers.get("content-security-policy")).toStartWith("default-src 'none'");
    expect(refused.headers.has(HEADER)).toBe(false);
  });

  test("the policies that block are the ones from before, on pages, files and the API", async () => {
    const policyOf = async (path: string) => (await app.request(path)).headers.get("content-security-policy");
    expect(await policyOf("/")).toBe(`frame-ancestors chrome-extension://${EXTENSION}; ${REST}`);
    expect(await policyOf("/assets/app.js")).toBe(`frame-ancestors 'none'; ${REST}`);
    expect(await policyOf("/api/health")).toBe(
      `script-src 'none'; form-action 'none'; frame-ancestors 'none'; ${REST}`,
    );
  });

  test("an install over HTTP, at another address or with billing gets its own origins, and no private one", () => {
    const http = reportedPolicy({ PUBLIC_URL: "http://192.168.0.10:3000", BILLING_URL: undefined }, []);
    expect(http).toContain("connect-src 'self' ws://192.168.0.10:3000;");
    expect(http).not.toContain("upgrade-insecure-requests");
    const billed = reportedPolicy(
      { PUBLIC_URL: "https://chat.example.com/", BILLING_URL: "https://billing.example.com/a/b" },
      [],
    );
    expect(billed).toContain("connect-src 'self' wss://chat.example.com https://billing.example.com;");
  });

  test("off: no header, and a report that still arrives is answered and not counted", async () => {
    const quiet = appOf(off);
    const res = await quiet.request("/");
    expect(res.headers.has(HEADER)).toBe(false);
    expect(res.headers.get("content-security-policy")).toContain(REST);
    expect((await send(report(), quiet)).status).toBe(204);
    expect(contentReports.take()).toEqual([]);
  });
});

let caller = 0;
const send = (body: unknown, to = app, ip = `203.0.113.${++caller % 250}`) =>
  to.request("/api/content-reports", {
    method: "POST",
    headers: { "content-type": "application/csp-report", "x-forwarded-for": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const report = (over: Record<string, unknown> = {}) => ({
  "csp-report": {
    "document-uri": "https://chat.example.com/p/segredo-do-link?cliente=ficticio#parte",
    referrer: "https://chat.example.com/org/1234",
    "violated-directive": "connect-src",
    "effective-directive": "connect-src",
    "original-policy": "default-src 'self'",
    disposition: "report",
    "blocked-uri": "https://padaria-ficticia.files.example.org/pasta/arquivo.pdf?token=abc123#x",
    "source-file": "https://chat.example.com/assets/app.js",
    "script-sample": "const senha = 'ficticia'",
    ...over,
  },
});

describe("what is kept of a report", () => {
  test("a valid one leaves the directive, the origin's domain and a count; a repeated one only counts", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await send(report());
      expect(res.status).toBe(204);
      expect(await res.text()).toBe("");
    }
    const kept = contentReports.take();
    expect(kept).toEqual([{ directive: "connect-src", origin: "https://*.example.org", count: 3 }]);
    expect(JSON.stringify(kept)).not.toMatch(/padaria|pasta|token|abc123|segredo|cliente|senha|1234/);
    expect(contentReports.take()).toEqual([]);
  });

  test("each kind of origin, always without its address", async () => {
    const cases: [unknown, string][] = [
      ["inline", "inline"],
      ["eval", "eval"],
      ["data", "data"],
      ["data:text/html,segredo", "data"],
      ["blob:https://chat.example.com/segredo", "blob"],
      ["https://chat.example.com/api/segredo", "self"],
      ["wss://chat.example.com/api/ws?ticket=segredo", "self (socket)"],
      ["https://example.org:8443/segredo", "https://example.org:8443"],
      ["https://usuario:segredo@example.org/", "https://example.org"],
      ["http://10.0.0.7:9000/segredo", "http://(no domain)"],
      ["http://servidor-segredo/", "http://(no domain)"],
      ["chrome-extension://segredo/x.js", "extension"],
      ["segredo", "(other)"],
      ["javascript:segredo", "(other)"],
      [{ a: 1 }, "(other)"],
      [undefined, "(other)"],
    ];
    for (const [blocked, origin] of cases) {
      expect((await send(report({ "blocked-uri": blocked }))).status).toBe(204);
      expect(contentReports.take()).toEqual([{ directive: "connect-src", origin, count: 1 }]);
    }
  });

  test("an isolated frame's reports aren't the app's: only what could stop a PDF counts", async () => {
    for (const from of ["blob", "data", "about", "about:srcdoc", ""]) {
      const inline = { "document-uri": from, "effective-directive": "script-src-elem", "blocked-uri": "inline" };
      expect((await send(report(inline))).status).toBe(204);
      expect(contentReports.take()).toEqual([]);
    }
    await send(report({ "document-uri": "blob", "effective-directive": "object-src", "blocked-uri": "blob" }));
    expect(contentReports.take()).toEqual([{ directive: "object-src", origin: "blob", count: 1 }]);
  });

  test("a malformed one is refused and leaves nothing", async () => {
    const bad = ["", "{", "null", "[]", "1", {}, { "csp-report": null }, { "csp-report": "x" }, { "csp-report": {} }];
    for (const body of [...bad, report({ "effective-directive": "segredo do cliente" })])
      expect((await send(body)).status).toBe(400);
    expect(contentReports.take()).toEqual([]);
  });

  test("one too large is refused before it is read, with a length or without", async () => {
    const big = report({ "script-sample": "x".repeat(CONTENT_REPORT_BYTES) });
    expect((await send(big)).status).toBe(413);
    const streamed = await app.request("/api/content-reports", {
      method: "POST",
      headers: { "content-type": "application/csp-report", "x-forwarded-for": "203.0.113.251" },
      body: new Blob([JSON.stringify(big)]).stream(),
    });
    expect(streamed.status).toBe(413);
    expect(contentReports.take()).toEqual([]);
  });

  test("one address stops at its limit, and everyone together at theirs", async () => {
    const statuses: number[] = [];
    for (let i = 0; i <= CONTENT_REPORTS_PER_IP.limit; i++)
      statuses.push((await send(report(), app, "198.51.100.9")).status);
    expect(statuses.filter((s) => s === 204)).toHaveLength(CONTENT_REPORTS_PER_IP.limit);
    expect(statuses.at(-1)).toBe(429);
    expect((await send(report(), app, "198.51.100.10")).status).toBe(204);
    for (let i = 0; i < CONTENT_REPORTS_TOTAL.limit; i++)
      await on.adapters.rateLimiter.consume("content-reports", CONTENT_REPORTS_TOTAL);
    expect((await send(report(), app, "198.51.100.11")).status).toBe(429);
  });

  test("made-up origins never make it grow: past its size they count together", () => {
    const reports = createContentReports();
    for (let i = 0; i < 5000; i++) reports.add({ directive: "img-src", origin: `https://a${i}.example` });
    const kept = reports.take();
    expect(kept).toHaveLength(MAX_CONTENT_REPORTS + 1);
    expect(kept[0]).toEqual({ directive: "(other)", origin: "(other)", count: 5000 - MAX_CONTENT_REPORTS });
    expect(JSON.stringify(kept).length).toBeLessThan(16 * 1024);
  });
});

test("the source of the app's pages names every inline script the policy lets run", () => {
  // `apps/web/public` goes to the build as it is; index.html's scripts are filled by the build and hashed from it.
  const folder = join(import.meta.dir, "../../web/public");
  const pages = readdirSync(folder).filter((name) => name.endsWith(".html"));
  for (const name of pages) {
    const html = readFileSync(join(folder, name), "utf8");
    const inline = html.split(/<script\b/i).length - 1 - (html.match(/<script\b[^>]*\ssrc\s*=/gi)?.length ?? 0);
    expect(inlineScriptHashes(html)).toHaveLength(inline);
  }
});
