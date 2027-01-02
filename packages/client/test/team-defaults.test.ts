import { expect, test } from "bun:test";
import { agentChoice, exceptions, TEAM } from "../src/lib/team-defaults";

test("Todos menos lists each explicit choice independently, including a zero budget", () => {
  const agents = [
    { name: "Ana", followsTeamModel: false, followsTeamAutonomy: true, monthlyBudgetUsd: null },
    { name: "Bia", followsTeamModel: true, followsTeamAutonomy: false, monthlyBudgetUsd: null },
    { name: "Caio", followsTeamModel: true, followsTeamAutonomy: true, monthlyBudgetUsd: 0 },
  ];
  expect(exceptions(agents, "model")).toEqual(["Ana"]);
  expect(exceptions(agents, "autonomy")).toEqual(["Bia"]);
  expect(exceptions(agents, "budget")).toEqual(["Caio"]);
  expect(exceptions([], "budget")).toEqual([]);
  expect(agentChoice("model", TEAM)).toEqual({ followTeamModel: true });
  expect(agentChoice("autonomy", TEAM)).toEqual({ missionAutonomy: null });
});
