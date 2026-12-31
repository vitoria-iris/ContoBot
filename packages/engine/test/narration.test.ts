import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import type { ModelRequest } from "@contobot/providers";
import { drainOutbox, listMessages, postPersonMessage, type ToolSource } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

/** A built-in-like tool every agent may call (no scope), counting its calls. */
function envTool() {
  let calls = 0;
  const source: ToolSource = {
    name: "env",
    tools: async () => [
      {
        name: "check_env",
        description: "Check the environment",
        scope: "",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          calls++;
          return { content: calls === 1 ? "go: not found" : "gcc: not found" };
        },
      },
    ],
  };
  return { source, calls: () => calls };
}

const turns = (req: ModelRequest) => req.messages.filter((m) => m.role === "assistant").length;

/** An answer past `WORKING_TEXT_MAX`: read as the answer before its turn ends. */
const LONG = "Não dá para compilar aqui: faltam Go e gcc no computador. ".repeat(6);

test("a 3-call tool loop: working text streams live, clears on tool start and moves to the steps; the answer is posted whole", async () => {
  const env = envTool();
  f = await setup({
    toolSources: [env.source],
    reply: (req) => {
      const n = turns(req);
      if (n === 0)
        return { chunks: ["Começo verificando ", "o ambiente."], toolUses: [{ name: "check_env", input: {} }] };
      if (n === 1)
        return {
          chunks: ["Go não está instalado. ", "Vou tentar o compilador C."],
          toolUses: [{ name: "check_env", input: {} }],
        };
      return { chunks: [LONG, "Instale os dois."] };
    },
  });
  const events = f.listen(f.general.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev compila o projeto",
  });
  await drainOutbox(f.db, f.handlers);
  expect(env.calls()).toBe(2);

  // The message holds only the final answer, whole.
  const timeline = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
  expect(timeline.map((m) => m.body)).toEqual(["@dev compila o projeto", `${LONG}Instale os dois.`.trim()]);

  // Each call's step line (`said`, ADR 0121) keeps the first sentence written before it.
  const said = events.flatMap((e) => ("said" in e && e.said ? [e.said] : []));
  expect(said).toEqual(["Começo verificando o ambiente", "Go não está instalado"]);

  // Tucano-style immediate streaming (docs/adr/doug-0257): each stretch streams live on `agent.draft`,
  // clears on tool start (`at: 0, text: ""`), and ends with the exact words the final message posts.
  expect(events.some((e) => e.type === "agent.typing")).toBe(true);
  let drafted = "";
  for (const event of events) {
    if (event.type !== "agent.draft") continue;
    const e = event as unknown as { at: number; text: string };
    if (e.at >= 0) drafted = drafted.slice(0, e.at) + e.text;
  }
  expect(drafted.trim()).toBe(`${LONG}Instale os dois.`.trim());

  // Steps: the model calls keep the narration, for the run's activity.
  const [run] = await f.db.select().from(schema.agentRuns);
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  const calls = steps
    .filter((s) => s.kind === "model_call")
    .sort((a, b) => a.seq - b.seq)
    .map((s) => (s.data as { narration?: string }).narration ?? null);
  expect(calls).toEqual(["Começo verificando o ambiente.", "Go não está instalado. Vou tentar o compilador C.", null]);
});

test("a short answer streams live on agent.draft and posts whole in its message", async () => {
  f = await setup({ reply: () => ({ chunks: ["Tudo ", "certo."] }) });
  const events = f.listen(f.general.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, f.handlers);
  const reply = events.find(
    (e) =>
      e.type === "message.created" &&
      (e as { message?: { author: { type: string } } }).message?.author.type === "agent",
  );
  expect(reply).toMatchObject({ message: { body: "Tudo certo." } });
  let drafted = "";
  for (const event of events) {
    if (event.type !== "agent.draft") continue;
    const e = event as unknown as { at: number; text: string };
    if (e.at >= 0) drafted = drafted.slice(0, e.at) + e.text;
  }
  expect(drafted.trim()).toBe("Tudo certo.");
});

test("NO_REPLY sentinel never flashes live on agent.draft", async () => {
  f = await setup({ reply: () => ({ chunks: ["NO", "_REPLY"] }) });
  const events = f.listen(f.general.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev ok" });
  await drainOutbox(f.db, f.handlers);
  expect(events.filter((e) => e.type === "agent.draft")).toEqual([]);
});

test("ephemeral reasoning streams on agent.thought, masks secrets, and resets before the reply", async () => {
  f = await setup({
    reply: () => ({
      thinkingChunks: ["Analisando o pedido com ", "token sk-secret1234567890abcdef"],
      chunks: ["Pronto."],
    }),
  });
  const events = f.listen(f.general.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev pensa" });
  await drainOutbox(f.db, f.handlers);
  const thoughts = events.filter((e) => e.type === "agent.thought") as unknown as {
    text: string;
    reset?: true;
  }[];
  expect(thoughts.length).toBeGreaterThanOrEqual(2);
  const joined = thoughts.map((t) => t.text).join("");
  expect(joined).toContain("Analisando o pedido");
  expect(joined).not.toContain("sk-secret1234567890abcdef");
  expect(thoughts.at(-1)?.reset).toBe(true);
});

test("optional _stage is stripped before tool execution and shown on agent.tool", async () => {
  let receivedKeys: string[] = [];
  const source: ToolSource = {
    name: "stage-test",
    tools: async () => [
      {
        name: "strict_check",
        description: "Strict schema tool",
        scope: "",
        inputSchema: {
          type: "object",
          properties: { target: { type: "string" } },
          required: ["target"],
          additionalProperties: false,
        },
        async execute(input) {
          receivedKeys = Object.keys(input as Record<string, unknown>);
          return { content: "ok" };
        },
      },
    ],
  };
  f = await setup({
    toolSources: [source],
    reply: (req) =>
      turns(req) === 0
        ? {
            chunks: [],
            toolUses: [{ name: "strict_check", input: { target: "api", _stage: "Verificando a API." } }],
          }
        : { chunks: ["Tudo certo."] },
  });
  const events = f.listen(f.general.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev verifica",
  });
  await drainOutbox(f.db, f.handlers);
  expect(receivedKeys).toEqual(["target"]);
  const startTool = events.find(
    (e) => e.type === "agent.tool" && (e as { tool?: string | null }).tool === "strict_check",
  ) as { said?: string; own?: true } | undefined;
  expect(startTool?.said).toBe("Verificando a API");
  expect(startTool?.own).toBe(true);
});

test("a final call with no text closes with the last narration instead of an empty reply", async () => {
  const env = envTool();
  f = await setup({
    toolSources: [env.source],
    reply: (req) =>
      turns(req) === 0
        ? { chunks: ["Instalando e testando."], toolUses: [{ name: "check_env", input: {} }] }
        : { chunks: [] },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev prepara o ambiente",
  });
  await drainOutbox(f.db, f.handlers);
  const timeline = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
  expect(timeline.at(-1)?.body).toBe("Instalando e testando.");
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
});
