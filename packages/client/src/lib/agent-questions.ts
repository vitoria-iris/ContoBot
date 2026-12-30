import type { AgentQuestion, ChoiceNote } from "../api/types";
import { isServerApprovalBoilerplate } from "./approval-lead";

/** Whether an agent's question waits on this person: it is for them, or for anyone in the conversation. */
export const questionWaitsOn = (q: Pick<AgentQuestion, "requestedForUserId">, meId: string | null | undefined) =>
  !q.requestedForUserId || q.requestedForUserId === meId;

/**
 * A question's first line or paragraph as its title, the rest as its body: "Como resolvo com o Alex?" over what it
 * found (calm chat's card, docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04). One paragraph is
 * the title alone.
 */
export function questionParts(text: string): { title: string; body: string | null } {
  const trimmed = text.trim();
  const cut = trimmed.indexOf("\n");
  if (cut < 0) return { title: trimmed, body: null };
  const body = trimmed.slice(cut).trim();
  return { title: trimmed.slice(0, cut).trim(), body: body || null };
}

/** A question's choice as the cards draw it: its words (what is sent), what it leads to, and the agent's mark. */
export interface ChoiceRow {
  label: string;
  consequence?: string;
  recommended?: true;
}

/**
 * A question's choices with what the agent added to them. A question from before, or from an older server, has only its
 * choices. A note on none of them is left out, and with more than one recommended none keeps the mark.
 */
export function choiceRows(choices: readonly string[] | null | undefined, notes?: readonly ChoiceNote[]): ChoiceRow[] {
  const list = Array.isArray(notes) ? notes.filter((n) => typeof n?.choice === "string") : [];
  const rows = (choices ?? []).map((label): ChoiceRow => {
    const note = list.find((n) => n.choice === label);
    const consequence = typeof note?.consequence === "string" ? note.consequence.trim() : "";
    return {
      label,
      ...(consequence ? { consequence } : {}),
      ...(note?.recommended === true ? { recommended: true as const } : {}),
    };
  });
  if (rows.filter((r) => r.recommended).length <= 1) return rows;
  return rows.map(({ recommended: _, ...row }) => row);
}

/**
 * What a screen reader says for a choice, as its own sentences: the choice, that it is recommended (`mark`, the word
 * the card shows), what it leads to. Undefined for a choice alone, whose own words already say it.
 */
export function choiceSpoken(row: ChoiceRow, mark: string): string | undefined {
  if (!row.consequence && !row.recommended) return undefined;
  return [row.label, ...(row.recommended ? [mark] : []), ...(row.consequence ? [row.consequence] : [])]
    .map((part) => (/[.!?…。！？]$/.test(part) ? part : `${part}.`))
    .join(" ");
}

/** The letter of the i-th choice on calm chat's card: A, B, C… */
export const choiceLetter = (i: number) => String.fromCharCode(65 + i);

/** The choice a key picks on calm chat's card: 1 to 9 or its letter; -1 for any other key. */
export function choiceKey(key: string): number {
  if (/^[1-9]$/.test(key)) return Number(key) - 1;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0) - 65;
  return -1;
}

/** A reason longer than this is a paragraph, not a line under a question: it isn't shown, never cut. */
const WHY_MAX = 200;
/** A piece shorter than this ends in an abbreviation ("Dr.", "Ex."), not a sentence. */
const WHY_MIN = 20;
/** Beside the question's own words, at most this many others ("I need to know…") still say only the question. */
const WHY_FILLER = 4;
/** What a person was never meant to read: code, a path, an address, a tool's or a field's name, an id, the prompt. */
const TECHNICAL =
  /[`{}<>\\]|:\/\/|\p{L}_\p{L}|(?:^|\s)[~.]?\/[\w.-]+|\b[\w-]+\.(?:tsx?|jsx?|json|sql|py|sh|ya?ml|env|md|log)\b|\b[0-9a-f]{8}-[0-9a-f]{4}\b|\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{20,}|\b(?:system prompt|tool call|stack trace)\b/iu;

const wordsOf = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether `said` only says `question` again, give or take a few words around it. */
function repeats(said: string, question: string): boolean {
  const [a, b] = [wordsOf(said), wordsOf(question)];
  if (a.length === 0) return true;
  if (b.length === 0) return false;
  // Also a language that writes no spaces: one whole inside the other.
  if (b.join("").includes(a.join(""))) return true;
  const [inSaid, inQuestion] = [new Set(a), new Set(b)];
  const added = [...inSaid].filter((w) => !inQuestion.has(w)).length;
  const kept = [...inQuestion].filter((w) => inSaid.has(w)).length;
  return added / inSaid.size <= 0.2 || (kept / inQuestion.size >= 0.8 && added <= WHY_FILLER);
}

/**
 * Why the agent asks, in one line under its question: the first sentence of the reason it gave (`meta.why`) that adds
 * something to the question. Null when there is none, when it only repeats the question, and when that sentence is long
 * or technical: the question then stands alone, as before.
 */
export function questionWhy(why: unknown, question: string): string | null {
  const said = typeof why === "string" ? why.replace(/\*\*/g, "").replace(/\s+/g, " ").trim() : "";
  if (!said || isServerApprovalBoilerplate(said)) return null;
  const sentences: string[] = [];
  for (const piece of said.match(/.+?(?:[.!?…]+(?=\s|$)|[。！？]+|$)/gu) ?? []) {
    const last = sentences.at(-1);
    if (last !== undefined && last.length < WHY_MIN && !/[。！？]$/.test(last))
      sentences[sentences.length - 1] += piece;
    else sentences.push(piece.trim());
  }
  const first = sentences.find((s) => !repeats(s, question));
  return first && first.length <= WHY_MAX && !TECHNICAL.test(first) ? first : null;
}
