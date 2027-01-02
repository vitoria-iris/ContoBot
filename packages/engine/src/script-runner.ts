import { type ChildProcess, spawn as nodeSpawn, spawnSync as nodeSpawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { isReservedSecretName, type PubSub, redactSecrets, SECRET_NAME } from "@contobot/adapters";
import { and, type Database, eq, inArray, isNotNull, isNull, rowsOf, schema, sql } from "@contobot/db";
import { ValidationError } from "./errors";
import { publishListChanged, publishRoutineRuns } from "./events";
import { afterRoutineRunEnded, endRoutineRun } from "./routine-ledger";
import type { VaultDeps } from "./vault";
import { releaseVaultKeysForRoutine } from "./vault/agents";
import { recordRoutineKeyUse } from "./vault/uses";

const { routines, routineRuns } = schema;

/** Systemd slice where real script routines and adopted background commands run outside the engine service. */
export const SCRIPT_SLICE = "contobot-scripts.slice";
export const SCRIPT_UNIT_PREFIX = "contobot-script-";
/** Delay before restarting an unlimited script routine after a crash or engine restart. */
export const SCRIPT_RESTART_DELAY_MS = 1_000;
/** Max crashes inside `SCRIPT_CRASH_WINDOW_MS` before an unlimited script fails permanently with notification. */
export const SCRIPT_MAX_CRASHES_PER_HOUR = 20;
export const SCRIPT_CRASH_WINDOW_MS = 3_600_000;
export const SCRIPT_MAX_COMMAND_CHARS = 20_000;
export const SCRIPT_MAX_OUTPUT_CHARS = 4_000;
export const SCRIPT_MAX_VAULT_KEYS = 10;
export const SCRIPT_MAX_CWD_CHARS = 1_024;
export const SCRIPT_MIN_TIMEOUT_SECONDS = 10;
export const SCRIPT_MAX_TIMEOUT_SECONDS = 7 * 86_400;
export const SCRIPT_DEFAULT_TIMEOUT_SECONDS = 3_600;

/** Presets for "Parar depois de" (`null` means unlimited with auto-restart on crash). */
export const SCRIPT_TIMEOUT_OPTIONS: readonly (number | null)[] = [
  300, // 5 min
  900, // 15 min
  3_600, // 1 h
  21_600, // 6 h
  86_400, // 24 h
  null, // Unlimited
];

export type ScriptScope = "systemd" | "in_process";
export type ScriptRunStatus = "running" | "stopped" | "failed";

export interface RoutineScriptState {
  unitName?: string;
  scope: ScriptScope;
  status: ScriptRunStatus;
  pid?: number | null;
  routineRunId?: string | null;
  startedAt?: string | null;
  stoppedAt?: string | null;
  lastExitCode?: number | null;
  crashTimes?: number[];
  restartAt?: string | null;
}

export interface SystemdUnitInfo {
  exists: boolean;
  loadState: string;
  activeState: string;
  subState: string;
  mainPid: number | null;
  exitCode: number | null;
  result: string;
}

export interface ScriptEnvFile {
  filePath: string;
  cleanup: () => void;
}

export interface ScriptStartSpec {
  unitName: string;
  command: string;
  cwd: string | null;
  envFilePath: string | null;
  timeoutSeconds: number | null;
  logPath: string;
  secrets: { name: string; value: string }[];
  onExit?: (exitCode: number | null, signal: NodeJS.Signals | null, output: string) => void;
}

export interface ScriptSystemAdapter {
  hasSystemd(): boolean;
  tmpfsDir(): string;
  startSystemdUnit(spec: ScriptStartSpec): Promise<{ pid: number | null }>;
  inspectSystemdUnit(unitName: string): Promise<SystemdUnitInfo>;
  stopSystemdUnit(unitName: string): Promise<void>;
  startInProcess(spec: ScriptStartSpec): Promise<{ pid: number | null }>;
  stopInProcess(unitName: string): Promise<void>;
  isInProcessAlive(unitName: string): boolean;
  readLogTail(logPath: string, maxBytes?: number): string;
  removeFile(filePath: string): void;
}

export interface ScriptRunnerDeps {
  db: Database;
  pubsub?: PubSub;
  vault?: VaultDeps | null;
  adapter?: ScriptSystemAdapter;
  now?: () => Date;
}

type RoutineRow = typeof routines.$inferSelect;
type RunRow = typeof routineRuns.$inferSelect;

/** Deterministic systemd unit name per routine so the same routine can never run twice concurrently. */
export function scriptUnitName(routineId: string): string {
  const compact = routineId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 32);
  return `${SCRIPT_UNIT_PREFIX}${compact}.service`;
}

