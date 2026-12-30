import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import { ProviderError, systemText, textOf } from "@contobot/providers";
import { addChannelMember, createChannel } from "../src/channels";
import { UNPOSTED_NUDGE } from "../src/continuation";
import { UNPOSTED_ASK } from "../src/hand-off";
import { answerQuestion } from "../src/questions";
import { closeWorlds, type Script, type Turn, type World, world } from "./autonomy/harness";
import { assertInvariants } from "./autonomy/invariants";

// The turn-end controller (ADR 0097, addendum 2026-11-10) never loses a reply it held back, and never nudges a promise
// something already keeps. On the autonomy harness: the real engine, the fake provider, scripted judgments.

afterEach(closeWorlds);

const nudges = async (w: World, kind: string) =>
  (await w.steps((await w.runs()).map((r) => r.id))).filter((s) => s.data.nudged === kind).length;

/** The messages each model call of `handle` read, in order. */
const requestsOf = (w: World, handle: string) =>
  w.f.provider.calls
    .filter((c) => new RegExp(`You are [^\\n]*? \\(@${handle}\\)`).test(systemText(c.request.system)))
    .map((c) => c.request.messages);

/** A first turn that calls a tool: the run tried something before the reply the judge reads. */
const LOOKED = { calls: [{ name: "remember", input: { content: "Vendas são lidas no Stripe.", kind: "fact" } }] };

