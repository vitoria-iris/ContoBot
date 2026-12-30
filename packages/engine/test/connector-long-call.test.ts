import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from "bun:test";
import { CONNECTOR_CALL_TIMEOUT_MS, TOOL_CALL_TIMEOUT_MS } from "@contobot/adapters/call-time";
import { schema } from "@contobot/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  acceptCustomSuggestion,
  type CustomDeps,
  cancelRun,
  connectCustomServer,
  createConnectorToolSource,
  createToolGateway,
  drainOutbox,
  listMessages,
  postPersonMessage,
  type ToolContext,
  type ToolSource,
} from "../src";
import { SHUTDOWN_REASON } from "../src/cancel";
import { connectOverHttp, type McpConnect, mcpSessionOver } from "../src/connectors/mcp";
import { allowPrivateOutbound } from "../src/net-guard";
import { type Fixture, setup } from "./fixtures";

/**
 * A connected service's slow tool call: it may take `CONNECTOR_CALL_TIMEOUT_MS`, Stop cancels it at the server, and
 * nothing it answers afterwards reaches the stopped run.
 */

beforeAll(() => allowPrivateOutbound());
afterAll(() => allowPrivateOutbound(false));

let f: Fixture | undefined;
const stops: (() => unknown)[] = [];
afterEach(async () => {
  jest.useRealTimers();
  for (const stop of stops.splice(0)) await stop();
  const current = f;
  f = undefined;
  await current?.close();
});

const OBJECT = { type: "object", properties: { id: { type: "number" } } };
const TOOL = { name: "slow_report", description: "A slow report", inputSchema: OBJECT };

/** A server whose one tool answers when `answer` says; `cancelled` once the client's cancel reaches it. */
function slowServer(answer: (signal: AbortSignal) => Promise<void>) {
  const state = { calls: 0, taken: Promise.withResolvers<void>(), cancelled: Promise.withResolvers<void>() };
  const server = () => {
    const made = new Server({ name: "slow", version: "1" }, { capabilities: { tools: {} } });
    made.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ ...TOOL, annotations: { readOnlyHint: true } }] as never,
    }));
    made.setRequestHandler(CallToolRequestSchema, async (_request, extra) => {
      state.calls++;
      extra.signal.addEventListener("abort", () => state.cancelled.resolve());
      state.taken.resolve();
      await answer(extra.signal);
      return { content: [{ type: "text" as const, text: "report ready" }] };
    });
    return made;
  };
  return { state, server };
}

const never = () => new Promise<void>(() => {});

async function inMemory(made: Server) {
  const [client, other] = InMemoryTransport.createLinkedPair();
  await made.connect(other);
  return mcpSessionOver(client);
}

/** Lets the in-memory transport's promise chains run while the clock is fake. */
async function settle() {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

async function advance(ms: number) {
  await settle();
  jest.advanceTimersByTime(ms);
  await settle();
}

describe("how long a tool call may take", () => {
  for (const seconds of [75, 320]) {
    test(`${seconds} s comes back with its result`, async () => {
      jest.useFakeTimers();
      const { server } = slowServer(() => new Promise((done) => setTimeout(done, seconds * 1000)));
      const session = await inMemory(server());
      const call = session.callTool("slow_report", {}, undefined, { timeoutMs: CONNECTOR_CALL_TIMEOUT_MS });
      await advance(seconds * 1000);
      expect(await call).toMatchObject({ content: "report ready", isError: false });
    });
  }

  test("a hung call ends at the ceiling, and the server is told to drop it", async () => {
    jest.useFakeTimers();
    const { server, state } = slowServer(never);
    const session = await inMemory(server());
    const call = session.callTool("slow_report", {}, undefined, { timeoutMs: CONNECTOR_CALL_TIMEOUT_MS });
    const ended = call.then(
      () => "answered",
      (error: Error) => error.message,
    );
    await advance(CONNECTOR_CALL_TIMEOUT_MS);
    expect(await ended).toContain("Request timed out");
    await state.cancelled.promise;
  });

  test("a computer's bridge waits longer than the server does", () => {
    expect(CONNECTOR_CALL_TIMEOUT_MS).toBe(900_000);
    expect(TOOL_CALL_TIMEOUT_MS).toBeGreaterThan(CONNECTOR_CALL_TIMEOUT_MS);
  });
});

/** The slow server over real HTTP, sessionless as many are, or with sessions. */
function overHttp(slow: ReturnType<typeof slowServer>, options: { sessions: boolean; noticed?: () => void }) {
  const held = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      if (req.method === "POST" && (await req.clone().text()).includes('"notifications/cancelled"'))
        options.noticed?.();
      const known = held.get(req.headers.get("mcp-session-id") ?? "");
      if (known) return known.handleRequest(req);
      const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: options.sessions ? () => crypto.randomUUID() : undefined,
        onsessioninitialized: (id) => void held.set(id, transport),
      });
      await slow.server().connect(transport);
      return transport.handleRequest(req);
    },
  });
  stops.push(() => http.stop(true));
  return `http://127.0.0.1:${http.port}/mcp`;
}

