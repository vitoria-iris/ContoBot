import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@contobot/db";
import {
  assertNotCloudOnly,
  buildFeedBody,
  buildLocalFeed,
  builtInFeedKey,
  CONTOBOT_FEED_PUBLIC_KEY,
  createAgent,
  createPanelItem,
  DOUGBOT_FEED_PUBLIC_KEY,
  deletePanelItem,
  feedLinkBody,
  feedOfSubmission,
  feedStamp,
  getPanelItem,
  importMarketplaceBot,
  importMarketplaceSkill,
  isReservedAuthor,
  listMarketplaceCatalog,
  listPanelItems,
  type MarketplaceDeps,
  type MarketplaceFeedSource,
  onThisFeed,
  openFeed,
  type PanelBotContent,
  type PanelSkillContent,
  publicMarketplaceCatalog,
  publicMarketplaceItem,
  publishBotToMarketplace,
  publishMarketplaceListingVersion,
  publishSkillToMarketplace,
  receiveFeedSubmission,
  refreshMarketplaceFeed,
  setPanelItemState,
  sharedMarketplaceItem,
  shareMarketplaceListing,
  shareMarketplaceSource,
  signFeed,
  submitListingToFeed,
  updateAgent,
  updatePanelItem,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** Items an operator makes, and the ones that never leave this server (docs/adr/doug-0259-marketplace-panel-items.md). */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const deps = (fx: Fixture): MarketplaceDeps => ({ db: fx.db, blobs: fx.artifactDeps.blobs, pubsub: fx.pubsub });
const local: MarketplaceFeedSource = { kind: "local", review: "auto" };
const refused = { code: "marketplace.cloud_only" };

// Made-up words, long enough to be told apart (`TELLING_CHARS`): no real item's text is ever in the repository.
const RULE =
  "Texto de teste alfa: conte as caixas azuis da prateleira norte, anote o total no caderno verde e avise o grupo de ensaio.";
const SKILL_BODY =
  "Texto de teste beta: separe os blocos por tamanho, empilhe do maior ao menor e confira a pilha duas vezes antes de sair.";

const bot = (over: Partial<PanelBotContent> = {}): PanelBotContent => ({
  name: "Bot de teste",
  summary: "Só para os testes",
  description: "",
  category: "productivity",
  tags: ["teste"],
  handle: "bot-de-teste",
  role: "Conta caixas",
  instructions: RULE,
  appearance: null,
  knowledge: [],
  skills: [{ slug: "empilhar-blocos", name: "Empilhar blocos", description: "Como empilhar", body: SKILL_BODY }],
  suggestedModel: { provider: "anthropic", model: "claude-opus-5-5", label: "Claude Opus", reason: "Lê textos longos" },
  ...over,
});
const skill = (over: Partial<PanelSkillContent> = {}): PanelSkillContent => ({
  name: "Skill de teste",
  summary: "",
  description: "",
  category: "productivity",
  tags: [],
  slug: "skill-de-teste",
  skillDescription: "Separar blocos",
  body: SKILL_BODY,
  suggestedModel: null,
  ...over,
});

async function installed(
  fx: Fixture,
  content: PanelBotContent | PanelSkillContent,
  audience: "all" | "cloud" = "cloud",
) {
  const item = await createPanelItem(fx.db, { audience, state: "live", content });
  await refreshMarketplaceFeed(deps(fx), local, { force: true });
  return item;
}

describe("what leaves the server", () => {
  test("only live items for everyone are in the feed, a link or a public page; this server's workspaces see its own too", async () => {
    f = await setup();
    const { db } = f;
    const shared = await installed(f, bot({ name: "Aberto", handle: "aberto", skills: [] }), "all");
    const cloud = await installed(f, bot({ name: "Reservado", handle: "reservado" }));
    const draft = await createPanelItem(db, {
      audience: "all",
      state: "draft",
      content: bot({ name: "Rascunho", handle: "rascunho" }),
    });
    const gone = await installed(f, bot({ name: "Retirado", handle: "retirado" }), "all");
    await setPanelItemState(db, gone.key, "withdrawn");
    await refreshMarketplaceFeed(deps(f), local, { force: true });

    const feed = await buildFeedBody(db);
    expect(feed.items.map((i) => i.name)).toEqual(["Aberto"]);
    expect(JSON.stringify(feed)).not.toContain("audience");
    expect((await buildLocalFeed(db)).items.map((i) => i.name)).toEqual(["Aberto", "Reservado"]);

    const catalog = await listMarketplaceCatalog(f.db, f.owner.id, f.org.id, { locale: "pt-BR" });
    const fromFeed = catalog.bots.filter((b) => b.source === "feed").map((b) => b.name);
    expect(fromFeed.sort()).toEqual(["Aberto", "Reservado"]);

    const grid = (await publicMarketplaceCatalog(db, "pt")).items.map((i) => i.id);
    expect(grid).toContain(shared.key);
    for (const hidden of [cloud, draft, gone]) {
      expect(grid).not.toContain(hidden.key);
      expect(await publicMarketplaceItem(db, hidden.key, "pt")).toBeNull();
    }
  });

  test("an item's row never reaches a link, even with a link's id on it, nor an older server's feed", async () => {
    f = await setup();
    const cloud = await installed(f, bot());
    const id = cloud.key.replace("feed-", "");
    const [row] = await f.db.select().from(schema.marketplaceFeedItems);
    // What a version from before `audience` filters on.
    expect(row?.unlisted).toBe(true);
    expect(row?.shareId).toBeNull();
    const shareId = "A".repeat(22);
    await f.db.update(schema.marketplaceFeedItems).set({ shareId }).where(eq(schema.marketplaceFeedItems.id, id));
    expect(await feedLinkBody(f.db, shareId)).toBeNull();
    expect(await sharedMarketplaceItem({ db: f.db, feed: local }, shareId)).toBeNull();
  });

  test("from all to cloud it leaves the feed and the public pages at once and keeps its installs; back, it returns", async () => {
    f = await setup();
    const item = await installed(f, bot(), "all");
    const made = await importMarketplaceBot(deps(f), f.owner.id, f.org.id, item.key, { locale: "pt-BR" });
    const before = await feedStamp(f.db);

    const kept = await updatePanelItem(f.db, item.key, { expectedRevision: 1, audience: "cloud", content: bot() });
    expect([kept.version, kept.revision, kept.installCount]).toEqual([1, 2, 1]);
    expect(await feedStamp(f.db)).not.toBe(before);
    expect((await buildFeedBody(f.db)).items).toEqual([]);
    // The workers haven't read it again, and the public page already hides it.
    expect((await publicMarketplaceCatalog(f.db, "pt")).items.map((i) => i.id)).not.toContain(item.key);
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, made.agent.id));
    expect(agent?.instructions).toBe(RULE);

    await updatePanelItem(f.db, item.key, { expectedRevision: 2, audience: "all", content: bot() });
    expect((await buildFeedBody(f.db)).items.map((i) => i.version)).toEqual([1]);

    await setPanelItemState(f.db, item.key, "withdrawn");
    expect((await buildFeedBody(f.db)).items).toEqual([]);
    await refreshMarketplaceFeed(deps(f), local, { force: true });
    expect(await f.db.select().from(schema.agents).where(eq(schema.agents.id, made.agent.id))).toHaveLength(1);
  });
});