/** Validates and trims a script routine command. */
export function cleanScriptCommand(raw: string): string {
  const command = raw.trim();
  if (!command) throw new ValidationError("Enter the command or script to run", "routine.script_command_required");
  if (command.length > SCRIPT_MAX_COMMAND_CHARS) {
    throw new ValidationError(
      `Script command must be at most ${SCRIPT_MAX_COMMAND_CHARS} characters`,
      "routine.script_command_too_long",
    );
  }
  return command;
}

/** Validates "Parar depois de" in seconds (`null` = unlimited). */
export function cleanScriptTimeout(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (!Number.isInteger(raw) || raw < SCRIPT_MIN_TIMEOUT_SECONDS || raw > SCRIPT_MAX_TIMEOUT_SECONDS) {
    throw new ValidationError(
      `Script timeout must be between ${SCRIPT_MIN_TIMEOUT_SECONDS} and ${SCRIPT_MAX_TIMEOUT_SECONDS} seconds, or null for unlimited`,
      "routine.script_timeout_invalid",
    );
  }
  return raw;
}

/** Validates Vault variable names for a script routine (deduped, non-reserved, UPPER_SNAKE). */
export function cleanScriptVaultKeys(raw: readonly string[] | null | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = typeof item === "string" ? item.trim() : "";
    if (!name) continue;
    if (!SECRET_NAME.test(name)) {
      throw new ValidationError(
        `${name} isn't a valid variable name (use UPPER_SNAKE).`,
        "routine.script_vault_key_invalid",
      );
    }
    if (isReservedSecretName(name)) {
      throw new ValidationError(`${name} is reserved and can't be injected.`, "routine.script_vault_key_reserved");
    }
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  if (out.length > SCRIPT_MAX_VAULT_KEYS) {
    throw new ValidationError(
      `At most ${SCRIPT_MAX_VAULT_KEYS} Vault keys per script routine.`,
      "routine.script_vault_keys_too_many",
    );
  }
  return out;
}

/** Validates an optional working directory for a script routine. */
export function cleanScriptCwd(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cwd = raw.trim();
  if (!cwd) return null;
  if (cwd.length > SCRIPT_MAX_CWD_CHARS || cwd.includes("\0")) {
    throw new ValidationError("Invalid working directory", "routine.script_cwd_invalid");
  }
  return cwd;
}

/** POSIX single-quote escaping for writing values into a 0600 env file sourced by `/bin/sh`. */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Prefers an in-memory tmpfs directory (`/dev/shm`, then `$XDG_RUNTIME_DIR`) so Vault secrets never touch disk.
 * Falls back to `os.tmpdir()` where neither exists (macOS, minimal containers).
 */
export function resolveScriptTmpfsDir(preferredDirs?: readonly string[]): string {
  const candidates = preferredDirs ?? [
    "/dev/shm",
    ...(process.env.XDG_RUNTIME_DIR ? [process.env.XDG_RUNTIME_DIR] : []),
    os.tmpdir(),
  ];
  for (const root of candidates) {
    if (!root) continue;
    try {
      if (!existsSync(root)) continue;
      const dir = path.join(root, "contobot-scripts");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(dir, 0o700);
      } catch {
        // Ignore on filesystems that don't support chmod.
      }
      return dir;
    } catch {}
  }
  const fallback = path.join(os.tmpdir(), "contobot-scripts");
  mkdirSync(fallback, { recursive: true, mode: 0o700 });
  return fallback;
}

/**
 * Writes Vault secrets into a temporary 0600 file inside `dir` (tmpfs).
 * Secret values are never placed on the command line, in the systemd unit definition, or in the journal.
 */
export function writeSecretEnvFile(
  dir: string,
  id: string,
  secrets: readonly { name: string; value: string }[],
): ScriptEnvFile {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, `${id.replace(/[^a-zA-Z0-9-]/g, "")}-${randomUUID()}.env`);
  const content = `${secrets.map((s) => `export ${s.name}=${shellSingleQuote(s.value)}`).join("\n")}\n`;
  writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Best effort on filesystems without POSIX chmod.
  }
  let cleaned = false;
  return {
    filePath,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      try {
        rmSync(filePath, { force: true });
      } catch {
        // Already removed by wrapper shell.
      }
    },
  };
}

/**
 * Wrapper command args for systemd/in-process: loads the 0600 env file, deletes it immediately,
 * then `exec`s the script command via `/bin/sh -c`. No secret values appear in argv or unit metadata.
 */
export function buildScriptWrapperArgs(command: string, envFilePath: string | null): string[] {
  if (!envFilePath) return ["/bin/sh", "-c", command];
  const loader = 'if [ -f "$1" ]; then set -a; . "$1"; set +a; rm -f "$1"; fi; exec /bin/sh -c "$2"';
  return ["/bin/sh", "-c", loader, "contobot-script", envFilePath, command];
}

