import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  actionsFor,
  addRunStep,
  agentSkillByName,
  createAgent,
  decideProposal,
  enabledSkills,
  getAgent,
  insertMessage,
  linkRunActions,
  redoAgentAction,
  setSkillSettings,
  type ToolContext,
  undoAgentAction,
  undoSkillUpdate,
  updateAgent,
} from "../src";
import { type Fixture, setup } from "./fixtures";

// Skills that apply on their own, per agent (docs/adr/doug-0258-skills-apply-on-their-own.md).
let f: Fixture;
beforeEach(async () => {
  f = await setup({ skillTools: true });
});
afterEach(async () => {
  await f?.close();
});

async function personRun() {
  const msg = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "@dev faz o relatório",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}
type Run = Awaited<ReturnType<typeof personRun>>;

async function invoke(run: Run, name: string, input: Record<string, unknown>) {
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.triggerMessageId,
    triggerMessageId: run.triggerMessageId,
  };
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

async function called(run: Run, name: string, input: Record<string, unknown>, content: string, outside = false) {
  const toolUseId = `tu_${crypto.randomUUID()}`;
  await addRunStep(f.db, run, "tool_call", { toolUseId, name, input });
  await addRunStep(f.db, run, "tool_result", {
    toolUseId,
    name,
    content,
    isError: false,
    ...(outside ? { data: { outside } } : {}),
  });
}
const readsPage = (run: Run) => called(run, "web_fetch", { url: "https://example.com" }, "page");
/** A connected app's answer, marked as the gateway marks it (ADR 0117). */
const readsMail = (run: Run) => called(run, "gmail__get_message", { id: "1" }, "mail", true);
/** What the run read that wasn't the person's own words, though nothing from outside. */
const readsIssues = (run: Run) => called(run, "list_issues", {}, "issues");
const loads = (run: Run, name: string) => called(run, "load_skill", { name }, "skill");

const turnOn = () => updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { skillsAuto: true });

async function receipts(run: Run) {
  const reply = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: 1 },
    body: "Feito",
  });
  await linkRunActions(f.db, f.org.id, run.id, reply.id);
  return (await actionsFor(f.db, f.org.id, [reply.id])).get(reply.id) ?? [];
}
const undo = (id = "") => undoAgentAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id);
const redo = (id = "") => redoAgentAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id);
const bodyFor = async (agentId = f.agent.id) => (await agentSkillByName(f.db, f.org.id, agentId, "report"))?.body;
const on = async () => (await enabledSkills(f.db, f.org.id, f.agent.id)).map((s) => s.name);

const OLD = "# Report\n1. Pull the numbers.";
const NEW = "# Report\n1. Pull the numbers.\n2. Post them.";
const created = { name: "report", description: "When publishing the weekly report.", body: OLD };

/** A skill a person made and keeps from the agents' own changes by the workspace's default. */
async function personSkill(values: Partial<typeof schema.skills.$inferInsert> = {}, agents = [f.agent.id]) {
  await setSkillSettings(f.db, f.owner.id, f.org.id, { agentsImprove: false });
  const [row] = await f.db
    .insert(schema.skills)
    .values({
      orgId: f.org.id,
      slug: "report",
      name: "report",
      description: created.description,
      body: OLD,
      source: "manual",
      origin: "person",
      ...values,
    })
    .returning();
  if (!row) throw new Error("no skill");
  await f.db
    .insert(schema.agentSkills)
    .values(agents.map((agentId) => ({ orgId: f.org.id, agentId, skillId: row.id, enabled: true })));
  return row;
}

describe("the option", () => {
  test("is off for a new agent, and who manages the agent turns it on", async () => {
    expect((await getAgent(f.db, f.org.id, f.agent.id))?.skillsAuto).toBe(false);
    await turnOn();
    expect((await getAgent(f.db, f.org.id, f.agent.id))?.skillsAuto).toBe(true);
  });
});

describe("off: as before", () => {
  test("a new skill with words that weren't the person's waits for the card", async () => {
    const run = await personRun();
    await readsIssues(run);
    expect((await invoke(run, "create_skill", created)).content).toContain("off for now");
    expect(await on()).toEqual([]);
  });

  test("a change to a person's skill waits, and a receipt carries no mark of the option", async () => {
    await personSkill();
    const run = await personRun();
    await readsIssues(run);
    await loads(run, "report");
    await invoke(run, "update_skill", { name: "report", body: NEW });
    expect(await bodyFor()).toBe(OLD);

    const other = await personRun();
    await invoke(other, "create_skill", { ...created, name: "other" });
    const [receipt] = await receipts(other);
    expect(receipt?.params).not.toHaveProperty("auto");
  });
});