describe("a copy of an item for this server alone", () => {
  test("is published inside the workspace, and never made public, shared by link or sent to the feed", async () => {
    f = await setup();
    const { db, owner, org } = f;
    const item = await installed(f, bot());
    const { agent } = await importMarketplaceBot(deps(f), owner.id, org.id, item.key, { locale: "pt-BR" });
    const publish = (visibility: "org" | "public") =>
      publishBotToMarketplace(db, owner.id, org.id, { agentId: agent.id, name: "Copia", visibility });

    await expect(publish("public")).rejects.toMatchObject(refused);
    await expect(
      shareMarketplaceSource({ db, feed: local }, owner.id, org.id, { agentId: agent.id }),
    ).rejects.toMatchObject(refused);
    expect(await db.select().from(schema.marketplaceListings)).toHaveLength(0);

    const inside = await publish("org");
    await expect(shareMarketplaceListing({ db, feed: local }, owner.id, org.id, inside.id)).rejects.toMatchObject(
      refused,
    );
    await expect(submitListingToFeed({ db }, local, owner.id, org.id, inside.id)).rejects.toMatchObject(refused);
    await expect(
      publishMarketplaceListingVersion(db, owner.id, org.id, inside.id, { visibility: "public" }),
    ).rejects.toMatchObject(refused);
    expect((await buildFeedBody(db)).items).toEqual([]);
  });

  test("keeps where it came from when its words change, through a listing and a second install", async () => {
    f = await setup();
    const { db, owner, org } = f;
    const item = await installed(f, bot());
    const first = await importMarketplaceBot(deps(f), owner.id, org.id, item.key, { locale: "pt-BR" });
    const inside = await publishBotToMarketplace(db, owner.id, org.id, {
      agentId: first.agent.id,
      name: "Copia",
      visibility: "org",
    });
    const second = await importMarketplaceBot(deps(f), owner.id, org.id, `listing-${inside.id}`, {
      locale: "pt-BR",
      includeSkills: false,
    });
    await updateAgent(db, owner.id, org.id, second.agent.id, { instructions: "Outra coisa." });
    await expect(
      publishBotToMarketplace(db, owner.id, org.id, { agentId: second.agent.id, name: "Outra", visibility: "public" }),
    ).rejects.toMatchObject(refused);
  });

  test("a skill of it is refused alone, inside another bot, and pasted by hand", async () => {
    f = await setup();
    const { db, owner, org } = f;
    const item = await installed(f, skill());
    const own = await createAgent(
      db,
      owner.id,
      org.id,
      { name: "Meu bot", handle: "meubot", role: "Ajuda", instructions: "Ajude." },
      { model: "claude-sonnet-5-5" },
    );
    const got = await importMarketplaceSkill(deps(f), owner.id, org.id, item.key, { agentIds: [own.id] });
    await expect(
      publishSkillToMarketplace(db, owner.id, org.id, { skillId: got.skill.id, name: "Copia", visibility: "public" }),
    ).rejects.toMatchObject(refused);
    await expect(
      publishBotToMarketplace(db, owner.id, org.id, { agentId: own.id, name: "Meu bot", visibility: "public" }),
    ).rejects.toMatchObject(refused);

    const pasted = await createAgent(
      db,
      owner.id,
      org.id,
      // Spaces and capitals changed, more words around it.
      { name: "Colado", handle: "colado", role: "Ajuda", instructions: `Oi!\n\n${SKILL_BODY.toUpperCase()}  \nTchau.` },
      { model: "claude-sonnet-5-5" },
    );
    await expect(
      publishBotToMarketplace(db, owner.id, org.id, { agentId: pasted.id, name: "Colado", visibility: "public" }),
    ).rejects.toMatchObject(refused);
    // From another server, with no login.
    await expect(
      receiveFeedSubmission(db, {
        key: "k".repeat(40),
        review: "auto",
        content: {
          kind: "skill",
          slug: "copia",
          name: "Copia",
          authorName: "Alguem",
          payload: { slug: "copia", description: "", body: SKILL_BODY },
        },
      }),
    ).rejects.toMatchObject(refused);
  });

  test("a listing already public when its item became this server's alone leaves the public pages", async () => {
    f = await setup();
    const { db, owner, org } = f;
    const item = await installed(f, bot(), "all");
    const { agent } = await importMarketplaceBot(deps(f), owner.id, org.id, item.key, { locale: "pt-BR" });
    const open = await publishBotToMarketplace(db, owner.id, org.id, {
      agentId: agent.id,
      name: "Copia",
      visibility: "public",
    });
    const link = await shareMarketplaceListing({ db }, owner.id, org.id, open.id);
    expect((await sharedMarketplaceItem({ db }, link.shareId))?.name).toBe("Copia");

    await updatePanelItem(db, item.key, { expectedRevision: 1, audience: "cloud", content: bot() });
    expect(await sharedMarketplaceItem({ db, feed: local }, link.shareId)).toBeNull();
    expect((await publicMarketplaceCatalog(db, "pt")).items.map((i) => i.id)).not.toContain(`listing-${open.id}`);
  });

  test("nothing else is refused: another text, a text everyone has, a server with no such item", async () => {
    f = await setup();
    const payload = { slug: "x", description: "", body: SKILL_BODY };
    await assertNotCloudOnly(f.db, { payload });
    await installed(f, skill());
    await expect(assertNotCloudOnly(f.db, { payload })).rejects.toMatchObject(refused);
    await assertNotCloudOnly(f.db, { payload: { ...payload, body: "Um texto só meu, sobre outra coisa." } });
    await installed(f, skill({ slug: "aberta" }), "all");
    await assertNotCloudOnly(f.db, { payload });
  });
});

