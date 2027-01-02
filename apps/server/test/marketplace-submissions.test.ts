import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@contobot/db";
import { createAgent, updateAgent } from "@contobot/engine";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

/**
 * What people ask to publish for everyone, decided in the operator's panel
 * (docs/adr/doug-0259-marketplace-panel-items.md): one server plays ContoBot Cloud with its review left at its default,
 * another a self-hosted one that sends to it.
 */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

const TOKEN = "operator-test-token-".padEnd(48, "x");
const READ_TOKEN = "operator-read-token-".padEnd(48, "y");

interface Sub {
  id: string;
  name: string;
  origin: string;
  fromUrl: string | null;
  isUpdate: boolean;
  currentVersion: number | null;
  state: string;
  note: string | null;
  reviewedAt: string | null;
  content?: Record<string, unknown>;
  current?: Record<string, unknown> | null;
}

async function cloud(env: Record<string, string> = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const server = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      MARKETPLACE_FEED_SERVE: "true",
      MARKETPLACE_FEED_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
      ...env,
    },
  });
  servers.push(server);
  const operator = createOperatorApp(
    { db: server.db, config: server.config, version: "test", log: createLogger("error") },
    TOKEN,
    READ_TOKEN,
  );
  const op = async <T>(path: string, init: { token?: string; json?: unknown; method?: string } = {}) => {
    const res = await operator.request(`/api/operator/v1/marketplace${path}`, {
      method: init.method ?? (init.json === undefined ? "GET" : "POST"),
      headers: { authorization: `Bearer ${init.token ?? TOKEN}`, "content-type": "application/json" },
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
    return { status: res.status, body: (await res.json()) as T & { error?: { code: string; params?: object } } };
  };
  return { server, op, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}

async function workspace(server: TestServer, email: string) {
  const person = browser(server);
  await signUp(person, email);
  const made = (await (await person("/api/app/organizations", { json: { name: "Casa" } })).json()) as {
    organization: { id: string };
  };
  const orgId = made.organization.id;
  const [user] = await server.db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new Error("no user");
  const agent = await createAgent(
    server.db,
    user.id,
    orgId,
    { name: "Jardineiro", handle: "jardineiro", role: "Cuida das plantas", instructions: "Regue de manhã." },
    { model: "claude-sonnet-5-5" },
  );
  const call = async <T>(path: string, json?: unknown) => {
    const res = await person(`/api/app/organizations/${orgId}/marketplace${path}`, json === undefined ? {} : { json });
    return { status: res.status, body: (await res.json()) as T };
  };
  return { person, orgId, user, agent, call };
}

test("a workspace of the cloud: nobody else sees it until the panel approves, in the panel's own shapes", async () => {
  const { server, op } = await cloud();
  const ana = await workspace(server, "ana@casa.test");
  const bia = await workspace(server, "bia@outra.test");
  const instance = (await (await server.app.request("/api/instance")).json()) as Record<string, unknown>;
  expect([instance.marketplaceFeed, instance.marketplaceReview]).toEqual([true, true]);

  const made = await ana.call<{ id: string; itemId: string; review: string }>("/publish/bot", {
    agentId: ana.agent.id,
    visibility: "public",
    authorName: "Ana Teste",
  });
  expect([made.status, made.body.review]).toEqual([201, "pending"]);
  const others = async () =>
    (await bia.call<{ bots: { id: string; source: string }[] }>("")).body.bots.filter((b) => b.source === "listing");
  const publicPage = async () => {
    const res = await server.app.request("/api/app/marketplace-public");
    return res.status === 200 ? JSON.stringify(await res.json()) : "";
  };
  expect(await others()).toEqual([]);
  expect(await publicPage()).not.toContain("Jardineiro");

  // Nobody let this text out yet: the read-only token opens none of it.
  for (const path of ["/submissions?state=pending", "/unreviewed"]) {
    const refused = await op<unknown>(path, { token: READ_TOKEN });
    expect([refused.status, JSON.stringify(refused.body).includes("Jardineiro")]).toEqual([403, false]);
  }
  const list = await op<{ submissions: Sub[]; pendingCount: number }>("/submissions?state=pending");
  expect(list.status).toBe(200);
  expect(list.body.pendingCount).toBe(1);
  const first = list.body.submissions[0];
  if (!first) throw new Error("nothing waits");
  expect(first).toMatchObject({
    name: "Jardineiro",
    authorName: "Ana Teste",
    origin: "cloud",
    fromUrl: null,
    isUpdate: false,
    currentVersion: null,
    state: "pending",
    note: null,
    reviewedAt: null,
  });
  expect((await op(`/submissions/${first.id}`, { token: READ_TOKEN })).status).toBe(403);
  const whole = await op<Sub>(`/submissions/${first.id}`);
  // An item's `content`, never the older queue's `payload`.
  expect(Object.keys(whole.body)).not.toContain("payload");
  expect(Object.keys(whole.body.content ?? {}).sort()).toEqual(
    [
      "appearance",
      "category",
      "description",
      "handle",
      "instructions",
      "knowledge",
      "name",
      "role",
      "skills",
      "suggestedModel",
      "summary",
      "tags",
    ].sort(),
  );
  expect(whole.body.content?.instructions).toBe("Regue de manhã.");
  expect(whole.body.current).toBeNull();
  if (process.env.SHOW_JSON) console.log(JSON.stringify({ list: list.body, novo: whole.body }, null, 1));

  const approve = (id: string, token = TOKEN) =>
    op<{ itemKey: string; version: number }>(`/submissions/${id}/approve`, { json: {}, token });
  expect((await approve(first.id, READ_TOKEN)).status).toBe(403);
  const approved = await approve(first.id);
  expect([approved.status, approved.body.version]).toEqual([200, 1]);
  const twice = await approve(first.id);
  expect([twice.status, twice.body.error?.code]).toEqual([409, "marketplace_feed.reviewed"]);

  const items = await op<{ items: Record<string, unknown>[] }>("/items");
  const item = items.body.items.find((i) => i.key === approved.body.itemKey);
  expect(item).toMatchObject({
    source: "community",
    editable: false,
    audience: "all",
    authorName: "Ana Teste",
    state: "live",
    version: 1,
    revision: 1,
  });
  expect(items.body.items.every((i) => typeof i.authorName === "string")).toBe(true);

  // A new version: another submission, beside what everyone has now.
  await updateAgent(server.db, ana.user.id, ana.orgId, ana.agent.id, { instructions: "Regue à noite." });
  const next = await ana.call<{ review: string }>(`/listings/${made.body.id}/versions`, {});
  expect([next.status, next.body.review]).toEqual([200, "pending"]);
  const second = (await op<{ submissions: Sub[] }>("/submissions")).body.submissions[0];
  if (!second) throw new Error("nothing waits");
  expect(second.id).not.toBe(first.id);
  const update = await op<Sub>(`/submissions/${second.id}`);
  expect([update.body.isUpdate, update.body.currentVersion]).toEqual([true, 1]);
  expect([update.body.content?.instructions, update.body.current?.instructions]).toEqual([
    "Regue à noite.",
    "Regue de manhã.",
  ]);
  if (process.env.SHOW_JSON) console.log(JSON.stringify({ atualizacao: update.body, item }, null, 1));

  for (const note of ["", "   ", "x".repeat(2001)]) {
    const bad = await op(`/submissions/${second.id}/reject`, { json: { note } });
    expect([bad.status, bad.body.error?.code]).toEqual([400, "invalid_request"]);
  }
  const refusal = await op<{ rejected: boolean }>(`/submissions/${second.id}/reject`, {
    json: { note: "À noite não." },
  });
  expect(refusal.body).toEqual({ rejected: true });
  const late = await approve(second.id);
  expect([late.status, late.body.error?.code]).toEqual([409, "marketplace_feed.reviewed"]);
  const mine = (await ana.call<{ bots: { id: string; feed?: { state: string; note: string } }[] }>("")).body.bots;
  expect(mine.find((b) => b.id === made.body.itemId)?.feed).toMatchObject({ state: "rejected", note: "À noite não." });

  // A third replaces a fourth before anyone decides: the older is still read by its id, and can't be decided.
  const sendVersion = async (instructions: string) => {
    await updateAgent(server.db, ana.user.id, ana.orgId, ana.agent.id, { instructions });
    await ana.call(`/listings/${made.body.id}/versions`, {});
    const waiting = (await op<{ submissions: Sub[] }>("/submissions")).body.submissions;
    if (!waiting[0]) throw new Error("nothing waits");
    expect(waiting).toHaveLength(1);
    return waiting[0].id;
  };
  const older = await sendVersion("Regue ao meio-dia.");
  const newer = await sendVersion("Regue quando chover pouco.");
  expect(newer).not.toBe(older);
  const replaced = await op<Sub>(`/submissions/${older}`);
  expect([replaced.status, replaced.body.state, replaced.body.content?.instructions]).toEqual([
    200,
    "superseded",
    "Regue ao meio-dia.",
  ]);
  for (const decided of [await approve(older), await op(`/submissions/${older}/reject`, { json: { note: "não" } })]) {
    expect([decided.status, decided.body.error?.code, decided.body.error?.params]).toEqual([
      409,
      "marketplace_feed.reviewed",
      { state: "superseded" },
    ]);
  }
  expect((await op("/submissions/01a2d6fc-0000-7000-8000-000000000000")).body.error?.code).toBe(
    "marketplace_submission.not_found",
  );

  // What others made is withdrawn and put back, never edited or deleted.
  const key = approved.body.itemKey;
  const state = (json: object) =>
    op<{ state: string; revision: number }>(`/items/${key}/state`, { method: "PUT", json });
  const stale = await state({ state: "withdrawn", expectedRevision: 7 });
  expect([stale.status, stale.body.error?.code]).toEqual([409, "marketplace_item.stale"]);
  const out = await state({ state: "withdrawn", expectedRevision: 1 });
  expect([out.body.state, out.body.revision]).toEqual(["withdrawn", 2]);
  expect((await state({ state: "live", expectedRevision: 2 })).body.state).toBe("live");
  const edit = await op(`/items/${key}`, {
    method: "PUT",
    json: { expectedRevision: 3, audience: "cloud", content: whole.body.content },
  });
  expect([edit.status, edit.body.error?.code]).toEqual([409, "marketplace_item.community"]);
  expect((await op(`/items/${key}`, { method: "DELETE" })).body.error?.code).toBe("marketplace_item.community");
});

test("a self-hosted server sends to the same review, its own public listings still open there", async () => {
  const site = await cloud();
  const toSite = (async (url: string | URL | Request, init?: RequestInit) =>
    site.server.app.request(new Request(String(url), init))) as typeof fetch;
  const home = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      MARKETPLACE_FEED_URL: "https://feed.example",
      MARKETPLACE_FEED_PUBLIC_KEY: site.publicKey,
    },
    marketplaceFeedFetch: toSite,
  });
  servers.push(home);
  const ana = await workspace(home, "ana@casa.test");
  const bia = await workspace(home, "bia@outra.test");
  const made = await ana.call<{ id: string; itemId: string; review?: string }>("/publish/bot", {
    agentId: ana.agent.id,
    visibility: "public",
  });
  expect(made.body.review).toBeUndefined();
  const seen = (await bia.call<{ bots: { id: string }[] }>("")).body.bots;
  expect(seen.some((b) => b.id === made.body.itemId)).toBe(true);

  const sent = await ana.call<{ state: string }>(`/listings/${made.body.id}/feed`, {});
  expect(sent.body.state).toBe("pending");
  const list = await site.op<{ submissions: Sub[] }>("/submissions");
  expect(list.body.submissions.map((s) => [s.origin, s.fromUrl])).toEqual([
    ["server", new URL(home.config.PUBLIC_URL).origin],
  ]);
  expect((await site.op<{ count: number }>("/unreviewed")).body.count).toBe(0);
  expect((await home.app.request("/api/operator/v1/marketplace/submissions")).status).not.toBe(200);
});
