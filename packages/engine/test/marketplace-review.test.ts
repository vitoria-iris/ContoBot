import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  approveSubmission,
  buildFeedBody,
  createAgent,
  createMarketplaceToolSource,
  createOrganization,
  createPanelItem,
  deleteMarketplaceListing,
  getAgent,
  getSubmission,
  importMarketplaceBot,
  listMarketplaceCatalog,
  listPanelItems,
  listSubmissions,
  type MarketplaceDeps,
  type MarketplaceFeedSource,
  publicMarketplaceCatalog,
  publicMarketplaceItem,
  publishBot,
  publishListingVersion,
  publishSkill,
  refreshMarketplaceFeed,
  rejectSubmission,
  reviewsPublic,
  runMarketplaceListingSync,
  saveSkill,
  setPanelItemState,
  sharedMarketplaceItem,
  shareMarketplaceSource,
  submitListingToFeed,
  unreviewedPublicListings,
  updateAgent,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * What a workspace makes public on the server that serves the feed reaches anyone else only once a person approved it
 * (docs/adr/doug-0259-marketplace-panel-items.md): every way out, before and after.
 */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const deps = (fx: Fixture): MarketplaceDeps => ({ db: fx.db, blobs: fx.artifactDeps.blobs, pubsub: fx.pubsub });
// `review` left out on purpose: forgetting it is still a review.
const reviewed: MarketplaceFeedSource = { kind: "local" };
const reviewedError = { code: "marketplace_feed.reviewed" };

async function start() {
  f = await setup();
  const fx = f;
  const { organization: other } = await createOrganization(fx.db, fx.owner.id, { name: "Vizinho" });
  const agent = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "Jardineiro", handle: "jardineiro", role: "Cuida das plantas", instructions: "Regue de manhã." },
    { model: "claude-sonnet-5-5" },
  );
  const publishing = { db: fx.db, feed: reviewed };
  /** What each place shows of the bot: its instructions there, or null. */
  const seen = async () => {
    await refreshMarketplaceFeed(deps(fx), reviewed, { force: true });
    const inCatalog = async (orgId: string) =>
      (await listMarketplaceCatalog(fx.db, fx.owner.id, orgId, { locale: "pt-BR" })).bots
        .filter((b) => b.source !== "builtin" && b.handle === "jardineiro")
        .map((b) => b.instructions);
    const card = (await publicMarketplaceCatalog(fx.db, "pt")).items.filter((i) => i.bot?.handle === "jardineiro");
    const page = card[0] ? await publicMarketplaceItem(fx.db, card[0].id, "pt") : null;
    return {
      own: await inCatalog(fx.org.id),
      others: await inCatalog(other.id),
      page: page?.bot ? [page.bot.instructions] : [],
      feed: (await buildFeedBody(fx.db)).items.map((i) => ("instructions" in i.payload ? i.payload.instructions : "")),
    };
  };
  const say = (instructions: string) => updateAgent(fx.db, fx.owner.id, fx.org.id, agent.id, { instructions });
  const pendingId = async () => {
    const { submissions } = await listSubmissions(fx.db);
    if (!submissions[0]) throw new Error("nothing waits");
    return submissions[0].id;
  };
  return { fx, other, agent, publishing, seen, say, pendingId };
}

test("only an explicit auto, or another server's feed, publishes without a person", () => {
  expect(reviewsPublic({ kind: "local" })).toBe(true);
  expect(reviewsPublic({ kind: "local", review: "people" })).toBe(true);
  expect(reviewsPublic({ kind: "local", review: "auto" })).toBe(false);
  expect(reviewsPublic({ kind: "remote", url: "https://feed.example", publicKey: "k" })).toBe(false);
  expect(reviewsPublic(null)).toBe(false);
});

