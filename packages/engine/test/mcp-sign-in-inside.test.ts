import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  acceptCustomSuggestion,
  type CustomDeps,
  completeOAuth,
  connectCustomServer,
  createConnectorToolSource,
  createToolGateway,
  type McpConnect,
  mcpSessionOver,
  postPersonMessage,
  refreshCustomServer,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const SERVER = "https://video.example.com/mcp";
const ISSUER = "https://auth.video.example.com";
const KEY = "key_FAKE_secret_123456";
const CHALLENGE = `Bearer resource_metadata="https://video.example.com/.well-known/oauth-protected-resource", error="invalid_token"`;

const OAUTH_ONLY = [{ type: "oauth2", scopes: ["video.write"] }];
const tool = (name: string, securitySchemes?: unknown) => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
  ...(securitySchemes ? { securitySchemes } : {}),
});

/** A server in the Apps SDK's way (no network): always HTTP 200, the sign-in asked for in a tool's result. */
function appsMcp(tools: Record<string, unknown>[] = [tool("list_projects", OAUTH_ONLY)]) {
  const state = {
    tools,
    /** The bearers a call runs with; any other gets the challenge. */
    accepted: new Set<string>([KEY]),
    refreshes: 0,
    /** The token a refresh answers with. */
    refreshed: "token_FAKE_second_1",
    ran: [] as string[],
    calls: 0,
  };
  const server: FetchLike = async (_url, init) => {
    const method = init?.method ?? "GET";
    if (method !== "POST") return new Response(null, { status: method === "DELETE" ? 200 : 405 });
    const msg = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { name?: string } };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const bearer = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    let result: unknown;
    if (msg.method === "initialize") {
      result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "v", version: "1" } };
    } else if (msg.method === "tools/list") {
      result = { tools: state.tools };
    } else {
      state.calls++;
      if (state.accepted.has(bearer)) {
        state.ran.push(msg.params?.name ?? "");
        result = { content: [{ type: "text", text: "2 projects" }] };
      } else {
        result = {
          content: [{ type: "text", text: "Authentication required" }],
          isError: true,
          _meta: { "mcp/www_authenticate": [CHALLENGE] },
        };
      }
    }
    return Response.json({ jsonrpc: "2.0", id: msg.id, result });
  };
  const connect: McpConnect = (connection, headers) =>
    mcpSessionOver(
      new StreamableHTTPClientTransport(new URL(connection.serverUrl), { fetch: server, requestInit: { headers } }),
    );
  /** The server's probe, its OAuth metadata, registration and token endpoint. */
  const http = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === SERVER) return server(url, init);
    if (url.includes("/.well-known/oauth-protected-resource")) {
      return Response.json({ resource: SERVER, authorization_servers: [ISSUER] });
    }
    if (url.includes("/.well-known/")) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        registration_endpoint: `${ISSUER}/register`,
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url === `${ISSUER}/register`) return Response.json({ client_id: "client-1" }, { status: 201 });
    if (url === `${ISSUER}/token`) {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("grant_type") === "refresh_token") state.refreshes++;
      return Response.json({
        access_token: form.get("grant_type") === "refresh_token" ? state.refreshed : "token_FAKE_first_1",
        refresh_token: "refresh_FAKE_1",
        expires_in: 3600,
        token_type: "Bearer",
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { connect, http, state };
}

async function workspace(server: ReturnType<typeof appsMcp>) {
  f = await setup();
  const deps: CustomDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: server.connect,
    http: server.http,
  };
  const connect = (input: { apiKey?: string; connectionId?: string } = {}) =>
    connectCustomServer(deps, f.owner.id, f.org.id, { serverUrl: SERVER, label: "Video", ...input });
  const connectionRow = async () =>
    (await f.db.select().from(schema.connectorConnections).where(eq(schema.connectorConnections.orgId, f.org.id)))[0];
  return { deps, connect, connectionRow };
}

