import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createArtifact, FEED_LIMITS, refreshMarketplaceFeed } from "@contobot/engine";
import { createLogger } from "../src/logger";
import { marketplaceFeedSourceOf } from "../src/marketplace-feed";
import { createOperatorApp } from "../src/operator/app";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/**
 * Mini-apps in the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md), end to end: ContoBot Cloud, its operator's
 * panel and a self-hosted server that reads its feed and sends to it.
 */

const servers: TestServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

const TOKEN = "operator-test-token-".padEnd(48, "x");
type Json = Record<string, unknown>;

// Made up for the test: no real item's page is ever in the repository.
const WORDS =
  "Texto de teste delta: regue os vasos da varanda, conte as folhas novas e escreva o total na etiqueta de madeira.";
const PAGE = `<!doctype html><p>${WORDS}</p>`;
const content = (over: Json = {}) => ({
  name: "Vasos da varanda",
  summary: "Conta folhas",
  description: "",
  category: "operations",
  tags: ["teste"],
  html: PAGE,
  uses: [],
  suggestedModel: null,
  ...over,
});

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
    "operator-read-token-".padEnd(48, "y"),
  );
  const op = async <T = Json>(path: string, json?: unknown, method = json === undefined ? "GET" : "POST") => {
    const res = await operator.request(`/api/operator/v1/marketplace${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    return { status: res.status, body: (await res.json()) as T & { error?: { code: string; params?: Json } } };
  };
  return { server, op, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
}

async function home(site: TestServer, publicKey: string, env: Record<string, string> = {}) {
  const toSite = (async (url: string | URL | Request, init?: RequestInit) =>
    site.app.request(new Request(String(url), init))) as typeof fetch;
  const server = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      MARKETPLACE_FEED_URL: "https://feed.example",
      MARKETPLACE_FEED_PUBLIC_KEY: publicKey,
      ...env,
    },
    marketplaceFeedFetch: toSite,
  });
  servers.push(server);
  return { server, read: () => read(server, toSite) };
}

async function read(server: TestServer, fetchImpl?: typeof fetch) {
  const source = marketplaceFeedSourceOf(server.config, fetchImpl);
  if (!source || !server.engine.artifacts) throw new Error("no feed source");
  const deps = { db: server.db, blobs: server.engine.artifacts.blobs, pubsub: server.adapters.pubsub };
  return refreshMarketplaceFeed(deps, source, { force: true });
}

async function workspace(server: TestServer, email: string) {
  const person = browser(server);
  await signUp(person, email);
  const org = await seedOrg(person);
  const call = callOf(person, org.orgId);
  return { ...org, person, call };
}

const callOf =
  (person: ReturnType<typeof browser>, orgId: string) =>
  async <T = Json>(path: string, json?: unknown, method = json === undefined ? "GET" : "POST") => {
    const res = await person(`/api/app/organizations/${orgId}${path}`, { method, ...(json ? { json } : {}) });
    return { status: res.status, body: (await res.json()) as T & { error?: { code: string } } };
  };

type Ws = Awaited<ReturnType<typeof workspace>>;

async function savedApp(server: TestServer, ws: Ws, html: string) {
  if (!server.engine.artifacts) throw new Error("no artifacts");
  const artifact = await createArtifact(
    server.engine.artifacts,
    { type: "agent", agentId: ws.agentId, channelId: ws.channelId },
    ws.orgId,
    { title: "Contador", channelId: ws.channelId, content: { kind: "html", html, uses: [] } },
  );
  const { body } = await ws.call<{ app: { id: string } }>("/local-apps", { artifactId: artifact.id });
  return body.app.id;
}

const KINDS = "kinds=bot,skill,app";

test("the panel gets mini-apps only when it asks, with the page whole and what it seems to hold", async () => {
  const { op } = await cloud();
  const options = await op<{ kinds: string[] }>("/options");
  expect(options.body.kinds).toEqual(["bot", "skill", "app"]);

  const html = `${PAGE}<p>Fale com ana@empresa.com.br</p>`;
  const made = await op("/items", { kind: "app", audience: "all", state: "live", content: content({ html }) });
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({
    kind: "app",
    source: "panel",
    editable: true,
    version: 1,
    content: { html, uses: [], suggestedModel: null },
    alerts: [{ kind: "email", count: 1, examples: ["ana@empresa.com.br"] }],
  });
  const key = String(made.body.key);

  // The panel on the air asks for nothing: it never meets a kind it has no screen for.
  type Items = { items: { key: string; kind: string }[] };
  const kindsOf = async (query: string) => [
    ...new Set((await op<Items>(`/items${query}`)).body.items.map((i) => i.kind)),
  ];
  expect((await kindsOf("")).sort()).toEqual(["bot", "skill"]);
  expect((await kindsOf(`?${KINDS}`)).sort()).toEqual(["app", "bot", "skill"]);
  expect(await kindsOf("?kinds=app")).toEqual(["app"]);
  expect((await op(`/items/${key}`)).body.error?.code).toBe("marketplace_item.not_found");
  expect((await op(`/items/${key}?${KINDS}`)).body).toMatchObject({ key, content: { html } });
  expect((await op("/items?kinds=app,page")).status).toBe(400);

  const saved = await op(
    `/items/${key}`,
    { expectedRevision: 1, audience: "cloud", content: content({ html: `${PAGE}<p>2</p>` }) },
    "PUT",
  );
  expect(saved.body).toMatchObject({ version: 2, audience: "cloud", alerts: [] });
  const state = await op(`/items/${key}/state`, { state: "withdrawn" }, "PUT");
  expect(state.body).toMatchObject({ state: "withdrawn" });
});

test("what the panel can't publish is refused by name", async () => {
  const { op } = await cloud();
  const make = (over: Json) => op("/items", { kind: "app", audience: "all", state: "live", content: content(over) });
  const services = await make({ uses: ["github:list"] });
  expect([services.status, services.body.error?.code]).toEqual([400, "marketplace_app.uses_services"]);
  expect(services.body.error?.params).toMatchObject({ field: "content.uses", services: "github:list" });
  const key = `${["sk", "ant", "api03"].join("-")}-${"A1b2C3d4".repeat(6)}`;
  expect((await make({ html: `<script>k="${key}"</script>` })).body.error).toMatchObject({
    code: "marketplace.contains_secret",
    params: { field: "content.html" },
  });
  const big = await make({ html: "é".repeat(300 * 1024) });
  expect([big.status, big.body.error?.code]).toEqual([400, "local_app.too_large"]);
  expect((await make({ html: " " })).body.error?.params).toMatchObject({ field: "content.html" });
  // The largest page there can be does go in.
  expect((await make({ html: "a".repeat(FEED_LIMITS.html) })).status).toBe(201);
});

test("a self-hosted workspace sends one, the panel approves it and another adds it", async () => {
  const { server, op, publicKey } = await cloud();
  const { server: self, read: readFeed } = await home(server, publicKey);
  const ana = await workspace(self, "ana@casa.test");
  const appId = await savedApp(self, ana, "<p>Conta folhas 123</p>");

  const looked = await ana.call(`/local-apps/${appId}/marketplace/preview`);
  expect(looked.status).toBe(200);
  const card = { name: "Contador de folhas", summary: "Conta folhas", pageHash: looked.body.pageHash };
  const path = `/local-apps/${appId}/marketplace/submission`;
  expect((await ana.call(path, card)).status).toBe(400);
  expect((await ana.call(path, { ...card, confirmedPublic: false })).status).toBe(400);
  const sent = await ana.call<{ app: Json }>(path, { ...card, confirmedPublic: true });
  expect(sent.status).toBe(200);
  expect(sent.body.app.submission).toMatchObject({ state: "pending" });

  type Subs = { submissions: { id: string; kind: string }[]; pendingCount: number };
  expect((await op<Subs>("/submissions")).body).toEqual({ submissions: [], pendingCount: 0 });
  const queue = (await op<Subs>(`/submissions?${KINDS}`)).body;
  expect(queue).toMatchObject({ pendingCount: 1, submissions: [{ kind: "app", origin: "server" }] });
  const id = queue.submissions[0]?.id;
  expect((await op(`/submissions/${id}`)).status).toBe(404);
  const whole = await op<{ content: { html: string }; alerts: unknown[] }>(`/submissions/${id}?${KINDS}`);
  expect(whole.body.content.html).toContain("Conta folhas 123");
  expect(whole.body.alerts).toEqual([]);
  const approved = await op<{ itemKey: string }>(`/submissions/${id}/approve`, {});
  expect(approved.status).toBe(200);

  await readFeed();
  const bia = await workspace(self, "bia@outra.test");
  type Catalog = { apps: { id: string; name: string; version: number }[] };
  const { apps } = (await bia.call<Catalog>("/marketplace")).body;
  expect(apps.map((a) => a.name)).toEqual(["Contador de folhas"]);
  const item = `/marketplace/apps/${approved.body.itemKey}`;
  expect((await bia.call(item)).body).toMatchObject({ canInstall: true, canShare: true, canUpdate: false });
  expect((await bia.call(`${item}/install`, { shared: true, version: 9 })).status).toBe(409);
  const added = await bia.call<{ app: { id: string } }>(`${item}/install`, { shared: true, version: 1 });
  expect(added.status).toBe(201);
  expect((await bia.call(`${item}/install`, { shared: true, version: 1 })).status).toBe(200);
  const doc = await bia.call<{ document: Json }>(`/local-apps/${added.body.app.id}/document`);
  expect(JSON.stringify(doc.body)).toContain("Conta folhas 123");

  const member = await joinByInvitation(self, bia.person, bia.orgId, "caio@outra.test");
  const caio = callOf(member, bia.orgId);
  expect((await caio(item)).body).toMatchObject({ canShare: false, installedAppId: added.body.app.id });

  const back = await ana.call<{ app: Json }>(path, undefined, "DELETE");
  expect(back.body.app.submission).toBeNull();
  await readFeed();
  expect((await bia.call<Catalog>("/marketplace")).body.apps).toEqual([]);

  // Removed while it waits: nobody here could take it back after.
  const other = await savedApp(self, ana, "<p>Outra página</p>");
  const seen = await ana.call(`/local-apps/${other}/marketplace/preview`);
  const otherCard = { ...card, name: "Outra", pageHash: seen.body.pageHash, confirmedPublic: true };
  await ana.call(`/local-apps/${other}/marketplace/submission`, otherCard);
  expect((await op<Subs>(`/submissions?${KINDS}`)).body.pendingCount).toBe(1);
  expect((await ana.call(`/local-apps/${other}`, undefined, "DELETE")).status).toBe(200);
  expect((await op<Subs>(`/submissions?${KINDS}`)).body.pendingCount).toBe(0);
  expect((await bia.call(`/local-apps/${added.body.app.id}/document`)).status).toBe(200);
});

test("the cloud's own stay there: no list, page, link or login-less catalog has them", async () => {
  const { server, op, publicKey } = await cloud();
  const made = await op("/items", { kind: "app", audience: "cloud", state: "live", content: content() });
  const open = await op("/items", {
    kind: "app",
    audience: "all",
    state: "live",
    content: content({ name: "Aberto", html: "<p>Para todos</p>" }),
  });
  const key = String(made.body.key);
  await read(server);
  const ana = await workspace(server, "ana@casa.test");
  type Catalog = { apps: { name: string }[] };
  expect((await ana.call<Catalog>("/marketplace")).body.apps.map((a) => a.name).sort()).toEqual([
    "Aberto",
    "Vasos da varanda",
  ]);

  const get = async (path: string) => {
    const res = await server.app.request(path);
    const text = await res.text();
    const signed = text.startsWith("{") ? (JSON.parse(text) as { body?: string }) : {};
    return { status: res.status, said: text + Buffer.from(signed.body ?? "", "base64").toString("utf8") };
  };
  const id = key.replace("feed-", "");
  for (const path of [
    "/api/marketplace-feed/v1/feed",
    "/api/marketplace-feed/v1/apps",
    `/api/marketplace-feed/v1/apps/${id}`,
    "/api/app/marketplace-public",
    `/api/app/marketplace-public/${key}`,
    `/api/app/marketplace-share/${id}`,
    `/marketplace/${key}`,
  ]) {
    const { said } = await get(path);
    expect(said).not.toContain("Vasos da varanda");
    expect(said).not.toContain("regue os vasos");
  }
  expect((await get(`/api/marketplace-feed/v1/apps/${id}`)).status).toBe(404);
  const openId = String(open.body.key).replace("feed-", "");
  expect((await get(`/api/marketplace-feed/v1/apps/${openId}`)).said).toContain("Para todos");
  // Even one for everyone is only for who signed in.
  expect((await get(`/api/app/marketplace-public/feed-${openId}`)).status).toBe(404);
  expect((await get("/api/marketplace-feed/v1/feed")).said).not.toContain("Aberto");

  const { server: self, read: readFeed } = await home(server, publicKey);
  await readFeed();
  const bia = await workspace(self, "bia@outra.test");
  expect((await bia.call<Catalog>("/marketplace")).body.apps.map((a) => a.name)).toEqual(["Aberto"]);
  expect((await bia.call(`/marketplace/apps/${key}`)).body.error?.code).toBe("marketplace_app.gone");

  // Added, and then sent again as one's own.
  const added = await ana.call<{ app: { id: string } }>(`/marketplace/apps/${key}/install`, {
    shared: true,
    version: 1,
  });
  const again = await ana.call(`/local-apps/${added.body.app.id}/marketplace/preview`);
  expect(again.body.error?.code).toBe("marketplace.cloud_only");
  const pasted = await savedApp(server, ana, `<h1>Meu app</h1><p>${WORDS}</p>`);
  expect((await ana.call(`/local-apps/${pasted}/marketplace/preview`)).body.error?.code).toBe("marketplace.cloud_only");
});

test("with LOCAL_APPS off nothing of it shows, on the site or on a server that reads it", async () => {
  const on = await cloud();
  await on.op("/items", { kind: "app", audience: "all", state: "live", content: content() });
  const self = await home(on.server, on.publicKey, { LOCAL_APPS: "false" });
  await self.read();
  const ana = await workspace(self.server, "ana@casa.test");
  expect("apps" in (await ana.call("/marketplace")).body).toBe(false);
  for (const [path, json] of [
    ["/marketplace/apps/feed-x", undefined],
    ["/marketplace/apps/feed-x/install", { shared: true, version: 1 }],
    ["/local-apps/la_starter_ledger__/marketplace/preview", undefined],
    ["/local-apps/la_starter_ledger__/marketplace/update", { version: 1 }],
  ] as const) {
    const res = await ana.call(path, json);
    expect([path, res.status, res.body.error?.code]).toEqual([path, 404, "local_apps.off"]);
  }

  const off = await cloud({ LOCAL_APPS: "false" });
  expect((await off.op<{ kinds: string[] }>("/options")).body.kinds).toEqual(["bot", "skill"]);
  const refused = await off.op("/items", { kind: "app", audience: "all", state: "live", content: content() });
  expect([refused.status, refused.body.error?.code]).toEqual([404, "local_apps.off"]);
  expect((await off.op(`/items?${KINDS}`)).status).toBe(200);
  for (const path of ["apps", `apps/${crypto.randomUUID()}`]) {
    expect((await off.server.app.request(`/api/marketplace-feed/v1/${path}`)).status).toBe(404);
  }
  // A server that has them, sending to a site that doesn't.
  const other = await home(off.server, off.publicKey);
  const bia = await workspace(other.server, "bia@outra.test");
  const appId = await savedApp(other.server, bia, "<p>Conta</p>");
  const looked = await bia.call(`/local-apps/${appId}/marketplace/preview`);
  const sent = await bia.call(`/local-apps/${appId}/marketplace/submission`, {
    name: "Conta",
    summary: "Conta",
    pageHash: looked.body.pageHash,
    confirmedPublic: true,
  });
  expect(sent.body.error?.code).toBe("marketplace_app.not_taken");
});
