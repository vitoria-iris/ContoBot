import { existsSync, readFileSync } from "node:fs";
import type { PubSub } from "@contobot/adapters";
import type { Database } from "@contobot/db";
import { publishMessageCreated } from "./events";
import { insertMessage, messageView } from "./messages";
import { SCRIPT_SLICE } from "./script-runner";

/**
 * Adoption of detached background commands left behind by an agent (`nohup … &`).
 *
 * - After ~1 minute (`ADOPT_DELAY_MS`), tries to move the process into `contobot-scripts.slice`
 *   so engine updates/restarts do not kill it.
 * - After 3 refusals (`MAX_ADOPT_REFUSALS`), falls back to the legacy 12 h max lifetime rule (`LEGACY_BG_MAX_MS`).
 * - A machine reboot (boot id change) stops tracked commands and reports the stop in their conversation.
 * - Deleting an agent stops all of its tracked commands immediately.
 */

export const ADOPT_DELAY_MS = 60_000;
export const MAX_ADOPT_REFUSALS = 3;
export const LEGACY_BG_MAX_MS = 12 * 3_600_000;
export const ADOPTION_SLICE = SCRIPT_SLICE;

export type AdoptedCommandStatus = "pending" | "adopted" | "fallback_12h" | "stopped" | "exited";
export type AdoptedStopReason = "machine_rebooted" | "agent_deleted" | "ttl_12h" | "exited" | "manual";

export interface AdoptedCommand {
  id: string;
  pid: number;
  orgId: string;
  agentId: string;
  channelId: string;
  threadRootId: string | null;
  command: string;
  detectedAt: number;
  bootId: string;
  refusals: number;
  status: AdoptedCommandStatus;
  unitName?: string;
  deadlineAt?: number;
  stopReason?: AdoptedStopReason;
}

export interface AdoptionAdapter {
  getBootId(): string;
  isProcessAlive(pid: number): boolean;
  moveToSlice(
    cmd: AdoptedCommand,
    slice: string,
  ): Promise<{ ok: true; unitName: string } | { ok: false; error: string }>;
  killProcess(pid: number, unitName?: string): Promise<void>;
}

/** Reads Linux boot id when present, or returns `"unknown"` on platforms without `/proc`. */
export function readSystemBootId(): string {
  try {
    if (existsSync("/proc/sys/kernel/random/boot_id")) {
      return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || "unknown";
    }
  } catch {
    // Ignore read errors on restricted environments.
  }
  return "unknown";
}

export function createDefaultAdoptionAdapter(): AdoptionAdapter {
  return {
    getBootId: readSystemBootId,
    isProcessAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    },
    async moveToSlice(_cmd, _slice) {
      // Systemd scope migration is performed by the runner/host agent when cgroup delegation is enabled.
      return { ok: false, error: "cgroup delegation unavailable in server process" };
    },
    async killProcess(pid) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Process already exited.
        }
      }
    },
  };
}

/** Tracks detached background commands and moves them into `contobot-scripts.slice`. */
export class BackgroundCommandAdopter {
  private readonly entries = new Map<string, AdoptedCommand>();
  private readonly adapter: AdoptionAdapter;
  private readonly onRebootStopped?: (stopped: AdoptedCommand[]) => Promise<void> | void;

  constructor(options?: {
    adapter?: AdoptionAdapter;
    onRebootStopped?: (stopped: AdoptedCommand[]) => Promise<void> | void;
  }) {
    this.adapter = options?.adapter ?? createDefaultAdoptionAdapter();
    this.onRebootStopped = options?.onRebootStopped;
  }

  /** Registers a detached command (e.g., `nohup … &`) detected after an agent turn. */
  detect(input: {
    id: string;
    pid: number;
    orgId: string;
    agentId: string;
    channelId: string;
    threadRootId: string | null;
    command: string;
    detectedAt?: number;
  }): AdoptedCommand {
    const existing = this.entries.get(input.id);
    if (existing) return existing;
    const entry: AdoptedCommand = {
      ...input,
      detectedAt: input.detectedAt ?? Date.now(),
      bootId: this.adapter.getBootId(),
      refusals: 0,
      status: "pending",
    };
    this.entries.set(entry.id, entry);
    return entry;
  }