describe("a listing made public", () => {
  test("is its workspace's alone until approved, then everyone's, and each new version waits with the approved one still out", async () => {
    const { fx, other, agent, publishing, seen, say, pendingId } = await start();
    const listing = await publishBot(publishing, fx.owner.id, fx.org.id, { agentId: agent.id, visibility: "public" });
    expect(listing.review).toBe("pending");
    expect(await seen()).toEqual({ own: ["Regue de manhã."], others: [], page: [], feed: [] });
    // Its id alone opens nothing for another workspace.
    await expect(importMarketplaceBot(deps(fx), fx.owner.id, other.id, listing.itemId, {})).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await publicMarketplaceItem(fx.db, listing.itemId, "pt")).toBeNull();
    const mine = (await listMarketplaceCatalog(fx.db, fx.owner.id, fx.org.id)).bots.find(
      (b) => b.id === listing.itemId,
    );
    expect([mine?.visibility, mine?.feed?.state]).toEqual(["org", "pending"]);

    const first = await approveSubmission(fx.db, await pendingId());
    expect(first.version).toBe(1);
    const once = ["Regue de manhã."];
    expect(await seen()).toEqual({ own: once, others: once, page: once, feed: once });
    const approved = (await listMarketplaceCatalog(fx.db, fx.owner.id, fx.org.id)).bots.find(
      (b) => b.id === listing.itemId,
    );
    expect([approved?.visibility, approved?.feed?.state]).toEqual(["public", "approved"]);
    await importMarketplaceBot(deps(fx), fx.owner.id, other.id, first.itemKey, {});

    await say("Regue à noite.");
    const next = await publishListingVersion(publishing, fx.owner.id, fx.org.id, listing.id);
    expect(next.review).toBe("pending");
    expect(await seen()).toEqual({ own: ["Regue à noite."], others: once, page: once, feed: once });
    await rejectSubmission(fx.db, await pendingId(), "  À noite não.  ");
    expect(await seen()).toEqual({ own: ["Regue à noite."], others: once, page: once, feed: once });
    const told = (await listMarketplaceCatalog(fx.db, fx.owner.id, fx.org.id)).bots.find(
      (b) => b.id === listing.itemId,
    );
    expect([told?.feed?.state, told?.feed?.note]).toEqual(["rejected", "À noite não."]);

    // Sent again, the same words wait as a new submission.
    await submitListingToFeed({ db: fx.db }, reviewed, fx.owner.id, fx.org.id, listing.id, new Date(), {
      unlisted: false,
    });
    expect((await approveSubmission(fx.db, await pendingId())).version).toBe(2);
    const twice = ["Regue à noite."];
    expect(await seen()).toEqual({ own: twice, others: twice, page: twice, feed: twice });
  });

  test("withdrawn by the operator, it leaves everywhere but its workspace; back live, it returns", async () => {
    const { fx, agent, publishing, seen, pendingId } = await start();
    await publishBot(publishing, fx.owner.id, fx.org.id, { agentId: agent.id, visibility: "public" });
    const { itemKey } = await approveSubmission(fx.db, await pendingId());
    const item = (await listPanelItems(fx.db)).find((i) => i.key === itemKey);
    expect(item).toMatchObject({ source: "community", editable: false, audience: "all", state: "live", revision: 1 });
    await expect(setPanelItemState(fx.db, itemKey, "withdrawn", 9)).rejects.toMatchObject({
      code: "marketplace_item.stale",
      params: { revision: 1 },
    });
    expect((await setPanelItemState(fx.db, itemKey, "withdrawn", 1)).revision).toBe(2);
    const now = ["Regue de manhã."];
    expect(await seen()).toEqual({ own: now, others: [], page: [], feed: [] });
    const back = await setPanelItemState(fx.db, itemKey, "live", 2);
    expect([back.version, back.revision]).toEqual([1, 3]);
    expect(await seen()).toEqual({ own: now, others: now, page: now, feed: now });
  });

  test("deleted while it waits, nobody can approve it", async () => {
    const { fx, agent, publishing, pendingId } = await start();
    const listing = await publishBot(publishing, fx.owner.id, fx.org.id, { agentId: agent.id, visibility: "public" });
    const id = await pendingId();
    await deleteMarketplaceListing(fx.db, fx.owner.id, fx.org.id, listing.id);
    await expect(approveSubmission(fx.db, id)).rejects.toMatchObject(reviewedError);
    expect((await listSubmissions(fx.db)).pendingCount).toBe(0);
  });

  test("a skill waits the same way, and on a server of one's own public stays at once", async () => {
    const { fx, other, publishing } = await start();
    const skill = await saveSkill({ db: fx.db, blobs: fx.artifactDeps.blobs }, fx.owner.id, fx.org.id, {
      name: "podar",
      description: "Como podar",
      body: "Corte em diagonal.",
      metadata: {},
      source: "manual",
    });
    const skillsOfOther = async () =>
      (await listMarketplaceCatalog(fx.db, fx.owner.id, other.id)).skills.filter((s) => s.source === "listing");
    await publishSkill(publishing, fx.owner.id, fx.org.id, { skillId: skill.id, visibility: "public" });
    expect(await skillsOfOther()).toEqual([]);
    const own = { db: fx.db, feed: null };
    const open = await publishSkill(own, fx.owner.id, fx.org.id, { skillId: skill.id, visibility: "public" });
    expect(open.review).toBeUndefined();
    expect((await skillsOfOther()).map((s) => s.id)).toEqual([open.itemId]);
  });

  test("a chat that publishes says it waits for a review", async () => {
    const source = createMarketplaceToolSource({ feed: reviewed });
    const tools = await source.tools({} as never);
    for (const tool of tools) {
      expect(tool.description).toContain("first goes to review");
      expect(tool.describe?.({ visibility: "public", skill_name: "podar" })).toMatchObject({
        detail: expect.stringContaining("once ContoBot approves it"),
      });
    }
  });
});

