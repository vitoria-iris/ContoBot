import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  createAgent,
  createChannel,
  createOrganization,
  createWikiPage,
  createWikiToolSource,
  deleteWikiPage,
  drainOutbox,
  insertMessage,
  removeMember,
  searchWikiForRun,
  setWikiPageAudience,
  type ToolContext,
  type WikiActor,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

/** What `search_wiki` and `read_wiki_page` say when they find nothing: enough to stop asking, nothing of what is hidden. */
let f: Fixture;
const WIKI_PAGE_NOT_FOUND = "Failed: Page not found";
let ana: { id: string };
let bia: { id: string };
let infra: { id: string };
/** A private channel of Ana, Bia and both agents. */
let room: string;

const person = (userId: string): WikiActor => ({ type: "person", userId });
const deps = () => ({ db: f.db, pubsub: f.pubsub, search: f.context, artifacts: f.artifactDeps });

beforeEach(async () => {
  f = await setup();
  ana = await addMember(f.db, f.org.id, "member", "ana");
  bia = await addMember(f.db, f.org.id, "member", "bia");
  infra = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Infra", handle: "infra", role: "Infra", credentialId: f.credential.id, audienceMode: "everyone" },
    { model: "claude-sonnet-5-5" },
  );
  const channel = await createChannel(f.db, f.owner.id, f.org.id, { name: "vendas", visibility: "private" });
  room = channel.id;
  await f.db.delete(schema.channelMembers).where(eq(schema.channelMembers.channelId, room));
  await f.db.insert(schema.channelMembers).values([
    { orgId: f.org.id, channelId: room, userId: ana.id },
    { orgId: f.org.id, channelId: room, userId: bia.id },
    { orgId: f.org.id, channelId: room, agentId: f.agent.id },
    { orgId: f.org.id, channelId: room, agentId: infra.id },
  ]);
});
afterEach(() => f.close());

type Limits = { people?: string[]; agents?: string[] };

/** A page everyone reads, or only `people` (and administrators) and `agents`. */
async function page(title: string, body = "Texto.", { people, agents }: Limits = {}) {
  const made = await createWikiPage(deps(), person(f.owner.id), f.org.id, { title, body });
  if (people || agents)
    await setWikiPageAudience(
      deps(),
      f.owner.id,
      f.org.id,
      made.id,
      people ? { roleIds: [], userIds: people } : null,
      agents ?? null,
    );
  await drainOutbox(f.db, f.handlers);
  return made;
}

/** A run `userId` asked for in the room; null: another agent did, from its run `byRun` or with no person behind it. */
async function askedBy(userId: string | null, byRun: string = crypto.randomUUID()): Promise<ToolContext> {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: room,
    author: userId ? { type: "person", userId } : { type: "agent", agentId: infra.id, runId: byRun, hop: 0 },
    body: "@dev o que diz a wiki?",
  });
  const place = { channelId: room, threadRootId: trigger.id, triggerMessageId: trigger.id };
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({ orgId: f.org.id, agentId: f.agent.id, ...place, trigger: "mention", hop: 0 })
    .returning();
  return { db: f.db, orgId: f.org.id, agentId: f.agent.id, runId: run?.id ?? "", ...place };
}

async function call(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const tools = await createWikiToolSource({ pubsub: f.pubsub, search: f.context }).tools(ctx);
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`${name} missing`);
  return tool.execute(input, ctx);
}
const search = async (ctx: ToolContext, query: string) => (await call(ctx, "search_wiki", { query })).content;
const read = async (ctx: ToolContext, title: string) => (await call(ctx, "read_wiki_page", { page: title })).content;

/**
 * Pages called `title`, each kept from this run in another way: from who asked, the agent, or someone in the room.
 * `held: false` leaves out the ones only the room keeps from Ana and the agent, whose answer goes by DM.
 */
