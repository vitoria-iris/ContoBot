import { type News, useNews } from "@contobot/client/lib/use-news";
import { useEffect, useState } from "react";
import { inExtension } from "@/lib/extension-env";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/** Asks the shell's one Novidades window to open, from a menu anywhere. */
const OPEN_EVENT = "contobot:news";
export const openNews = () => void window.dispatchEvent(new Event(OPEN_EVENT));

const local = {
  read: () => storage.get(STORAGE_KEYS.newsSeen),
  write: (version: string) => storage.set(STORAGE_KEYS.newsSeen, version),
};

export const useWebNews = (orgId: string): News => useNews(orgId, "web", local);

/** How long after the first screen the window opens by itself: the conversation is read first, then this. */
export const NEWS_OPENS_AFTER_MS = 1_200;

/** Whether a window opening now would land on something the person is doing. */
function busy(): boolean {
  if (document.visibilityState === "hidden") return true;
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return true;
  const at = document.activeElement;
  if (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) return at.value !== "";
  return at instanceof HTMLElement && at.isContentEditable && at.textContent !== "";
}

/**
 * Whether Novidades is open: asked for from a menu, or by itself once per person after an update that brought some
 * (docs/adr/doug-0166-novidades.md). By itself only as the app opens: with a dialog up or words being written it
 * leaves the dot on the menu and tries again at the next opening. Open, it counts as seen.
 */
export function useNewsWindow(orgId: string) {
  const { opens, markSeen } = useWebNews(orgId);
  const [open, setOpen] = useState(false);
  const [tried, setTried] = useState(inExtension);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);
  useEffect(() => {
    if (!opens || tried) return;
    const timer = setTimeout(() => {
      setTried(true);
      if (!busy()) setOpen(true);
    }, NEWS_OPENS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [opens, tried]);
  useEffect(() => {
    if (open) markSeen();
  }, [open, markSeen]);
  return [open, setOpen] as const;
}
