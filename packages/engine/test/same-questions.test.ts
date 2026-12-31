import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import type { ModelRequest } from "@contobot/providers";
import {
  addChannelMember,
  answerQuestion,
  createAgent,
  createChannel,
  dismissQuestion,
  drainOutbox,
  explainQuestion,
  openDm,
  postPersonMessage,
} from "../src";
import { listNotifications } from "../src/notifications";
import { addMember, type Fixture, setup } from "./fixtures";
import { channelRoutine, fire, minutesFromNow } from "./routine-fixtures";

/** One answer closes the same agent's other cards that ask the same (`answerSameQuestions`). */

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);
/** Every request asks which environment, with these choices; an answered one says what it read. */
const asks =
  (input: Record<string, unknown> = {}) =>
  (req: ModelRequest) =>
    lastText(req).includes("tool_result")
      ? { chunks: ["Feito."] }
      : {
          chunks: [],
          toolUses: [
            {
              name: "ask_user",
              input: {
                why: "Preciso desta resposta antes de seguir: ela decide onde eu publico.",
                question: "Qual ambiente?",
                choices: ["staging", "production"],
                ...input,
              },
            },
          ],
        };

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const post = (body: string, channelId = f.general.id, userId = f.owner.id) =>
  postPersonMessage(deps(), userId, f.org.id, channelId, { body });
const questions = () => f.db.select().from(schema.agentQuestions).orderBy(schema.agentQuestions.createdAt);
const answer = (id: string | undefined, input: { choice?: string; text?: string }, userId = f.owner.id) =>
  answerQuestion(deps(), userId, f.org.id, id ?? "", input);
const statuses = async () => (await questions()).map((q) => q.status);
/** What each run read back from its question. */
const heard = () =>
  f.provider.calls.map((c) => lastText(c.request as ModelRequest)).filter((t) => t.includes("tool_result"));

/** A request, and the agent's turn on it: asked while an earlier one waits, it is another run. */
async function ask(channelId = f.general.id, body = "@dev publique o site") {
  await post(body, channelId);
  await drainOutbox(f.db, f.handlers);
}

/** `times` requests in the channel, each one's question left open. */
async function asked(times: number, input: Record<string, unknown> = {}) {
  f = await setup({ askUser: true, reply: asks(input) });
  for (let i = 0; i < times; i++) await ask();
  expect(await statuses()).toEqual(Array(times).fill("open"));
}

