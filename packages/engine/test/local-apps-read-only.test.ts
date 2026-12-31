import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@contobot/db";
import {
  type CustomDeps,
  connectCustomServer,
  connectorGrantValidator,
  createApiKeyConnection,
  createArtifact,
  type LocalAppRpcDeps,
  type LocalAppRpcRequest,
  type McpConnect,
  runLocalAppRpc,
  saveCustomTools,
  saveLocalApp,
  setAgentScopes,
} from "../src";
import { fakeGithubMcp } from "./fake-mcp";
import { type Fixture, setup as openFixture } from "./fixtures";

/** Mini-apps only read connected services (docs/adr/doug-0133-mini-apps.md): nothing a page sends changes that. */
let opened: Fixture | null = null;
const setup = async () => {
  opened = await openFixture();
  return opened;
};
afterEach(async () => {
  await opened?.close();
  opened = null;
});

const depsOf = (f: Fixture, extra: Partial<LocalAppRpcDeps> = {}): LocalAppRpcDeps => ({
  db: f.db,
  keyWrappers: [f.keyWrapper],
  publicUrl: "https://chat.example.com",
  artifacts: f.artifactDeps,
  ...extra,
});

async function appWith(f: Fixture, uses: string[]) {
  const art = await createArtifact(
    f.artifactDeps,
    { type: "agent", agentId: f.agent.id, channelId: f.general.id },
    f.org.id,
    { title: "Consulta", channelId: f.general.id, content: { kind: "html", html: "<h1>Consulta</h1>", uses } },
  );
  const saved = { db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps };
  return (await saveLocalApp(saved, f.owner.id, f.org.id, { artifactId: art.id })).app;
}

const callOf = (connector: string, tool: string, args: Record<string, unknown> = {}) => ({
  method: "contobot/connectors/call",
  params: { connector, tool, args },
});

describe("mini-apps only read connected services", () => {
  test("a change is refused whatever the page's request carries, even for an agent allowed to make it", async () => {
    const f = await setup();
    const github = await createApiKeyConnection(depsOf(f), f.owner.id, f.org.id, {
      connector: "github",
      apiKey: "ghp_fakeKeyForTests_123456789",
    });
    const scopes = ["github:pr.read", "github:issues.write"].map((scope) => ({ connectionId: github.id, scope }));
    await setAgentScopes(f.db, f.owner.id, f.org.id, f.agent.id, scopes, connectorGrantValidator);
    const app = await appWith(f, ["github:pull_request_read", "github:issue_write"]);
    const server = fakeGithubMcp({ issueWrite: true });
    const deps = depsOf(f, { connect: server.connect });
    const run = (req: object) => runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, req as LocalAppRpcRequest);

    const change = callOf("github", "issue_write", { owner: "acme", repo: "app", title: "Teste" });
    const asked = [
      change,
      { ...change, engaged: true },
      { ...change, engaged: 1, confirmed: true, approved: true },
      { ...change, params: { ...change.params, engaged: true, confirmed: true } },
      { ...change, method: "dougbot/connectors/call", engaged: true },
    ];
    const answers = [];
    for (const req of asked) answers.push(await run(req));
    expect(server.calls).toEqual([]);
    for (const res of answers) expect(res).toMatchObject({ ok: false, error: { code: "local_app.read_only" } });

    const read = callOf("github", "pull_request_read", { owner: "acme", repo: "app", pullNumber: 7 });
    expect(await run(read)).toMatchObject({ ok: true });
    expect(server.calls.map((c) => c.tool)).toEqual(["pull_request_read"]);
  });

  test("a server's tool runs only when it is known to read", async () => {
    const f = await setup();
    const tools = [
      { name: "list_tickets" },
      { name: "listar_clientes", readOnlyHint: true },
      // An admin called each of these a read. What the server says of it, or its name, leaves room for doubt.
      { name: "resumo_mensal" },
      { name: "get_or_create_client" },
      { name: "get_report", readOnlyHint: false },
      { name: "list_and_clean", destructiveHint: true },
    ];
    const calls: string[] = [];
    const connect = (async () => ({
      listTools: async () =>
        tools.map(({ readOnlyHint, destructiveHint, name }) => ({
          name,
          description: name,
          inputSchema: { type: "object" },
          readOnlyHint,
          destructiveHint,
        })),
      callTool: async (name: string) => {
        calls.push(name);
        return { content: "ok", isError: false };
      },
      close: async () => {},
    })) as unknown as McpConnect;
    const custom: CustomDeps = { ...depsOf(f), connect, resolveHost: async () => ["93.184.216.34"] };
    const started = await connectCustomServer(custom, f.owner.id, f.org.id, {
      serverUrl: "https://tickets.example.com/mcp",
      apiKey: "fake_key_for_tests",
      label: "Tickets",
    });
    if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
    const { id } = started.server;
    const levels = tools.map((t) => ({ name: t.name, access: "read" as const, label: "" }));
    await saveCustomTools(custom, f.owner.id, f.org.id, id, { label: "Tickets", tools: levels });
    for (const t of tools) {
      await f.db
        .update(schema.customTools)
        .set({ access: "read", readOnlyHint: t.readOnlyHint ?? null, destructiveHint: t.destructiveHint ?? null })
        .where(and(eq(schema.customTools.connectionId, id), eq(schema.customTools.name, t.name)));
    }

    const app = await appWith(
      f,
      tools.map((t) => `${id}:${t.name}`),
    );
    const deps = depsOf(f, { connect });
    calls.length = 0;
    const answers: Record<string, unknown> = {};
    for (const t of tools) {
      const res = await runLocalAppRpc(deps, f.owner.id, f.org.id, app.id, callOf(id, t.name));
      answers[t.name] = res.ok ? "ran" : res.error.code;
    }
    expect(answers).toEqual({
      list_tickets: "ran",
      listar_clientes: "ran",
      resumo_mensal: "local_app.read_only",
      get_or_create_client: "local_app.read_only",
      get_report: "local_app.read_only",
      list_and_clean: "local_app.read_only",
    });
    expect(calls).toEqual(["list_tickets", "listar_clientes"]);
  });
});
