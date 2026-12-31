import { afterEach, expect, test } from "bun:test";
import type { Database } from "@contobot/db";
import { and, eq, schema } from "@contobot/db";
import {
  createAgent,
  deleteMachine,
  ensureRightHand,
  insertMessage,
  listMachines,
  type MachineHub,
  machineScope,
  NEW_AGENT_DEFAULTS,
  openPersonAgentDm,
  placeAgent,
  RIGHT_HAND,
  setAgentComputerTarget,
  type ToolContext,
  updateComputerDevice,
  viewerScope,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine } from "./machine-fixtures";

/** This server's own computer is for the people its owner chose (docs/adr/doug-0247-server-computer-switch.md). */
let f: Fixture;
afterEach(async () => {
  await f?.close();
});

async function server(mode: "people" | "everyone") {
  f = await setup({ machines: true, reply: () => ({ chunks: ["ok"] }) });
  const hub = f.machineHub as MachineHub;
  const { machineId, token } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "Servidor",
  });
  await f.db
    .update(schema.machines)
    .set({ kind: "host", audienceMode: mode, executors: { mode: "system" } })
    .where(eq(schema.machines.id, machineId));
  const runner = fakeRunner(hub, { exec: () => ({ exitCode: 0, stdout: "ok\n", stderr: "" }) });
  await runner.hello(token, { mode: "system" });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  return { hub, machineId, bia, runner };
}

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const agentOf = (userId: string, handle: string) =>
  createAgent(f.db, userId, f.org.id, { name: handle, handle, ownerUserId: userId }, NEW_AGENT_DEFAULTS);
const row = async (id: string) => {
  const [a] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, id));
  if (!a) throw new Error("no agent");
  return a;
};

test("only its owner until they choose who else: new agents, a move and the reserve all ask", async () => {
  const { machineId, bia } = await server("people");
  expect((await row((await agentOf(f.owner.id, "dono")).id)).machineId).toBe(machineId);
  const hers = await agentOf(bia.id, "dela");
  expect((await row(hers.id)).machineId).toBeNull();
  await expect(setAgentComputerTarget(deps(), bia.id, f.org.id, hers.id, machineId)).rejects.toMatchObject({
    code: "machine.host_not_yours",
  });
  await f.db.update(schema.agents).set({ workPlace: "server" }).where(eq(schema.agents.id, hers.id));
  expect((await placeAgent(f.db as Database, await row(hers.id))).machineId).toBeNull();
  const seen = async (userId: string) =>
    (await listMachines(f.db, userId, f.org.id)).find((m) => m.id === machineId)?.mayUse;
  expect(await seen(bia.id)).toBe(false);
  expect(await seen(f.owner.id)).toBe(true);

  await updateComputerDevice(deps(), f.owner.id, f.org.id, machineId, {
    audience: { mode: "people", userIds: [bia.id], roleIds: [] },
  });
  expect(await seen(bia.id)).toBe(true);
  expect((await placeAgent(f.db as Database, await row(hers.id))).machineId).toBe(machineId);
  await setAgentComputerTarget(deps(), bia.id, f.org.id, hers.id, machineId);
  expect((await row(hers.id)).machineId).toBe(machineId);
});

test("the right hand works there only for them", async () => {
  const { hub, machineId, bia } = await server("people");
  await ensureRightHand(f.db, f.org.id);
  const [hand] = await f.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!hand) throw new Error("no right hand");
  const ask = async (userId: string): Promise<ToolContext> => {
    const channelId = (await openPersonAgentDm(f.db, f.org.id, userId, hand.id)).id;
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId,
      threadId: null,
      author: { type: "person", userId },
      body: "roda aí",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: hand.id,
        channelId,
        triggerMessageId: trigger.id,
        threadRootId: trigger.id,
        trigger: "mention",
        hop: 0,
        status: "running",
      })
      .returning();
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: hand.id,
      channelId,
      runId: run?.id ?? "",
      triggerMessageId: trigger.id,
    } as ToolContext;
  };
  expect((await machineScope(hub, await ask(f.owner.id), machineId)).id).toBeString();
  await expect(machineScope(hub, await ask(bia.id), machineId)).rejects.toThrow("only for the people its owner chose");
  expect(await viewerScope(f.db, f.org.id, hand.id, bia.id)).toMatchObject({ reason: "not_yours" });
});

test("a server that already had it keeps it for everyone", async () => {
  const { machineId, bia } = await server("everyone");
  expect((await row((await agentOf(bia.id, "dela")).id)).machineId).toBe(machineId);
});

test("turned off, it takes no command, even while its program is still connected", async () => {
  const { hub, machineId, runner } = await server("everyone");
  const agent = { id: f.agent.id, handle: "x" };
  const exec = () => hub.call(machineId, { op: "exec", agent, command: "id", timeoutSeconds: 5, stream: false });
  expect(await exec()).toMatchObject({ exitCode: 0 });
  // The socket never hears of it: no `pubsub` here, as when the message is lost.
  await deleteMachine({ db: f.db }, f.owner.id, f.org.id, machineId);
  const before = runner.sent.length;
  await expect(exec()).rejects.toMatchObject({ name: "MachineOfflineError" });
  expect(runner.sent.length).toBe(before);
});