describe("the same question asked again", () => {
  test("piles up one card per run; one answer closes them all, and each run goes on knowing where it came from", async () => {
    await asked(3);
    const events = f.listen(f.general.id);
    const [first, second, third] = await questions();
    const view = await answer(second?.id, { choice: "staging" });
    expect(view).toMatchObject({ id: second?.id, status: "answered", answer: "staging" });
    for (const q of await questions())
      expect(q).toMatchObject({ status: "answered", answer: "staging", answeredByUserId: f.owner.id });
    const cards = await f.db.select().from(schema.messages);
    const metaOf = (id: string | null | undefined) => cards.find((m) => m.id === id)?.meta;
    expect(metaOf(first?.messageId)).toMatchObject({
      question: { status: "answered", answer: "staging" },
      answeredWith: second?.id,
    });
    expect(metaOf(second?.messageId)).not.toHaveProperty("answeredWith");
    const waiting = await listNotifications(deps(), f.owner.id, f.org.id, { filter: "waiting" });
    expect(waiting.items.filter((n) => n.kind === "agent_question")).toEqual([]);
    await Bun.sleep(5);
    expect(events.filter((e) => e.type === "question.answered")).toHaveLength(3);

    await drainOutbox(f.db, f.handlers);
    expect((await f.db.select().from(schema.agentRuns)).map((r) => r.status)).toEqual(["done", "done", "done"]);
    expect(heard().filter((t) => t.includes("The person answered: staging"))).toHaveLength(1);
    const others = heard().filter((t) => t.includes("on another card of yours: staging"));
    expect(others).toHaveLength(2);
    for (const t of others) expect(t).toContain("this is no answer and no permission for it");
    expect(third?.id).toBeTruthy();
  });

  test("a routine never piles them up: its work in the background asks nobody", async () => {
    f = await setup({ askUser: true, reply: asks() });
    const routine = await channelRoutine(f);
    await fire(f, routine.id, minutesFromNow(-180), "schedule");
    await drainOutbox(f.db, f.handlers);
    expect(await questions()).toEqual([]);
  });

  test("other words, other choices or another consequence are another question", async () => {
    await asked(5);
    const [one, words, choices, order, notes] = await questions();
    const change = (id: string | undefined, set: Partial<typeof schema.agentQuestions.$inferInsert>) =>
      f.db
        .update(schema.agentQuestions)
        .set(set)
        .where(eq(schema.agentQuestions.id, id ?? ""));
    await change(words?.id, { text: "Qual ambiente? " });
    await change(choices?.id, { choices: ["staging", "production", "local"] });
    await change(order?.id, { choices: ["production", "staging"] });
    await change(notes?.id, { choiceNotes: [{ choice: "staging", consequence: "Apaga os dados de teste." }] });
    await answer(one?.id, { choice: "staging" });
    expect(await statuses()).toEqual(["answered", "open", "open", "open", "open"]);
  });

  test("words of their own, a skip and 'I don't understand' close that card alone", async () => {
    await asked(5);
    const [text, both, skipped, unclear] = await questions();
    await answer(text?.id, { text: "o de sempre" });
    await answer(both?.id, { choice: "staging", text: "só hoje" });
    await dismissQuestion(deps(), f.owner.id, f.org.id, skipped?.id ?? "");
    await explainQuestion(deps(), f.owner.id, f.org.id, unclear?.id ?? "");
    expect(await statuses()).toEqual(["answered", "answered", "dismissed", "unclear", "open"]);
  });

  test("another agent's, someone else's and an expired one stay as they are", async () => {
    await asked(4);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops" },
      { model: "claude-sonnet-5-5" },
    );
    const [one, others, theirs, late] = await questions();
    const change = (id: string | undefined, set: Partial<typeof schema.agentQuestions.$inferInsert>) =>
      f.db
        .update(schema.agentQuestions)
        .set(set)
        .where(eq(schema.agentQuestions.id, id ?? ""));
    await change(others?.id, { agentId: ops.id });
    await change(theirs?.id, { requestedForUserId: bia.id });
    await change(late?.id, { expiresAt: minutesFromNow(-1) });
    await answer(one?.id, { choice: "staging" });
    expect(await statuses()).toEqual(["answered", "open", "open", "open"]);
  });

  test("a pending approval of the same agent is never touched", async () => {
    await asked(2);
    const [one, two] = await questions();
    const [approval] = await f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        runId: two?.runId ?? "",
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: two?.messageId ?? "",
        toolUseId: "tu_1",
        tool: "github_merge",
        scope: "github:write",
        params: {},
        actionHash: "h",
        title: "Qual ambiente?",
        expiresAt: minutesFromNow(600),
      })
      .returning();
    await answer(one?.id, { choice: "staging" });
    const [after] = await f.db
      .select()
      .from(schema.approvals)
      .where(eq(schema.approvals.id, approval?.id ?? ""));
    expect(after).toEqual(approval as typeof after);
  });
});

describe("where the answer shows", () => {
  /** The same question open in the channel, in a private one and in the owner's DM with the agent. */
  async function everywhere() {
    f = await setup({ askUser: true, reply: asks() });
    const board = await createChannel(f.db, f.owner.id, f.org.id, { name: "board", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, board.id, { agentId: f.agent.id });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await ask();
    await ask(board.id);
    await ask(dm.id, "publique o site");
    const all = await questions();
    const at = (channelId: string) => all.find((q) => q.channelId === channelId)?.id;
    expect(all).toHaveLength(3);
    const open = async () => (await questions()).filter((q) => q.status === "open").map((q) => q.channelId);
    return { board, dm, at, open };
  }

  test("from a channel: the person's own DM with the agent closes too, another channel doesn't", async () => {
    const { board, at, open } = await everywhere();
    await answer(at(f.general.id), { choice: "staging" });
    expect(await open()).toEqual([board.id]);
  });

  test("from the DM or a private channel nothing goes to a channel others read", async () => {
    const { board, dm, at, open } = await everywhere();
    await answer(at(dm.id), { choice: "production" });
    expect((await open()).sort()).toEqual([f.general.id, board.id].sort());
    await answer(at(board.id), { choice: "production" });
    expect(await open()).toEqual([f.general.id]);
    const shown = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, f.general.id));
    expect(JSON.stringify(shown.map((m) => m.meta.question))).not.toContain('"answer":"production"');
  });

  test("another person's DM with the agent keeps its card", async () => {
    const { at, open, dm } = await everywhere();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    await f.db.update(schema.agentQuestions).set({ requestedForUserId: null });
    await answer(at(f.general.id), { choice: "staging" }, bia.id);
    expect(await open()).toContain(dm.id);
  });
});
