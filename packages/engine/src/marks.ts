import { PAGE_LIMITS } from "./page-ref";
import { untrustedBlock } from "./untrusted";

/**
 * Points a person marked on an attached picture or on lines of code, sent with one message (`meta.marks`,
 * docs/adr/doug-0087-browser-annotation-mode.md, addendum on pictures and code). It extends the annotation contract of
 * `meta.page` (a numbered pin and the person's note, at most `PAGE_LIMITS.maxAnnotations`) to what has no DOM. Pins of
 * both kinds share one numbering, the one drawn on the attached picture.
 */
export interface ImageMark {
  kind: "image";
  /** 1-based, the number drawn on the attached copy of the picture. */
  index: number;
  /** What the person wrote (trusted author text; may be empty). */
  note: string;
  /** The Drive file the picture is, and the version they looked at. */
  artifactId: string;
  version: number;
  name: string;
  /** Where on the picture, as shares of its width and height (0 to 1). */
  x: number;
  y: number;
}

export interface CodeMark {
  kind: "code";
  index: number;
  note: string;
  /** The file's name or the block's language. */
  source: string;
  /** The line's number as the person saw it. */
  line: number;
  /** The line's own text. */
  text: string;
}

export type MessageMark = ImageMark | CodeMark;

export const MARK_LIMITS = {
  max: PAGE_LIMITS.maxAnnotations,
  note: PAGE_LIMITS.note,
  name: PAGE_LIMITS.title,
  line: 500,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const share = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
const positive = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : null);
const words = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Marks as stored: each one checked and cut, numbered 1..N in the order sent. */
export function cleanMarks(raw: unknown): MessageMark[] {
  if (!Array.isArray(raw)) return [];
  const out: MessageMark[] = [];
  for (const item of raw) {
    if (out.length >= MARK_LIMITS.max) break;
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const note = words(m.note, MARK_LIMITS.note);
    const index = out.length + 1;
    if (m.kind === "image") {
      const x = share(m.x);
      const y = share(m.y);
      const version = positive(m.version);
      if (typeof m.artifactId !== "string" || !UUID.test(m.artifactId) || x === null || y === null || !version)
        continue;
      const name = words(m.name, MARK_LIMITS.name);
      out.push({ kind: "image", index, note, artifactId: m.artifactId, version, name, x, y });
    } else if (m.kind === "code") {
      const line = positive(m.line);
      if (!line) continue;
      // The line's indent is part of it: cut, never trimmed.
      const text = typeof m.text === "string" ? m.text.slice(0, MARK_LIMITS.line) : "";
      out.push({ kind: "code", index, note, source: words(m.source, MARK_LIMITS.name), line, text });
    }
  }
  return out;
}

export const marksOf = (meta: Record<string, unknown> | null | undefined): MessageMark[] => cleanMarks(meta?.marks);

const percent = (v: number) => `${Math.round(v * 100)}%`;

/**
 * What the agent reads under a message with marks. The person's note is their own words; a file's name and a line's
 * text are outside data, inside `untrustedBlock`.
 */
export function marksLine(meta: Record<string, unknown> | null | undefined): string {
  const marks = marksOf(meta);
  if (marks.length === 0) return "";
  const lines = marks.map((m) => {
    const note = m.note ? `Pin #${m.index} (person's note): ${m.note}` : `Pin #${m.index} (no note)`;
    const what =
      m.kind === "image"
        ? `picture file id ${m.artifactId}, version ${m.version}, at ${percent(m.x)} from the left and ${percent(m.y)} from the top\n${untrustedBlock(`pointed picture #${m.index}`, m.name, MARK_LIMITS.name + 100)}`
        : `line ${m.line}\n${untrustedBlock(`pointed code #${m.index}`, `${m.source}:${m.line}\n${m.text}`, MARK_LIMITS.name + MARK_LIMITS.line + 100)}`;
    return `${note}\n${what}`;
  });
  const pictures = marks.some((m) => m.kind === "image");
  const how = pictures
    ? " The attached copy of each picture has these numbers drawn on it. When you remake one of them, keep the old one to compare: pass its file id as `replaces` to generate_image (and in reference_ids to edit it), or as artifact_id to upload_file."
    : "";
  return `\n(the person pointed at ${marks.length === 1 ? "one place" : `${marks.length} places`}, numbered; answer each note.${how})\n${lines.join("\n")}`;
}