test("a new version goes to the review with the summary its author wrote, not the agent's role", async () => {
  const { fx, agent, publishing, pendingId } = await start();
  const words = { summary: "O resumo da Ana", description: "A descrição da Ana" };
  const listing = await publishBot(publishing, fx.owner.id, fx.org.id, {
    agentId: agent.id,
    visibility: "public",
    ...words,
  });
  await approveSubmission(fx.db, await pendingId());
  await updateAgent(fx.db, fx.owner.id, fx.org.id, agent.id, { role: "Outra coisa" });
  await publishListingVersion(publishing, fx.owner.id, fx.org.id, listing.id);
  const sent = await getSubmission(fx.db, await pendingId());
  expect(sent.content).toMatchObject({ ...words, role: "Outra coisa" });
  expect(sent.current).toMatchObject({ ...words, role: "Cuida das plantas" });
});

test("declined for its words, it goes back to the review with them corrected, and stays this workspace's until approved", async () => {
  const { fx, other, agent, publishing, seen, pendingId } = await start();
  const listing = await publishBot(publishing, fx.owner.id, fx.org.id, {
    agentId: agent.id,
    visibility: "public",
    summary: "Resumo ruim",
    description: "A descrição da Ana",
  });
  const first = await pendingId();
  await rejectSubmission(fx.db, first, "Explique melhor");
  const next = await publishListingVersion(publishing, fx.owner.id, fx.org.id, listing.id, {
    name: "Jardineiro da Ana",
    summary: "Resumo bom",
    category: "operations",
    tags: ["jardim"],
  });
  expect([next.review, next.version]).toEqual(["pending", 2]);
  const again = await pendingId();
  expect(again).not.toBe(first);
  expect((await getSubmission(fx.db, again)).content).toMatchObject({
    name: "Jardineiro da Ana",
    summary: "Resumo bom",
    description: "A descrição da Ana",
    category: "operations",
    tags: ["jardim"],
  });
  expect((await getSubmission(fx.db, first)).state).toBe("rejected");
  expect((await seen()).others).toEqual([]);
  await approveSubmission(fx.db, again);
  await refreshMarketplaceFeed(deps(fx), reviewed, { force: true });
  const theirs = (await listMarketplaceCatalog(fx.db, fx.owner.id, other.id)).bots.find((b) => b.source !== "builtin");
  expect([theirs?.name, theirs?.summary]).toEqual(["Jardineiro da Ana", "Resumo bom"]);
});

describe("a listing public from before reviews", () => {
  test("stays as it is and is counted; its next version waits while others keep the old one, installs included", async () => {
    const { fx, other, agent, publishing, seen, say, pendingId } = await start();
    const before = { db: fx.db, feed: null };
    const listing = await publishBot(before, fx.owner.id, fx.org.id, { agentId: agent.id, visibility: "public" });
    const old = ["Regue de manhã."];
    expect(await seen()).toEqual({ own: old, others: old, page: old, feed: [] });
    expect((await unreviewedPublicListings(fx.db)).map((l) => [l.key, l.name])).toEqual([
      [listing.itemId, "Jardineiro"],
    ]);
    const { agent: copy } = await importMarketplaceBot(deps(fx), fx.owner.id, other.id, listing.itemId, {
      autoUpdate: true,
    });
    const copied = async () => (await getAgent(fx.db, other.id, copy.id))?.instructions;

    await say("Regue à noite.");
    await publishListingVersion(publishing, fx.owner.id, fx.org.id, listing.id);
    expect(await seen()).toEqual({ own: ["Regue à noite."], others: old, page: old, feed: [] });
    await runMarketplaceListingSync(deps(fx), listing.id);
    expect(await copied()).toBe("Regue de manhã.");
    expect(await unreviewedPublicListings(fx.db)).toHaveLength(1);

    await approveSubmission(fx.db, await pendingId());
    const now = ["Regue à noite."];
    expect(await seen()).toEqual({ own: now, others: now, page: now, feed: now });
    await runMarketplaceListingSync(deps(fx), listing.id);
    expect(await copied()).toBe("Regue à noite.");
    expect(await unreviewedPublicListings(fx.db)).toEqual([]);
  });
});