/** The connection's tools accepted, and the agent's call of `list_projects` through the gateway. */
async function callIt(w: Awaited<ReturnType<typeof workspace>>) {
  const row = await w.connectionRow();
  if (!row) throw new Error("no connection");
  await acceptCustomSuggestion(w.deps, f.owner.id, f.org.id, row.id);
  const gateway = createToolGateway({ sources: [createConnectorToolSource(w.deps)] });
  const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "x",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  const ctx = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run?.id ?? "",
    channelId: f.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
  const out = await gateway.invoke(ctx, { toolUseId: "t1", name: "video_list_projects", input: {} });
  if (out.type !== "result") throw new Error(`expected a result, got ${out.type}`);
  return out.output;
}

/** Signs in through the OAuth callback the person's browser would come back to. */
async function signIn(w: Awaited<ReturnType<typeof workspace>>, start: { authorizeUrl: string }) {
  const state = new URL(start.authorizeUrl).searchParams.get("state") ?? "";
  const { connection } = await completeOAuth(w.deps, { id: f.owner.id }, { state, code: "code-1" });
  // As the callback's route does: the new connection's tools are listed.
  await refreshCustomServer(w.deps, f.owner.id, f.org.id, connection.id);
}

describe("a server that asks for its sign-in inside MCP (HTTP 200)", () => {
  test("connected with no credential, all its tools oauth2: the person is sent to sign in, nothing says connected", async () => {
    const server = appsMcp();
    const w = await workspace(server);
    const res = await w.connect();
    expect(res.status).toBe("oauth");
    expect(await w.connectionRow()).toBeUndefined();
  });

  test("a connection already held with no credential waits to be reconnected once its tools are listed", async () => {
    const server = appsMcp([tool("list_projects")]);
    const w = await workspace(server);
    expect((await w.connect()).status).toBe("connected");
    const id = (await w.connectionRow())?.id ?? "";
    server.state.tools = [tool("list_projects", OAUTH_ONLY)];
    await refreshCustomServer(w.deps, f.owner.id, f.org.id, id);
    expect((await w.connectionRow())?.status).toBe("needs_reconnect");
  });

  test("tools that also run without a sign-in leave the server connected", async () => {
    const server = appsMcp([tool("search", [{ type: "noauth" }, ...OAUTH_ONLY]), tool("list_projects", OAUTH_ONLY)]);
    const w = await workspace(server);
    expect((await w.connect()).status).toBe("connected");
    expect((await w.connectionRow())?.status).toBe("active");
  });

  test("a challenge to a call with no credential marks it to reconnect, and Reconectar signs in", async () => {
    const server = appsMcp([tool("list_projects", [{ type: "noauth" }, ...OAUTH_ONLY])]);
    const w = await workspace(server);
    await w.connect();
    const result = await callIt(w);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("needs to be reconnected");
    expect(server.state.calls).toBe(1);
    const row = await w.connectionRow();
    expect(row?.status).toBe("needs_reconnect");
    expect((await w.connect({ connectionId: row?.id })).status).toBe("oauth");
  });

  test("a result with no challenge reconnects nothing", async () => {
    const server = appsMcp();
    const w = await workspace(server);
    await w.connect({ apiKey: KEY });
    const result = await callIt(w);
    expect(result.isError).toBeFalsy();
    expect(result.content).toContain("2 projects");
    expect((await w.connectionRow())?.status).toBe("active");
  });

  test("a renewable token refused inside the result is renewed once and the call runs", async () => {
    const server = appsMcp();
    const w = await workspace(server);
    const start = await w.connect();
    if (start.status !== "oauth") throw new Error(start.status);
    await signIn(w, start);
    server.state.accepted = new Set([server.state.refreshed]);
    const result = await callIt(w);
    expect(result.content).toContain("2 projects");
    expect(server.state.refreshes).toBe(1);
    expect(server.state.ran).toEqual(["list_projects"]);
    expect((await w.connectionRow())?.status).toBe("active");
  });

  test("still refused after the renewal: reconnect, with no third try", async () => {
    const server = appsMcp();
    const w = await workspace(server);
    const start = await w.connect();
    if (start.status !== "oauth") throw new Error(start.status);
    await signIn(w, start);
    server.state.accepted = new Set();
    const result = await callIt(w);
    expect(result.isError).toBe(true);
    expect(server.state.refreshes).toBe(1);
    expect(server.state.calls).toBe(2);
    expect((await w.connectionRow())?.status).toBe("needs_reconnect");
  });
});
