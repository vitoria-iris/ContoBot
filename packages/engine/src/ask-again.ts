import { and, type Executor, eq, schema } from "@contobot/db";
import { sameSentence } from "./context/items";

const { agentQuestions } = schema;

type AskRow = Pick<
  typeof agentQuestions.$inferSelect,
  "id" | "text" | "status" | "createdAt" | "answeredAt" | "requestedForUserId"
>;

/**
 * "I don't understand" on a question's card (docs/adr/doug-0243-explain-a-question.md) closes it as `unclear` and gives
 * its run one more question in its place: the same one, in simpler words. Which question took which place is read from
 * the run's own rows, oldest first: each question asked after the click takes the place of the unclear one it repeats,
 * else of the oldest still without one. Both times are the database's (`closeByPerson`), so no clock is compared.
 */
export function askedInPlaceOf<T extends AskRow>(rows: readonly T[]): Map<string, T | null> {
  const ordered = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  const places = new Map<string, T | null>();
  for (const q of ordered) {
    const free = ordered.filter(
      (u) =>
        u.status === "unclear" &&
        u.id !== q.id &&
        !places.has(u.id) &&
        u.answeredAt !== null &&
        u.answeredAt.getTime() <= q.createdAt.getTime(),
    );
    const place = free.find((u) => sameSentence(u.text, q.text)) ?? free[0];
    if (place) places.set(place.id, q);
  }
  for (const u of ordered) if (u.status === "unclear" && !places.has(u.id)) places.set(u.id, null);
  return places;
}

const questionsOf = (db: Executor, run: { id: string; orgId: string }) =>
  db
    .select()
    .from(agentQuestions)
    .where(and(eq(agentQuestions.orgId, run.orgId), eq(agentQuestions.runId, run.id)));

/** The question asked in place of `unclearId`, or null while the run hasn't asked it. */
export async function askedAfterUnclear(db: Executor, run: { id: string; orgId: string }, unclearId: string) {
  return askedInPlaceOf(await questionsOf(db, run)).get(unclearId) ?? null;
}

/** The unclear question of a run that `text` would be asked in place of; null when none waits for its simpler words. */
export async function waitsForSimplerWords(db: Executor, run: { id: string; orgId: string }, text = "") {
  const rows = await questionsOf(db, run);
  const places = askedInPlaceOf(rows);
  const free = rows
    .filter((q) => places.get(q.id) === null)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  return free.find((u) => sameSentence(u.text, text)) ?? free[0] ?? null;
}

/** What the run reads when a person didn't understand its question. `who`: their name, as the run reads people. */
export const unclearQuestion = (who?: string) =>
  `${who ?? "The person"} didn't understand this question and asked you to explain it. They chose nothing: this is no answer, no approval and no skip, so don't go on as if it were. Explain it now in your text, in their language: what you need to know and why, in simple words with no technical terms, and one short concrete example. Then call ask_user again with the same question in simpler words, with choices when it had them.`;

/** What the run reads, once, when it ended its turn without asking again. */
export const UNCLEAR_NUDGE =
  "The person didn't understand your question and you haven't asked it again. Call ask_user now with the same question in simpler words, with choices when it had them. If you haven't explained it yet, write the explanation first, with one short concrete example. Don't repeat what you already wrote, and don't choose for them.";
