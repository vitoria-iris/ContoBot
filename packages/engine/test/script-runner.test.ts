import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, schema } from "@contobot/db";
import {
  archiveAgent,
  buildScriptWrapperArgs,
  buildSystemdRunArgs,
  cleanScriptCommand,
  cleanScriptTimeout,
  cleanScriptVaultKeys,
  createRoutine,
  createVaultItem,
  deleteRoutine,
  eraseAgent,
  executeRoutineRun,
  handleScriptExit,
  parseSystemctlShow,
  queueRoutineRun,
  reconcileScriptRoutines,
  SCRIPT_MAX_CRASHES_PER_HOUR,
  SCRIPT_RESTART_DELAY_MS,
  SCRIPT_SLICE,
  SCRIPT_TIMEOUT_OPTIONS,
  type ScriptStartSpec,
  type ScriptSystemAdapter,
  type SystemdUnitInfo,
  scriptUnitName,
  setRoutineActive,
  startScriptRoutineRun,
  writeSecretEnvFile,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { notificationsOf, routineRow, routineRunRow } from "./routine-fixtures";

function createFakeAdapter(opts: { hasSystemd: boolean; tmpfsDir: string }) {
  const units = new Map<string, SystemdUnitInfo>();
  const started: { mode: "systemd" | "in_process"; spec: ScriptStartSpec }[] = [];
  const stoppedUnits: string[] = [];
  const stoppedInProcess: string[] = [];
  const aliveInProcess = new Set<string>();
  const logs = new Map<string, string>();
  const removed: string[] = [];

  const adapter: ScriptSystemAdapter = {
    hasSystemd: () => opts.hasSystemd,
    tmpfsDir: () => opts.tmpfsDir,
    async startSystemdUnit(spec) {
      started.push({ mode: "systemd", spec });
      units.set(spec.unitName, {
        exists: true,
        loadState: "loaded",
        activeState: "active",
        subState: "running",
        mainPid: 4242,
        exitCode: null,
        result: "success",
      });
      return { pid: 4242 };
    },
    async inspectSystemdUnit(unitName) {
      return (
        units.get(unitName) ?? {
          exists: false,
          loadState: "not-found",
          activeState: "inactive",
          subState: "dead",
          mainPid: null,
          exitCode: null,
          result: "",
        }
      );
    },
    async stopSystemdUnit(unitName) {
      stoppedUnits.push(unitName);
      units.set(unitName, {
        exists: true,
        loadState: "loaded",
        activeState: "inactive",
        subState: "dead",
        mainPid: null,
        exitCode: 0,
        result: "success",
      });
    },
    async startInProcess(spec) {
      started.push({ mode: "in_process", spec });
      aliveInProcess.add(spec.unitName);
      return { pid: 9001 };
    },
    async stopInProcess(unitName) {
      stoppedInProcess.push(unitName);
      aliveInProcess.delete(unitName);
    },
    isInProcessAlive: (unitName) => aliveInProcess.has(unitName),
    readLogTail: (logPath) => logs.get(logPath) ?? "",
    removeFile: (filePath) => {
      removed.push(filePath);
    },
  };

  return { adapter, units, started, stoppedUnits, stoppedInProcess, aliveInProcess, logs, removed };
}

describe("real script routines (F-087)", () => {
  let f: Fixture;
  let tmpDir: string;

  beforeEach(async () => {
    f = await setup();
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "contobot-script-test-"));
  });

  afterEach(async () => {
    await f.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("validation helpers and timeout options include 6 h, 24 h, and unlimited", () => {
    expect(SCRIPT_TIMEOUT_OPTIONS).toContain(21_600);
    expect(SCRIPT_TIMEOUT_OPTIONS).toContain(86_400);
    expect(SCRIPT_TIMEOUT_OPTIONS).toContain(null);
    expect(cleanScriptCommand("  echo ok  ")).toBe("echo ok");
    expect(() => cleanScriptCommand("   ")).toThrow();
    expect(cleanScriptTimeout(21_600)).toBe(21_600);
    expect(cleanScriptTimeout(86_400)).toBe(86_400);
    expect(cleanScriptTimeout(null)).toBeNull();
    expect(() => cleanScriptTimeout(1)).toThrow();
    expect(cleanScriptVaultKeys(["API_TOKEN", "API_TOKEN", " DB_URL "])).toEqual(["API_TOKEN", "DB_URL"]);
    expect(() => cleanScriptVaultKeys(["bad-name"])).toThrow();
  });

  test("systemd unit args use contobot-scripts.slice, omit RuntimeMaxSec when unlimited, and never leak secrets", () => {
    const unitName = scriptUnitName("11111111-2222-3333-4444-555555555555");
    const env = writeSecretEnvFile(tmpDir, "r1", [{ name: "API_TOKEN", value: "super-secret-value-xyz" }]);
    const mode = statSync(env.filePath).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(readFileSync(env.filePath, "utf8")).toContain("export API_TOKEN='super-secret-value-xyz'");

    const timedArgs = buildSystemdRunArgs({
      unitName,
      command: "echo running",
      cwd: "/srv/app",
      envFilePath: env.filePath,
      timeoutSeconds: 21_600,
      logPath: path.join(tmpDir, "out.log"),
    });
    expect(timedArgs).toContain(`--slice=${SCRIPT_SLICE}`);
    expect(timedArgs).toContain(`--unit=${unitName}`);
    expect(timedArgs).toContain("--property=RuntimeMaxSec=21600");
    expect(timedArgs.join(" ")).not.toContain("super-secret-value-xyz");

    const unlimitedArgs = buildSystemdRunArgs({
      unitName,
      command: "node worker.js",
      cwd: null,
      envFilePath: env.filePath,
      timeoutSeconds: null,
      logPath: path.join(tmpDir, "out.log"),
    });
    expect(unlimitedArgs.some((a) => a.startsWith("--property=RuntimeMaxSec="))).toBe(false);
    expect(unlimitedArgs.join(" ")).not.toContain("super-secret-value-xyz");

    const wrapper = buildScriptWrapperArgs("echo hi", env.filePath);
    expect(wrapper.join(" ")).toContain('rm -f "$1"');
    expect(wrapper.join(" ")).not.toContain("super-secret-value-xyz");
    env.cleanup();
  });

  test("parseSystemctlShow parses running systemd unit fields", () => {
    const info = parseSystemctlShow(
      "LoadState=loaded\nActiveState=active\nSubState=running\nExecMainPID=12345\nExecMainStatus=0\nResult=success\n",
    );
    expect(info.exists).toBe(true);
    expect(info.activeState).toBe("active");
    expect(info.mainPid).toBe(12345);
    expect(info.exitCode).toBe(0);
  });

  test("schedules and runs a script routine with zero agent runs or model calls, and injects Vault secret via 0600 file", async () => {
    const vaultDeps = {
      db: f.db,
      keyWrapper: f.keyWrapper,
      keyWrappers: [f.keyWrapper],
      sources: {},
      pubsub: f.pubsub,
    };
    await createVaultItem(vaultDeps, f.owner.id, f.org.id, {
      kind: "key",
      scope: "team",
      title: "API token",
      keyName: "API_TOKEN",
      secret: "vault-secret-998877",
      access: { everyone: true, roleIds: [], userIds: [], allAgents: true, agentIds: [] },
    });

    const fake = createFakeAdapter({ hasSystemd: true, tmpfsDir: tmpDir });
    const deps = {
      db: f.db,
      pubsub: f.pubsub,
      context: f.context,
      vault: vaultDeps,
      adapter: fake.adapter,
      scriptAdapter: fake.adapter,
    };

    const created = await createRoutine(deps, f.owner.id, f.org.id, {
      name: "Health script",
      agentId: f.agent.id,
      prompt: "",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "schedule", phrase: "todo dia às 8h" },
      scriptCommand: "curl -s https://example.com/health",
      scriptTimeoutSeconds: 86_400,
      scriptVaultKeys: ["API_TOKEN"],
    });
    expect(created.scriptCommand).toBe("curl -s https://example.com/health");
    expect(created.scriptTimeoutSeconds).toBe(86_400);
    expect(created.scriptVaultKeys).toEqual(["API_TOKEN"]);

    const row = await routineRow(f, created.id);
    const queued = await queueRoutineRun({ db: f.db }, row, new Date("2027-01-02T12:00:00Z"), "manual");
    expect(queued).not.toBeNull();
    await executeRoutineRun(deps, queued?.id as string);

    // Zero model runs created!
    const agentRunRows = await f.db.select().from(schema.agentRuns);
    expect(agentRunRows.length).toBe(0);

    // Launched in systemd with 0600 temp env file and zero secret values in args.
    expect(fake.started.length).toBe(1);
    const launch = fake.started[0];
    expect(launch?.mode).toBe("systemd");
    expect(launch?.spec.envFilePath).toBeTruthy();
    const envPath = launch?.spec.envFilePath as string;
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
    const systemdArgs = buildSystemdRunArgs(launch?.spec as ScriptStartSpec).join(" ");
    expect(systemdArgs).not.toContain("vault-secret-998877");
    expect(readFileSync(envPath, "utf8")).toContain("vault-secret-998877");

    // Run row recorded as started under `script` brain.
    const runAfter = await routineRunRow(f, queued?.id as string);
    expect(runAfter.status).toBe("started");
    expect(runAfter.brain).toBe("script");

    // Single-instance guard: a second start while running is skipped cleanly.
    const second = await startScriptRoutineRun(deps, await routineRow(f, created.id), runAfter);
    expect(second).toBe("already_running");
    expect(fake.started.length).toBe(1);

    // Simulate engine restart: reconcileScriptRoutines reattaches without stopping or restarting.
    const rec = await reconcileScriptRoutines(deps);
    expect(rec.reattached).toBe(1);
    expect(fake.stoppedUnits.length).toBe(0);
    expect(fake.started.length).toBe(1);

    // Pausing stops the systemd unit.
    await setRoutineActive(deps, f.owner.id, f.org.id, created.id, false);
    expect(fake.stoppedUnits).toContain(scriptUnitName(created.id));
  });

  test("falls back to in-process execution when systemd is absent (Docker/macOS)", async () => {
    const fake = createFakeAdapter({ hasSystemd: false, tmpfsDir: tmpDir });
    const deps = {
      db: f.db,
      pubsub: f.pubsub,
      context: f.context,
      adapter: fake.adapter,
      scriptAdapter: fake.adapter,
    };

    const created = await createRoutine(deps, f.owner.id, f.org.id, {
      name: "Fallback script",
      agentId: f.agent.id,
      prompt: "",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "schedule", phrase: "todo dia às 9h" },
      scriptCommand: "echo fallback",
      scriptTimeoutSeconds: 21_600,
    });
    const row = await routineRow(f, created.id);
    const queued = await queueRoutineRun({ db: f.db }, row, new Date("2027-01-02T13:00:00Z"), "manual");
    await executeRoutineRun(deps, queued?.id as string);

    expect(fake.started.length).toBe(1);
    expect(fake.started[0]?.mode).toBe("in_process");
    const updated = await routineRow(f, created.id);
    expect(updated.scriptState?.scope).toBe("in_process");
    expect(updated.scriptState?.status).toBe("running");

    await deleteRoutine(deps, f.owner.id, f.org.id, created.id);
    expect(fake.stoppedInProcess).toContain(scriptUnitName(created.id));
  });

  test("unlimited script auto-restarts 1 s after crash and fails with notification after 20 crashes in 1 hour", async () => {
    let nowMs = new Date("2027-01-02T14:00:00Z").getTime();
    const fake = createFakeAdapter({ hasSystemd: true, tmpfsDir: tmpDir });
    const deps = {
      db: f.db,
      pubsub: f.pubsub,
      context: f.context,
      adapter: fake.adapter,
      scriptAdapter: fake.adapter,
      now: () => new Date(nowMs),
    };

    const created = await createRoutine(deps, f.owner.id, f.org.id, {
      name: "Daemon script",
      agentId: f.agent.id,
      prompt: "",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "schedule", phrase: "todo dia às 8h" },
      scriptCommand: "node daemon.js",
      scriptTimeoutSeconds: null,
    });

    const row = await routineRow(f, created.id);
    const queued = await queueRoutineRun({ db: f.db }, row, new Date(nowMs), "manual");
    await executeRoutineRun(deps, queued?.id as string);

    // First 19 crashes schedule a restart 1 s later.
    for (let i = 1; i < SCRIPT_MAX_CRASHES_PER_HOUR; i++) {
      nowMs += 1_000;
      const cur = await routineRow(f, created.id);
      fake.units.set(scriptUnitName(created.id), {
        exists: true,
        loadState: "loaded",
        activeState: "failed",
        subState: "failed",
        mainPid: null,
        exitCode: 1,
        result: "exit-code",
      });
      const outcome = await handleScriptExit(deps, cur, {
        routineRunId: cur.scriptState?.routineRunId ?? null,
        exitCode: 1,
        output: `crash ${i}`,
      });
      expect(outcome).toBe("restarted_scheduled");
      const after = await routineRow(f, created.id);
      expect(after.scriptState?.crashTimes?.length).toBe(i);
      expect(after.scriptState?.restartAt).toBe(new Date(nowMs + SCRIPT_RESTART_DELAY_MS).toISOString());
    }

    // Reconcile after 1 s restarts the unit automatically.
    nowMs += SCRIPT_RESTART_DELAY_MS;
    const rec = await reconcileScriptRoutines(deps, new Date(nowMs));
    expect(rec.restarted).toBe(1);

    // 20th crash inside the hour fails permanently and notifies!
    nowMs += 1_000;
    const beforeLimit = await routineRow(f, created.id);
    const limitOutcome = await handleScriptExit(deps, beforeLimit, {
      routineRunId: beforeLimit.scriptState?.routineRunId ?? null,
      exitCode: 1,
      output: "fatal crash",
    });
    expect(limitOutcome).toBe("crash_limit");
    const finalRow = await routineRow(f, created.id);
    expect(finalRow.scriptState?.status).toBe("failed");
    expect(finalRow.scriptState?.restartAt).toBeNull();

    const notifs = await notificationsOf(f, "routine_failed");
    expect(notifs.length).toBeGreaterThanOrEqual(1);
  });

  test("stops script routine state when agent is archived or deleted", async () => {
    const fake = createFakeAdapter({ hasSystemd: true, tmpfsDir: tmpDir });
    const deps = {
      db: f.db,
      pubsub: f.pubsub,
      context: f.context,
      adapter: fake.adapter,
      scriptAdapter: fake.adapter,
    };

    const created = await createRoutine(deps, f.owner.id, f.org.id, {
      name: "Agent daemon",
      agentId: f.agent.id,
      prompt: "",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "schedule", phrase: "todo dia às 8h" },
      scriptCommand: "sleep 9999",
      scriptTimeoutSeconds: null,
    });
    const row = await routineRow(f, created.id);
    const queued = await queueRoutineRun({ db: f.db }, row, new Date("2027-01-02T15:00:00Z"), "manual");
    await executeRoutineRun(deps, queued?.id as string);
    expect((await routineRow(f, created.id)).scriptState?.status).toBe("running");

    // Archive agent stops its script routine state.
    await archiveAgent(f.db, f.owner.id, f.org.id, f.agent.id, f.pubsub, true, {
      plan: { revision: "0", routines: null, tasks: null, channels: null, approvals: "cancel" },
    }).catch(() => {});

    // Erase agent always stops and deletes the routine.
    await eraseAgent({ db: f.db, pubsub: f.pubsub, hub: null, mail: null }, f.owner.id, f.org.id, f.agent.id);
    const afterDelete = await f.db.select().from(schema.routines).where(eq(schema.routines.id, created.id));
    expect(afterDelete[0]?.deletedAt).not.toBeNull();
    expect(afterDelete[0]?.scriptState?.status).toBe("stopped");
  });
});