async function hiddenPages(title: string, { held = true } = {}) {
  await page(`${title} da diretoria`, `${title}: segredo.`, { people: [f.owner.id] });
  await page(`${title} da Bia`, `${title}: segredo.`, { people: [bia.id] });
  await page(`${title} da infra`, `${title}: segredo.`, { agents: [infra.id] });
  if (!held) return;
  await page(`${title} da Ana`, `${title}: segredo.`, { people: [ana.id] });
  await page(`${title} do dev`, `${title}: segredo.`, { agents: [f.agent.id] });
}

/** The pages `search_wiki` lists for a run Ana asked, without what it says of an answer that goes by DM. */
async function found(ctx: ToolContext, query: string) {
  const actor: WikiActor = { type: "agent", agentId: f.agent.id, requestedByUserId: ana.id, channelId: ctx.channelId };
  return (await searchWikiForRun(deps(), actor, f.org.id, query, 8)).pages.map((p) => p.title);
}

test("a search with no match hints at hidden pages in the same words, whether or not one matches", async () => {
  await page("Processos", "Como vendemos.");
  const ctx = await askedBy(ana.id);
  const nothing = await search(ctx, "margem");
  expect(nothing).toStartWith("No wiki pages match.");
  expect(nothing).toContain("hidden");
  await hiddenPages("Margem", { held: false });
  expect(await search(ctx, "margem")).toBe(nothing);
  expect(await search(await askedBy(null), "margem")).toBe(nothing);
});

test("hidden pages never change what a search finds: how many, which, or in what order", async () => {
  await page("Reprocessamento de pedidos", "Quando refazer um pedido.");
  for (let i = 1; i <= 3; i++) await page(`Contrato ${i}`, `Modelo de contrato ${"com cláusulas ".repeat(i)}`);
  const ctx = await askedBy(ana.id);
  const queries = ["reprocessamento", "contrato"];
  const before = await Promise.all(queries.map((q) => found(ctx, q)));
  expect(before[0]).toEqual(["Reprocessamento de pedidos"]);
  expect(before[1]).toHaveLength(3);
  // One in the trash, until its job takes it out of the index.
  const trashed = await page("Reprocessamento", "reprocessamento", { people: [f.owner.id] });
  await deleteWikiPage(deps(), person(f.owner.id), f.org.id, trashed.id);
  expect(await Promise.all(queries.map((q) => found(ctx, q)))).toEqual(before);
  await hiddenPages("Reprocessamento");
  await hiddenPages("Contrato");
  await hiddenPages("Contrato contrato");
  expect(await Promise.all(queries.map((q) => found(ctx, q)))).toEqual(before);
});

test("a title that isn't there comes back with the close ones this conversation reads", async () => {
  await page("Processos de venda");
  await page("Guia de deploy");
  await page("Férias");
  const ctx = await askedBy(ana.id);
  for (const asked of ["Proceso de vendas", "processos", "Vendas/Processos de venda 2027"]) {
    const missing = await read(ctx, asked);
    expect(missing).toStartWith(WIKI_PAGE_NOT_FOUND);
    expect(missing).toContain('"Processos de venda" (slug processos-de-venda)');
    expect(missing).not.toContain("Guia");
  }
  expect(await read(ctx, "deploy guia")).toContain("(slug guia-de-deploy)");
  expect(await read(ctx, "Feria")).toContain('"Férias" (slug ferias)');
  // Nothing close: the plain words.
  expect(await read(ctx, "xyz")).toBe(WIKI_PAGE_NOT_FOUND);
});

