import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { Approval, ApprovalAccessLevel } from "../api/types";

/**
 * The level a person gives a connector's access request (docs/adr/doug-0244-access-request-level.md). The server says
 * which it may be given at (`Approval.access`) and holds it on every call; this keeps what was picked, by request, so
 * every button that approves it (its card's, its page's, "Aprovar tudo") sends the level on screen. Only a level other
 * than the one asked is kept, and only while its picker shows: a row that says just what was asked gives just that.
 */

type Asked = Pick<Approval, "id" | "status" | "canDecide" | "access">;

/** The level an approval gives when nobody picks: what was asked, and the whole for a request from before levels. */
const askedLevel = (a: Asked): ApprovalAccessLevel => a.access?.asked ?? "write";

/**
 * What the card shows whoever decides: `choose` between the two levels, `only` (the connector can't separate them, so
 * approving gives both), `adds` (it reads already, approving adds writing). Null: nothing to say.
 */
export function accessOffer(a: Asked): "choose" | "only" | "adds" | null {
  if (a.status !== "pending" || !a.canDecide || !a.access) return null;
  if (a.access.levels.includes("read")) return "choose";
  // Asked to read and no longer separable, or read already: approving gives no more than that.
  if (askedLevel(a) === "read") return null;
  return a.access.reads ? "adds" : "only";
}

const picked = new Map<string, ApprovalAccessLevel>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const approvalAccess = {
  /** The level to send with this request's approval; undefined: it goes as asked. */
  get: (id: string) => picked.get(id),
  pick(a: Asked, level: ApprovalAccessLevel) {
    if (level === askedLevel(a)) picked.delete(a.id);
    else picked.set(a.id, level);
    changed();
  },
  /** The request was decided, or what it offered moved. */
  discard(id: string) {
    if (picked.delete(id)) changed();
  },
  clear() {
    if (picked.size === 0) return;
    picked.clear();
    changed();
  },
};

/** The level picked for one request; undefined: what was asked. */
const usePicked = (id: string) =>
  useSyncExternalStore(
    subscribe,
    () => picked.get(id),
    () => undefined,
  );

/** The request as its card tells it: its title says the level that approving gives now, as the person picks it. */
export function useShownRequest(a: Approval): Approval {
  const level = usePicked(a.id);
  return useMemo(() => (level ? { ...a, params: { ...a.params, access: level } } : a), [a, level]);
}

/** The picker's level for one request, and how it stands to what the agent asked. For the picker alone. */
export function useApprovalAccess(a: Asked) {
  const level = usePicked(a.id) ?? askedLevel(a);
  const asked = a.access?.asked;
  const { id } = a;
  useEffect(() => () => approvalAccess.discard(id), [id]);
  return {
    level,
    differs: !asked || level === asked ? null : level === "read" ? ("less" as const) : ("more" as const),
    pick: (next: ApprovalAccessLevel) => approvalAccess.pick(a, next),
  };
}
