import type { Config } from "@contobot/config";
import type { ServerBrowser } from "@contobot/engine";
import { findChromeExecutable } from "../chrome-path";
import { createServerBrowser, findAgentBrowser } from "./driver";
import { type BrowserProxyOptions, startBrowserProxy } from "./proxy";

/** Whether a Chrome is here for `agent-browser` to start, on any system (`chrome-path.ts`). */
export function chromeFound(): boolean {
  return findChromeExecutable() !== null;
}

export interface XvfbDisplay {
  displayName: string;
  close(): Promise<void>;
}

/**
 * Starts a dedicated virtual X display on Linux when `SERVER_BROWSER_DISPLAY=xvfb` and `Xvfb` is installed
 * (docs/adr/doug-0062-doug-server-browser.md). Returns null on other platforms, when `Xvfb` isn't installed, or when
 * it fails to advertise a display in time: the server browser then falls back cleanly to headless Chrome.
 */
export async function startXvfbDisplay(
  log: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  },
  options: {
    platform?: NodeJS.Platform;
    which?: (name: string) => string | null;
    spawn?: (
      bin: string,
      args: string[],
    ) => { stdout: ReadableStream<Uint8Array>; kill(): void; exited: Promise<number> };
    timeoutMs?: number;
  } = {},
): Promise<XvfbDisplay | null> {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    log.info("server browser xvfb skipped: not Linux, staying headless", { platform });
    return null;
  }
  const bin = (options.which ?? ((name) => Bun.which(name)))("Xvfb");
  if (!bin) {
    log.warn("server browser xvfb requested but Xvfb not found, falling back to headless");
    return null;
  }
  const args = ["-screen", "0", "1280x800x24", "-nolisten", "tcp", "-displayfd", "1"];
  const proc = options.spawn
    ? options.spawn(bin, args)
    : Bun.spawn([bin, ...args], {
        stdout: "pipe",
        stderr: "ignore",
        stdin: "ignore",
      });
  const timeoutMs = options.timeoutMs ?? 5_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const reader = proc.stdout.getReader();
    const num = await Promise.race([
      (async () => {
        let buf = "";
        const dec = new TextDecoder();
        while (!buf.includes("\n")) {
          const { done, value } = await reader.read();
          if (value) buf += dec.decode(value, { stream: true });
          if (done) break;
        }
        return buf.trim().split("\n")[0]?.trim() ?? "";
      })(),
      new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out waiting for Xvfb display")), timeoutMs);
      }),
    ]).finally(() => {
      reader.releaseLock();
    });
    if (!/^\d+$/.test(num)) {
      proc.kill();
      log.warn("server browser xvfb returned invalid display, falling back to headless", { output: num.slice(0, 40) });
      return null;
    }
    const displayName = `:${num}`;
    log.info("server browser xvfb display ready", { display: displayName });
    return {
      displayName,
      async close() {
        try {
          proc.kill();
          await Promise.race([proc.exited, Bun.sleep(2_000)]);
        } catch {
          // Best-effort cleanup on shutdown.
        }
      },
    };
  } catch (error) {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    log.warn("server browser xvfb failed to start, falling back to headless", { error: String(error).slice(0, 200) });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * ContoBot's browser on this server at boot (docs/adr/doug-0062-doug-server-browser.md), or null with the reason
 * logged: switched off, no `agent-browser`, or no Chrome.
 */
export async function startServerBrowser(
  config: Pick<Config, "SERVER_BROWSER" | "SERVER_BROWSER_BIN" | "SERVER_BROWSER_DIR" | "SERVER_BROWSER_SESSIONS"> &
    Partial<Pick<Config, "SERVER_BROWSER_DISPLAY">>,
  log: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  },
  /** The workspaces' ways out: a lending computer (ADR 0237, doug-0073) and fixed IP (doug-0075). */
  egress: Pick<BrowserProxyOptions, "upstream" | "failing" | "lent"> = {},
): Promise<(ServerBrowser & { close(): Promise<void> }) | null> {
  if (config.SERVER_BROWSER === "off") return null;
  const bin = findAgentBrowser(config.SERVER_BROWSER_BIN);
  if (!bin) {
    log.info("server browser off: agent-browser not found", { set: "SERVER_BROWSER_BIN" });
    return null;
  }
  const chrome = findChromeExecutable();
  if (!chrome) {
    log.info("server browser off: no Chrome found", { set: "AGENT_BROWSER_EXECUTABLE_PATH" });
    return null;
  }
  const xvfb = config.SERVER_BROWSER_DISPLAY === "xvfb" ? await startXvfbDisplay(log) : null;
  const proxy = await startBrowserProxy({ log, ...egress });
  log.info("server browser on", {
    sessions: config.SERVER_BROWSER_SESSIONS,
    display: xvfb ? "xvfb" : "headless",
  });
  return createServerBrowser({
    bin,
    dir: config.SERVER_BROWSER_DIR,
    proxy,
    maxSessions: config.SERVER_BROWSER_SESSIONS,
    log,
    chrome,
    displayName: xvfb?.displayName ?? null,
    closeDisplay: xvfb ? () => xvfb.close() : undefined,
  });
}
