import { isHere, phase } from "./local-server";
import { runners } from "./runners";
import { get as serversGet } from "./servers";
import { workingOn } from "./workspaces";

/**
 * Whether an agent works here now, in a way closing the app would cut short: a job on one of this computer's runners,
 * or a run on the server the app runs here. An agent on another server that uses no computer of this app goes on by
 * itself, so it doesn't count. "unknown" when one of them can't tell: whoever asks treats it as work, never as rest.
 */
export type Working = "yes" | "no" | "unknown";

/** Several answers as one: any work is work, and one that can't tell leaves the whole unknown. */
export const together = (answers: readonly Working[]): Working =>
  answers.includes("yes") ? "yes" : answers.includes("unknown") ? "unknown" : "no";

/** The server here's side: nothing runs while it is off or stopped; coming up or going down, it can't tell. */
async function onServerHere(): Promise<Working> {
  const now = phase();
  if (now === "off" || now === "stopped" || now === "failing") return "no";
  if (now !== "running") return "unknown";
  // Windows know it by either of its addresses, each with its own session: one that answers is enough.
  const addresses = serversGet().servers.filter(isHere);
  for (const address of addresses) {
    const answer = await workingOn(address);
    if (answer !== "unknown") return answer;
  }
  return "unknown";
}

export async function agentsWorking(): Promise<Working> {
  const answers = await Promise.all([
    runners.working().catch((): Working => "unknown"),
    onServerHere().catch((): Working => "unknown"),
  ]);
  return together(answers);
}
