import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  ADOPT_DELAY_MS,
  ADOPTION_SLICE,
  type AdoptedCommand,
  type AdoptionAdapter,
  BackgroundCommandAdopter,
  LEGACY_BG_MAX_MS,
  MAX_ADOPT_REFUSALS,
  notifyRebootStoppedCommands,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { messagesIn } from "./routine-fixtures";

describe("background command adoption (F-087)", () => {
  let f: Fixture;

  beforeEach(async () => {
    f = await setup();
  });

  afterEach(async () => {
    await f.close();
  });

  test("moves nohup command into contobot-scripts.slice after ~1 minute", async () => {
    const moved: { cmd: AdoptedCommand; slice: string }[] = [];
    const adapter: AdoptionAdapter = {
      getBootId: () => "boot-1",
      isProcessAlive: () => true,
      async moveToSlice(cmd, slice) {
        moved.push({ cmd, slice });
        return { ok: true, unitName: `contobot-adopted-${cmd.pid}.scope` };
      },
      async killProcess() {},
    };

    const adopter = new BackgroundCommandAdopter({ adapter });
    const t0 = 1_000_000;
    adopter.detect({
      id: "cmd-1",
      pid: 5555,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: null,
      command: "nohup python3 server.py &",
      detectedAt: t0,
    });

    // Too early (30 s): stays pending.
    const early = await adopter.tick(t0 + 30_000);
    expect(early.adopted).toBe(0);
    expect(adopter.get("cmd-1")?.status).toBe("pending");

    // At 1 min: adopted into contobot-scripts.slice.
    const atMin = await adopter.tick(t0 + ADOPT_DELAY_MS);
    expect(atMin.adopted).toBe(1);
    expect(moved[0]?.slice).toBe(ADOPTION_SLICE);
    expect(adopter.get("cmd-1")?.status).toBe("adopted");
  });

  test("falls back to legacy 12 h limit after 3 refusals", async () => {
    const killed: number[] = [];
    const adapter: AdoptionAdapter = {
      getBootId: () => "boot-1",
      isProcessAlive: () => true,
      async moveToSlice() {
        return { ok: false, error: "permission denied" };
      },
      async killProcess(pid) {
        killed.push(pid);
      },
    };

    const adopter = new BackgroundCommandAdopter({ adapter });
    const t0 = 1_000_000;
    adopter.detect({
      id: "cmd-refuse",
      pid: 6666,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: null,
      command: "nohup node bg.js &",
      detectedAt: t0,
    });

    for (let i = 1; i < MAX_ADOPT_REFUSALS; i++) {
      const res = await adopter.tick(t0 + ADOPT_DELAY_MS + i * 1_000);
      expect(res.refused).toBe(1);
      expect(adopter.get("cmd-refuse")?.status).toBe("pending");
    }

    const third = await adopter.tick(t0 + ADOPT_DELAY_MS + 10_000);
    expect(third.fallback12h).toBe(1);
    const entry = adopter.get("cmd-refuse");
    expect(entry?.status).toBe("fallback_12h");
    expect(entry?.deadlineAt).toBe(t0 + LEGACY_BG_MAX_MS);

    // At 12 h deadline: killed cleanly.
    const expired = await adopter.tick(t0 + LEGACY_BG_MAX_MS);
    expect(expired.ttlStopped).toBe(1);
    expect(killed).toEqual([6666]);
    expect(adopter.get("cmd-refuse")?.stopReason).toBe("ttl_12h");
  });

  test("machine reboot stops command and posts notice in conversation", async () => {
    let bootId = "boot-A";
    const adapter: AdoptionAdapter = {
      getBootId: () => bootId,
      isProcessAlive: () => true,
      async moveToSlice(cmd) {
        return { ok: true, unitName: `contobot-adopted-${cmd.pid}.scope` };
      },
      async killProcess() {},
    };

    let notified: AdoptedCommand[] = [];
    const adopter = new BackgroundCommandAdopter({
      adapter,
      onRebootStopped: async (stopped) => {
        notified = stopped;
        await notifyRebootStoppedCommands({ db: f.db, pubsub: f.pubsub }, stopped);
      },
    });

    adopter.detect({
      id: "cmd-reboot",
      pid: 7777,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: null,
      command: "nohup ./sync.sh &",
      detectedAt: 1_000,
    });

    // Reboot happens.
    bootId = "boot-B";
    const res = await adopter.tick(2_000);
    expect(res.rebootStopped.length).toBe(1);
    expect(notified[0]?.stopReason).toBe("machine_rebooted");

    const msgs = await messagesIn(f, f.general.id);
    expect(msgs.some((m) => m.meta?.notice === "script_reboot_stopped")).toBe(true);
  });

  test("stopping/deleting agent kills its tracked background commands", async () => {
    const killed: number[] = [];
    const adapter: AdoptionAdapter = {
      getBootId: () => "boot-1",
      isProcessAlive: () => true,
      async moveToSlice(cmd) {
        return { ok: true, unitName: `contobot-adopted-${cmd.pid}.scope` };
      },
      async killProcess(pid) {
        killed.push(pid);
      },
    };
    const adopter = new BackgroundCommandAdopter({ adapter });
    adopter.detect({
      id: "cmd-agent",
      pid: 8888,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: null,
      command: "nohup tail -f app.log &",
    });
    const stopped = await adopter.stopForAgent(f.agent.id);
    expect(stopped).toBe(1);
    expect(killed).toEqual([8888]);
    expect(adopter.get("cmd-agent")?.stopReason).toBe("agent_deleted");
  });
});