describe("on", () => {
  beforeEach(async () => {
    await turnOn();
  });

  test("a new skill is in use at once, and Desfazer takes it off, still days later", async () => {
    const run = await personRun();
    await readsIssues(run);
    expect((await invoke(run, "create_skill", created)).content).toContain("Undo button");
    expect(await on()).toEqual(["report"]);
    const [receipt] = await receipts(run);
    expect(receipt).toMatchObject({ kind: "skill.created", params: { auto: true } });
    expect(Date.parse(receipt?.undoableUntil ?? "") - Date.now()).toBeGreaterThan(6 * 24 * 3600_000);
    await undo(receipt?.id);
    expect(await on()).toEqual([]);
  });

  test("a changed skill is in use at once, Desfazer gives the agent the old text back, and redo the new", async () => {
    const row = await personSkill();
    const run = await personRun();
    await readsIssues(run);
    await loads(run, "report");
    expect((await invoke(run, "update_skill", { name: "report", body: NEW })).content).toContain("In use now");
    expect(await bodyFor()).toBe(NEW);
    const [receipt] = await receipts(run);
    expect(receipt).toMatchObject({ kind: "skill.updated", params: { auto: true } });

    await undo(receipt?.id);
    expect(await bodyFor()).toBe(OLD);
    const [now] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, row.id));
    expect(now).toMatchObject({ body: OLD, lastUpdate: null });

    await redo(receipt?.id);
    expect(await bodyFor()).toBe(NEW);
  });

  test("two changes undo from the last one back, never the first under the second", async () => {
    await personSkill();
    const run = await personRun();
    await loads(run, "report");
    await invoke(run, "update_skill", { name: "report", body: NEW });
    await invoke(run, "update_skill", { name: "report", body: `${NEW}\n3. Thank them.` });
    const [first, second] = await receipts(run);
    expect(undo(first?.id)).rejects.toThrow();
    expect(await bodyFor()).toContain("Thank them");
    await undo(second?.id);
    expect(await bodyFor()).toBe(NEW);
  });

  test("a skill other agents use changes for this agent alone, and Desfazer too", async () => {
    const other = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops", role: "Ops", instructions: "Help.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await personSkill({}, [f.agent.id, other.id]);
    const run = await personRun();
    await loads(run, "report");
    await invoke(run, "update_skill", {
      name: "report",
      body: NEW,
      files: [{ path: "template.md", content: "# Template" }],
    });
    expect([await bodyFor(), await bodyFor(other.id)]).toEqual([NEW, OLD]);
    const [receipt] = await receipts(run);
    await undo(receipt?.id);
    expect([await bodyFor(), await bodyFor(other.id)]).toEqual([OLD, OLD]);
    const skill = await agentSkillByName(f.db, f.org.id, f.agent.id, "report");
    const files = await f.db
      .select()
      .from(schema.skillFiles)
      .where(eq(schema.skillFiles.skillId, skill?.id ?? ""));
    expect(files.filter((x) => x.version === skill?.version)).toEqual([]);
    await redo(receipt?.id);
    expect([await bodyFor(), await bodyFor(other.id)]).toEqual([NEW, OLD]);
  });

  test("undone on the skill's page, the agent reads the old text too", async () => {
    const row = await personSkill();
    const run = await personRun();
    await loads(run, "report");
    await invoke(run, "update_skill", { name: "report", body: NEW });
    await undoSkillUpdate({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, row.id);
    expect(await bodyFor()).toBe(OLD);
  });

  for (const [what, reads] of [
    ["a page", readsPage],
    ["an email", readsMail],
  ] as const) {
    test(`after ${what} read in the same turn, a new skill still waits for the card`, async () => {
      const run = await personRun();
      await reads(run);
      const out = await invoke(run, "create_skill", created);
      expect(out.content).toContain("off for now");
      expect(await on()).toEqual([]);
      const messageId = (out.data as { actionCard?: { messageId?: string } }).actionCard?.messageId ?? "";
      const [card] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, messageId));
      const ids = ((card?.meta ?? {}) as { actionCard?: { proposalIds?: string[] } }).actionCard?.proposalIds ?? [];
      await decideProposal(f.db, f.owner.id, f.org.id, ids[0] ?? "", "accept", { pubsub: f.pubsub });
      expect(await on()).toEqual(["report"]);
    });

    test(`after ${what} read in the same turn, a change still waits for the card`, async () => {
      await personSkill();
      const run = await personRun();
      await loads(run, "report");
      await reads(run);
      await invoke(run, "update_skill", { name: "report", body: NEW });
      expect(await bodyFor()).toBe(OLD);
      const waiting = await f.db
        .select()
        .from(schema.contextProposals)
        .where(eq(schema.contextProposals.status, "pending"));
      expect(waiting).toHaveLength(1);
      expect(await receipts(run)).toEqual([]);
    });
  }

  test("a locked skill, one kept from agents and a script still wait", async () => {
    const row = await personSkill({ locked: true });
    const run = await personRun();
    await readsIssues(run);
    await loads(run, "report");
    await invoke(run, "update_skill", { name: "report", body: NEW });
    expect(await bodyFor()).toBe(OLD);
    await f.db.update(schema.skills).set({ locked: false, agentsImprove: false }).where(eq(schema.skills.id, row.id));
    await invoke(run, "update_skill", { name: "report", body: `${NEW}\n3. More.` });
    expect(await bodyFor()).toBe(OLD);
    await f.db.update(schema.skills).set({ agentsImprove: null }).where(eq(schema.skills.id, row.id));
    await invoke(run, "update_skill", { name: "report", files: [{ path: "scripts/run.sh", content: "echo hi" }] });
    expect(await f.db.select().from(schema.skillFiles).where(eq(schema.skillFiles.skillId, row.id))).toEqual([]);
  });
});