test("suggestions are the same with and without pages hidden from the person, the agent or anyone in the conversation", async () => {
  await page("Margens de 2026");
  await page("Margens de produto");
  const ctx = await askedBy(ana.id);
  const before = await read(ctx, "Margens de 2027");
  expect(before).toContain('"Margens de 2026"');
  expect(before).toContain('"Margens de produto"');
  await hiddenPages("Margens de 2027");
  const gone = await page("Margens de 2028");
  await deleteWikiPage(deps(), person(f.owner.id), f.org.id, gone.id);
  const { organization: other } = await createOrganization(f.db, (await addUser(f.db, "eva")).id, { name: "Outra" });
  const [theirs] = await f.db.select().from(schema.wikiPages).where(eq(schema.wikiPages.orgId, f.org.id)).limit(1);
  if (!theirs) throw new Error("no page");
  await f.db.insert(schema.wikiPages).values({
    ...theirs,
    id: crypto.randomUUID(),
    orgId: other.id,
    title: "Margens de 2029",
    slug: "margens-de-2029",
    restricted: false,
    agentsLimited: false,
    deletedAt: null,
  });
  expect(await read(ctx, "Margens de 2027")).toBe(before);
  // By the exact name of one hidden from who asks: the words of any title close to none it may read.
  await page("Zeppelin", "segredo", { people: [f.owner.id] });
  expect(await read(ctx, "Zeppelin")).toBe(WIKI_PAGE_NOT_FOUND);
  // One the person and the agent both read elsewhere says so, as before, and suggests nothing.
  expect(await read(ctx, "Margens de 2027 da Ana")).not.toContain("Margens de 2026");
});

test("nobody known behind the run, someone who left or someone of another workspace gets no suggestion", async () => {
  await page("Processos de venda");
  const known = await askedBy(ana.id);
  expect(await read(known, "Processos")).toContain("processos-de-venda");
  const outsider = await addUser(f.db, "fora");
  for (const who of [null, outsider.id]) expect(await read(await askedBy(who), "Processos")).toBe(WIKI_PAGE_NOT_FOUND);
  await removeMember(f.db, f.owner.id, f.org.id, ana.id);
  expect(await read(known, "Processos")).toBe(WIKI_PAGE_NOT_FOUND);
  // An agent of another workspace is no reader here.
  const { organization: other } = await createOrganization(f.db, outsider.id, { name: "Outra" });
  expect(await read({ ...(await askedBy(bia.id)), orgId: other.id }, "Processos")).not.toContain("processos");
});

test("a write to a missing title suggests nothing: it may go without the right to read", async () => {
  await page("Processos de venda");
  const ctx = await askedBy(ana.id);
  const write = { page: "Processos", mode: "append", content: "Mais." };
  expect((await call(ctx, "update_wiki_page", write)).content).toBe(WIKI_PAGE_NOT_FOUND);
});

test("a search with matches, a page that is there and one hidden here read as before", async () => {
  await page("Processos", "Como vendemos.");
  const ctx = await askedBy(ana.id);
  expect(await search(ctx, "processos")).toBe("- [[Processos]] (processos, v1): Como vendemos.");
  expect(await read(ctx, "processos")).toBe("# Processos (slug processos, version 1)\n\nComo vendemos.");
  await page("Processos da infra", "segredo", { agents: [f.agent.id] });
  const hidden = await read(await askedBy(null, ctx.runId), "Processos da infra");
  expect(hidden).toStartWith(WIKI_PAGE_NOT_FOUND);
  expect(hidden).not.toContain("infra");
});

test("a page longer than one read is read to its end, in parts that say where to go on", async () => {
  const body = Array.from({ length: 2500 }, (_, i) => `Passo ${i}: conferir o lançamento.`).join("\n");
  await page("Manual longo", body);
  const ctx = await askedBy(ana.id);
  const first = await read(ctx, "Manual longo");
  expect(first).toContain("Passo 0:");
  expect(first).not.toContain("Passo 2499:");
  // Before the text too: said only after it, the part passes for the whole page.
  expect(first.indexOf("Not the whole text")).toBeLessThan(first.indexOf("Passo 0:"));
  let text = "";
  let offset: number | undefined = 0;
  for (let reads = 0; offset !== undefined && reads < 10; reads++) {
    const { content } = await call(ctx, "read_wiki_page", { page: "Manual longo", ...(offset ? { offset } : {}) });
    // Past the title, and past the note a part opens with.
    const part = content.slice(content.indexOf("\n\n") + 2).replace(/^\[Not the whole text[^\n]*\n/, "");
    const next = /\n\[\d+ more characters: call this again with offset (\d+)\]/.exec(part);
    text += next ? part.slice(0, next.index) : part;
    offset = next ? Number(next[1]) : undefined;
  }
  expect(text).toBe(body);
});