/** Builds the `systemd-run` argument list for running a script in `contobot-scripts.slice`. */
export function buildSystemdRunArgs(
  spec: Pick<ScriptStartSpec, "unitName" | "command" | "cwd" | "envFilePath" | "timeoutSeconds" | "logPath">,
): string[] {
  const args = [
    `--unit=${spec.unitName}`,
    `--slice=${SCRIPT_SLICE}`,
    "--property=KillMode=control-group",
    "--property=CollectMode=inactive-or-failed",
    "--property=Type=exec",
    `--property=StandardOutput=append:${spec.logPath}`,
    `--property=StandardError=append:${spec.logPath}`,
  ];
  if (spec.timeoutSeconds !== null) {
    args.push(`--property=RuntimeMaxSec=${spec.timeoutSeconds}`);
  }
  if (spec.cwd) {
    args.push(`--working-directory=${spec.cwd}`);
  }
  args.push("--", ...buildScriptWrapperArgs(spec.command, spec.envFilePath));
  return args;
}

/** Parses `systemctl show --property=LoadState,ActiveState,SubState,ExecMainPID,ExecMainStatus,Result`. */
export function parseSystemctlShow(output: string): SystemdUnitInfo {
  const map = new Map<string, string>();
  for (const line of output.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  const loadState = map.get("LoadState") ?? "not-found";
  const activeState = map.get("ActiveState") ?? "inactive";
  const subState = map.get("SubState") ?? "dead";
  const rawPid = Number(map.get("ExecMainPID") ?? "0");
  const rawStatus = map.get("ExecMainStatus");
  const exitCode =
    rawStatus !== undefined && rawStatus !== "" && Number.isFinite(Number(rawStatus)) ? Number(rawStatus) : null;
  const result = map.get("Result") ?? "";
  return {
    exists: loadState !== "not-found" && loadState !== "",
    loadState,
    activeState,
    subState,
    mainPid: Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null,
    exitCode,
    result,
  };
}

const isUnitActive = (info: SystemdUnitInfo) =>
  info.activeState === "active" || info.activeState === "activating" || info.activeState === "reloading";

/** In-process children map (used when systemd is unavailable: Docker, macOS, tests). */
const inProcessChildren = new Map<string, { child: ChildProcess; timeout?: ReturnType<typeof setTimeout> }>();

function hasBinary(name: string): boolean {
  try {
    const res = nodeSpawnSync("which", [name], { encoding: "utf8", timeout: 2_000 });
    return res.status === 0 && Boolean(res.stdout?.trim());
  } catch {
    return false;
  }
}

export function detectSystemdRuntime(): boolean {
  if (process.platform !== "linux") return false;
  if (!existsSync("/run/systemd/system")) return false;
  return hasBinary("systemd-run") && hasBinary("systemctl");
}

function readTail(filePath: string, maxBytes = 16_384): string {
  try {
    if (!existsSync(filePath)) return "";
    const st = statSync(filePath);
    if (st.size === 0) return "";
    const raw = readFileSync(filePath, "utf8");
    return raw.length > maxBytes ? raw.slice(raw.length - maxBytes) : raw;
  } catch {
    return "";
  }
}

export function createDefaultScriptAdapter(): ScriptSystemAdapter {
  let cachedSystemd: boolean | null = null;
  return {
    hasSystemd() {
      if (cachedSystemd === null) cachedSystemd = detectSystemdRuntime();
      return cachedSystemd;
    },
    tmpfsDir() {
      return resolveScriptTmpfsDir();
    },
    async startSystemdUnit(spec) {
      const args = buildSystemdRunArgs(spec);
      const res = nodeSpawnSync("systemd-run", args, { encoding: "utf8", timeout: 15_000 });
      if (res.status !== 0) {
        const err = (res.stderr || res.stdout || "systemd-run failed").trim();
        throw new Error(`systemd-run failed: ${redactSecrets(err, spec.secrets)}`);
      }
      const info = await this.inspectSystemdUnit(spec.unitName);
      return { pid: info.mainPid };
    },
    async inspectSystemdUnit(unitName) {
      const res = nodeSpawnSync(
        "systemctl",
        ["show", unitName, "--property=LoadState,ActiveState,SubState,ExecMainPID,ExecMainStatus,Result"],
        { encoding: "utf8", timeout: 5_000 },
      );
      if (res.status !== 0 && !res.stdout) {
        return {
          exists: false,
          loadState: "not-found",
          activeState: "inactive",
          subState: "dead",
          mainPid: null,
          exitCode: null,
          result: "",
        };
      }
      return parseSystemctlShow(res.stdout ?? "");
    },
    async stopSystemdUnit(unitName) {
      nodeSpawnSync("systemctl", ["stop", unitName], { encoding: "utf8", timeout: 15_000 });
      nodeSpawnSync("systemctl", ["reset-failed", unitName], { encoding: "utf8", timeout: 5_000 });
    },
    async startInProcess(spec) {
      const logFd = openSync(spec.logPath, "a", 0o600);
      const [file, ...args] = buildScriptWrapperArgs(spec.command, spec.envFilePath);
      const child = nodeSpawn(file as string, args, {
        cwd: spec.cwd ?? undefined,
        detached: process.platform !== "win32",
        stdio: ["ignore", logFd, logFd],
      });
      closeSync(logFd);
      let timedOut = false;
      const timeout =
        spec.timeoutSeconds !== null
          ? setTimeout(() => {
              timedOut = true;
              try {
                if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
                else child.kill("SIGTERM");
              } catch {
                // Already exited.
              }
            }, spec.timeoutSeconds * 1_000)
          : undefined;
      timeout?.unref?.();
      inProcessChildren.set(spec.unitName, { child, ...(timeout ? { timeout } : {}) });
      const events = child as unknown as EventEmitter;
      events.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
        const entry = inProcessChildren.get(spec.unitName);
        if (entry?.timeout) clearTimeout(entry.timeout);
        if (entry?.child === child) inProcessChildren.delete(spec.unitName);
        const output = redactSecrets(readTail(spec.logPath), spec.secrets).slice(-SCRIPT_MAX_OUTPUT_CHARS);
        const effectiveCode = timedOut ? 124 : code;
        spec.onExit?.(effectiveCode, signal, output);
      });
      events.on("error", (err: Error) => {
        const entry = inProcessChildren.get(spec.unitName);
        if (entry?.timeout) clearTimeout(entry.timeout);
        if (entry?.child === child) inProcessChildren.delete(spec.unitName);
        const msg = redactSecrets(err.message, spec.secrets);
        spec.onExit?.(127, null, msg);
      });
      child.unref?.();
      return { pid: child.pid ?? null };
    },
    async stopInProcess(unitName) {
      const entry = inProcessChildren.get(unitName);
      if (!entry) return;
      if (entry.timeout) clearTimeout(entry.timeout);
      inProcessChildren.delete(unitName);
      const { child } = entry;
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
        else child.kill("SIGTERM");
      } catch {
        // Already exited.
      }
    },
    isInProcessAlive(unitName) {
      const entry = inProcessChildren.get(unitName);
      if (!entry) return false;
      return entry.child.exitCode === null && entry.child.signalCode === null;
    },
    readLogTail(logPath, maxBytes = 16_384) {
      return readTail(logPath, maxBytes);
    },
    removeFile(filePath) {
      try {
        rmSync(filePath, { force: true });
      } catch {
        // Ignore missing files.
      }
    },
  };
}

