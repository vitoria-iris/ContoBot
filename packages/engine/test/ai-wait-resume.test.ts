import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@contobot/adapters";
import { schema } from "@contobot/db";
import { resumeRunsWaitingForMachine } from "../src/run-resume";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(() => f?.close());

test("an AI that works again wakes only the runs that waited for that sign-in (the computer never left)", async () => {
  f = await setup();
  const deps = { db: f.db, pubsub: f.pubsub };
  const { machineId } = await pairMachine(deps, f.owner.id, f.org.id, {
    name: "PC",
    os: "linux",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  const park = async (code: string, extra: Record<string, unknown> = {}) => {
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        triggerMessageId: crypto.randomUUID(),
        trigger: "mention",
        hop: 1,
        status: "waiting_input",
        waitingMachineId: machineId,
        transcript: {
          messages: [],
          postedUpTo: 0,
          postedCount: 1,
          deltaSeq: 0,
          waitingForBrain: { kind: "claude_code", machineId, code, waitId: Bun.randomUUIDv7(), ...extra },
        },
      })
      .returning();
    if (!run) throw new Error("no run");
    return run.id;
  };
  const outdated = await park("cli_outdated", { account: "own" });
  await park("cli_outdated", { account: crypto.randomUUID() });
  await park("machine_offline");
  await park("plan_not_owner");

  const ai = { kind: "claude_code" as const };
  expect(await resumeRunsWaitingForMachine(f.db, machineId, { ai })).toEqual([outdated]);
});
