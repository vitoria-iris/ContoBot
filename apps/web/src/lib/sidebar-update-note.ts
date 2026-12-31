import { useSyncExternalStore } from "react";

/**
 * Whether the open sidebar is showing an update note (the desktop app's or the server's). The top banner of a newer
 * server steps aside while it is: one notice at a time.
 */

let on = false;
const listeners = new Set<() => void>();

export function markSidebarUpdateNote(next: boolean): void {
  if (on === next) return;
  on = next;
  for (const listener of listeners) listener();
}

export function useSidebarUpdateNote(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => on,
    () => on,
  );
}