/** Filters crash timestamps inside the rolling 1-hour window. */
export function recentCrashTimes(crashTimes: readonly number[] | undefined, nowMs: number): number[] {
  const cutoff = nowMs - SCRIPT_CRASH_WINDOW_MS;
  return (crashTimes ?? []).filter((t) => typeof t === "number" && Number.isFinite(t) && t > cutoff && t <= nowMs);
}

/** Builds a clean log path inside the tmpfs directory for a script unit. */
export function scriptLogPath(tmpfsDir: string, routineId: string): string {
  return path.join(tmpfsDir, `${scriptUnitName(routineId)}.log`);
}

/**
 * Resolves Vault secrets for a script routine using its creator's ACLs.
 * Records Vault key usage on each resolved secret. Values never leave memory except into a 0600 tmpfs file.
 */
async function resolveSecrets(
  deps: ScriptRunnerDeps,
  routine: RoutineRow,
): Promise<{ name: string; value: string; itemId: string }[]> {
  const keys = cleanScriptVaultKeys(routine.scriptVaultKeys);
  if (keys.length === 0) return [];
  if (!deps.vault) {
    throw new Error("Vault is not configured on this server for script Vault keys");
  }
  const released = await releaseVaultKeysForRoutine(
    deps.vault,
    {
      orgId: routine.orgId,
      agentId: routine.agentId,
      routineId: routine.id,
      creatorUserId: routine.createdByUserId,
    },
    keys,
  );
  for (const item of released) {
    await recordRoutineKeyUse(deps.vault, {
      orgId: routine.orgId,
      itemId: item.itemId,
      agentId: routine.agentId,
      routineId: routine.id,
      creatorUserId: routine.createdByUserId,
    }).catch(() => {});
  }
  return released;
}

/**
 * Handles the exit of a script routine run (either detected by `reconcileScriptRoutines` or via in-process callback).
 * Unlimited scripts (`scriptTimeoutSeconds === null`) auto-restart after 1 s up to 20 crashes per hour;
 * past 20 crashes in 1 hour they fail with code `script_crash_limit` and send the normal failure notification.
 */