describe("a reply held back as untried", () => {
  const SALES =
    "Vendas de novembro no Stripe: R$ 48.200 brutos em 312 cobranças, R$ 1.150 em reembolsos, R$ 47.050 líquidos. A API não separa por produto.";
  const NOTHING_TO_ADD = "Sem nada a acrescentar: a consulta já foi respondida acima.";
  /** The complete answer read as a give-up, the false positive this guards against; anything else is done. */
  const salesUntried = (s: Record<string, unknown>) =>
    String(s.reply).startsWith("Vendas de novembro") ? "untried" : "done";

  test("a follow-up's answer, then a pass after the nudge: the answer is posted once", async () => {
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: salesUntried },
      script: {
        rui: [
          {
            calls: [
              {
                name: "follow_up",
                input: { minutes: 3, note: "Mandar os números da consulta de vendas do Stripe.", about: "as vendas" },
              },
            ],
          },
          { text: "A consulta do Stripe ainda está processando; volto em uns 3 minutos." },
          LOOKED,
          { text: SALES },
          { text: NOTHING_TO_ADD, calls: [{ name: "pass", input: { reason: "" } }] },
        ],
      },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    await w.advance(4);
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([
      "A consulta do Stripe ainda está processando; volto em uns 3 minutos.",
      SALES,
    ]);
    expect(await nudges(w, "untried")).toBe(1);
    // The turn after the nudge read its draft as unseen.
    const after = requestsOf(w, "rui").at(-1) ?? [];
    expect(textOf(after.at(-2)?.content ?? "")).toBe(SALES);
    expect(textOf(after.at(-1)?.content ?? "")).toContain("Not posted yet: nobody has seen your reply above.");
    const back = (await w.runs("rui"))[1];
    expect(back?.status).toBe("done");
    expect((back?.transcript as { held?: string } | undefined)?.held).toBeUndefined();
    await assertInvariants(w);
  });

  test("'nothing to add' from a run that must answer: the held answer goes out instead", async () => {
    const w = await world({
      agents: ["rui"],
      judge: {
        followThrough: salesUntried,
        heldReply: (s) => (String(s.reply).startsWith("Sem nada") ? "held" : "reply"),
      },
      script: { rui: [LOOKED, { text: SALES }, { text: NOTHING_TO_ADD }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([SALES]);
    const [read] = w.judgedAs("held_reply");
    expect(read?.state).toMatchObject({ held: SALES, reply: NOTHING_TO_ADD });
    // The held answer was judged already: the turn that added nothing isn't judged again.
    expect(w.judgedAs("follow_through")).toHaveLength(1);
    await assertInvariants(w);
  });

  test("a reply that builds on the held answer goes out with it", async () => {
    const more = "Conferi também: nenhum reembolso pendente.";
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: salesUntried, heldReply: () => "both" },
      script: { rui: [LOOKED, { text: SALES }, { text: more }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([`${SALES}\n\n${more}`]);
    await assertInvariants(w);
  });
});

describe("a promise something already keeps", () => {
  const printPromise = (s: Record<string, unknown>) =>
    /mando o print|volto/.test(String(s.reply)) ? "continue" : "done";

  test("a follow-up set earlier: no nudge and no second status", async () => {
    const w = await world({
      agents: ["otto"],
      judge: { followThrough: printPromise },
      script: {
        otto: [
          { calls: [{ name: "follow_up", input: { minutes: 15, note: "Mandar o print do app.", about: "o print" } }] },
          { text: "O app ainda está abrindo; volto às 22:05 com o print." },
          { text: "Assim que o app abrir, mando o print aqui." },
          { text: "Ainda na fila: por volta das 22:06 eu volto." },
        ],
      },
    });
    await w.say("@otto manda um print do app");
    await w.settle();
    await w.say("@otto e o print?");
    await w.settle();
    expect(await nudges(w, "promise")).toBe(0);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([
      "O app ainda está abrindo; volto às 22:05 com o print.",
      "Assim que o app abrir, mando o print aqui.",
    ]);
    const second = (await w.runs("otto"))[1];
    expect((second?.transcript as { followThroughVerdict?: string } | undefined)?.followThroughVerdict).toBe("waiting");
    await assertInvariants(w);
  });

  test("its long work running in that thread: no nudge and no second status", async () => {
    const w = await world({
      agents: ["otto"],
      judge: { followThrough: printPromise },
      script: {
        otto: [{ text: "Assim que o app abrir, mando o print aqui." }, { text: "Ainda na fila: volto já." }],
      },
    });
    const anchor = await w.past("@otto", "Vou cuidar do print do app em segundo plano.", 5);
    await w.db.insert(schema.agentWorks).values({
      orgId: w.org.id,
      agentId: w.agents.otto?.id ?? "",
      channelId: w.channelId,
      anchorMessageId: anchor.id,
      title: "Print do app",
      ownThread: true,
      how: "agent",
      lastUpdateAt: new Date(),
      status: "live",
    });
    await w.say("@otto e o print?", { threadId: anchor.id });
    await w.settle();
    expect(await nudges(w, "promise")).toBe(0);
    expect((await w.posts("otto")).map((p) => p.body)).toEqual([
      "Vou cuidar do print do app em segundo plano.",
      "Assim que o app abrir, mando o print aqui.",
    ]);
    await assertInvariants(w);
  });
});

describe("asking people to approve what they can't see", () => {
  const WHY = "O plano da campanha precisa do seu ok antes de qualquer envio aos clientes.";
  const PLAN =
    "Plano da campanha: semana 1, e-mail aos clientes ativos; semana 2, post no blog e nas redes; semana 3, desconto de 10% para quem não abriu. Aprova?";

  test("a reply that only points to its own notes is held, and the plan goes out whole in its place", async () => {
    const w = await world({
      agents: ["ada"],
      judge: { followThrough: (s) => (String(s.reply).startsWith("Plano da") ? "done" : "unposted") },
      script: { ada: [{ text: "Montei o plano da campanha nas minhas notas: aprova?" }, { text: PLAN }] },
    });
    await w.say("@ada monta o plano da campanha de dezembro e me traz pra aprovar");
    await w.settle();
    expect((await w.posts("ada")).map((p) => p.body)).toEqual([PLAN]);
    expect(await nudges(w, "unposted")).toBe(1);
    const nudged = requestsOf(w, "ada").at(-1) ?? [];
    expect(textOf(nudged.at(-1)?.content ?? "")).toContain(UNPOSTED_NUDGE);
    await assertInvariants(w);
  });

  test("a question card that only names the plan is asked once more, after the plan is posted", async () => {
    const w = await world({
      agents: ["ada"],
      judge: { ask: (s) => (String(s.reply ?? "").includes("semana 1") ? "person" : "unposted") },
      script: {
        ada: [
          { calls: [{ name: "ask_user", input: { question: "Aprova o plano da campanha que montei?", why: WHY } }] },
          { text: PLAN, calls: [{ name: "ask_user", input: { question: "Posso seguir com esse plano?", why: WHY } }] },
        ],
      },
    });
    await w.say("@ada monta o plano da campanha de dezembro e me traz pra aprovar");
    await w.settle();
    const results = (await w.steps((await w.runs("ada")).map((r) => r.id))).filter((s) => s.kind === "tool_result");
    expect(results.some((s) => String(s.data.content).includes(UNPOSTED_ASK))).toBe(true);
    const questions = await w.f.db.select().from(schema.agentQuestions);
    expect(questions.map((q) => q.text)).toEqual(["Posso seguir com esse plano?"]);
    await assertInvariants(w);
  });
});

describe("a reply judged untried before any tool call is held while the run tries again", () => {
  const GIVE_UP = "Não tenho como consultar o Stripe daqui.";
  const ANSWER = "Vendas de novembro no Stripe: R$ 47.050 líquidos.";
  const giveUpUntried = (s: Record<string, unknown>) => (s.reply === GIVE_UP ? "untried" : "done");

  test("the retry calls a tool and answers: only the answer is posted", async () => {
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: giveUpUntried, heldReply: () => "both" },
      script: { rui: [{ text: GIVE_UP }, LOOKED, { text: ANSWER }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([ANSWER]);
    expect(await nudges(w, "untried")).toBe(1);
    // The turn after the nudge read its reply as unseen.
    const nudged = requestsOf(w, "rui")[1] ?? [];
    expect(textOf(nudged.at(-1)?.content ?? "")).toContain("Not posted yet: nobody has seen your reply above.");
    await assertInvariants(w);
  });

  test("the retry calls a tool but adds nothing: the held reply is posted, not its 'nothing to add'", async () => {
    const NOTHING = "Nada a acrescentar ao que disse acima.";
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: giveUpUntried, heldReply: (s) => (s.reply === NOTHING ? "held" : "both") },
      script: { rui: [{ text: GIVE_UP }, LOOKED, { text: NOTHING }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([GIVE_UP]);
    await assertInvariants(w);
  });

  test("the retry does nothing more: the held reply is posted once", async () => {
    const w = await world({
      agents: ["rui"],
      judge: { followThrough: giveUpUntried },
      script: { rui: [{ text: GIVE_UP }, { text: GIVE_UP }] },
    });
    await w.say("@rui quanto vendemos em novembro no Stripe?");
    await w.settle();
    expect((await w.posts("rui")).map((p) => p.body)).toEqual([GIVE_UP]);
    expect(await nudges(w, "untried")).toBe(1);
    await assertInvariants(w);
  });
});

describe("a promise it is sent to keep", () => {
  describe("worked on and ended without a word", () => {
    const FIRST = "A exportação do Sul saiu; agora rodo a do Norte e te mando os totais.";
    const NOTHING_MORE = "Está tudo na mensagem acima.";
    const REPORT = "Totais: Sul, 120 linhas; Norte, 80 linhas.";
    const MORE = { calls: [{ name: "remember", input: { content: "O Norte fecha às quintas.", kind: "fact" } }] };
    const FOLLOW = {
      calls: [{ name: "follow_up", input: { minutes: 15, note: "Ver a exportação do Norte.", about: "o Norte" } }],
    };
    const run = async (otto: Turn[], backup?: string) => {
      const w = await world({
        agents: ["otto"],
        judge: {
          followThrough: (s) => (s.reply === FIRST ? "continue" : "done"),
        },
        script: { otto },
      });
      if (backup)
        await w.db
          .update(schema.agents)
          .set({ backupModels: [{ model: backup }] })
          .where(eq(schema.agents.id, w.agents.otto?.id ?? ""));
      await w.say("@otto exporta o Sul e o Norte e me diz os totais");
      await w.settle();
      return w;
    };
    const ended = async (w: World) => (await w.runs()).slice(0, 1).flatMap((r) => [r.status, r.error]);
    const posts = async (w: World) => (await w.posts("otto")).map((p) => p.body);
    /** What the model call `n` (from the end) was told last. */
    const told = (w: World, n: number) => textOf(requestsOf(w, "otto").at(n)?.at(-1)?.content ?? "");

    test("it is asked once for the answer, which goes out below the promise", async () => {
      const w = await run([LOOKED, { text: FIRST }, MORE, { text: "" }, { text: REPORT }]);
      expect(await posts(w)).toEqual([FIRST, REPORT]);
      expect([await nudges(w, "promise"), await nudges(w, "owed")]).toEqual([1, 1]);
      expect(told(w, -1)).toContain(FIRST);
      expect((await w.runs())[0]?.status).toBe("done");
      await assertInvariants(w);
    });

    test("with both nudges spent on a promise it only repeated, it is still asked", async () => {
      const w = await run([LOOKED, { text: FIRST }, MORE, { text: FIRST }, { text: "" }, { text: REPORT }]);
      expect(await posts(w)).toEqual([FIRST, REPORT]);
      expect([await nudges(w, "promise"), await nudges(w, "owed")]).toEqual([2, 1]);
      // Its repeated words were dropped: it is never told that people read them, nor that it may end without any text.
      expect(told(w, -2)).toStartWith("Not posted: what you just wrote adds nothing");
      expect(told(w, -2)).toContain(FIRST);
      expect(told(w, -2)).not.toContain("end your turn without any text");
      await assertInvariants(w);
    });

    test("still nothing: the run failed, never done with only the promise", async () => {
      const w = await run([LOOKED, { text: FIRST }, MORE, { text: "" }, { text: "" }]);
      expect(await posts(w)).toEqual([FIRST]);
      expect((await w.runs())[0]).toMatchObject({ status: "failed", error: "empty_reply" });
      expect(await nudges(w, "owed")).toBe(1);
    });

    test("asked, it says its message already gives everything in one line, and it is done", async () => {
      const w = await run([LOOKED, { text: FIRST }, MORE, { text: "" }, { text: NOTHING_MORE }]);
      expect(await posts(w)).toEqual([FIRST, NOTHING_MORE]);
      expect((await w.runs())[0]?.status).toBe("done");
      await assertInvariants(w);
    });

    describe("its key runs out of credit after that work", () => {
      const BACKUP = "claude-haiku-5-5";
      const NO_CREDIT = { error: new ProviderError("Insufficient credits", false, 402) };
      const models = (w: World) => w.f.provider.calls.map((c) => c.request.model).filter((m) => m === BACKUP).length;
      const worked = async (w: World) => (await w.calls("otto")).map((c) => c.name);

      test("the backup is asked once for the answer, and nothing already done runs again", async () => {
        const w = await run([LOOKED, { text: FIRST }, MORE, NO_CREDIT, { text: "" }, { text: REPORT }], BACKUP);
        expect(models(w)).toBe(2);
        expect(await posts(w)).toEqual([FIRST, REPORT]);
        expect(await nudges(w, "owed")).toBe(1);
        expect(await worked(w)).toEqual(["remember", "remember"]);
        expect(await ended(w)).toEqual(["done", null]);
        await assertInvariants(w);
      });

      test("the backup says nothing either: the run failed on the empty reply, and nothing runs again", async () => {
        const w = await run([LOOKED, { text: FIRST }, MORE, NO_CREDIT, { text: "" }, { text: "" }], BACKUP);
        expect(models(w)).toBe(2);
        expect(await posts(w)).toEqual([FIRST]);
        expect(await worked(w)).toEqual(["remember", "remember"]);
        expect(await ended(w)).toEqual(["failed", "empty_reply"]);
      });

      test("no backup: the run failed for the credit, never as an empty reply", async () => {
        const w = await run([LOOKED, { text: FIRST }, MORE, NO_CREDIT]);
        expect(await posts(w)).toEqual([FIRST]);
        expect(await worked(w)).toEqual(["remember", "remember"]);
        const [status, error] = await ended(w);
        expect(status).toBe("failed");
        expect(error).toContain("no_credit");
      });
    });

    test("a follow-up brings it back: nothing is asked", async () => {
      const w = await run([LOOKED, { text: FIRST }, FOLLOW, { text: "" }]);
      expect(await posts(w)).toEqual([FIRST]);
      expect(await nudges(w, "owed")).toBe(0);
      expect((await w.runs())[0]?.status).toBe("done");
      await assertInvariants(w);
    });

    test("no work since the promise: it read that its reply may be enough, and ends", async () => {
      const w = await run([LOOKED, { text: FIRST }, { text: "" }]);
      expect(await posts(w)).toEqual([FIRST]);
      expect(await nudges(w, "owed")).toBe(0);
      expect((await w.runs())[0]?.status).toBe("done");
      await assertInvariants(w);
    });

    test("a pass refused because a person wrote meanwhile is no work: nothing is asked", async () => {
      const w = await world({
        agents: ["otto"],
        judge: { followThrough: (s) => (s.reply === FIRST ? "continue" : "done") },
        route: { "alguém exporta o Sul e o Norte?": { needs: 0.95, scores: { otto: 0.95 } } },
        script: {
          otto: ({ n }) =>
            [
              { ...LOOKED, hold: n === 1 ? w.say("@otto e me diz os totais") : undefined },
              { text: FIRST },
              { calls: [{ name: "pass", input: { reason: "" } }] },
              { text: "" },
            ][n - 1],
        },
      });
      await w.say("alguém exporta o Sul e o Norte?");
      await w.settle();
      const [pass] = (await w.calls("otto")).filter((c) => c.name === "pass");
      expect(pass).toMatchObject({ isError: true });
      expect(pass?.result).toContain("You were addressed directly");
      expect(await posts(w)).toEqual([FIRST]);
      expect(await nudges(w, "owed")).toBe(0);
      expect((await w.runs())[0]?.status).toBe("done");
      await assertInvariants(w);
    });

    test("a person's no to what it asked clears the promise: its silence is no failure", async () => {
      const ASKS = {
        calls: [
          {
            name: "ask_user",
            input: {
              question: "Posso exportar o Norte com os clientes inativos?",
              why: "A planilha do Norte mistura ativos e inativos, e o total muda.",
              choices: ["Pode", "Não, deixa quieto"],
            },
          },
        ],
      };
      const w = await run([LOOKED, { text: FIRST }, ASKS, { text: "" }, { text: "" }]);
      const [question] = await w.db.select().from(schema.agentQuestions);
      await answerQuestion({ db: w.db, pubsub: w.f.pubsub }, w.owner.id, w.org.id, question?.id ?? "", {
        choice: "Não, deixa quieto",
      });
      await w.settle();
      expect(await nudges(w, "owed")).toBe(0);
      expect(await ended(w)).toEqual(["done", null]);
      await assertInvariants(w);
    });

    describe("what it did shows somewhere else", () => {
      const ELSEWHERE = {
        calls: [{ name: "post_message", input: { channel: "vendas", text: "Totais: Sul 120, Norte 80." } }],
      };
      const REMINDS = {
        calls: [
          {
            name: "schedule_reminder",
            input: { when: "amanhã às 9h", said: "amanhã às 9h", message: "Conferir o Norte." },
          },
        ],
      };
      const ran = async (otto: Turn[]) => {
        const w = await world({
          agents: ["otto"],
          judge: { followThrough: (s) => (s.reply === FIRST ? "continue" : "done") },
          script: { otto },
        });
        await w.grant("otto", ["schedule:write"]);
        const vendas = await createChannel(w.db, w.owner.id, w.org.id, { name: "vendas" });
        await addChannelMember(w.db, w.owner.id, w.org.id, vendas.id, { agentId: w.agents.otto?.id ?? "" });
        await w.say("@otto exporta o Sul e o Norte e me diz os totais; me lembra do Norte amanhã às 9h");
        await w.settle();
        return w;
      };

      for (const [what, call] of [
        ["a post in another channel", ELSEWHERE],
        ["a reminder it set", REMINDS],
      ] as const) {
        test(`${what}: it is asked to say so once, and its silence is no failure`, async () => {
          const w = await ran([LOOKED, { text: FIRST }, call, { text: "" }, { text: "" }]);
          expect((await w.calls("otto")).at(-1)).toMatchObject({ name: call.calls[0]?.name, isError: false });
          expect(await nudges(w, "owed")).toBe(1);
          expect(await ended(w)).toEqual(["done", null]);
          await assertInvariants(w);
        });

        test(`${what} before the promise says nothing of the work after it: still the run failed`, async () => {
          const w = await ran([call, { text: FIRST }, MORE, { text: "" }, { text: "" }]);
          expect(await ended(w)).toEqual(["failed", "empty_reply"]);
        });
      }
    });
  });
});

describe("a promise held for its wording, worked on and ended without a word", () => {
  // It names a tool of its own (`toolsNamed`): held to be written again, and nobody has read it.
  const PROMISE = "A exportação do Sul saiu; agora rodo a do Norte com `follow_up` e mando os totais.";
  const REPORT = "Totais: Sul, 120 linhas; Norte, 80 linhas.";
  const MORE = { calls: [{ name: "remember", input: { content: "O Norte fecha às quintas.", kind: "fact" } }] };
  const run = async (rui: Turn[] | ((w: () => World) => Script), grant: string[] = []) => {
    const w: World = await world({
      agents: ["rui"],
      judge: { followThrough: (s) => (s.reply === PROMISE ? "continue" : "done") },
      script: { rui: typeof rui === "function" ? rui(() => w) : rui },
    });
    if (grant.length > 0) await w.grant("rui", grant);
    await w.say("@rui exporta o Sul e o Norte e me diz os totais");
    await w.settle();
    return w;
  };
  const bodies = async (w: World) => (await w.posts("rui")).map((p) => p.body);

  test("it is asked once for the answer, told that nobody read the promise", async () => {
    const w = await run([LOOKED, { text: PROMISE }, MORE, { text: "" }, { text: REPORT }]);
    expect(await bodies(w)).toEqual([REPORT]);
    expect([await nudges(w, "tool_names"), await nudges(w, "owed")]).toEqual([1, 1]);
    const told = textOf(requestsOf(w, "rui").at(-1)?.at(-1)?.content ?? "");
    expect(told).toContain("Nobody has read what you wrote last");
    expect(told).toContain(PROMISE);
    await assertInvariants(w);
  });

  test("still nothing: it failed, and the promise is never sent as its answer", async () => {
    const w = await run([LOOKED, { text: PROMISE }, MORE, { text: "" }, { text: "" }]);
    expect(await bodies(w)).not.toContain(PROMISE);
    expect((await w.runs()).map((r) => [r.status, r.error])).toEqual([["failed", "empty_reply"]]);
    expect(await nudges(w, "owed")).toBe(1);
  });

  test("still nothing, but it changed something: its receipts go out, not its promise", async () => {
    const issue = { calls: [{ name: "create_issue", input: { title: "Exportação do Norte" } }] };
    const w = await run([LOOKED, { text: PROMISE }, issue, { text: "" }, { text: "" }], ["issues:write"]);
    const posts = await w.posts("rui");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).not.toBe(PROMISE);
    expect((await w.runs()).map((r) => [r.status, r.error])).toEqual([["done", null]]);
  });

  test("a person writes while it works past it: that promise is no answer to them either", async () => {
    const w = await run((world) => ({ n }) => {
      if (n === 1) return LOOKED;
      if (n === 2) return { text: PROMISE };
      if (n === 3) return { ...MORE, hold: world().say("@rui e o do Leste?") };
      return { text: n === 4 ? "" : REPORT };
    });
    expect(await w.runs("rui")).toHaveLength(1);
    expect(await bodies(w)).toEqual([REPORT]);
    expect(await nudges(w, "owed")).toBe(1);
  });

  test("no work since the promise: it goes out as it is, as before", async () => {
    const w = await run([LOOKED, { text: PROMISE }, { text: "" }]);
    expect(await bodies(w)).toEqual([PROMISE]);
    expect(await nudges(w, "owed")).toBe(0);
    await assertInvariants(w);
  });

  test("it posted in another channel and wrote nothing here: the promise is no answer, it failed", async () => {
    const elsewhere = {
      calls: [{ name: "post_message", input: { channel: "vendas", text: "Totais: Sul 120, Norte 80." } }],
    };
    const w: World = await world({
      agents: ["rui"],
      judge: { followThrough: (s) => (s.reply === PROMISE ? "continue" : "done") },
      script: { rui: [LOOKED, { text: PROMISE }, elsewhere, { text: "" }, { text: "" }] },
    });
    const vendas = await createChannel(w.db, w.owner.id, w.org.id, { name: "vendas" });
    await addChannelMember(w.db, w.owner.id, w.org.id, vendas.id, { agentId: w.agents.rui?.id ?? "" });
    await w.say("@rui exporta o Sul e o Norte e me diz os totais");
    await w.settle();
    expect((await w.calls("rui")).at(-1)).toMatchObject({ name: "post_message", isError: false });
    expect(await bodies(w)).not.toContain(PROMISE);
    expect((await w.runs()).map((r) => [r.status, r.error])).toContainEqual(["failed", "empty_reply"]);
  });
});
