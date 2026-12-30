import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";

const OLD = "8e9853fce9b849f4b15c0848aadae51d53434242";
const NEW = "1c82600a7706605a200d26a8291e58d308ef912f";
const KEY = "gk_test_not_a_real_key";
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => {
  server?.stop(true);
  server = undefined;
});

/** The host's API and the cloud's own health, together. `statuses`: what the new deployment says, one per look. */
function host(statuses: string[], options: { running?: string; after?: string; patch?: number } = {}) {
  const seen: { method: string; path: string; body: unknown; key: string | null }[] = [];
  let commit = options.running ?? OLD;
  let asked = false;
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname, search } = new URL(req.url);
      if (pathname === "/api/health") return Response.json({ version: `2026.12.29-${commit.slice(0, 7)}` });
      const body = req.method === "PATCH" ? await req.json() : null;
      seen.push({ method: req.method, path: pathname + search, body, key: req.headers.get("x-api-key") });
      if (req.method === "PATCH") {
        if (options.patch) return Response.json({ error: "no" }, { status: options.patch });
        asked = true;
        return Response.json({ data: {} });
      }
      if (pathname.endsWith("/deployments")) return Response.json({ data: [{ id: asked ? "new" : "old" }] });
      const status = statuses.length > 1 ? statuses.shift() : statuses[0];
      if (status === "healthy") commit = options.after ?? NEW;
      return Response.json({ data: { status } });
    },
  });
  return seen;
}

async function run(commit = NEW) {
  const url = `http://127.0.0.1:${server?.port}`;
  const child = Bun.spawn(["bash", join(import.meta.dir, "update-image.sh"), commit], {
    env: {
      PATH: process.env.PATH ?? "",
      GUARA_API: url,
      GUARA_API_KEY: KEY,
      GUARA_PROJECT_ID: "p",
      GUARA_SERVICE_ID: "s",
      CLOUD_URL: url,
      POLL_SECONDS: "0",
      POLL_TRIES: "20",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
  return { code: await child.exited, out };
}

test("the cloud gets the promoted commit's own tag, and the version it answers with is checked", async () => {
  const seen = host(["building", "deploying", "healthy"]);
  const { code, out } = await run();
  expect(out).toContain("The cloud runs 2026.12.29-1c82600");
  expect(code).toBe(0);
  const patch = seen.find((r) => r.method === "PATCH");
  expect(patch).toMatchObject({
    path: "/projects/p/services/s/image",
    body: { image_reference: `ghcr.io/vitoria-iris/contobot:sha-${NEW}` },
    key: KEY,
  });
  expect(out).not.toContain(KEY);
});

test("a version already running is asked for again by nobody", async () => {
  const seen = host(["healthy"], { running: NEW });
  expect((await run()).code).toBe(0);
  expect(seen).toEqual([]);
});

test("a deployment that fails, a refused key and a version that isn't the one asked for all fail the run", async () => {
  for (const status of ["failed", "rolled_back", "superseded"]) {
    host(["building", status]);
    const { code, out } = await run();
    expect(out).toContain(`ended as ${status}`);
    expect(code).toBe(1);
    server?.stop(true);
  }
  host(["healthy"], { patch: 403 });
  expect((await run()).code).not.toBe(0);
  server?.stop(true);
  host(["healthy"], { after: OLD });
  const other = await run();
  expect(other.out).toContain("answers with");
  expect(other.code).toBe(1);
  server?.stop(true);
  host(["building"]);
  expect((await run()).out).toContain("didn't finish in time");
});

test("only a whole commit is accepted", async () => {
  const seen = host(["healthy"]);
  for (const commit of ["latest", NEW.slice(0, 7)]) expect((await run(commit)).code).toBe(1);
  expect(seen).toEqual([]);
});
