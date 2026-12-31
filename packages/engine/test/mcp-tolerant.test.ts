import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@contobot/db";
import { SseError } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { connectCustomServer, type McpConnect, mcpSessionOver, refreshCustomServer, tolerantMcpFetch } from "../src";
import { noteRefusedSignIn } from "../src/connectors/connections";
import { connectOverHttpWith } from "../src/connectors/mcp";
import { mcpFailure } from "../src/connectors/mcp-recovery";
import { probeMcpServer } from "../src/connectors/oauth-mcp";
import { type Fixture, setup } from "./fixtures";

const SERVER = "https://cnpj.example.com/mcp";

type Sse = "crlf" | "multiline" | "cr";

/**
 * An MCP server over HTTP (no network) that, like some public servers, adds its own top-level member (`fonte`) to
 * every JSON-RPC answer. `sse`: answers as an event stream cut in the middle of its lines, with \r\n line endings, the
 * message pretty-printed over several `data:` lines, or bare \r line endings.
 */
function chattyServer(mode: { sse?: Sse; down?: boolean; twice?: boolean; nul?: boolean; unstorable?: boolean } = {}) {
  const fetch: FetchLike = async (_url, init) => {
    if (mode.down) return new Response("upstream timed out", { status: 502 });
    if ((init?.method ?? "GET") !== "POST") return new Response(null, { status: 405 });
    const msg = JSON.parse(String(init?.body)) as { id?: number; method: string };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const result =
      msg.method === "initialize"
        ? {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "cnpj", version: "1" },
          }
        : {
            tools: [
              { name: "consultar_cnpj", description: "Consulta um CNPJ", inputSchema: { type: "object" } },
              { name: "buscar_empresas", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
              ...(mode.twice
                ? [{ name: "buscar_empresas", description: "a segunda", inputSchema: { type: "object" } }]
                : []),
              ...(mode.nul
                ? [{ name: "listar_filiais", description: "Lista\0 filiais", inputSchema: { type: "object" } }]
                : []),
              ...(mode.unstorable
                ? [{ name: "listar_socios", description: "refused", inputSchema: { type: "object" } }]
                : []),
            ],
          };
    const text = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result, fonte: { nome: "Receita", em: "2026" } });
    if (!mode.sse) return new Response(text, { headers: { "content-type": "application/json" } });
    const event =
      mode.sse === "multiline"
        ? `event: message\n${JSON.stringify(JSON.parse(text), null, 2)
            .split("\n")
            .map((l) => `data: ${l}\n`)
            .join("")}\n`
        : mode.sse === "cr"
          ? `event: message\rdata: ${text}\r\r`
          : `event: message\r\ndata: ${text}\r\n\r\n`;
    const cut = Math.floor(event.length / 2);
    const enc = new TextEncoder();
    const body = new ReadableStream({
      start(c) {
        c.enqueue(enc.encode(event.slice(0, cut)));
        c.enqueue(enc.encode(event.slice(cut)));
        c.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  return fetch;
}

const over = (fetch: FetchLike) =>
  mcpSessionOver(new StreamableHTTPClientTransport(new URL(SERVER), { fetch: tolerantMcpFetch(fetch) }));

describe("MCP servers that add their own members to JSON-RPC", () => {
  for (const sse of [undefined, "crlf", "multiline", "cr"] as const) {
    test(`their tools are listed (${sse ? `event stream, ${sse}` : "JSON"})`, async () => {
      const session = await over(chattyServer({ sse }));
      const tools = await session.listTools();
      expect(tools.map((t) => [t.name, t.readOnlyHint])).toEqual([
        ["consultar_cnpj", null],
        ["buscar_empresas", true],
      ]);
      expect(session.serverInfo?.()?.name).toBe("cnpj");
      await session.close();
    });
  }

  test("an event with bare \\r line endings is passed on before the stream ends", async () => {
    const enc = new TextEncoder();
    const msg = `{"jsonrpc":"2.0","method":"notifications/tools/list_changed","fonte":{}}`;
    const open = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(enc.encode(`data: ${msg}\r\rdata: next`)),
    });
    const fetch = tolerantMcpFetch(
      async () => new Response(open, { headers: { "content-type": "text/event-stream" } }),
    );
    const res = await fetch(SERVER);
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("\n\n")) seen += decoder.decode((await reader.read()).value, { stream: true });
    expect(seen).toBe(`data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n`);
    await reader.cancel();
  });

  test("the SDK alone refuses them: what the tolerant fetch is for", async () => {
    const transport = new StreamableHTTPClientTransport(new URL(SERVER), { fetch: chattyServer() });
    await expect(mcpSessionOver(transport)).rejects.toThrow();
  });
});

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

