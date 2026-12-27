import { type Accent, accentFrom, accentOf, DEFAULT_ACCENT } from "@contobot/client/lib/accent";
import { useLayoutEffect } from "react";
import { STORAGE_KEYS, storage } from "./storage";

/** `data-accent` on <html> paints the chosen highlight (accents.css); the default green sets nothing. */
export function applyAccent(accent: Accent) {
  const root = document.documentElement;
  if (accent === DEFAULT_ACCENT) delete root.dataset.accent;
  else root.dataset.accent = accent;
}

/** At boot, before `me` arrives: the color this browser last showed, so a reload never flashes the green first. */
export const applyStoredAccent = () => applyAccent(accentFrom(storage.get(STORAGE_KEYS.accent)));

/** The open workspace's choice for this person, applied and remembered. Nothing changes while it loads. */
export function usePageAccent(membership: { chatPrefs?: { accent?: Accent } } | null | undefined) {
  const accent = membership ? accentOf(membership.chatPrefs) : undefined;
  useLayoutEffect(() => {
    if (!accent) return;
    applyAccent(accent);
    if (accent === DEFAULT_ACCENT) storage.remove(STORAGE_KEYS.accent);
    else storage.set(STORAGE_KEYS.accent, accent);
  }, [accent]);
}
