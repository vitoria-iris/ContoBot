import { expect, test } from "bun:test";
import { createAgent, getAgent, updateAgent, updateOrgSettings } from "../src";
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