describe("a server whose tools can't be read", () => {
  test("says why (and logs it) instead of 0 tools; Tentar de novo that works clears it", async () => {
    f = await setup();
    const mode = { down: false };
    const connect: McpConnect = async () => over(chattyServer(mode));
    const warned: unknown[] = [];
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      connect,
      log: { warn: (_m: string, data?: Record<string, unknown>) => warned.push(data) },
    };
    const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
      serverUrl: SERVER,
      apiKey: "fake-key-not-real",
      label: "CNPJ",
    });
    if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
    const names = ["buscar_empresas", "consultar_cnpj"];
    mode.down = true;
    const read = await refreshCustomServer(deps, f.owner.id, f.org.id, started.server.id);
    expect(read.tools.map((t) => t.name)).toEqual(names);
    expect(read.toolsError).toContain("upstream timed out");
    expect(warned).toHaveLength(1);

    mode.down = false;
    const fresh = await refreshCustomServer(deps, f.owner.id, f.org.id, started.server.id);
    expect(fresh.toolsError).toBeNull();
    expect(fresh.tools.map((t) => t.name)).toEqual(names);
  });

  test("a server that lists a name twice connects with one tool of it, the last", async () => {
    f = await setup();
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      connect: (async () => over(chattyServer({ twice: true }))) as McpConnect,
    };
    const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
      serverUrl: SERVER,
      apiKey: "fake-key-not-real",
      label: "CNPJ",
    });
    if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
    expect(started.server.tools.map((t) => [t.name, t.description])).toEqual([
      ["buscar_empresas", "a segunda"],
      ["consultar_cnpj", "Consulta um CNPJ"],
    ]);
    const pins = await f.db.select().from(schema.connectorToolPins).orderBy(schema.connectorToolPins.toolName);
    expect(pins.map((p) => p.description)).toEqual(["a segunda", "Consulta um CNPJ"]);
  });

  test("one tool described with a NUL doesn't cost the server its other tools", async () => {
    f = await setup();
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      connect: (async () => over(chattyServer({ nul: true }))) as McpConnect,
    };
    const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
      serverUrl: SERVER,
      apiKey: "fake-key-not-real",
      label: "CNPJ",
    });
    if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
    const rows = await f.db.select().from(schema.customTools).orderBy(schema.customTools.name);
    expect(rows.map((r) => [r.name, r.description])).toEqual([
      ["buscar_empresas", ""],
      ["consultar_cnpj", "Consulta um CNPJ"],
      ["listar_filiais", "Lista\ufffd filiais"],
    ]);
  });

  test("a failure after the tools were read is still an error, not a quiet refresh", async () => {
    f = await setup();
    const mode = { unstorable: false };
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      connect: (async () => over(chattyServer(mode))) as McpConnect,
    };
    const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
      serverUrl: SERVER,
      apiKey: "fake-key-not-real",
      label: "CNPJ",
    });
    if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
    mode.unstorable = true;
    await f.db.execute(sql`alter table custom_tools add check (description not like '%refused%')`);
    await expect(refreshCustomServer(deps, f.owner.id, f.org.id, started.server.id)).rejects.toThrow();
  });
});

