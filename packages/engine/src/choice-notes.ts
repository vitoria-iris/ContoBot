/**
 * What an agent adds to a question's choices (docs/adr/doug-0246-choices-with-consequences.md): what happens if one is
 * picked, and at most one it recommends. Kept beside `choices`, which stay plain words: an app from before reads those
 * alone, and the answer is still the choice's own text.
 */
export interface ChoiceNote {
  /** The choice it is about, in the exact words of `choices`. */
  choice: string;
  consequence?: string;
  recommended?: true;
}

/** A consequence is one short sentence: longer goes back to the agent, never cut. */
export const CONSEQUENCE_MAX_CHARS = 200;

const oneLine = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

/** Two recommended recommend nothing, and which one was meant can't be told: none keeps the mark. */
export const oneRecommended = <T extends { recommended?: boolean }>(list: readonly T[]): boolean =>
  list.filter((o) => o.recommended === true).length === 1;

/**
 * An agent's notes on `choices`, in the choices' order and words. Null when they add nothing. `unknown`: the first
 * note about something that isn't a choice, for the agent to fix, or a consequence would be lost without a word.
 */
export function choiceNotesOf(
  raw: unknown,
  choices: readonly string[],
): { notes: ChoiceNote[] | null; unknown?: string } {
  const given = new Map<string, ChoiceNote>();
  for (const item of Array.isArray(raw) ? (raw as Record<string, unknown>[]) : []) {
    const said = oneLine(item?.choice);
    const consequence = oneLine(item?.consequence);
    const recommended = item?.recommended === true;
    if (!consequence && !recommended) continue;
    const choice =
      choices.find((c) => oneLine(c) === said) ?? choices.find((c) => oneLine(c).toLowerCase() === said.toLowerCase());
    if (choice === undefined) return { notes: null, unknown: said };
    const before = given.get(choice);
    const says = before?.consequence ?? consequence;
    given.set(choice, {
      choice,
      ...(says ? { consequence: says } : {}),
      ...(recommended || before?.recommended ? { recommended: true as const } : {}),
    });
  }
  const list = choices.flatMap((c) => given.get(c) ?? []);
  const marked = oneRecommended(list);
  const notes = list
    .map(({ recommended, ...note }): ChoiceNote => (recommended && marked ? { ...note, recommended } : note))
    .filter((n) => n.consequence || n.recommended);
  return { notes: notes.length > 0 ? notes : null };
}
