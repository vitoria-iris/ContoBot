/**
 * How sending one decision went. `sent`: it went through. `over`: decided meanwhile or past its deadline, so nothing is
 * left to decide. `failed`: it still waits (no connection, no permission). `busy`: another tap is already on its way.
 */
export type Decided = { went: "sent" | "over" | "busy" } | { went: "failed"; error: unknown };

/** The requests with a decision under way, whichever screen sent it (a list, a card, the request's own). */
const deciding = new Set<string>();

/** Sends a request's decision, once: a second tap, on any screen, sends nothing while the first is under way. */
export async function decideOnce(id: string, send: () => Promise<unknown>): Promise<Decided> {
  if (deciding.has(id)) return { went: "busy" };
  deciding.add(id);
  try {
    await send();
    return { went: "sent" };
  } catch (error) {
    // A 409 with a code of its own (a level or an "always" no longer offered) says what changed: it still waits.
    const { status, code } = error as { status?: number; code?: string };
    return status === 409 && (code ?? "conflict") === "conflict" ? { went: "over" } : { went: "failed", error };
  } finally {
    deciding.delete(id);
  }
}
