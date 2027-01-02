import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@contobot/db";
import { refreshMarketplaceFeed } from "@contobot/engine";
import { createLogger } from "../src/logger";
import { marketplaceFeedSourceOf } from "../src/marketplace-feed";
import { createOperatorApp } from "../src/operator/app";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

/**
 * The operator's own Marketplace items (docs/adr/doug-0259-marketplace-panel-items.md), end to end: the API their panel
 * uses, the site that serves the feed and a self-hosted server that reads it.
 */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

const TOKEN = "operator-test-token-".padEnd(48, "x");
const READ_TOKEN = "operator-read-token-".padEnd(48, "y");

// Made up for the test: no real item's text is ever in the repository.
const SECRET_WORDS =
  "Texto de teste gama: pinte a cerca de verde, espere secar e convide o vizinho para ver o resultado.";
const bot = (over: Record<string, unknown> = {}) => ({
  name: "Bot de teste",
  summary: "Pinta cercas",
  description: "Um bot de teste.",
  category: "productivity",
  tags: ["teste"],
  handle: "bot-de-teste",
  role: "Pintura",
  instructions: SECRET_WORDS,
  appearance: null,
  knowledge: [{ kind: "rule", title: "Cor", content: "Sempre verde." }],
  skills: [{ slug: "pintar-cerca", name: "Pintar cerca", description: "Como pintar", body: "Comece pelo alto." }],
  suggestedModel: { provider: "anthropic", model: "claude-opus-5-5", label: "Claude Opus", reason: "Textos longos" },
  ...over,
});

interface Item {
  key: string;
  state: string;
  audience: string;
  version: number;
  revision: number;
  updatedAt: string | null;
  content: Record<string, unknown>;
}
interface Failure {
  error: { code: string; message: string; params?: Record<string, unknown> };
}