  list(): AdoptedCommand[] {
    return [...this.entries.values()].map((e) => ({ ...e }));
  }

  get(id: string): AdoptedCommand | undefined {
    const entry = this.entries.get(id);
    return entry ? { ...entry } : undefined;
  }

  /** Advances adoption, reboot checks, and 12 h fallback expiration. */
  async tick(
    nowMs = Date.now(),
  ): Promise<{
    adopted: number;
    refused: number;
    fallback12h: number;
    rebootStopped: AdoptedCommand[];
    ttlStopped: number;
    exited: number;
  }> {
    const currentBoot = this.adapter.getBootId();
    let adopted = 0;
    let refused = 0;
    let fallback12h = 0;
    const rebootStopped: AdoptedCommand[] = [];
    let ttlStopped = 0;
    let exited = 0;

    for (const entry of this.entries.values()) {
      if (entry.status === "stopped" || entry.status === "exited") continue;

      // Machine reboot stops every tracked command and notifies the conversation.
      if (entry.bootId !== "unknown" && currentBoot !== "unknown" && entry.bootId !== currentBoot) {
        entry.status = "stopped";
        entry.stopReason = "machine_rebooted";
        rebootStopped.push({ ...entry });
        continue;
      }

      if (!this.adapter.isProcessAlive(entry.pid)) {
        entry.status = "exited";
        entry.stopReason = "exited";
        exited++;
        continue;
      }

      if (entry.status === "pending" && nowMs - entry.detectedAt >= ADOPT_DELAY_MS) {
        const res = await this.adapter.moveToSlice(entry, ADOPTION_SLICE);
        if (res.ok) {
          entry.status = "adopted";
          entry.unitName = res.unitName;
          adopted++;
        } else {
          entry.refusals++;
          refused++;
          if (entry.refusals >= MAX_ADOPT_REFUSALS) {
            entry.status = "fallback_12h";
            entry.deadlineAt = entry.detectedAt + LEGACY_BG_MAX_MS;
            fallback12h++;
          }
        }
        continue;
      }

      if (entry.status === "fallback_12h" && entry.deadlineAt !== undefined && nowMs >= entry.deadlineAt) {
        await this.adapter.killProcess(entry.pid, entry.unitName);
        entry.status = "stopped";
        entry.stopReason = "ttl_12h";
        ttlStopped++;
      }
    }

    if (rebootStopped.length > 0 && this.onRebootStopped) {
      await this.onRebootStopped(rebootStopped);
    }

    return { adopted, refused, fallback12h, rebootStopped, ttlStopped, exited };
  }

  /** Stops all tracked background commands owned by an agent (e.g., when the agent is deleted). */
  async stopForAgent(agentId: string): Promise<number> {
    let stopped = 0;
    for (const entry of this.entries.values()) {
      if (entry.agentId !== agentId) continue;
      if (entry.status === "stopped" || entry.status === "exited") continue;
      await this.adapter.killProcess(entry.pid, entry.unitName);
      entry.status = "stopped";
      entry.stopReason = "agent_deleted";
      stopped++;
    }
    return stopped;
  }
}

/** Shared server-side adopter instance used by worker ticks and agent deletion. */
export const backgroundCommandAdopter = new BackgroundCommandAdopter();

/** Posts a notice in each conversation whose background command stopped due to a machine reboot. */
export async function notifyRebootStoppedCommands(
  deps: { db: Database; pubsub?: PubSub },
  stopped: readonly AdoptedCommand[],
): Promise<number> {
  let posted = 0;
  for (const cmd of stopped) {
    const shortCmd = cmd.command.trim().slice(0, 120);
    const body = `The machine restarted and stopped the background command \`${shortCmd}\`.`;
    const msg = await insertMessage(deps.db, {
      orgId: cmd.orgId,
      channelId: cmd.channelId,
      threadId: cmd.threadRootId,
      author: { type: "agent", agentId: cmd.agentId, runId: null, hop: 0, stretchId: null },
      body,
      meta: {
        notice: "script_reboot_stopped",
        command: shortCmd,
        pid: cmd.pid,
      },
    });
    if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(msg)).catch(() => {});
    posted++;
  }
  return posted;
}