/** The slow server connected to a workspace whose `@dev` calls its tool in its first turn. */
async function connected(connect: McpConnect, options: { callTimeoutMs?: number } = {}) {
  let source: ToolSource | undefined;
  const fx = await setup({
    reply: (_req, call: number) =>
      call === 1
        ? { chunks: ["Vou buscar."], toolUses: [{ name: "slow_slow_report", input: { id: 1 } }] }
        : { chunks: ["Pronto."] },
    toolSources: [{ name: "connectors", tools: (ctx) => source?.tools(ctx) ?? Promise.resolve([]) }],
  });
  f = fx;
  const deps: CustomDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
  };
  const res = await connectCustomServer(deps, fx.owner.id, fx.org.id, {
    serverUrl: "https://slow.example.com/mcp",
    apiKey: "key_FAKE_secret_123456",
    label: "Slow",
  });
  if (res.status !== "connected") throw new Error(`expected connected, got ${res.status}`);
  await acceptCustomSuggestion(deps, fx.owner.id, fx.org.id, res.server.id);
  source = createConnectorToolSource({ ...deps, ...options });
  return fx;
}

async function runningCall(fx: Fixture) {
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "@dev busca o relatório",
  });
  return drainOutbox(fx.db, fx.handlers);
}

const stop = async (fx: Fixture) => {
  const [run] = await fx.db.select().from(schema.agentRuns);
  await cancelRun({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, run?.id ?? "");
};

/** Everything a run leaves that a late answer could add to. */
async function traces(fx: Fixture) {
  const [run] = await fx.db.select().from(schema.agentRuns);
  return {
    status: run?.status,
    transcript: run?.transcript,
    steps: await fx.db.select().from(schema.agentRunSteps),
    messages: await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id),
  };
}

