import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { brainTopic, MACHINE_PROTOCOL_VERSION, type MachineRequest, type WireBrainEvent } from "@contobot/adapters";
import { eq, schema } from "@contobot/db";
import {
  AI_TEST_CAUSES,
  AI_TEST_STEPS,
  type AiConnectionTestDeps,
  aiTestStop,
  clearPlanLimits,
  clearProviderFailures,
  ensureRightHand,
  type MachineCallOptions,
  type MachineStatus,
  setWorkspacePause,
  testAiConnection,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

// "Connected" is said only once the AI answered: one short, locked turn by a conversation's path (ADR 0059, addendum
// 2026-12-29). A fake computer answers here: no account of anyone's is spent.

let f: Fixture;
let machineId: string;
let account: string;
beforeEach(async () => {
  clearPlanLimits();
  clearProviderFailures();
  f = await setup();
  ({ machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "Box",
    protocol: MACHINE_PROTOCOL_VERSION,
  }));
  account = crypto.randomUUID();
  await f.db.insert(schema.machineAccounts).values({
    id: account,
    orgId: f.org.id,
    machineId,
    kind: "claude_code",
    label: "Claude",
    status: "active",
    shared: true,
    createdBy: f.owner.id,
  });
  await f.db
    .update(schema.agents)
    .set({ ownerUserId: f.owner.id, machineId, brain: "claude_code", brainModel: "haiku", brainAccountId: account })
    .where(eq(schema.agents.id, f.agent.id));
});
afterEach(async () => {
  await f.close();
});

const USAGE: WireBrainEvent = { type: "usage", input: 120, output: 3, source: "plan", model: "claude-haiku-4-5" };

function computer(
  opts: {
    status?: Partial<MachineStatus>;
    events?: WireBrainEvent[];
    final?: WireBrainEvent;
    /** Never answers: only the signal ends it. */
    hangs?: boolean;
    timeoutMs?: number;
  } = {},
) {
  const calls: { request: Extract<MachineRequest, { op: "brain.turn" }>; signal?: AbortSignal }[] = [];
  const status: MachineStatus = {
    id: machineId,
    orgId: f.org.id,
    name: "Box",
    pairedByUserId: f.owner.id,
    online: true,
    execAllowed: true,
    os: "linux",
    protocol: MACHINE_PROTOCOL_VERSION,
    executors: {
      claude: { version: "2.1.300", loggedIn: true },
      codex: { version: "0.172.0" },
      detectedAt: new Date().toISOString(),
    },
    ...opts.status,
  };
  const hub = {
    status: async () => status,
    call: async (_id: string, raw: MachineRequest, options?: MachineCallOptions) => {
      const request = raw as Extract<MachineRequest, { op: "brain.turn" }>;
      calls.push({ request, ...(options?.signal ? { signal: options.signal } : {}) });
      const { runId } = request;
      for (const event of opts.events ?? [])
        await f.pubsub.publish(brainTopic(runId), { type: "brain.event", machineId, event });
      if (opts.hangs) return new Promise(() => {}) as never;
      const final = opts.final ?? { type: "done", text: "OK", session: { id: request.session.id } };
      await f.pubsub.publish(brainTopic(runId), { type: "brain.event", machineId, event: final });
      await f.pubsub.publish(brainTopic(runId), { type: "brain.done", machineId });
      return { runId, final } as never;
    },
  };
  const deps: AiConnectionTestDeps = {
    db: f.db,
    pubsub: f.pubsub,
    hub: hub as AiConnectionTestDeps["hub"],
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  };
  return { deps, calls };
}

const run = (deps: AiConnectionTestDeps, input: Parameters<typeof testAiConnection>[3] = { agentId: f.agent.id }) =>
  testAiConnection(deps, f.owner.id, f.org.id, input);
const usageRows = () => f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.orgId, f.org.id));
const accountRow = async () =>
  (await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, account)))[0];

