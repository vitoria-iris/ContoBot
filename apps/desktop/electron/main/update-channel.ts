import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api } from "./api";

/**
 * Which version of ContoBot this app updates to (docs/adr/doug-0242-stable-and-continuous.md). Everyone follows
 * `estavel`, what was tried and promoted, unless they ask in the menu for `continua`, everything that reaches `main`.
 */
export type UpdateChannel = "estavel" | "continua";

/** The branch on GitHub each version is. */
export const CHANNEL_BRANCH: Record<UpdateChannel, string> = { estavel: "estavel", continua: "main" };

const file = (name: string) => join(api().app.getPath("userData"), name);

/** Anything but a clear choice of the continuous version is the stable one. */
export function readChannel(text: string): UpdateChannel {
  try {
    return (JSON.parse(text) as { channel?: unknown } | null)?.channel === "continua" ? "continua" : "estavel";
  } catch {
    return "estavel";
  }
}

export function updateChannel(): UpdateChannel {
  try {
    return readChannel(readFileSync(file("contobot-update-channel.json"), "utf8"));
  } catch {
    return "estavel";
  }
}

/** Kept across restarts. The day-old look at the other branch (github-update-notice.ts) is forgotten with it. */
export function setUpdateChannel(channel: UpdateChannel): void {
  writeFileSync(file("contobot-update-channel.json"), JSON.stringify({ channel }), { mode: 0o600 });
  rmSync(file("contobot-update-check.json"), { force: true });
}
