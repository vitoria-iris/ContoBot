import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  AS_ROOT_DAYS,
  asRootDeadline,
  asRootEnded,
  claudeCodeAvailability,
  computerBrainUnavailable,
  listDevices,
  listMachines,
  type MachineHub,
  MachinePausedError,
  machinePause,
  UNAVAILABLE_CODES,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";

/**
 * A computer whose runner is root takes agents' work for 30 days from its first notice
 * (docs/adr/doug-0108-contained-runner-everywhere.md, addendum 2026-12-30). The clock is a fake one.
 */
const START = new Date("2027-01-10T12:00:00.000Z");
const DAY = 24 * 60 * 60_000;
const at = (ms: number) => setSystemTime(new Date(START.getTime() + ms));
const END = AS_ROOT_DAYS * DAY;
const no = { available: false, reason: "never as root", code: "not_as_root" as const };
const ROOT = { os: "linux", desktop: no, terminal: no };
const ls = { op: "exec" as const, command: "ls", timeoutSeconds: 5, stream: false };

let f: Fixture;
beforeEach(() => at(0));
afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
  setSystemTime();
});

const hub = () => f.machineHub as MachineHub;
const row = async (id: string) => {
  const [m] = await f.db.select().from(schema.machines).where(eq(schema.machines.id, id));
  if (!m) throw new Error("no machine");
  return m;
};
const device = async (id: string, userId = f.owner.id) =>
  (await listDevices(f.db, f.org.id, userId)).devices.find((d) => d.id === id);