describe("a real answer", () => {
  test("one locked turn with the agent's own model and account; its usage recorded, the account marked as answering", async () => {
    const { deps, calls } = computer({ events: [USAGE] });
    expect(await run(deps)).toMatchObject({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.request).toMatchObject({
      op: "brain.turn",
      kind: "claude_code",
      model: "haiku",
      account,
      permissions: { mode: "chat" },
      keepAlive: false,
      agent: { id: f.agent.id },
    });
    expect(calls[0]?.request.skills).toBeUndefined();
    expect(await usageRows()).toMatchObject([
      {
        provider: "claude_code",
        model: "claude-haiku-4-5",
        inputTokens: 120,
        outputTokens: 3,
        billedTo: "plan",
        costNanoUsd: 0,
        machineId,
        brainAccountId: account,
        personId: f.owner.id,
        agentId: f.agent.id,
      },
    ]);
    expect((await accountRow())?.lastSuccessAt).not.toBeNull();
  });

  test("an account alone: its owner's test, on Codex too", async () => {
    await f.db.update(schema.machineAccounts).set({ kind: "codex" }).where(eq(schema.machineAccounts.id, account));
    await f.db.update(schema.agents).set({ brainAccountId: null }).where(eq(schema.agents.id, f.agent.id));
    // Nobody thinks with it yet: the team's right hand asks.
    await ensureRightHand(f.db, f.org.id);
    const { deps, calls } = computer();
    expect(await run(deps, { accountId: account })).toMatchObject({ ok: true });
    expect(calls[0]?.request).toMatchObject({ kind: "codex", account, permissions: { mode: "chat" } });
  });

  test("an empty answer is no answer", async () => {
    const { deps } = computer({ final: { type: "done", text: "  ", session: { id: "s" } } });
    expect(await run(deps)).toEqual({ ok: false, step: "test", cause: "empty" });
    expect((await accountRow())?.lastSuccessAt).toBeNull();
  });
});

describe("what stops it, before anything is spent", () => {
  const cases: [string, Partial<MachineStatus>, object][] = [
    ["offline", { online: false }, { step: "computer", cause: "offline" }],
    ["paused", { paused: { until: null, timezone: null } }, { step: "computer", cause: "paused" }],
    [
      "to be connected again",
      { paused: { until: null, timezone: null, asRoot: true } },
      { step: "computer", cause: "as_root" },
    ],
    ["an old runner", { protocol: 1 }, { step: "computer", cause: "runner_old" }],
    ["no program", { executors: { detectedAt: new Date().toISOString() } }, { step: "program", cause: "missing" }],
    ["the program off", { execAllowed: false }, { step: "program", cause: "off" }],
  ];
  for (const [name, status, out] of cases)
    test(name, async () => {
      const { deps, calls } = computer({ status });
      expect(await run(deps)).toEqual({ ok: false, ...out } as never);
      expect(calls).toHaveLength(0);
    });

  test("signed out", async () => {
    await f.db
      .update(schema.machineAccounts)
      .set({ status: "signed_out" })
      .where(eq(schema.machineAccounts.id, account));
    const { deps, calls } = computer();
    expect(await run(deps)).toEqual({ ok: false, step: "login", cause: "signed_out" });
    expect(calls).toHaveLength(0);
  });

  test("agents stopped by the workspace", async () => {
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { allAgents: true });
    const { deps, calls } = computer();
    expect(await run(deps)).toEqual({ ok: false, step: "test", cause: "hold" });
    expect(calls).toHaveLength(0);
  });

  test("an account its owner paused", async () => {
    await f.db
      .update(schema.machineAccounts)
      .set({ accountRole: "paused" })
      .where(eq(schema.machineAccounts.id, account));
    const { deps, calls } = computer();
    expect(await run(deps)).toEqual({ ok: false, step: "test", cause: "policy" });
    expect(calls).toHaveLength(0);
  });
});

describe("a turn that failed", () => {
  test("a limit reached: said with its time, its usage kept, and the next test asks nothing", async () => {
    const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
    const { deps, calls } = computer({
      events: [USAGE, { type: "limit", resetsAt }],
      final: { type: "error", code: "plan_limit", message: "You've hit your limit" },
    });
    const limited = { ok: false, step: "test", cause: "limit", resetsAt } as const;
    expect(await run(deps)).toEqual(limited);
    expect(await usageRows()).toHaveLength(1);
    expect(await run(deps)).toEqual(limited);
    expect(calls).toHaveLength(1);
  });

  test("a sign-in the provider refused is the sign-in's step, never the server's words", async () => {
    const { deps } = computer({
      final: { type: "error", code: "claude_failed", message: "secret words", cause: "auth_rejected", httpStatus: 401 },
    });
    expect(await run(deps)).toEqual({ ok: false, step: "login", cause: "refused" });
    expect((await accountRow())?.lastFailureCause).toBe("auth_rejected");
  });

  test("no answer in time", async () => {
    const { deps, calls } = computer({ hangs: true, timeoutMs: 30 });
    expect(await run(deps)).toEqual({ ok: false, step: "test", cause: "timeout" });
    expect(calls[0]?.signal?.aborted).toBe(true);
  });

  test("skipped: the computer is told to stop, and another test can start", async () => {
    const skip = new AbortController();
    const { deps, calls } = computer({ hangs: true });
    const first = run(deps, { agentId: f.agent.id, signal: skip.signal });
    while (calls.length === 0) await Bun.sleep(1);
    // Two at once would spend the plan twice.
    expect(await run(deps)).toEqual({ ok: false, step: "computer", cause: "busy" });
    skip.abort();
    expect((await first).ok).toBe(false);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(await run(computer().deps)).toMatchObject({ ok: true });
  });

  test("every code and cause lands on a step the card shows", () => {
    for (const [code, message, step, cause] of [
      ["machine_offline", "", "computer", "offline"],
      ["busy", "", "computer", "busy"],
      ["devin_missing", "", "program", "missing"],
      ["codex_failed", "Error 402: credit balance too low", "test", "billing"],
      ["codex_failed", "404 model_not_found", "test", "model"],
      ["codex_failed", "429 too many requests", "test", "provider"],
      ["codex_failed", "fetch failed", "test", "network"],
      ["codex_failed", "something odd", "test", "unknown"],
    ] as const) {
      const out = aiTestStop({ code, message });
      expect(out).toEqual({ ok: false, step, cause });
      expect(AI_TEST_STEPS).toContain(out.step);
      expect(AI_TEST_CAUSES).toContain(out.cause);
    }
  });
});

describe("who may", () => {
  test("someone else never spends the account, an admin included", async () => {
    const { id: other } = await addMember(f.db, f.org.id, "admin");
    const { deps, calls } = computer();
    await expect(testAiConnection(deps, other, f.org.id, { accountId: account })).rejects.toThrow();
    await f.db.update(schema.machineAccounts).set({ createdBy: other }).where(eq(schema.machineAccounts.id, account));
    await expect(run(deps)).rejects.toThrow("Only the account's owner can test it");
    expect(calls).toHaveLength(0);
  });

  test("an agent on an API key has no plan to test", async () => {
    await f.db.update(schema.agents).set({ brain: "model" }).where(eq(schema.agents.id, f.agent.id));
    await expect(run(computer().deps)).rejects.toThrow("doesn't think with a plan");
  });
});
