import { expect, test } from "bun:test";
import { createAgent, getAgent, updateAgent, updateOrgSettings } from "../src";
import { setupOfAgent } from "../src/agents";
import { effectiveAgentBudget } from "../src/usage";
import { setup } from "./fixtures";

test("team settings move followers only, even when overrides match the old defaults", async () => {
  const f = await setup();
  try {
    const { db, org, owner } = f;
    const args = [db, owner.id, org.id] as const;
    const a = await createAgent(...args, { name: "Bia", handle: "bia" }, { model: "auto" });
    const b = f.agent;
    await updateOrgSettings(...args, {
      teamModel: b.model,
      teamAutonomy: "always",
      defaultAgentBudgetNanoUsd: 4000000000,
    });
    await updateAgent(...args, b.id, { model: b.model, missionAutonomy: "always", monthlyBudgetNanoUsd: 4000000000 });
    await updateOrgSettings(...args, {
      teamModel: "claude-haiku-5-5",
      teamAutonomy: "low_risk_auto",
      defaultAgentBudgetNanoUsd: 9000000000,
    });
    const read = async (id: string) => getAgent(db, org.id, id);
    const follower = await read(a.id);
    if (!follower) throw new Error("Missing follower");
    expect(follower).toMatchObject({
      model: "claude-haiku-5-5",
      missionCommandApproval: "low_risk_auto",
      monthlyBudgetNanoUsd: null,
    });
    expect(await read(b.id)).toMatchObject({
      model: b.model,
      missionCommandApproval: "always",
      monthlyBudgetNanoUsd: 4000000000,
    });
    const back = await updateAgent(...args, b.id, {
      followTeamModel: true,
      missionAutonomy: null,
      monthlyBudgetNanoUsd: null,
    });
    expect(back).toMatchObject({
      model: follower.model,
      missionCommandApproval: follower.missionCommandApproval,
      monthlyBudgetNanoUsd: null,
    });
    expect(await effectiveAgentBudget(db, back)).toBe(9000000000);
  } finally {
    await f.close();
  }
});

test("a plan stays independent until its owner explicitly returns to the team API", async () => {
  const f = await setup();
  try {
    const { db, org, owner, agent } = f;
    const { eq, schema } = await import("@contobot/db");
    const { editAgent } = await import("../src/agents");
    await db
      .update(schema.agents)
      .set({ brain: "claude_code", brainModel: "sonnet" })
      .where(eq(schema.agents.id, agent.id));
    await updateOrgSettings(db, owner.id, org.id, { teamModel: "claude-haiku-5-5" });
    expect(await getAgent(db, org.id, agent.id)).toMatchObject({ brain: "claude_code", brainModel: "sonnet" });
    const joined = await editAgent({ db }, owner.id, org.id, agent.id, { fields: { followTeamModel: true } });
    expect(joined).toMatchObject({ brain: "model", model: "claude-haiku-5-5", followsTeamModel: true });
  } finally {
    await f.close();
  }
});

test("a new agent with no model follows, and the next one starts from following, not from today's model", async () => {
  const f = await setup();
  try {
    const { db, org, owner } = f;
    await updateOrgSettings(db, owner.id, org.id, { teamModel: "claude-haiku-5-5" });
    const made = await createAgent(db, owner.id, org.id, { name: "Bia", handle: "bia" }, { model: "auto" });
    expect(made).toMatchObject({ model: "claude-haiku-5-5", followsTeamModel: true });
    expect(setupOfAgent(made)).toMatchObject({ brain: "model", model: "auto", key: null });
    const own = await updateAgent(db, owner.id, org.id, made.id, { model: "claude-haiku-5-5" });
    expect(setupOfAgent(own)).toMatchObject({ model: "claude-haiku-5-5" });
  } finally {
    await f.close();
  }
});

test("the update puts agents already on Automático on the team's model, once", async () => {
  const f = await setup();
  try {
    const { applyExtraSchema, eq, schema, sql } = await import("@contobot/db");
    const { db, org, agent, credential } = f;
    const add = (handle: string, values: Partial<typeof schema.agents.$inferInsert>) =>
      db
        .insert(schema.agents)
        .values({ orgId: org.id, name: handle, handle, role: "x", instructions: "x", model: "auto", ...values });
    await add("auto", {});
    await add("plan", { brain: "claude_code" });
    await add("key", { credentialId: credential.id });
    const follows = async () => {
      const rows = await db.select().from(schema.agents).where(eq(schema.agents.orgId, org.id));
      return rows
        .filter((a) => a.followsTeamModel)
        .map((a) => a.handle)
        .sort();
    };
    expect(agent.model).not.toBe("auto");
    await db.execute(sql`alter table agents drop column follows_team_model`);
    await applyExtraSchema(db, "the update");
    expect(await follows()).toEqual(["auto"]);
    // A choice made after it stays through the next version's boot.
    await db.update(schema.agents).set({ followsTeamModel: false }).where(eq(schema.agents.handle, "auto"));
    await applyExtraSchema(db, "the next one");
    expect(await follows()).toEqual([]);
  } finally {
    await f.close();
  }
});