async function site(env: Record<string, string> = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const server = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      MARKETPLACE_FEED_SERVE: "true",
      MARKETPLACE_FEED_SIGNING_KEY: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
      MARKETPLACE_FEED_REVIEW: "people",
      ...env,
    },
  });
  servers.push(server);
  const operator = createOperatorApp(
    { db: server.db, config: server.config, version: "test", log: createLogger("error") },
    TOKEN,
    READ_TOKEN,
  );
  const op = (path: string, init: { token?: string; json?: unknown; method?: string } = {}) =>
    operator.request(`/api/operator/v1/marketplace${path}`, {
      method: init.method ?? (init.json === undefined ? "GET" : "POST"),
      headers: { authorization: `Bearer ${init.token ?? TOKEN}`, "content-type": "application/json" },
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
  return { server, op, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}

async function workspace(server: TestServer, email: string) {
  const person = browser(server);
  await signUp(person, email);
  const made = (await (await person("/api/app/organizations", { json: { name: "Casa" } })).json()) as {
    organization: { id: string };
  };
  return { person, orgId: made.organization.id };
}

async function readAgain(server: TestServer, fetchImpl?: typeof fetch) {
  const source = marketplaceFeedSourceOf(server.config, fetchImpl);
  if (!source || !server.engine.artifacts) throw new Error("no feed source");
  await refreshMarketplaceFeed(
    { db: server.db, blobs: server.engine.artifacts.blobs, pubsub: server.adapters.pubsub },
    source,
    { force: true },
  );
}

const served = async (server: TestServer) => {
  const signed = (await (await server.app.request("/api/marketplace-feed/v1/feed")).json()) as { body: string };
  return (JSON.parse(Buffer.from(signed.body, "base64").toString("utf8")) as { items: { name: string }[] }).items;
};

test("the panel's contract: options, built-in items read only, drafts, saves, states and deletes", async () => {
  const { op } = await site();
  const options = (await (await op("/options")).json()) as {
    categories: { id: string; label: string }[];
    models: { provider: string; model: string; label: string }[];
  };
  expect(options.categories.find((c) => c.id === "productivity")?.label).toBe("Produtividade");
  expect(options.models.some((m) => m.provider === "anthropic" && m.model && m.label)).toBe(true);

  const list = (await (await op("/items")).json()) as { items: (Item & { source: string })[] };
  const builtin = list.items[0];
  if (!builtin) throw new Error("no built-in item");
  expect(list.items.every((i) => i.source === "builtin" && i.state === "live" && i.audience === "all")).toBe(true);
  expect("content" in builtin).toBe(false);
  expect((await op(`/items/${builtin.key}`)).status).toBe(200);
  // Content, so closed to the token that only looks things up.
  for (const path of ["/options", "/items", `/items/${builtin.key}`]) {
    expect((await op(path, { token: READ_TOKEN })).status).toBe(403);
  }

  const failure = async (res: Response, status: number) => {
    expect(res.status).toBe(status);
    return ((await res.json()) as Failure).error;
  };
  const edit = { expectedRevision: 1, audience: "all", content: bot() };
  for (const res of [
    await op(`/items/${builtin.key}`, { method: "PUT", json: edit }),
    await op(`/items/${builtin.key}/state`, { method: "PUT", json: { state: "withdrawn" } }),
    await op(`/items/${builtin.key}`, { method: "DELETE" }),
  ]) {
    expect((await failure(res, 409)).code).toBe("marketplace_item.builtin");
  }

  const draft = { kind: "bot", audience: "cloud", state: "draft", content: bot() };
  expect((await failure(await op("/items", { token: READ_TOKEN, json: draft }), 403)).code).toBe("forbidden");
  const res = await op("/items", { json: draft });
  expect(res.status).toBe(201);
  const made = (await res.json()) as Item;
  expect(made).toMatchObject({
    source: "panel",
    editable: true,
    kind: "bot",
    audience: "cloud",
    state: "draft",
    version: 0,
    revision: 1,
    installCount: 0,
  });
  expect(made.content).toEqual(bot());
  // What is read goes back as it is.
  const saved = await op(`/items/${made.key}`, {
    method: "PUT",
    json: { expectedRevision: 1, audience: "cloud", content: made.content },
  });
  expect(saved.status).toBe(200);
  expect(((await saved.json()) as Item).content).toEqual(made.content);

  const stale = await failure(await op(`/items/${made.key}`, { method: "PUT", json: edit }), 409);
  expect([stale.code, stale.params]).toEqual(["marketplace_item.stale", { revision: 2 }]);
  const taken = await failure(await op("/items", { json: draft }), 409);
  expect([taken.code, taken.params]).toEqual(["marketplace_item.taken", { field: "content.handle" }]);
  const state = (json: object) => op(`/items/${made.key}/state`, { method: "PUT", json });
  expect((await failure(await state({ state: "live", expectedRevision: 1 }), 409)).code).toBe("marketplace_item.stale");
  const live = (await (await state({ state: "live", expectedRevision: 2 })).json()) as Item;
  expect([live.state, live.version, live.revision]).toEqual(["live", 1, 3]);
  expect((await failure(await state({ state: "draft" }), 409)).code).toBe("marketplace_item.published");
  expect((await failure(await op(`/items/${made.key}`, { method: "DELETE" }), 409)).code).toBe(
    "marketplace_item.not_draft",
  );

  const other = (await (
    await op("/items", { json: { ...draft, content: bot({ handle: "outro-bot" }) } })
  ).json()) as Item;
  const gone = (path: string) => op(`/items/${other.key}${path}`, { method: "DELETE" });
  expect((await failure(await gone("?expectedRevision=9"), 409)).code).toBe("marketplace_item.stale");
  expect((await gone("?expectedRevision=1")).status).toBe(204);
  expect((await failure(await op(`/items/${other.key}`), 404)).code).toBe("marketplace_item.not_found");
});

test("a 400 names the field, and the limits are the feed's", async () => {
  const { op } = await site();
  const bad = async (content: Record<string, unknown>, kind = "bot") => {
    const res = await op("/items", { json: { kind, audience: "all", state: "draft", content } });
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as Failure;
    expect(error.message).toContain(String(error.params?.field));
    return error.params?.field;
  };
  expect(await bad(bot({ name: "" }))).toBe("content.name");
  expect(await bad(bot({ handle: "a".repeat(33) }))).toBe("content.handle");
  expect(await bad(bot({ category: "nada" }))).toBe("content.category");
  expect(await bad(bot({ skills: [{ slug: "Com Espaço", name: "x", description: "x", body: "x" }] }))).toBe(
    "content.skills.0.slug",
  );
  const model = { provider: null, model: null, label: "x", reason: null };
  expect(await bad(bot({ suggestedModel: { ...model, label: "x".repeat(81) } }))).toBe("content.suggestedModel.label");
  expect(await bad(bot({ suggestedModel: { ...model, reason: "x".repeat(301) } }))).toBe(
    "content.suggestedModel.reason",
  );
  const many = (n: number) => Array.from({ length: n }, () => ({ kind: "fact", title: "t", content: "c" }));
  expect(await bad(bot({ knowledge: many(51) }))).toBe("content.knowledge");
  const body = "palavra ".repeat(12_000);
  const heavy = Array.from({ length: 6 }, (_, i) => ({ slug: `s-${i}`, name: "S", description: "d", body }));
  expect(await bad(bot({ skills: heavy }))).toBe("content");
  // Built at run time: a key-shaped literal would stop the source offer (doug-0125).
  const key = `${["sk", "ant", "api03"].join("-")}-${"A".repeat(40)}`;
  expect(await bad(bot({ instructions: `use ${key}` }))).toBe("content.instructions");
  expect(await bad({ name: "S", category: "productivity", slug: "s", skillDescription: "", body: "x" }, "skill")).toBe(
    "content.skillDescription",
  );

  const full = await op("/items", {
    json: { kind: "bot", audience: "all", state: "live", content: bot({ knowledge: many(50) }) },
  });
  expect(full.status).toBe(201);
});

test("a server that serves no feed has none of it", async () => {
  const { op } = await site({ MARKETPLACE_FEED_SERVE: "false" });
  for (const res of [await op("/options"), await op("/items"), await op("/items/feed-x")]) {
    expect(res.status).toBe(404);
    expect(((await res.json()) as Failure).error.code).toBe("marketplace_feed.off");
  }
});

test("an item for the cloud is installed there and is in nothing anyone outside can read", async () => {
  const { server, op, publicKey } = await site();
  const make = async (audience: string, state: string, content: Record<string, unknown>) =>
    (await (await op("/items", { json: { kind: "bot", audience, state, content } })).json()) as Item;
  const cloud = await make("cloud", "live", bot({ name: "Reservado" }));
  const draft = await make("all", "draft", bot({ name: "Rascunho", handle: "rascunho" }));
  const open = await make(
    "all",
    "live",
    bot({ name: "Aberto", handle: "aberto", instructions: "Diga oi.", skills: [] }),
  );
  await readAgain(server);

  const ana = await workspace(server, "ana@casa.test");
  const catalog = (await (await ana.person(`/api/app/organizations/${ana.orgId}/marketplace`)).json()) as {
    bots: { id: string; name: string; source: string; authorName: string; suggestedModel?: { label: string } }[];
  };
  const mine = catalog.bots.filter((b) => b.source === "feed");
  expect(mine.map((b) => b.name).sort()).toEqual(["Aberto", "Reservado"]);
  expect(mine.every((b) => b.authorName === "ContoBot" && b.suggestedModel?.label === "Claude Opus")).toBe(true);
  const added = await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/bots/${cloud.key}/import`, {
    json: {},
  });
  expect(added.status).toBe(201);
  const agentId = ((await added.json()) as { agent: { id: string } }).agent.id;
  const counted = (await (await op(`/items/${cloud.key}`)).json()) as { installCount: number };
  expect(counted.installCount).toBe(1);

  // Every way out with no login, or from another server.
  expect((await served(server)).map((i) => i.name)).toEqual(["Aberto"]);
  const id = cloud.key.replace("feed-", "");
  for (const path of [
    `/api/marketplace-feed/v1/links/${id}`,
    `/api/marketplace-feed/v1/links/${cloud.key}`,
    `/api/app/marketplace-share/${id}`,
    `/api/app/marketplace-public/${cloud.key}`,
    `/api/app/marketplace-public/${draft.key}`,
    `/s/${id}`,
    `/marketplace/${cloud.key}`,
  ]) {
    const res = await server.app.request(path);
    const text = await res.text();
    expect([path, text.includes("Texto de teste gama"), text.includes("Reservado")]).toEqual([path, false, false]);
    if (path.startsWith("/api/")) expect([path, res.status >= 400]).toEqual([path, true]);
  }
  expect((await server.app.request(`/api/app/marketplace-public/${open.key}`)).status).toBe(200);
  const grid = await (await ana.person("/api/app/marketplace-public?locale=pt")).text();
  expect(grid).toContain("Aberto");
  expect(grid).not.toContain("Reservado");

  // Nor through the customer who installed it.
  const shared = await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/share`, { json: { agentId } });
  expect(shared.status).toBe(400);
  expect(((await shared.json()) as Failure).error.code).toBe("marketplace.cloud_only");
  const published = await ana.person(`/api/app/organizations/${ana.orgId}/marketplace/publish/bot`, {
    json: { agentId, name: "Copia", visibility: "public" },
  });
  expect(published.status).toBe(400);
  expect(((await published.json()) as Failure).error.code).toBe("marketplace.cloud_only");

  // A self-hosted server: only what is for everyone, until the cloud's item is opened to all, and again when it isn't.
  const toSite = (async (url: string | URL | Request, init?: RequestInit) =>
    server.app.request(new Request(String(url), init))) as typeof fetch;
  const home = await createTestServer({
    env: { ALLOW_SIGNUP: "true", MARKETPLACE_FEED_URL: "https://feed.example", MARKETPLACE_FEED_PUBLIC_KEY: publicKey },
    marketplaceFeedFetch: toSite,
  });
  servers.push(home);
  const names = async () => {
    await readAgain(home, toSite);
    return (await home.db.select().from(schema.marketplaceFeedRemote)).map((r) => r.name).sort();
  };
  expect(await names()).toEqual(["Aberto"]);
  const turn = async (audience: string, expectedRevision: number) =>
    expect(
      (
        await op(`/items/${cloud.key}`, {
          method: "PUT",
          json: { expectedRevision, audience, content: bot({ name: "Reservado" }) },
        })
      ).status,
    ).toBe(200);
  await turn("all", 1);
  expect(await names()).toEqual(["Aberto", "Reservado"]);
  await turn("cloud", 2);
  // The very next read, with no wait for the signed copy to age.
  expect((await served(server)).map((i) => i.name)).toEqual(["Aberto"]);
  expect(await names()).toEqual(["Aberto"]);
  await op(`/items/${open.key}/state`, { method: "PUT", json: { state: "withdrawn" } });
  expect(await served(server)).toEqual([]);
  const [agent] = await server.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
  expect(agent?.instructions).toBe(SECRET_WORDS);
});

test("the review routes never touch the operator's own items", async () => {
  const { server, op } = await site();
  const made = (await (
    await op("/items", { json: { kind: "bot", audience: "cloud", state: "live", content: bot() } })
  ).json()) as Item;
  const operator = createOperatorApp(
    { db: server.db, config: server.config, version: "test", log: createLogger("error") },
    TOKEN,
  );
  const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
  const base = "/api/operator/v1/review/marketplace-feed/items";
  expect(await (await operator.request(base, { headers })).json()).toEqual({ items: [] });
  const res = await operator.request(`${base}/${made.key.replace("feed-", "")}/state`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ state: "withdrawn" }),
  });
  expect(res.status).toBe(404);
});