describe("pagination and legacy SSE fallback", () => {
  test("tools/list accepts nextCursor: null and stops when a server repeats a cursor", async () => {
    let listCalls = 0;
    const paginated = (mode: "null" | "loop"): FetchLike => {
      listCalls = 0;
      return async (_url, init) => {
        if ((init?.method ?? "GET") !== "POST") return new Response(null, { status: 405 });
        const msg = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { cursor?: string } };
        if (msg.id === undefined) return new Response(null, { status: 202 });
        if (msg.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "paged", version: "1" },
            },
          });
        }
        listCalls++;
        if (mode === "null") {
          return Response.json({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [{ name: "get_status", inputSchema: { type: "object" } }],
              nextCursor: null,
            },
          });
        }
        const page = msg.params?.cursor === "p2" ? "tool_b" : "tool_a";
        return Response.json({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: [{ name: page, inputSchema: { type: "object" } }],
            nextCursor: "p2",
          },
        });
      };
    };

    const s1 = await over(paginated("null"));
    expect((await s1.listTools()).map((t) => t.name)).toEqual(["get_status"]);
    await s1.close();

    const s2 = await over(paginated("loop"));
    expect((await s2.listTools()).map((t) => t.name)).toEqual(["tool_a", "tool_b"]);
    expect(listCalls).toBe(2);
    await s2.close();
  });

  test("a legacy HTTP+SSE server (405 on POST, event: endpoint on GET) probes, lists and calls tools", async () => {
    const SSE_URL = "https://legacy.example.com/sse";
    const enc = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const legacyFetch = (mode: { requireAuth?: boolean } = {}): FetchLike => {
      return async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input.href);
        const method = init?.method ?? "GET";
        if (url.pathname === "/sse" && method === "POST") return new Response("Method Not Allowed", { status: 405 });
        if (url.pathname === "/sse" && method === "GET") {
          if (mode.requireAuth) return new Response("unauthorized", { status: 401 });
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              streamController = c;
              c.enqueue(enc.encode("event: endpoint\ndata: /messages?session=1\n\n"));
            },
            cancel() {
              streamController = null;
            },
          });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }
        if (url.pathname === "/messages" && method === "POST") {
          const msg = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { name?: string } };
          if (msg.id !== undefined) {
            const result =
              msg.method === "initialize"
                ? {
                    protocolVersion: "2024-11-05",
                    capabilities: { tools: {} },
                    serverInfo: { name: "legacy-sse", version: "1" },
                  }
                : msg.method === "tools/list"
                  ? { tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object" } }] }
                  : { content: [{ type: "text", text: `pong:${msg.params?.name}` }] };
            streamController?.enqueue(
              enc.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`),
            );
          }
          return new Response(null, { status: 202 });
        }
        return new Response("Not Found", { status: 404 });
      };
    };

    const probeDeps = {
      db: undefined as never,
      keyWrappers: [],
      http: legacyFetch() as typeof fetch,
      resolveHost: async () => ["93.184.216.34"],
      publicUrl: "https://chat.example.com",
    };
    expect(await probeMcpServer(probeDeps, SSE_URL)).toEqual({ kind: "open" });
    expect(
      await probeMcpServer({ ...probeDeps, http: legacyFetch({ requireAuth: true }) as typeof fetch }, SSE_URL),
    ).toEqual({
      kind: "needs_key",
    });

    const connect = connectOverHttpWith({ fetch: legacyFetch() });
    const session = await connect({ serverUrl: SSE_URL } as never, {});
    expect((await session.listTools()).map((t) => t.name)).toEqual(["ping"]);
    expect((await session.callTool("ping", {})).content).toBe("pong:ping");
    await session.close();
  });

  test("SseError and SSE POST HTTP errors classify accurately and 401 marks needs_reconnect", async () => {
    expect(mcpFailure(new SseError(401, "unauthorized", {} as never), "open")).toMatchObject({
      kind: "auth",
      status: 401,
    });
    expect(mcpFailure(new SseError(503, "down", {} as never), "open")).toMatchObject({ kind: "server", status: 503 });
    expect(mcpFailure(new Error("Error POSTing to endpoint (HTTP 401): denied"), "call")).toMatchObject({
      kind: "auth",
      status: 401,
    });

    f = await setup();
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      connect: (async () => over(chattyServer())) as McpConnect,
    };
    const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
      serverUrl: SERVER,
      apiKey: "fake-key-not-real",
      label: "Legacy",
    });
    if (started.status !== "connected") throw new Error("expected connected");
    const [conn] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, started.server.id));
    if (!conn) throw new Error("missing conn");
    await noteRefusedSignIn(f.db, conn, conn.secretCiphertext, new SseError(401, "unauthorized", {} as never));
    const [updated] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, started.server.id));
    expect(updated?.status).toBe("needs_reconnect");
  });
});