describe("the suggested AI", () => {
  test("shows in the catalog and changes nothing of the agent's model", async () => {
    f = await setup();
    const plain = await installed(f, bot({ handle: "sem-sugestao", suggestedModel: null, skills: [] }));
    const item = await installed(f, bot());
    const catalog = await listMarketplaceCatalog(f.db, f.owner.id, f.org.id, { locale: "pt-BR" });
    expect(catalog.bots.find((b) => b.id === item.key)?.suggestedModel?.label).toBe("Claude Opus");
    expect(catalog.bots.find((b) => b.id === plain.key)?.suggestedModel).toBeNull();
    const a = await importMarketplaceBot(deps(f), f.owner.id, f.org.id, plain.key, { locale: "pt-BR" });
    const b = await importMarketplaceBot(deps(f), f.owner.id, f.org.id, item.key, { locale: "pt-BR" });
    const rows = await f.db.select({ id: schema.agents.id, model: schema.agents.model }).from(schema.agents);
    const model = (id: string) => rows.find((r) => r.id === id)?.model;
    expect(model(b.agent.id)).toBe(model(a.agent.id) as string);
    expect(model(b.agent.id)).not.toBe("claude-opus-5-5");
  });

  test("goes in the format older servers read, outside the release hash, and a bad one costs the item nothing", async () => {
    f = await setup();
    const pair = generateKeyPairSync("ed25519");
    const key = pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
    const pub = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
    await installed(f, bot(), "all");
    const body = await buildFeedBody(f.db);
    expect(body.format).toBe(1);
    const [sent] = body.items;
    if (!sent) throw new Error("no item");
    const { suggestedModel, ...old } = sent;
    expect(suggestedModel?.label).toBe("Claude Opus");

    const read = (item: object) => openFeed(signFeed({ ...body, items: [item as never] }, key), pub).items[0];
    // The same item with and without the field has one hash, so no install sees a new version in it.
    expect(read(sent)?.releaseHash).toBe(sent.releaseHash);
    expect(read(old)?.releaseHash).toBe(sent.releaseHash);
    expect(read(sent)?.suggestedModel).toEqual(suggestedModel);
    for (const bad of ["x", { label: "" }, { label: "y".repeat(81) }, 3]) {
      const got = read({ ...sent, suggestedModel: bad });
      expect(got?.name).toBe(sent.name);
      expect(got?.suggestedModel).toBeUndefined();
    }
  });
});