describe("Stop while a connected service works", () => {
  for (const sessions of [true, false]) {
    test(`${sessions ? "a stateful" : "a sessionless"} server is told to cancel, and the run ends at once`, async () => {
      const slow = slowServer(never);
      const noticed = Promise.withResolvers<void>();
      const url = overHttp(slow, { sessions, noticed: () => noticed.resolve() });
      const fx = await connected((c, headers) => connectOverHttp({ ...c, serverUrl: url }, headers));
      void slow.state.taken.promise.then(() => stop(fx));
      const started = Date.now();
      await runningCall(fx);
      expect(Date.now() - started).toBeLessThan(8000);
      // The notice arrived: without it the server would go on working. A sessionless server has nothing that ties it
      // to the call inside the SDK; with a session, the call's own signal is aborted.
      await noticed.promise;
      if (sessions) await slow.state.cancelled.promise;
      const after = await traces(fx);
      expect(after.status).toBe("canceled");
      expect(after.messages.at(-1)?.body).toContain("Interrompido por ana");
      expect(fx.provider.calls).toHaveLength(1);
      expect(slow.state.calls).toBe(1);
    }, 30_000);
  }

  test("an answer that comes after Stop changes nothing in the stopped run", async () => {
    const late = Promise.withResolvers<void>();
    const taken = Promise.withResolvers<void>();
    let answered = false;
    // A service that can't be canceled: it ignores the signal and answers anyway.
    const connect: McpConnect = async () => ({
      listTools: async () => [{ ...TOOL, readOnlyHint: true }],
      callTool: async () => {
        taken.resolve();
        await late.promise;
        answered = true;
        return { content: "report ready", isError: false };
      },
      close: async () => {},
    });
    const fx = await connected(connect);
    const events = fx.listen(fx.general.id);
    void taken.promise.then(() => stop(fx));
    await runningCall(fx);
    const before = await traces(fx);
    const seen = events.length;
    expect(before.status).toBe("canceled");

    late.resolve();
    await Bun.sleep(200);
    await drainOutbox(fx.db, fx.handlers);
    expect(answered).toBe(true);
    expect(await traces(fx)).toEqual(before);
    expect(events).toHaveLength(seen);
    expect(JSON.stringify(before)).not.toContain("report ready");
    expect(fx.provider.calls).toHaveLength(1);
  }, 30_000);
});

/** The connected tool called straight through the gateway, with a run's signal. */
async function direct(fx: Fixture, connect: McpConnect, signal?: AbortSignal, callTimeoutMs?: number) {
  const source = createConnectorToolSource({
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
    callTimeoutMs,
  });
  const message = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "x",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: message.id,
      triggerMessageId: message.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  const ctx: ToolContext = {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run?.id ?? "",
    channelId: fx.general.id,
    threadRootId: message.id,
    triggerMessageId: message.id,
    ...(signal ? { signal } : {}),
  };
  const gateway = createToolGateway({ sources: [source] });
  return async () => {
    const out = await gateway.invoke(ctx, { toolUseId: crypto.randomUUID(), name: "slow_slow_report", input: {} });
    if (out.type !== "result") throw new Error(`expected a result, got ${out.type}`);
    return out.output;
  };
}

describe("a call through the tool source", () => {
  test("past its time it ends in a clear error, once, and the next call works", async () => {
    let calls = 0;
    const slow = slowServer(async () => {
      if (++calls === 1) await never();
    });
    const url = overHttp(slow, { sessions: true });
    const connect: McpConnect = (c, headers) => connectOverHttp({ ...c, serverUrl: url }, headers);
    const fx = await connected(connect);
    const call = await direct(fx, connect, undefined, 300);
    const out = await call();
    expect(out.isError).toBe(true);
    expect(out.content).toContain("Slow: the server didn't answer in time.");
    await slow.state.cancelled.promise;
    expect((await call()).content).toContain("report ready");
    expect(slow.state.calls).toBe(2);
  }, 30_000);

  test("a server shutting down doesn't cancel it", async () => {
    const run = new AbortController();
    const slow = slowServer(async () => {
      run.abort(SHUTDOWN_REASON);
      await Bun.sleep(100);
    });
    const url = overHttp(slow, { sessions: true });
    const connect: McpConnect = (c, headers) => connectOverHttp({ ...c, serverUrl: url }, headers);
    const fx = await connected(connect);
    const out = await (await direct(fx, connect, run.signal))();
    expect(out.content).toContain("report ready");
  }, 30_000);

  test("a run already stopped sends nothing", async () => {
    const slow = slowServer(async () => {});
    const url = overHttp(slow, { sessions: true });
    const connect: McpConnect = (c, headers) => connectOverHttp({ ...c, serverUrl: url }, headers);
    const fx = await connected(connect);
    const run = new AbortController();
    const call = await direct(fx, connect, run.signal);
    run.abort(new Error("run canceled"));
    const out = await call();
    expect(out.content).toContain("Stopped by a person");
    expect(slow.state.calls).toBe(0);
  }, 30_000);
});
