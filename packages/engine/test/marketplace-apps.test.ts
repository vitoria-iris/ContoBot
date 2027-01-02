import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@contobot/db";
import {
  appBody,
  approveFeedSubmission,
  approveSubmission,
  buildAppsBody,
  buildFeedBody,
  checkAppPage,
  createArtifact,
  createChannel,
  createPanelItem,
  FEED_LIMITS,
  feedStamp,
  getLocalApp,
  getLocalAppDocument,
  getMarketplaceApp,
  getSubmission,
  installMarketplaceApp,
  LOCAL_APP_HTML_MAX_BYTES,
  listFeedItems,
  listFeedSubmissions,
  listLocalApps,
  listMarketplaceCatalog,
  listPanelItems,
  listSubmissions,
  type MarketplaceAppsDeps,
  type MarketplaceFeedSource,
  openApp,
  openApps,
  openFeed,
  type PanelAppContent,
  personalDataIn,
  previewAppPublish,
  publicMarketplaceCatalog,
  publicMarketplaceItem,
  publishApp,
  refreshMarketplaceFeed,
  rejectSubmission,
  runLocalAppRpc,
  saveLocalApp,
  setPanelItemState,
  shareMarketplaceListing,
  signApp,
  signApps,
  signFeed,
  submitListingToFeed,
  unpublishApp,
  updateMarketplaceApp,
  updatePanelItem,
  withdrawOwnFeedItem,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/** Mini-apps in the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md): what goes in, what leaves, who sees it. */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const code = (c: string) => ({ code: c });
const auto: MarketplaceFeedSource = { kind: "local", review: "auto", apps: true };
const deps = (fx: Fixture, feed: MarketplaceFeedSource | null = auto): MarketplaceAppsDeps => ({
  db: fx.db,
  pubsub: fx.pubsub,
  artifacts: fx.artifactDeps,
  feed,
});
const read = (fx: Fixture, feed: MarketplaceFeedSource = auto) =>
  refreshMarketplaceFeed({ db: fx.db, blobs: fx.artifactDeps.blobs, pubsub: fx.pubsub }, feed, { force: true });
const catalogApps = async (fx: Fixture, userId = fx.owner.id) =>
  (await listMarketplaceCatalog(fx.db, userId, fx.org.id, { locale: "pt-BR", apps: true })).apps ?? [];

// Made-up words, long enough to be told apart: no real item's page is ever in the repository.
const WORDS =
  "Texto de teste gama: pese as maçãs da cesta amarela, anote cada peso na lousa e some tudo antes de guardar a balança.";
const PAGE = `<!doctype html><title>Balança</title><p>${WORDS}</p><script>contobot.state.set("peso", 3)</script>`;

const app = (over: Partial<PanelAppContent> = {}): PanelAppContent => ({
  name: "Balança de maçãs",
  summary: "Soma os pesos",
  description: "",
  category: "operations",
  tags: ["teste"],
  html: PAGE,
  uses: ["state"],
  suggestedModel: null,
  ...over,
});

async function panelApp(fx: Fixture, audience: "all" | "cloud" = "all", over: Partial<PanelAppContent> = {}) {
  const item = await createPanelItem(fx.db, { audience, state: "live", content: app(over) });
  await read(fx);
  return item;
}

let rooms = 0;
/** A page an agent made in a conversation, saved as an app by `ownerId`. */
async function savedApp(fx: Fixture, html: string, uses: string[] = ["state"], ownerId = fx.owner.id) {
  const channel = await createChannel(fx.db, fx.owner.id, fx.org.id, { name: `sala-${++rooms}` });
  const artifact = await createArtifact(
    fx.artifactDeps,
    { type: "agent", agentId: fx.agent.id, channelId: channel.id },
    fx.org.id,
    { title: "Minha balança", channelId: channel.id, content: { kind: "html", html, uses } },
  );
  return (await saveLocalApp(deps(fx), ownerId, fx.org.id, { artifactId: artifact.id })).app;
}

const save = (fx: Fixture, item: { key: string; revision: number }, content: PanelAppContent) =>
  updatePanelItem(fx.db, item.key, { expectedRevision: item.revision, audience: "all", content });

const send = async (fx: Fixture, appId: string, feed: MarketplaceFeedSource = auto, name = "Minha balança") => {
  const preview = await previewAppPublish(deps(fx, feed), fx.owner.id, fx.org.id, appId);
  return publishApp(deps(fx, feed), fx.owner.id, fx.org.id, appId, {
    pageHash: preview.pageHash,
    name,
    summary: "Pesa e soma",
  });
};

describe("the page", () => {
  test("one that calls a service is refused, however it says so; only `state` passes", () => {
    const check = (html: unknown, uses?: unknown) => checkAppPage({ html, uses }, { secrets: true });
    for (const uses of [["github:list"], ["state", "nibo:clientes"], "github:list", [{ a: 1 }], ["nonsense"]]) {
      expect(() => check("<p>oi</p>", uses)).toThrow("connected services");
    }
    expect(() => check('<!-- dougbot-uses:["github:list"] --><p>oi</p>', [])).toThrow("connected services");
    expect(() => check(`<meta name="dougbot-uses" content='["a:b"]'><p>oi</p>`)).toThrow("connected services");
    expect(() => check("dougbot-uses".repeat(30))).toThrow("connected services");
    expect(check("<p>oi</p>").uses).toEqual([]);
    expect(check("<p>oi</p>", ["state"]).uses).toEqual(["state"]);
    // One from before `uses` that keeps values says it does.
    expect(check(PAGE, []).uses).toEqual(["state"]);
  });

  test("an empty one, one over 512 KB and one with a key are refused", () => {
    const check = (html: unknown) => () => checkAppPage({ html, uses: [] }, { secrets: true });
    expect(check(" ")).toThrow("no page");
    expect(check(3)).toThrow("no page");
    expect(check("a\0b")).toThrow("can't be kept");
    expect(check("a".repeat(LOCAL_APP_HTML_MAX_BYTES))).not.toThrow();
    expect(check("a".repeat(LOCAL_APP_HTML_MAX_BYTES + 1))).toThrow("too large");
    // Built at run time: a key-shaped literal would stop the source offer (doug-0125).
    const key = `${["sk", "ant", "api03"].join("-")}-${"A1b2C3d4".repeat(6)}`;
    expect(check(`<script>const k="${key}"</script>`)).toThrow("secret");
  });

  test("people's data is pointed out, in the words or only in the code", () => {
    const html = `<p>Cliente 529.982.247-25</p><p>11.222.333/0001-81</p>
      <script>const c=[{mail:"ana@empresa.com.br",tel:"(11) 98765-4321"},{mail:"ANA@empresa.com.br"}]</script>
      <p>ana&#64;outra.com</p><p>529.<b>982</b>.247-25</p>`;
    expect(personalDataIn(html).map((a) => [a.kind, a.count])).toEqual([
      ["cpf", 1],
      ["cnpj", 1],
      ["email", 2],
      ["phone", 1],
    ]);
    expect(personalDataIn(PAGE)).toEqual([]);
    // A page made to be slow to read isn't.
    const started = performance.now();
    for (const bad of ["<", "<a", "&#", "a@", "1.1.", "(11) "]) personalDataIn(bad.repeat(100_000));
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe("what is served", () => {
  test("the format 1 feed is the same with or without apps, and the apps' list has no page", async () => {
    f = await setup();
    const now = new Date("2027-01-02T12:00:00Z");
    const before = JSON.stringify(await buildFeedBody(f.db, now));
    const item = await panelApp(f);
    expect(JSON.stringify(await buildFeedBody(f.db, now))).toBe(before);

    const list = await buildAppsBody(f.db);
    expect(list.apps.map((a) => [a.name, a.version, a.uses])).toEqual([["Balança de maçãs", 1, ["state"]]]);
    expect(list.apps[0]?.htmlBytes).toBe(Buffer.byteLength(PAGE));
    expect(JSON.stringify(list)).not.toContain("cesta amarela");
    const id = item.key.replace("feed-", "");
    expect((await appBody(f.db, id))?.item.payload).toEqual({ html: PAGE, uses: ["state"] });
  });

  test("signed, each opens with its key alone, and never as another of the three", async () => {
    f = await setup();
    const { privateKey: priv, publicKey: pub } = generateKeyPairSync("ed25519");
    const key = priv.export({ type: "pkcs8", format: "der" }).toString("base64");
    const open = pub.export({ type: "spki", format: "der" }).toString("base64");
    const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const item = await panelApp(f);
    const id = item.key.replace("feed-", "");
    const body = await appBody(f.db, id);
    if (!body) throw new Error("not served");
    const list = signApps(await buildAppsBody(f.db), key);
    const one = signApp(body, key);
    const feed = signFeed(await buildFeedBody(f.db), key);
    expect(openApps(list, open).apps).toHaveLength(1);
    expect(openApp(one, open, id).name).toBe("Balança de maçãs");
    expect(() => openApps(list, other)).toThrow("bad_signature");
    expect(() => openApp(one, open, crypto.randomUUID())).toThrow();
    expect(() => openFeed(list, open)).toThrow("invalid");
    expect(() => openFeed(one, open)).toThrow("invalid");
    expect(() => openApps(feed, open)).toThrow("invalid");
  });

  test("another server adds the signed page, and refuses one older than it knows, or forged", async () => {
    f = await setup();
    const { privateKey: priv, publicKey: pub } = generateKeyPairSync("ed25519");
    const key = priv.export({ type: "pkcs8", format: "der" }).toString("base64");
    const item = await panelApp(f);
    const id = item.key.replace("feed-", "");
    const serve = async () => ({
      feed: signFeed(await buildFeedBody(fx.db), key),
      apps: signApps(await buildAppsBody(fx.db), key),
      app: await appBody(fx.db, id).then((b) => b && signApp(b, key)),
    });
    const fx = f;
    let site: Awaited<ReturnType<typeof serve>> | { feed: unknown; apps: unknown; app: unknown } = await serve();
    const first = site;
    const remote: MarketplaceFeedSource = {
      kind: "remote",
      url: "https://contobot.test",
      publicKey: pub.export({ type: "spki", format: "der" }).toString("base64"),
      apps: true,
      fetch: (async (url: string | URL | Request) => {
        const path = String(url).split("/v1")[1] ?? "";
        const answer = path === "/feed" ? site.feed : path === "/apps" ? site.apps : site.app;
        return answer ? Response.json(answer) : new Response("{}", { status: 404 });
      }) as typeof fetch,
    };
    // The reading server's own copy starts empty, as one that never served it.
    await f.db.delete(schema.marketplaceFeedRemote);
    await f.db.delete(schema.instanceMarketplaceFeed);
    await read(f, remote);
    expect((await catalogApps(f)).map((a) => a.name)).toEqual(["Balança de maçãs"]);
    const looked = await getMarketplaceApp(deps(f, remote), f.owner.id, f.org.id, item.key);
    expect(looked.html).toBe(PAGE);

    await save(f, item, app({ html: `${PAGE}<p>v2</p>` }));
    site = await serve();
    await read(f, remote);
    site = { ...site, app: first.app };
    const open = () => getMarketplaceApp(deps(fx, remote), fx.owner.id, fx.org.id, item.key);
    await expect(open()).rejects.toMatchObject(code("marketplace_feed.unreachable"));
    const forged = Buffer.from(JSON.stringify({ format: 1 })).toString("base64");
    site = { ...site, app: { ...(first.app as object), body: forged } };
    await expect(open()).rejects.toMatchObject(code("marketplace_feed.unreachable"));

    // A site from before mini-apps has no list: what this server had stays as it is.
    site = { ...site, apps: null };
    expect((await read(f, remote)).outcome).not.toBe("unreachable");
    expect(await catalogApps(f)).toHaveLength(1);
  });

  test("an app for this server alone leaves it by no path", async () => {
    f = await setup();
    const fx = f;
    const cloud = await panelApp(f, "cloud");
    const id = cloud.key.replace("feed-", "");
    expect((await catalogApps(f)).map((a) => a.id)).toEqual([cloud.key]);

    expect(await appBody(f.db, id)).toBeNull();
    expect((await buildAppsBody(f.db)).apps).toEqual([]);
    expect(JSON.stringify(await buildFeedBody(f.db))).not.toContain("maçãs");
    expect(JSON.stringify(await publicMarketplaceCatalog(f.db, "pt"))).not.toContain("maçãs");
    expect(await publicMarketplaceItem(f.db, cloud.key, "pt")).toBeNull();

    const { app: copy } = await installMarketplaceApp(deps(f), f.owner.id, f.org.id, cloud.key, {
      shared: true,
      version: 1,
    });
    await expect(previewAppPublish(deps(f), f.owner.id, f.org.id, copy.id)).rejects.toMatchObject(
      code("marketplace.cloud_only"),
    );
    // Its page pasted into a new one: whole, recolored, its words alone in another design, and in a bigger page.
    const pasted = [PAGE, `<style>p{color:red}</style>${PAGE}`, `<div><h1>Nova</h1><span>${WORDS}</span></div>`];
    for (const html of pasted) {
      const mine = await savedApp(f, html);
      await expect(send(fx, mine.id)).rejects.toMatchObject(code("marketplace.cloud_only"));
    }
    expect(await f.db.select().from(schema.marketplaceListings)).toEqual([]);
  });

  test("an app for everyone has no link and is on no page open to anyone", async () => {
    f = await setup();
    const item = await panelApp(f);
    expect(await publicMarketplaceItem(f.db, item.key, "pt")).toBeNull();
    expect((await publicMarketplaceCatalog(f.db, "pt")).items.map((i) => i.id)).not.toContain(item.key);
    const mine = await savedApp(f, "<p>outra coisa</p>", []);
    await send(f, mine.id);
    const [listing] = await f.db.select().from(schema.marketplaceListings);
    if (!listing) throw new Error("no listing");
    await expect(shareMarketplaceListing({ db: f.db }, f.owner.id, f.org.id, listing.id)).rejects.toThrow();
  });
});

describe("a copy", () => {
  test("everyone's takes who manages agents, one's own only who may post, and only they see it", async () => {
    f = await setup();
    const item = await panelApp(f);
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    const d = deps(f);
    const add = (userId: string, shared: boolean) =>
      installMarketplaceApp(d, userId, (f as Fixture).org.id, item.key, { shared, version: 1 });

    const looked = await getMarketplaceApp(d, member.id, f.org.id, item.key);
    expect([looked.canInstall, looked.canShare]).toEqual([true, false]);
    await expect(add(member.id, true)).rejects.toThrow("manage agents");

    const own = await add(member.id, false);
    expect(own.created).toBe(true);
    expect(own.app).toMatchObject({
      name: "Balança de maçãs",
      artifactId: null,
      channelId: null,
      threadId: null,
      agentId: null,
      marketplace: { itemKey: item.key, version: 1, shared: false, updateAvailable: false },
    });
    expect((await add(member.id, false)).app.id).toBe(own.app.id);
    const sees = async (userId: string) =>
      (await listLocalApps(d, userId, (f as Fixture).org.id)).some((a) => a.id === own.app.id);
    expect([await sees(member.id), await sees(f.owner.id)]).toEqual([true, false]);
    await expect(getLocalAppDocument(d, f.owner.id, f.org.id, own.app.id)).rejects.toThrow("not found");

    const shared = await add(f.owner.id, true);
    expect(shared.created).toBe(true);
    expect((await listLocalApps(d, member.id, f.org.id)).some((a) => a.id === shared.app.id)).toBe(true);
    // Everyone's is theirs to use, not to change.
    expect((await getLocalApp(d, member.id, f.org.id, shared.app.id)).canChange).toBe(false);
  });

  test("it opens isolated, keeps each person's values apart and reaches no service", async () => {
    f = await setup();
    const item = await panelApp(f);
    const { app: copy } = await installMarketplaceApp(deps(f), f.owner.id, f.org.id, item.key, {
      shared: true,
      version: 1,
    });
    const doc = await getLocalAppDocument(deps(f), f.owner.id, f.org.id, copy.id);
    expect(doc.can).toEqual({ state: true, connectors: false });
    const rpc = { db: f.db, keyWrappers: [f.keyWrapper], publicUrl: "https://chat.example.com" };
    const call = (userId: string, method: string, params: Record<string, unknown>) =>
      runLocalAppRpc(rpc, userId, (f as Fixture).org.id, copy.id, { method, params });
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    await call(f.owner.id, "contobot/state/set", { key: "peso", value: 3 });
    expect(JSON.stringify(await call(member.id, "contobot/state/keys", {}))).not.toContain("peso");
    const github = { connector: "github", tool: "pull_request_read", args: {} };
    expect(await call(f.owner.id, "contobot/connectors/call", github).catch(() => ({ ok: false }))).toMatchObject({
      ok: false,
    });
  });

  test("a new version waits for the person, who keeps their values, their name for it and the version before", async () => {
    f = await setup();
    const item = await panelApp(f);
    const d = deps(f);
    const { app: copy } = await installMarketplaceApp(d, f.owner.id, f.org.id, item.key, { shared: true, version: 1 });
    await save(f, item, app({ html: `${PAGE}<p>v2</p>` }));
    await read(f);

    const waiting = await getLocalApp(d, f.owner.id, f.org.id, copy.id);
    expect(waiting.marketplace).toMatchObject({ version: 1, latestVersion: 2, updateAvailable: true });
    expect((await getLocalAppDocument(d, f.owner.id, f.org.id, copy.id)).html).toBe(PAGE);
    expect((await catalogApps(f))[0]).toMatchObject({ installedAppId: copy.id, updateAvailable: true });

    const update = (version: number, userId = (f as Fixture).owner.id) =>
      updateMarketplaceApp(d, userId, (f as Fixture).org.id, copy.id, { version });
    await expect(update(1)).rejects.toMatchObject(code("marketplace_app.changed"));
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    await expect(update(2, member.id)).rejects.toThrow("Only an admin");
    const updated = await update(2);
    expect(updated.marketplace).toMatchObject({ version: 2, updateAvailable: false });
    expect(updated.versions.map((v) => v.rev).sort()).toEqual([1, 2]);
    expect((await getLocalAppDocument(d, f.owner.id, f.org.id, copy.id)).html).toContain("v2");
    expect((await getLocalAppDocument(d, f.owner.id, f.org.id, copy.id, 1)).html).toBe(PAGE);
  });

  test("once taken out it can't be added, and the copies there stay", async () => {
    f = await setup();
    const item = await panelApp(f);
    const d = deps(f);
    const { app: copy } = await installMarketplaceApp(d, f.owner.id, f.org.id, item.key, { shared: false, version: 1 });
    await setPanelItemState(f.db, item.key, "withdrawn");
    await expect(
      installMarketplaceApp(d, f.owner.id, f.org.id, item.key, { shared: true, version: 1 }),
    ).rejects.toMatchObject(code("marketplace_app.gone"));
    await read(f);
    expect(await catalogApps(f)).toEqual([]);
    expect((await getLocalAppDocument(d, f.owner.id, f.org.id, copy.id)).html).toBe(PAGE);
    expect((await getLocalApp(d, f.owner.id, f.org.id, copy.id)).marketplace?.latestVersion).toBeNull();
    await expect(previewAppPublish(d, f.owner.id, f.org.id, copy.id)).rejects.toMatchObject(
      code("marketplace_app.copy"),
    );
  });

  test("on a server without mini-apps there are none to see or add", async () => {
    f = await setup();
    const item = await panelApp(f);
    const off: MarketplaceFeedSource = { kind: "local", review: "auto" };
    const plain = await listMarketplaceCatalog(f.db, f.owner.id, f.org.id, { locale: "pt-BR" });
    expect("apps" in plain).toBe(false);
    await expect(getMarketplaceApp(deps(f, off), f.owner.id, f.org.id, item.key)).rejects.toMatchObject(
      code("local_apps.off"),
    );
  });
});

describe("one of ours, sent", () => {
  test("only what was confirmed goes, a person decides even where the review is off, and its author reads the answer", async () => {
    f = await setup();
    const html = `<p>Peso de ana@empresa.com.br</p>`;
    const mine = await savedApp(f, html);
    await runLocalAppRpc(
      { db: f.db, keyWrappers: [f.keyWrapper], publicUrl: "https://chat.example.com" },
      f.owner.id,
      f.org.id,
      mine.id,
      { method: "contobot/state/set", params: { key: "segredo", value: "valor salvo" } },
    );
    const d = deps(f);
    const preview = await previewAppPublish(d, f.owner.id, f.org.id, mine.id);
    expect(preview).toMatchObject({
      submission: null,
      alerts: [{ kind: "email", count: 1, examples: ["ana@empresa.com.br"] }],
    });
    expect(preview.html).toContain(html);
    const words = { name: "Minha balança", summary: "Pesa e soma" };
    await expect(
      publishApp(d, f.owner.id, f.org.id, mine.id, { ...words, pageHash: "0".repeat(64) }),
    ).rejects.toMatchObject(code("marketplace_app.changed"));

    const sent = await publishApp(d, f.owner.id, f.org.id, mine.id, { ...words, pageHash: preview.pageHash });
    expect(sent.submission?.state).toBe("pending");
    await read(f);
    expect(await catalogApps(f)).toEqual([]);

    // The panel reads it only when it asks for the kind; the older review never does.
    expect((await listSubmissions(f.db, "pending", ["bot", "skill"])).submissions).toEqual([]);
    expect(await listFeedSubmissions(f.db)).toEqual([]);
    const { submissions } = await listSubmissions(f.db);
    const id = submissions[0]?.id ?? "";
    const whole = await getSubmission(f.db, id);
    expect(whole).toMatchObject({
      kind: "app",
      content: { html: preview.html, uses: ["state"] },
      alerts: preview.alerts,
    });
    const [row] = await f.db.select().from(schema.marketplaceFeedSubmissions);
    const raw = JSON.stringify(row);
    for (const never of [
      "valor salvo",
      "segredo",
      mine.id,
      String(mine.artifactId),
      String(mine.channelId),
      f.agent.id,
    ]) {
      expect(raw).not.toContain(never);
    }

    await rejectSubmission(f.db, id, "Tire o e-mail");
    await read(f);
    expect((await getLocalApp(d, f.owner.id, f.org.id, mine.id)).submission).toMatchObject({
      state: "rejected",
      note: "Tire o e-mail",
    });
  });

  test("approved it is in every Marketplace, a new version waits again, and its author takes it back", async () => {
    f = await setup();
    const mine = await savedApp(f, "<p>contador</p>", []);
    await send(f, mine.id);
    const pending = async () =>
      (await listSubmissions((f as Fixture).db, "pending", ["app"])).submissions.map((s) => s.id);
    const [first] = await pending();
    const { itemKey } = await approveSubmission(f.db, first ?? "");
    await read(f);
    expect((await catalogApps(f)).map((a) => [a.id, a.name, a.version])).toEqual([[itemKey, "Minha balança", 1]]);
    expect((await listPanelItems(f.db, ["bot", "skill"])).some((i) => i.key === itemKey)).toBe(false);
    expect((await listPanelItems(f.db, ["app"])).map((i) => [i.key, i.source])).toEqual([[itemKey, "community"]]);
    expect(await listFeedItems(f.db)).toEqual([]);

    await send(f, mine.id, auto, "Balança nova");
    await read(f);
    expect((await catalogApps(f))[0]).toMatchObject({ name: "Minha balança", version: 1 });
    expect(await pending()).toHaveLength(1);

    const back = await unpublishApp(deps(f), f.owner.id, f.org.id, mine.id);
    expect(back.submission).toBeNull();
    expect(await pending()).toEqual([]);
    await read(f);
    expect(await catalogApps(f)).toEqual([]);
    expect((await buildAppsBody(f.db)).apps).toEqual([]);
  });

  test("one with services, a sample, a key in its words and someone else's app are refused, and leave nothing behind", async () => {
    f = await setup();
    const d = deps(f);
    const calls = await savedApp(f, "<p>lista</p>", ["github:pull_request_read"]);
    await expect(previewAppPublish(d, f.owner.id, f.org.id, calls.id)).rejects.toMatchObject(
      code("marketplace_app.uses_services"),
    );
    const sample = (await listLocalApps(d, f.owner.id, f.org.id)).find((a) => a.sample);
    await expect(previewAppPublish(d, f.owner.id, f.org.id, sample?.id ?? "")).rejects.toMatchObject(
      code("marketplace_app.sample"),
    );
    const mine = await savedApp(f, "<p>contador</p>", []);
    const key = `${["sk", "ant", "api03"].join("-")}-${"A1b2C3d4".repeat(6)}`;
    await expect(send(f, mine.id, auto, key)).rejects.toMatchObject(code("marketplace.contains_secret"));
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    await expect(previewAppPublish(d, member.id, f.org.id, mine.id)).rejects.toThrow();
    const unreachable: MarketplaceFeedSource = {
      kind: "remote",
      url: "https://contobot.test",
      publicKey: "x",
      apps: true,
      fetch: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    };
    await expect(send(f, mine.id, unreachable)).rejects.toMatchObject(code("marketplace_feed.unreachable"));
    expect(await f.db.select().from(schema.marketplaceListings)).toEqual([]);
  });

  test("the operator's older review can't approve one by its id, and the sender's key takes it back", async () => {
    f = await setup();
    const mine = await savedApp(f, "<p>contador</p>", []);
    await send(f, mine.id);
    const [listing] = await f.db.select().from(schema.marketplaceListings);
    await expect(submitListingToFeed({ db: f.db }, { kind: "local" }, f.owner.id, f.org.id, listing?.id ?? ""))
      .rejects // without mini-apps
      .toMatchObject(code("local_apps.off"));
    expect(await withdrawOwnFeedItem(f.db, listing?.feedKey)).toBe(true);
    const [row] = await f.db.select().from(schema.marketplaceFeedSubmissions);
    expect(row?.state).toBe("superseded");
    await expect(approveFeedSubmission(f.db, row?.id ?? "")).rejects.toThrow();
  });
});

test("200 apps' list stays far under what a server reads, and a change is told by the stamp", async () => {
  f = await setup();
  const item = await panelApp(f);
  const [entry] = (await buildAppsBody(f.db)).apps;
  expect(JSON.stringify(entry).length * 200).toBeLessThan(FEED_LIMITS.feedBytes / 10);
  const stamp = await feedStamp(f.db);
  await save(f, item, app({ summary: "Outro resumo" }));
  expect(await feedStamp(f.db)).not.toBe(stamp);
  const [row] = await f.db
    .select()
    .from(schema.marketplaceFeedItems)
    .where(eq(schema.marketplaceFeedItems.kind, "app"));
  // What a version from before mini-apps filters on: it shows the row on no feed, link or page.
  expect([row?.unlisted, row?.shareId]).toEqual([true, null]);
});
