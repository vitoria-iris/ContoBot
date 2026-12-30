/**
 * Points marked on an attached picture or on lines of code (`meta.marks`,
 * docs/adr/doug-0087-browser-annotation-mode.md): the client's copy of `packages/engine/src/marks.ts`. The server
 * checks and stores them; this reads them back for the screens.
 */
export interface ImageMark {
  kind: "image";
  index: number;
  note: string;
  artifactId: string;
  version: number;
  name: string;
  x: number;
  y: number;
}

export interface CodeMark {
  kind: "code";
  index: number;
  note: string;
  source: string;
  line: number;
  text: string;
}

export type MessageMark = ImageMark | CodeMark;

export const MAX_MARKS = 10;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function markOf(raw: unknown): MessageMark | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const note = typeof m.note === "string" ? m.note : "";
  const index = finite(m.index) ? m.index : 0;
  if (m.kind === "image") {
    if (typeof m.artifactId !== "string" || !finite(m.x) || !finite(m.y) || !finite(m.version)) return null;
    const name = typeof m.name === "string" ? m.name : "";
    return { kind: "image", index, note, artifactId: m.artifactId, version: m.version, name, x: m.x, y: m.y };
  }
  if (m.kind !== "code" || !finite(m.line)) return null;
  const source = typeof m.source === "string" ? m.source : "";
  const text = typeof m.text === "string" ? m.text : "";
  return { kind: "code", index, note, source, line: m.line, text };
}

/** `meta.marks` read back; empty when there are none. */
export function marksOf(meta: Record<string, unknown> | null | undefined): MessageMark[] {
  const marks = meta?.marks;
  if (!Array.isArray(marks)) return [];
  return marks.slice(0, MAX_MARKS).flatMap((m) => markOf(m) ?? []);
}