async function connect(hello: Record<string, unknown>, os = "linux") {
  const paired = await pairMachine(f, f.owner.id, f.org.id, { name: "VPS", ...RUNNER, os });
  const say = async (more = hello) => {
    const runner = fakeRunner(hub());
    await runner.hello(paired.token, { ...more });
    await Bun.sleep(5);
    return runner;
  };
  return { id: paired.machineId, say };
}
/** A run of the agent's, as if begun at `startedAt`. */
async function runFrom(startedAt: Date | null, finishedAt: Date | null = null) {
  const [message] = await f.db
    .insert(schema.messages)
    .values({ orgId: f.org.id, channelId: f.general.id, authorType: "person", authorUserId: f.owner.id, body: "oi" })
    .returning();
  if (!message) throw new Error("no message");
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: message.id,
      triggerMessageId: message.id,
      trigger: "mention",
      hop: 0,
      status: finishedAt ? "done" : "running",
      startedAt,
      finishedAt,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

describe("the time a root computer has to be connected again", () => {
  test("it starts at the first notice, once, and lasts to the millisecond through restarts", async () => {
    f = await setup({ machines: true });
    const vps = await connect(ROOT);
    await vps.say();
    const until = new Date(START.getTime() + END).toISOString();
    expect((await row(vps.id)).asRootNoticedAt).toEqual(START);
    expect(await device(vps.id)).toMatchObject({ asRoot: true, asRootUntil: until, status: { kind: "ready" } });

    // A restart and a new connection ten days later start nothing again.
    at(10 * DAY);
    await vps.say();
    expect((await row(vps.id)).asRootNoticedAt).toEqual(START);

    at(END - 1);
    await vps.say();
    expect((await device(vps.id))?.status).toEqual({ kind: "ready" });
    expect((await hub().status(vps.id))?.paused).toBeNull();
    await hub().call(vps.id, ls);

    // The same connection, a millisecond later.
    at(END);
    await expect(hub().call(vps.id, ls)).rejects.toBeInstanceOf(MachinePausedError);
    await expect(hub().call(vps.id, ls)).rejects.toMatchObject({ code: "machine_as_root", asRoot: true });
    expect((await hub().status(vps.id))?.paused).toMatchObject({ asRoot: true, until: null });
    await vps.say();
    await expect(hub().call(vps.id, ls)).rejects.toMatchObject({ code: "machine_as_root" });
    // Still listed, with the reason, and nothing of it gone.
    expect((await device(vps.id))?.status).toEqual({ kind: "paused", until: null, asRoot: true });
    expect((await listMachines(f.db, f.owner.id, f.org.id)).find((m) => m.id === vps.id)?.paused).toEqual({
      until: null,
      by: null,
      asRoot: true,
    });
    // Letting go of what runs there still goes through.
    await hub().call(vps.id, { op: "keep.end", holdId: crypto.randomUUID() });
  });

  test("a run begun before the deadline goes on; a new one, one that waited or one that is over doesn't", async () => {
    f = await setup({ machines: true });
    const vps = await connect(ROOT);
    await vps.say();
    const before = await runFrom(new Date(START.getTime() + END - 1));
    at(END + DAY);
    await vps.say();
    const paused = async (runId: string) => (await hub().status(vps.id, { runId }))?.paused ?? null;
    expect(await paused(before.id)).toBeNull();
    const agent = { id: f.agent.id, handle: "dev", name: "Dev" };
    await hub().call(vps.id, { ...ls, agent });
    // Its end closes the way: no agent of the computer has work begun before the deadline.
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", finishedAt: new Date() })
      .where(eq(schema.agentRuns.id, before.id));
    await expect(hub().call(vps.id, { ...ls, agent })).rejects.toMatchObject({ code: "machine_as_root" });
    expect(await paused(before.id)).toMatchObject({ asRoot: true });
    for (const started of [new Date(START.getTime() + END), null]) {
      const run = await runFrom(started);
      expect(await paused(run.id)).toMatchObject({ asRoot: true });
    }
    await expect(hub().call(vps.id, { ...ls, agent })).rejects.toMatchObject({ code: "machine_as_root" });
  });

  test("connected again as an ordinary user it works at once; back to root, the same deadline stands", async () => {
    f = await setup({ machines: true });
    const vps = await connect(ROOT);
    await vps.say();
    at(END + 1);
    await vps.say();
    await expect(hub().call(vps.id, ls)).rejects.toMatchObject({ code: "machine_as_root" });
    await vps.say({ os: "linux", desktop: { available: true }, terminal: { available: true } });
    expect(await device(vps.id)).toMatchObject({ asRoot: false, asRootUntil: null, status: { kind: "ready" } });
    await hub().call(vps.id, ls);
    await vps.say();
    await expect(hub().call(vps.id, ls)).rejects.toMatchObject({ code: "machine_as_root" });
  });

  test("system mode, a Mac, Windows, an ordinary user and a runner that doesn't say are never stopped", async () => {
    f = await setup({ machines: true });
    const cases: [Record<string, unknown>, string][] = [
      [{ ...ROOT, mode: "system" }, "linux"],
      [{ ...ROOT, os: "darwin" }, "darwin"],
      [{ ...ROOT, os: "windows" }, "windows"],
      [{ os: "linux", desktop: { available: true }, terminal: { available: true } }, "linux"],
      [{ os: "linux" }, "linux"],
    ];
    const computers = [];
    for (const [hello, os] of cases) {
      const c = await connect(hello, os);
      await c.say();
      computers.push(c);
    }
    at(END * 3);
    for (const c of computers) {
      await c.say();
      expect((await row(c.id)).asRootNoticedAt).toBeNull();
      expect(await device(c.id)).toMatchObject({ asRoot: false, asRootUntil: null, status: { kind: "ready" } });
      await hub().call(c.id, ls);
    }
  });

  test("a root computer that hasn't connected since has no deadline; the owner's own pause stands beside it", async () => {
    f = await setup({ machines: true });
    const vps = await connect(ROOT);
    await vps.say();
    const m = await row(vps.id);
    const later = new Date(START.getTime() + END);
    expect(asRootDeadline({ ...m, asRootNoticedAt: null })).toBeNull();
    expect(asRootEnded({ ...m, asRootNoticedAt: null }, later)).toBe(false);
    // The workspace's own computer and the server's aren't a person's to connect again.
    for (const kind of ["managed", "host"] as const) expect(asRootEnded({ ...m, kind }, later)).toBe(false);
    const pausedToo = { ...m, paused: true, pausedUntil: null };
    expect(machinePause(pausedToo, new Date(later.getTime() - 1))).toEqual({ until: null });
    expect(machinePause(pausedToo, later)).toEqual({ until: null, asRoot: true });
  });

  test("a computer brain there waits, with its own reason", async () => {
    f = await setup({ machines: true });
    const vps = await connect(ROOT);
    await vps.say();
    at(END);
    const status = await hub().status(vps.id);
    if (!status) throw new Error("no status");
    expect(UNAVAILABLE_CODES.has("machine_as_root")).toBe(true);
    expect(claudeCodeAvailability(status)).toMatchObject({ code: "machine_as_root", retryable: true });
    const account = { id: "a", kind: "claude_code", label: "x" } as unknown as Parameters<
      typeof computerBrainUnavailable
    >[4];
    const why = computerBrainUnavailable("codex", vps.id, status, Date.now(), account);
    expect(why).toMatchObject({ code: "machine_as_root" });
    expect(why?.message).toContain("Settings › Devices");
  });

  test("only who manages it is told the date", async () => {
    f = await setup({ machines: true });
    const vps = await connect(ROOT);
    await vps.say();
    const { user } = await member();
    expect(await device(vps.id, user)).toMatchObject({ asRoot: false, asRootUntil: null });
  });
});

async function member() {
  const id = crypto.randomUUID();
  await f.db.insert(schema.users).values({ id, name: "Bea", email: `${id}@example.com` });
  await f.db.insert(schema.organizationMembers).values({ orgId: f.org.id, userId: id, role: "member" });
  return { user: id };
}