describe("the operator's saves", () => {
  test("version counts what was published, revision every save, and a stale save is refused", async () => {
    f = await setup();
    const { db } = f;
    const made = await createPanelItem(db, { audience: "all", state: "draft", content: bot() });
    expect([made.version, made.revision, made.state]).toEqual([0, 1, "draft"]);
    const edited = await updatePanelItem(db, made.key, {
      expectedRevision: 1,
      audience: "all",
      content: bot({ summary: "Outro" }),
    });
    expect([edited.version, edited.revision]).toEqual([0, 2]);
    await expect(setPanelItemState(db, made.key, "live", 1)).rejects.toMatchObject({
      code: "marketplace_item.stale",
      params: { revision: 2 },
    });
    const live = await setPanelItemState(db, made.key, "live", 2);
    expect([live.version, live.revision]).toEqual([1, 3]);
    // Saved with nothing changed: no new version for anyone.
    const same = await updatePanelItem(db, made.key, {
      expectedRevision: 3,
      audience: "all",
      content: bot({ summary: "Outro" }),
    });
    expect([same.version, same.revision]).toEqual([1, 4]);
    const next = await updatePanelItem(db, made.key, { expectedRevision: 4, audience: "all", content: bot() });
    expect([next.version, next.revision]).toEqual([2, 5]);
    await expect(
      updatePanelItem(db, made.key, { expectedRevision: 4, audience: "all", content: bot() }),
    ).rejects.toMatchObject({ code: "marketplace_item.stale" });
    await expect(setPanelItemState(db, made.key, "draft")).rejects.toMatchObject({
      code: "marketplace_item.published",
    });

    // Edited while withdrawn: its version moves when it is back.
    await setPanelItemState(db, made.key, "withdrawn");
    const away = await updatePanelItem(db, made.key, {
      expectedRevision: 6,
      audience: "all",
      content: bot({ role: "Conta tudo" }),
    });
    expect(away.version).toBe(2);
    expect((await setPanelItemState(db, made.key, "live")).version).toBe(3);
  });

  test("two saves of the same revision at once: one is kept, the other hears it is stale", async () => {
    f = await setup();
    const { db } = f;
    const made = await createPanelItem(db, { audience: "all", state: "draft", content: bot() });
    const results = await Promise.allSettled(
      ["Um", "Dois"].map((summary) =>
        updatePanelItem(db, made.key, { expectedRevision: 1, audience: "all", content: bot({ summary }) }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  test("a handle or slug is one item's, and only a draft never published is deleted", async () => {
    f = await setup();
    const { db } = f;
    const made = await createPanelItem(db, { audience: "cloud", state: "draft", content: bot() });
    await expect(
      createPanelItem(db, { audience: "all", state: "draft", content: bot({ name: "Outro" }) }),
    ).rejects.toMatchObject({ code: "marketplace_item.taken", params: { field: "content.handle" } });
    await createPanelItem(db, { audience: "all", state: "draft", content: skill() });
    await expect(createPanelItem(db, { audience: "all", state: "draft", content: skill() })).rejects.toMatchObject({
      code: "marketplace_item.taken",
      params: { field: "content.slug" },
    });
    const other = await createPanelItem(db, { audience: "all", state: "live", content: bot({ handle: "outro" }) });
    await expect(
      updatePanelItem(db, other.key, { expectedRevision: 1, audience: "all", content: bot() }),
    ).rejects.toMatchObject({ code: "marketplace_item.taken" });
    const builtin = (await listPanelItems(db)).find((i) => i.source === "builtin" && i.kind === "bot");
    if (!builtin) throw new Error("no built-in bot");
    const { handle } = (await getPanelItem(db, builtin.key)).content as PanelBotContent;
    await expect(
      createPanelItem(db, { audience: "all", state: "draft", content: bot({ handle }) }),
    ).rejects.toMatchObject({ code: "marketplace_item.taken" });

    await expect(deletePanelItem(db, other.key)).rejects.toMatchObject({ code: "marketplace_item.not_draft" });
    await expect(deletePanelItem(db, builtin.key)).rejects.toMatchObject({ code: "marketplace_item.builtin" });
    await expect(deletePanelItem(db, made.key, 7)).rejects.toMatchObject({ code: "marketplace_item.stale" });
    await deletePanelItem(db, made.key, 1);
    await expect(getPanelItem(db, made.key)).rejects.toMatchObject({ code: "marketplace_item.not_found" });
    // Free again.
    await createPanelItem(db, { audience: "cloud", state: "draft", content: bot() });
  });
});

test("nobody signs as ContoBot, however it is written", async () => {
  for (const name of [
    "ContoBot",
    "conto bot",
    "CONTO-BOT",
    "C0nt0B0t",
    "Cоntоbоt",
    "Çontobót",
    "DougBot",
    "Conto\u200bBot",
  ]) {
    expect([name, isReservedAuthor(name)]).toEqual([name, true]);
  }
  for (const name of ["Contabilidade Bot", "Conto", "Robô da Ana", ""]) expect(isReservedAuthor(name)).toBe(false);

  f = await setup();
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Meu", handle: "meu", role: "Ajuda", instructions: "Ajude." },
    { model: "claude-sonnet-5-5" },
  );
  await expect(
    publishBotToMarketplace(f.db, f.owner.id, f.org.id, { agentId: agent.id, name: "Meu", authorName: "Conto Bot" }),
  ).rejects.toMatchObject({ code: "marketplace.reserved_author" });
  // Nor by being called it: the workspace's name signs instead.
  await f.db.update(schema.users).set({ name: "ContoBot" }).where(eq(schema.users.id, f.owner.id));
  const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, { agentId: agent.id, name: "Meu" });
  expect(isReservedAuthor(listing.authorName)).toBe(false);
});

test("each feed is checked with its own site's key", () => {
  expect(builtInFeedKey("https://app.contobot.com.br")).toBe(CONTOBOT_FEED_PUBLIC_KEY);
  expect(builtInFeedKey("https://dougbot.app")).toBe(DOUGBOT_FEED_PUBLIC_KEY);
});

test("a listing sent to the former site is asked about there, and its next version doesn't go to the new one by itself", async () => {
  f = await setup();
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Antigo", handle: "antigo", role: "Ajuda", instructions: "Ajude." },
    { model: "claude-sonnet-5-5" },
  );
  const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, { agentId: agent.id, name: "Antigo" });
  const asked: string[] = [];
  const source: MarketplaceFeedSource = {
    kind: "remote",
    url: "https://app.contobot.com.br",
    publicKey: CONTOBOT_FEED_PUBLIC_KEY,
    fetch: (async (url: string | URL | Request) => {
      asked.push(String(url));
      throw new Error("offline");
    }) as unknown as typeof fetch,
  };
  // As a version from before the field left it: no `site`.
  const sent: schema.MarketplaceFeedSubmissionState = {
    id: crypto.randomUUID(),
    state: "approved",
    version: 1,
    itemId: null,
    note: null,
    sentAt: new Date().toISOString(),
    checkedAt: new Date().toISOString(),
  };
  await f.db
    .update(schema.marketplaceListings)
    .set({ feedSubmission: sent, feedKey: "k".repeat(40) })
    .where(eq(schema.marketplaceListings.id, listing.id));
  expect(feedOfSubmission(sent, source)).toMatchObject({
    url: "https://dougbot.app",
    publicKey: DOUGBOT_FEED_PUBLIC_KEY,
  });
  expect(onThisFeed({ ...sent, site: "https://app.contobot.com.br" }, source)).toBe(true);
  await submitListingToFeed({ db: f.db }, source, null, f.org.id, listing.id);
  expect(asked).toEqual([]);
});