describe("a submission", () => {
  test("never changes: new content is a new id, the one before is superseded and can't be decided", async () => {
    const { fx, agent, publishing, say, pendingId } = await start();
    const listing = await publishBot(publishing, fx.owner.id, fx.org.id, { agentId: agent.id, visibility: "public" });
    const first = await pendingId();
    // The very same content sent again keeps its id and its place.
    await submitListingToFeed({ db: fx.db }, reviewed, fx.owner.id, fx.org.id, listing.id, new Date(), {
      unlisted: false,
    });
    expect(await pendingId()).toBe(first);

    await say("Regue à noite.");
    await publishListingVersion(publishing, fx.owner.id, fx.org.id, listing.id);
    const second = await pendingId();
    expect(second).not.toBe(first);
    expect((await listSubmissions(fx.db)).pendingCount).toBe(1);
    const read = await getSubmission(fx.db, first);
    expect([read.state, (read.content as { instructions?: string }).instructions]).toEqual([
      "superseded",
      "Regue de manhã.",
    ]);
    await expect(approveSubmission(fx.db, first)).rejects.toMatchObject(reviewedError);
    await expect(rejectSubmission(fx.db, first, "não")).rejects.toMatchObject(reviewedError);

    await approveSubmission(fx.db, second);
    await expect(approveSubmission(fx.db, second)).rejects.toMatchObject(reviewedError);
    await expect(rejectSubmission(fx.db, second, "não")).rejects.toMatchObject(reviewedError);
    const [item] = await fx.db.select().from(schema.marketplaceFeedItems);
    expect((item?.payload as { instructions?: string } | undefined)?.instructions).toBe("Regue à noite.");
  });

  test("a copy of an item for the cloud alone is refused before it is sent, and a link alone never asks for the catalog", async () => {
    const { fx, other, agent, publishing, seen } = await start();
    const rule =
      "Texto de teste delta: conte os vasos do corredor, anote os secos no quadro e avise quem cuida do portão lateral.";
    const cloud = await createPanelItem(fx.db, {
      audience: "cloud",
      state: "live",
      content: {
        name: "Reservado",
        summary: "Teste",
        description: "",
        category: "productivity",
        tags: [],
        handle: "reservado",
        role: "Teste",
        instructions: rule,
        appearance: null,
        knowledge: [],
        skills: [],
        suggestedModel: null,
      },
    });
    await refreshMarketplaceFeed(deps(fx), reviewed, { force: true });
    const { agent: copy } = await importMarketplaceBot(deps(fx), fx.owner.id, other.id, cloud.key, {});
    await expect(
      publishBot(publishing, fx.owner.id, other.id, { agentId: copy.id, visibility: "public" }),
    ).rejects.toMatchObject({ code: "marketplace.cloud_only" });

    const link = await shareMarketplaceSource({ db: fx.db, feed: reviewed }, fx.owner.id, fx.org.id, {
      agentId: agent.id,
    });
    expect((await sharedMarketplaceItem({ db: fx.db, feed: reviewed }, link.shareId))?.name).toBe("Jardineiro");
    expect(await seen()).toEqual({ own: ["Regue de manhã."], others: [], page: [], feed: [] });
    expect((await listSubmissions(fx.db)).pendingCount).toBe(0);
    expect((await listSubmissions(fx.db, "approved")).submissions).toEqual([]);
    expect((await listPanelItems(fx.db)).some((i) => i.source === "community")).toBe(false);
    // Asked for the catalog afterwards, it waits like any other, the link still working.
    await submitListingToFeed({ db: fx.db }, reviewed, fx.owner.id, fx.org.id, link.listingId, new Date(), {
      unlisted: false,
    });
    expect((await seen()).others).toEqual([]);
    expect((await listSubmissions(fx.db)).pendingCount).toBe(1);
    expect((await sharedMarketplaceItem({ db: fx.db, feed: reviewed }, link.shareId))?.name).toBe("Jardineiro");
    const [row] = await fx.db
      .select()
      .from(schema.marketplaceListings)
      .where(eq(schema.marketplaceListings.id, link.listingId));
    expect(row?.shareId).toBe(link.shareId);
  });
});
