import { describe, expect, test } from "bun:test";
import type { ComputerSetup, Machine } from "../src/api/types";
import { newAgentComputers, setupView } from "../src/lib/computer";

const machine = (id: string, pairedBy: string | null, kind = "connected") =>
  ({
    id,
    kind,
    name: id,
    agents: [],
    pairedBy: pairedBy ? { id: pairedBy, name: pairedBy } : null,
  }) as unknown as Machine;
const list = (over: Partial<Parameters<typeof newAgentComputers>[0]>) =>
  newAgentComputers({
    meId: "me",
    managesAgents: false,
    administrator: false,
    edition: "selfhost",
    machines: [],
    setup: null,
    ...over,
  }).map((c) => c.machineId);

/** docs/adr/doug-0228-new-agent-computer.md */
describe("the computers a new agent may work on", () => {
  test("none connected: none to choose", () => expect(list({})).toEqual([]));

  test("a member's own and the server's, never a colleague's", () => {
    const machines = [machine("mine", "me"), machine("theirs", "other"), machine("server", null, "host")];
    expect(list({ machines })).toEqual(["mine", "server"]);
    expect(list({ machines, managesAgents: true, administrator: true })).toEqual(["mine", "theirs", "server"]);
  });

  test("the workspace's own on its way, or coming with the plan it waits for: chosen by itself; ready, the machine", () => {
    const setup = (state: "preparing" | "waiting" | "problem" | "ready" | null) =>
      setupView({ mode: "external", state } as ComputerSetup);
    const cloud = { edition: "cloud" as const, managesAgents: true, administrator: true };
    for (const state of ["preparing", "waiting", "problem", null] as const)
      expect({ state, list: list({ ...cloud, setup: setup(state) }) }).toEqual({ state, list: [null] });
    expect(list({ ...cloud, setup: setup("ready"), machines: [machine("own", null, "managed")] })).toEqual(["own"]);
    // Where people connect their own, nothing is coming.
    expect(list({ ...cloud, setup: setupView({ mode: "pair", state: null } as ComputerSetup) })).toEqual([]);
  });
});
