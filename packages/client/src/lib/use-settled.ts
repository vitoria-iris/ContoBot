import { useEffect, useState } from "react";

/** How long after the last key a search as you type asks the server. */
export const SEARCH_WAIT_MS = 250;

/**
 * `value` once it stopped changing for `ms`, null while it still changes: a search asks nothing until the person stops
 * typing, and what was found for earlier words is never taken for these. A first word waits too, empty never does.
 */
export function useSettled(value: string, ms = SEARCH_WAIT_MS): string | null {
  const [settled, setSettled] = useState<string | null>(value === "" ? value : null);
  useEffect(() => {
    if (value === "") {
      setSettled(value);
      return;
    }
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return value === "" || settled === value ? value : null;
}
