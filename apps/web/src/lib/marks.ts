import { MAX_MARKS, type MessageMark } from "@contobot/client/lib/marks";
import { useEffect, useSyncExternalStore } from "react";
import { drawPinBadge } from "./annotations";

/**
 * The points marked on attached pictures and code lines that wait for the next message
 * (docs/adr/doug-0087-browser-annotation-mode.md, pictures and code). Nothing here sends: the composer's send does,
 * with one composited copy of each pointed picture (`composeMarkedPicture`).
 */
export type PendingMark = MessageMark & {
  id: string;
  /** An image mark's loaded picture, drawn on at send; never sent itself. */
  picture?: HTMLImageElement;
};

type NewMark = PendingMark extends infer M
  ? M extends PendingMark
    ? Omit<M, "id" | "index" | "note"> & { note?: string }
    : never
  : never;

let marks: PendingMark[] = [];
let composers = 0;
let next = 0;
const listeners = new Set<() => void>();

function set(to: PendingMark[]) {
  // The numbers are the order: taking one out renumbers the rest, on the screen and on the picture alike.
  marks = to.map((m, i) => (m.index === i + 1 ? m : { ...m, index: i + 1 }));
  for (const l of listeners) l();
}

/** False when the message already holds as many as it may. */
export function addMark(mark: NewMark): string | null {
  if (marks.length >= MAX_MARKS) return null;
  next += 1;
  const id = `mark-${next}`;
  set([...marks, { note: "", ...mark, id, index: marks.length + 1 } as PendingMark]);
  return id;
}

export const updateMark = (id: string, change: { note?: string; x?: number; y?: number }) =>
  set(marks.map((m) => (m.id === id ? ({ ...m, ...change } as PendingMark) : m)));

export const removeMark = (id: string) => set(marks.filter((m) => m.id !== id));

export const clearMarks = () => set([]);

/** Puts back the marks of a message that never left, taken back into the box; its marked pictures are attached already. */
export function restoreMarks(sent: readonly MessageMark[]) {
  if (sent.length === 0) return;
  const back = sent.map((m) => ({ ...m, id: `mark-${++next}` }) as PendingMark);
  set([...back, ...marks].slice(0, MAX_MARKS));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useMarks = () =>
  useSyncExternalStore(
    subscribe,
    () => marks,
    () => marks,
  );

/** A conversation's composer is on the screen: what is marked has a message to go with. */
export function useMarkComposer(on: boolean) {
  useEffect(() => {
    if (!on) return;
    composers += 1;
    for (const l of listeners) l();
    return () => {
      composers -= 1;
      for (const l of listeners) l();
    };
  }, [on]);
}

export const useCanMark = () =>
  useSyncExternalStore(
    subscribe,
    () => composers > 0,
    () => false,
  );

/** The mark as the message carries it: without what only this screen holds. */
export function sentMarks(list: readonly PendingMark[]): MessageMark[] {
  return list.map(({ id: _id, picture: _picture, ...mark }) => ({ ...mark, note: mark.note.trim() }) as MessageMark);
}

/** The marks on each picture (one file at one version), in the order their first pin was placed. */
export function marksByPicture(list: readonly PendingMark[]) {
  const by = new Map<string, PendingMark[]>();
  for (const m of list) {
    if (m.kind !== "image") continue;
    const key = `${m.artifactId}@${m.version}`;
    by.set(key, [...(by.get(key) ?? []), m]);
  }
  // A mark taken back from an unsent message has no picture: its marked copy is attached already.
  return [...by.values()].filter((pins) => pins.some((p) => p.kind === "image" && p.picture));
}

const MAX_SIDE = 1600;

/** One picture with its numbered badges drawn on it, as a JPEG ready for `api.artifacts.upload`. */
export async function composeMarkedPicture(pins: readonly PendingMark[]): Promise<File> {
  const first = pins.find((p) => p.kind === "image");
  const img = pins.find((p) => p.picture)?.picture;
  if (first?.kind !== "image" || !img) throw new Error("no picture to mark");
  const down = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight, 1));
  const width = Math.max(1, Math.round(img.naturalWidth * down));
  const height = Math.max(1, Math.round(img.naturalHeight * down));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  // A see-through picture reads on white, not on JPEG's black.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const scale = Math.max(1, Math.min(2.5, Math.max(width, height) / 900));
  for (const pin of pins) {
    if (pin.kind === "image") drawPinBadge(ctx, pin.index, pin.x * width, pin.y * height, scale, width, height);
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas export failed"))), "image/jpeg", 0.85);
  });
  const base = first.name.replace(/\.[a-z0-9]{1,5}$/i, "").slice(0, 80) || "picture";
  return new File([blob], `${base} (#${pins.map((p) => p.index).join(" #")}).jpg`, { type: "image/jpeg" });
}