export async function handleScriptExit(
  deps: ScriptRunnerDeps,
  routine: RoutineRow,
  outcome: { routineRunId: string | null; exitCode: number | null; timedOut?: boolean; output?: string },
): Promise<"restarted_scheduled" | "crash_limit" | "failed" | "reported" | "stopped"> {
  const adapter = deps.adapter ?? createDefaultScriptAdapter();
  const now = (deps.now ?? (() => new Date()))();
  const nowMs = now.getTime();
  const state = (routine.scriptState ?? null) as RoutineScriptState | null;
  const runId = outcome.routineRunId ?? state?.routineRunId ?? null;
  const logPath = scriptLogPath(adapter.tmpfsDir(), routine.id);
  const summary = (outcome.output ?? adapter.readLogTail(logPath)).slice(-SCRIPT_MAX_OUTPUT_CHARS).trim();
  const unlimited = routine.scriptTimeoutSeconds === null;
  const succeeded = !outcome.timedOut && outcome.exitCode === 0;

  // Stopped intentionally (routine paused/deleted or state already stopped without restart).
  if (!routine.active || routine.deletedAt) {
    const nextState: RoutineScriptState = {
      ...(state ?? { scope: adapter.hasSystemd() ? "systemd" : "in_process" }),
      unitName: state?.unitName ?? scriptUnitName(routine.id),
      status: "stopped",
      pid: null,
      stoppedAt: now.toISOString(),
      lastExitCode: outcome.exitCode,
      restartAt: null,
    };
    await deps.db.update(routines).set({ scriptState: nextState, updatedAt: now }).where(eq(routines.id, routine.id));
    if (runId) {
      await endRoutineRun(
        deps,
        { orgId: routine.orgId, routineId: routine.id, routineRunId: runId },
        { status: "canceled", code: "stopped" },
      ).catch(() => {});
    }
    await publishRoutineRuns(deps.pubsub, routine.orgId, routine.id).catch(() => {});
    return "stopped";
  }

  // Successful exit on a timed/scheduled script.
  if (succeeded && !unlimited) {
    const nextState: RoutineScriptState = {
      ...(state ?? { scope: adapter.hasSystemd() ? "systemd" : "in_process" }),
      unitName: state?.unitName ?? scriptUnitName(routine.id),
      status: "stopped",
      pid: null,
      stoppedAt: now.toISOString(),
      lastExitCode: 0,
      crashTimes: [],
      restartAt: null,
    };
    await deps.db
      .update(routines)
      .set({ scriptState: nextState, lastRunAt: now, updatedAt: now })
      .where(eq(routines.id, routine.id));
    if (runId) {
      await deps.db
        .update(routineRuns)
        .set({
          status: "reported",
          brain: "script",
          code: "script_ok",
          summary: summary.slice(0, 500),
          finishedAt: now,
        })
        .where(and(eq(routineRuns.id, runId), eq(routineRuns.orgId, routine.orgId), isNull(routineRuns.finishedAt)));
      await afterRoutineRunEnded(deps, {
        orgId: routine.orgId,
        routineId: routine.id,
        routineRunId: runId,
        status: "reported",
        code: "script_ok",
        event: null,
      }).catch(() => {});
    }
    await publishRoutineRuns(deps.pubsub, routine.orgId, routine.id).catch(() => {});
    await publishListChanged(deps.pubsub, routine.orgId, "routines").catch(() => {});
    return "reported";
  }

  // Unlimited script exited (crash or unexpected exit): count toward 20 crashes / hour.
  if (unlimited) {
    const crashes = [...recentCrashTimes(state?.crashTimes, nowMs), nowMs];
    if (crashes.length >= SCRIPT_MAX_CRASHES_PER_HOUR) {
      const nextState: RoutineScriptState = {
        ...(state ?? { scope: adapter.hasSystemd() ? "systemd" : "in_process" }),
        unitName: state?.unitName ?? scriptUnitName(routine.id),
        status: "failed",
        pid: null,
        stoppedAt: now.toISOString(),
        lastExitCode: outcome.exitCode,
        crashTimes: crashes,
        restartAt: null,
      };
      await deps.db.update(routines).set({ scriptState: nextState, updatedAt: now }).where(eq(routines.id, routine.id));
      if (runId) {
        await endRoutineRun(
          deps,
          { orgId: routine.orgId, routineId: routine.id, routineRunId: runId },
          {
            status: "failed",
            code: "script_crash_limit",
            detail: `Script exited ${crashes.length} times in the last hour.${summary ? ` ${summary}` : ""}`.slice(
              0,
              500,
            ),
          },
        ).catch(() => {});
      }
      await publishRoutineRuns(deps.pubsub, routine.orgId, routine.id).catch(() => {});
      await publishListChanged(deps.pubsub, routine.orgId, "routines").catch(() => {});
      return "crash_limit";
    }

    // Schedule restart 1 s from now.
    const restartAt = new Date(nowMs + SCRIPT_RESTART_DELAY_MS).toISOString();
    const nextState: RoutineScriptState = {
      ...(state ?? { scope: adapter.hasSystemd() ? "systemd" : "in_process" }),
      unitName: state?.unitName ?? scriptUnitName(routine.id),
      status: "stopped",
      pid: null,
      stoppedAt: now.toISOString(),
      lastExitCode: outcome.exitCode,
      crashTimes: crashes,
      restartAt,
    };
    await deps.db.update(routines).set({ scriptState: nextState, updatedAt: now }).where(eq(routines.id, routine.id));
    if (runId) {
      await deps.db
        .update(routineRuns)
        .set({
          status: "failed",
          brain: "script",
          code: "script_crashed",
          summary: (summary || `Exit code ${outcome.exitCode ?? "unknown"}`).slice(0, 500),
          finishedAt: now,
        })
        .where(and(eq(routineRuns.id, runId), eq(routineRuns.orgId, routine.orgId), isNull(routineRuns.finishedAt)));
    }
    await publishRoutineRuns(deps.pubsub, routine.orgId, routine.id).catch(() => {});
    await publishListChanged(deps.pubsub, routine.orgId, "routines").catch(() => {});
    return "restarted_scheduled";
  }

  // Timed script failed or timed out.
  const code = outcome.timedOut ? "script_timeout" : "script_failed";
  const nextState: RoutineScriptState = {
    ...(state ?? { scope: adapter.hasSystemd() ? "systemd" : "in_process" }),
    unitName: state?.unitName ?? scriptUnitName(routine.id),
    status: "failed",
    pid: null,
    stoppedAt: now.toISOString(),
    lastExitCode: outcome.exitCode,
    restartAt: null,
  };
  await deps.db.update(routines).set({ scriptState: nextState, updatedAt: now }).where(eq(routines.id, routine.id));
  if (runId) {
    await endRoutineRun(
      deps,
      { orgId: routine.orgId, routineId: routine.id, routineRunId: runId },
      { status: "failed", code, detail: (summary || `Exit code ${outcome.exitCode ?? "unknown"}`).slice(0, 500) },
    ).catch(() => {});
  }
  await publishRoutineRuns(deps.pubsub, routine.orgId, routine.id).catch(() => {});
  await publishListChanged(deps.pubsub, routine.orgId, "routines").catch(() => {});
  return "failed";
}

/**
 * Starts a script routine run without creating an agent run or calling any model.
 * Uses a Postgres advisory lock + deterministic systemd unit name so two instances never run concurrently.
 */
export async function startScriptRoutineRun(
  deps: ScriptRunnerDeps,
  routine: RoutineRow,
  run: RunRow,
): Promise<"started" | "already_running" | "failed"> {
  const command = routine.scriptCommand?.trim();
  if (!command) throw new Error("Routine has no scriptCommand");
  const adapter = deps.adapter ?? createDefaultScriptAdapter();
  const unitName = scriptUnitName(routine.id);
  const useSystemd = adapter.hasSystemd();
  const scope: ScriptScope = useSystemd ? "systemd" : "in_process";
  const now = (deps.now ?? (() => new Date()))();

  // Single-instance guard under advisory lock.
  const acquired = await deps.db.transaction(async (tx) => {
    const lock = rowsOf<{ ok: boolean }>(
      await tx.execute(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${`routine-script:${routine.id}`}, 0)) as ok`,
      ),
    );
    if (lock[0]?.ok === false) return false;
    const [fresh] = await tx
      .select({ scriptState: routines.scriptState, active: routines.active, deletedAt: routines.deletedAt })
      .from(routines)
      .where(eq(routines.id, routine.id));
    if (!fresh || fresh.deletedAt) return false;
    if (fresh.scriptState?.status === "running") return false;
    return true;
  });
  if (!acquired) return "already_running";

  // Double-check live runtime state (survives engine restarts).
  if (useSystemd) {
    const info = await adapter.inspectSystemdUnit(unitName);
    if (isUnitActive(info)) {
      const reattached: RoutineScriptState = {
        ...(routine.scriptState ?? { scope: "systemd" }),
        unitName,
        scope: "systemd",
        status: "running",
        pid: info.mainPid,
        routineRunId: routine.scriptState?.routineRunId ?? run.id,
        restartAt: null,
      };
      await deps.db
        .update(routines)
        .set({ scriptState: reattached, updatedAt: now })
        .where(eq(routines.id, routine.id));
      return "already_running";
    }
  } else if (adapter.isInProcessAlive(unitName)) {
    return "already_running";
  }

  let envFile: ScriptEnvFile | null = null;
  let secrets: { name: string; value: string }[] = [];
  const tmpfsDir = adapter.tmpfsDir();
  const logPath = scriptLogPath(tmpfsDir, routine.id);
  try {
    const resolved = await resolveSecrets(deps, routine);
    secrets = resolved.map(({ name, value }) => ({ name, value }));
    if (secrets.length > 0) {
      envFile = writeSecretEnvFile(tmpfsDir, routine.id, secrets);
    }

    const spec: ScriptStartSpec = {
      unitName,
      command,
      cwd: routine.scriptCwd ?? null,
      envFilePath: envFile?.filePath ?? null,
      timeoutSeconds: routine.scriptTimeoutSeconds ?? null,
      logPath,
      secrets,
      onExit: (exitCode, _signal, output) => {
        envFile?.cleanup();
        // Reload latest routine state before deciding whether to restart.
        void deps.db
          .select()
          .from(routines)
          .where(eq(routines.id, routine.id))
          .then(([latest]) => {
            if (!latest) return;
            return handleScriptExit(deps, latest, {
              routineRunId: run.id,
              exitCode,
              timedOut: exitCode === 124 && latest.scriptTimeoutSeconds !== null,
              output: redactSecrets(output, secrets),
            });
          })
          .catch(() => {});
      },
    };

    const { pid } = useSystemd ? await adapter.startSystemdUnit(spec) : await adapter.startInProcess(spec);

    // Wait briefly? No — wrapper deletes env file right before exec. For in-process we also clean onExit.
    const nextState: RoutineScriptState = {
      unitName,
      scope,
      status: "running",
      pid,
      routineRunId: run.id,
      startedAt: now.toISOString(),
      stoppedAt: null,
      lastExitCode: routine.scriptState?.lastExitCode ?? null,
      crashTimes: recentCrashTimes(routine.scriptState?.crashTimes, now.getTime()),
      restartAt: null,
    };

    await deps.db.transaction(async (tx) => {
      await tx
        .update(routines)
        .set({ scriptState: nextState, lastRunAt: now, updatedAt: now })
        .where(eq(routines.id, routine.id));
      await tx
        .update(routineRuns)
        .set({ status: "started", brain: "script" })
        .where(and(eq(routineRuns.id, run.id), eq(routineRuns.orgId, routine.orgId)));
    });

    await publishRoutineRuns(deps.pubsub, routine.orgId, routine.id).catch(() => {});
    await publishListChanged(deps.pubsub, routine.orgId, "routines").catch(() => {});
    return "started";
  } catch (err) {
    envFile?.cleanup();
    const rawMsg = err instanceof Error ? err.message : String(err);
    const msg = redactSecrets(rawMsg, secrets).slice(0, 500);
    await endRoutineRun(
      deps,
      { orgId: routine.orgId, routineId: routine.id, routineRunId: run.id },
      { status: "failed", code: "script_start_failed", detail: msg },
    ).catch(() => {});
    const failState: RoutineScriptState = {
      ...(routine.scriptState ?? { scope }),
      unitName,
      scope,
      status: "failed",
      pid: null,
      stoppedAt: now.toISOString(),
      restartAt: null,
    };
    await deps.db.update(routines).set({ scriptState: failState, updatedAt: now }).where(eq(routines.id, routine.id));
    await publishRoutineRuns(deps.pubsub, routine.orgId, routine.id).catch(() => {});
    await publishListChanged(deps.pubsub, routine.orgId, "routines").catch(() => {});
    return "failed";
  }
}

/** Stops a script routine's running unit or in-process child and clears any pending restart. */
export async function stopScriptRoutine(
  deps: Pick<ScriptRunnerDeps, "db" | "pubsub" | "adapter" | "now">,
  routineId: string,
): Promise<boolean> {
  const adapter = deps.adapter ?? createDefaultScriptAdapter();
  const now = (deps.now ?? (() => new Date()))();
  const [routine] = await deps.db.select().from(routines).where(eq(routines.id, routineId));
  if (!routine?.scriptCommand) return false;
  const state = (routine.scriptState ?? null) as RoutineScriptState | null;
  const unitName = state?.unitName ?? scriptUnitName(routine.id);

  if (state?.scope === "systemd" || adapter.hasSystemd()) {
    await adapter.stopSystemdUnit(unitName).catch(() => {});
  }
  await adapter.stopInProcess(unitName).catch(() => {});

  const nextState: RoutineScriptState = {
    ...(state ?? { scope: adapter.hasSystemd() ? "systemd" : "in_process" }),
    unitName,
    status: "stopped",
    pid: null,
    stoppedAt: now.toISOString(),
    restartAt: null,
  };
  await deps.db.update(routines).set({ scriptState: nextState, updatedAt: now }).where(eq(routines.id, routine.id));
  await publishListChanged(deps.pubsub, routine.orgId, "routines").catch(() => {});
  return true;
}

/** Stops every script routine owned by an agent (called on agent archive or deletion). */
export async function stopAgentScriptRoutines(
  deps: Pick<ScriptRunnerDeps, "db" | "pubsub" | "adapter" | "now">,
  orgId: string,
  agentId: string,
): Promise<number> {
  const rows = await deps.db
    .select({ id: routines.id })
    .from(routines)
    .where(and(eq(routines.orgId, orgId), eq(routines.agentId, agentId), isNotNull(routines.scriptCommand)));
  let stopped = 0;
  for (const row of rows) {
    if (await stopScriptRoutine(deps, row.id)) stopped++;
  }
  return stopped;
}

/**
 * Reconciles all script routines on boot and on each worker tick:
 * - Reattaches to still-running transient systemd units after an engine update/restart without interrupting them.
 * - Detects exited units and updates run history + crash counters.
 * - Restarts unlimited scripts (`scriptTimeoutSeconds === null`) after `SCRIPT_RESTART_DELAY_MS` (1 s).
 * - Stops units belonging to paused or deleted routines.
 */
export async function reconcileScriptRoutines(
  deps: ScriptRunnerDeps,
  now = (deps.now ?? (() => new Date()))(),
): Promise<{ reattached: number; exited: number; restarted: number; stopped: number }> {
  const adapter = deps.adapter ?? createDefaultScriptAdapter();
  const rows = await deps.db.select().from(routines).where(isNotNull(routines.scriptCommand));

  let reattached = 0;
  let exited = 0;
  let restarted = 0;
  let stopped = 0;

  for (const routine of rows) {
    const state = (routine.scriptState ?? null) as RoutineScriptState | null;
    const unitName = state?.unitName ?? scriptUnitName(routine.id);

    // Inactive or deleted routine: ensure nothing is left running.
    if (!routine.active || routine.deletedAt) {
      if (state?.status === "running" || state?.restartAt) {
        await stopScriptRoutine(deps, routine.id);
        stopped++;
      } else if (adapter.hasSystemd()) {
        const info = await adapter.inspectSystemdUnit(unitName).catch(() => null);
        if (info && isUnitActive(info)) {
          await adapter.stopSystemdUnit(unitName).catch(() => {});
          stopped++;
        }
      }
      continue;
    }

    // Currently marked running: check live status to reattach or handle exit.
    if (state?.status === "running") {
      if (state.scope === "systemd" && adapter.hasSystemd()) {
        const info = await adapter.inspectSystemdUnit(unitName);
        if (isUnitActive(info)) {
          if (info.mainPid !== state.pid) {
            await deps.db
              .update(routines)
              .set({ scriptState: { ...state, pid: info.mainPid }, updatedAt: now })
              .where(eq(routines.id, routine.id));
          }
          reattached++;
        } else {
          const timedOut = info.result === "timeout";
          const exitCode = info.exitCode ?? (info.result === "success" ? 0 : 1);
          await handleScriptExit(deps, routine, {
            routineRunId: state.routineRunId ?? null,
            exitCode,
            timedOut,
          });
          exited++;
        }
      } else if (state.scope === "in_process") {
        if (adapter.isInProcessAlive(unitName)) {
          reattached++;
        } else {
          // Process died with the previous engine instance (or exited while untracked).
          await handleScriptExit(deps, routine, {
            routineRunId: state.routineRunId ?? null,
            exitCode: 1,
          });
          exited++;
        }
      }
      continue;
    }

    // Pending auto-restart for an unlimited script routine.
    if (
      routine.scriptTimeoutSeconds === null &&
      state?.restartAt &&
      new Date(state.restartAt).getTime() <= now.getTime()
    ) {
      // Ensure we don't collide with an existing running unit.
      if (adapter.hasSystemd()) {
        const info = await adapter.inspectSystemdUnit(unitName);
        if (isUnitActive(info)) {
          await deps.db
            .update(routines)
            .set({ scriptState: { ...state, status: "running", pid: info.mainPid, restartAt: null }, updatedAt: now })
            .where(eq(routines.id, routine.id));
          reattached++;
          continue;
        }
      }
      // Create a fresh routine_runs row and start it.
      const [newRun] = await deps.db
        .insert(routineRuns)
        .values({
          orgId: routine.orgId,
          routineId: routine.id,
          at: now,
          trigger: "schedule",
          status: "starting",
          brain: "script",
        })
        .onConflictDoNothing()
        .returning();
      if (newRun) {
        const result = await startScriptRoutineRun(deps, routine, newRun);
        if (result === "started") restarted++;
      }
    }
  }

  return { reattached, exited, restarted, stopped };
}

/** True when a script routine's current `scriptState` reports running or stopped/failed. */
export function hasScriptActivity(state: RoutineScriptState | null | undefined): boolean {
  return state?.status === "running" || state?.status === "stopped" || state?.status === "failed";
}

/** Active script run statuses for cleaning up stale open rows. */
export function openScriptStatuses() {
  return inArray(routineRuns.status, ["queued", "starting", "started"]);
}
