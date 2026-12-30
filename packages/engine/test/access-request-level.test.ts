import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@contobot/adapters";
import { and, eq, schema } from "@contobot/db";
import { ProviderError, systemText } from "@contobot/providers";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type AccessLevel,
  type Brain,
  type BrainEvent,
  type BrainTurn,
  bridgeToolsFor,
  type CustomDeps,
  classifyToolForRpc,
  clearPlanLimits,
  clearProviderFailures,
  connectCustomServer,
  createAgent,
  createApprovalGrantToolSource,
  createArtifact,
  createConnectorToolSource,
  createJobHandlers,
  decideApproval,
  decideApprovals,
  drainOutbox,
  executeToolForRun,
  getApproval,
  grantScopes,
  type McpConnect,
  mcpSessionOver,
  NEW_AGENT_DEFAULTS,
  postPersonMessage,
  runLocalAppRpc,
  saveCustomTools,
  saveLocalApp,
  setAgentBrain,
  syncCustomTools,
  type ToolContext,
} from "../src";
import { actionHash } from "../src/tools/gateway";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { runContext } from "./mail-fixtures";

/** The level an agent asks for on a connector, and the one a person gives (docs/adr/doug-0243-access-request-level.md). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  clearPlanLimits();
  clearProviderFailures();
  await current?.close();
});

const WHY = "The person asked for the week's notes in one place, and they live in this app.";

/** What reached the server, by tool name: what a refusal must keep empty. */
const reached: string[] = [];
/** The server's tools now; one it gains later is pushed here. */
let serverTools: string[] = [];

const connect: McpConnect = async () => {
  const server = new McpServer({ name: "notes", version: "1" });
  for (const name of serverTools)
    server.registerTool(name, { description: name, inputSchema: { text: z.string().optional() } }, async () => {
      reached.push(name);
      return { content: [{ type: "text", text: `${name} ran` }] };
    });
  const [client, over] = InMemoryTransport.createLinkedPair();
  await server.connect(over);
  return mcpSessionOver(client);
};

const deps = (): CustomDeps => ({
  db: f.db,
  keyWrappers: [f.keyWrapper],
  publicUrl: "https://chat.example.com",
  resolveHost: async () => ["93.184.216.34"],
  connect,
});

const LEVELS = [
  { name: "list_notes", access: "read", label: "List notes" },
  { name: "create_note", access: "write", label: "Create a note" },
  { name: "delete_notebook", access: "approval", label: "Delete a notebook" },
] as const;

/** A server by address called Notes, whose access the fixture's agent lacks. `odd_one` is a tool nobody classified. */
async function world(
  options: Parameters<typeof setup>[0] = {},
  tools: readonly { name: string; access: "read" | "write" | "approval"; label: string }[] = LEVELS,
) {
  reached.length = 0;
  serverTools = [...tools.map((t) => t.name), "odd_one"];
  f = await setup({
    permissionTools: true,
    toolSources: [
      { name: "connectors", tools: (ctx) => createConnectorToolSource(deps()).tools(ctx) },
      { name: "grants", tools: (ctx) => createApprovalGrantToolSource({ pubsub: f.pubsub }).tools(ctx) },
    ],
    ...options,
  });
  const started = await connectCustomServer(deps(), f.owner.id, f.org.id, {
    serverUrl: "https://notes.example.com/mcp",
    apiKey: "test-key",
    label: "Notes",
  });
  if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
  const id = started.server.id;
  await saveCustomTools(deps(), f.owner.id, f.org.id, id, { label: "Notes", tools: [...tools] });
  // A new connection reaches every agent: here it is asked for.
  await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.connectionId, id));
  return id;
}

const tools = () => {
  if (!f.tools) throw new Error("no tools");
  return f.tools;
};
const call = (ctx: ToolContext, name: string, input: Record<string, unknown> = {}) =>
  tools().invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
const said = (r: Awaited<ReturnType<typeof call>>) => (r.type === "result" ? r.output.content : r.type);
const names = async (ctx: ToolContext) => (await tools().list(ctx)).map((t) => t.name);

async function request(ctx: ToolContext, connectionId: string, access?: AccessLevel) {
  return call(ctx, "request_permission", {
    why: WHY,
    permission: `connector:${connectionId}`,
    ...(access ? { access } : {}),
  });
}
async function card(ctx: ToolContext, connectionId: string, access?: AccessLevel) {
  const asked = await request(ctx, connectionId, access);
  if (asked.type !== "approval") throw new Error(`no card: ${said(asked)}`);
  return asked.approval;
}
/** A person's yes at `given` (absent: at what was asked), then what the agent's run hears. */
async function approve(ctx: ToolContext, approvalId: string, given?: AccessLevel) {
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approvalId, {
    decision: "approve",
    ...(given ? { access: given } : {}),
  });
  return resume(ctx, approvalId);
}
async function resume(ctx: ToolContext, approvalId: string) {
  const [row] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, approvalId));
  if (!row) throw new Error("no approval row");
  return (await tools().executeApproved(ctx, row)).content;
}
const scopesOf = async (connectionId: string, agentId = f.agent.id) =>
  (
    await f.db
      .select({ scope: schema.agentScopes.scope })
      .from(schema.agentScopes)
      .where(and(eq(schema.agentScopes.agentId, agentId), eq(schema.agentScopes.connectionId, connectionId)))
  )
    .map((s) => s.scope)
    .sort();
const viewOf = (id: string) => getApproval(f.db, f.owner.id, f.org.id, id);

/** The agent reads Notes by the card, as a person gave it. */
async function readsByCard(ctx: ToolContext, id: string, asked: AccessLevel = "read") {
  await approve(ctx, (await card(ctx, id, asked)).id, "read");
}

describe("approving to read only", () => {
  test("reads run, every write is refused before the server hears of it", async () => {
    const id = await world();
    const ctx = await runContext(f);
    const asked = await card(ctx, id, "read");
    expect(asked.title).toBe("Turn on: Notes (read only)");
    expect((await viewOf(asked.id)).access).toEqual({
      asked: "read",
      levels: ["read", "write"],
      reads: false,
      connector: `custom:${id}`,
    });
    expect(await approve(ctx, asked.id)).toContain("to read only");
    expect(await scopesOf(id)).toEqual([`custom:${id}:read`]);

    expect(said(await call(ctx, "notes_list_notes"))).toContain("list_notes ran");
    for (const name of ["notes_create_note", "notes_delete_notebook", "notes_odd_one"]) {
      const refused = await call(ctx, name, { why: WHY });
      expect([name, refused.type]).toEqual([name, "result"]);
      expect(refused.type === "result" && refused.output.isError).toBe(true);
    }
    expect(reached).toEqual(["list_notes"]);
    const listed = await names(ctx);
    expect(listed).toContain("notes_list_notes");
    expect(listed).not.toContain("notes_create_note");
  });

  test("the person's level holds when the agent asked to write, and the card says it afterwards", async () => {
    const id = await world();
    const ctx = await runContext(f);
    const asked = await card(ctx, id, "write");
    expect(asked.title).toBe("Turn on: Notes (read and write)");
    expect(await approve(ctx, asked.id, "read")).toContain("whatever you asked");
    expect(await scopesOf(id)).toEqual([`custom:${id}:read`]);
    expect((await viewOf(asked.id)).title).toBe("Turn on: Notes (read only)");
    await call(ctx, "notes_create_note");
    expect(reached).toEqual([]);
  });

  test("no level of approvals lets a write through", async () => {
    const id = await world();
    const ctx = await runContext(f);
    await readsByCard(ctx, id);
    await f.db.update(schema.agents).set({ approvalsLevel: "never" }).where(eq(schema.agents.id, f.agent.id));
    for (const name of ["notes_create_note", "notes_delete_notebook"]) await call(ctx, name, { why: WHY });
    expect(reached).toEqual([]);
  });

  test("a tool the server gains later: a read runs, a write and one nobody classified don't", async () => {
    const id = await world();
    const ctx = await runContext(f);
    await readsByCard(ctx, id);
    serverTools.push("get_note", "update_note", "frobnicate");
    const [connection] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, id));
    if (!connection) throw new Error("no connection");
    await syncCustomTools(deps(), connection);
    // As they come in, before anybody looks: none is known.
    for (const name of ["notes_update_note", "notes_frobnicate"]) await call(ctx, name, { why: WHY });
    expect(reached).toEqual([]);
    await saveCustomTools(deps(), f.owner.id, f.org.id, id, {
      label: "Notes",
      tools: [
        { name: "get_note", access: "read", label: "Get a note" },
        { name: "update_note", access: "write", label: "Update a note" },
      ],
    });
    const later = await runContext(f);
    for (const name of ["notes_get_note", "notes_update_note", "notes_frobnicate"])
      await call(later, name, { why: WHY });
    expect(reached).toEqual(["get_note"]);
    // A read that turns into a write stops being read.
    await saveCustomTools(deps(), f.owner.id, f.org.id, id, {
      label: "Notes",
      tools: [{ name: "get_note", access: "write", label: "Get a note" }],
    });
    await call(await runContext(f), "notes_get_note", { why: WHY });
    expect(reached).toEqual(["get_note"]);
  });
});

describe("approving to read and write", () => {
  test("gives all of it, and a sensitive action still asks each time", async () => {
    const id = await world();
    const ctx = await runContext(f);
    await approve(ctx, (await card(ctx, id, "read")).id, "write");
    expect(await scopesOf(id)).toEqual(["connector:*"]);
    await call(ctx, "notes_create_note");
    expect(reached).toEqual(["create_note"]);
    expect((await call(ctx, "notes_delete_notebook", { why: WHY })).type).toBe("approval");
    expect(reached).toEqual(["create_note"]);
  });

  test("asked for after reading: the refusal names it, the card adds writing, and a no leaves reading", async () => {
    const id = await world();
    const ctx = await runContext(f);
    await readsByCard(ctx, id);
    expect(said(await call(ctx, "notes_create_note"))).toContain(`permission "connector:${id}" and access "write"`);
    expect(said(await request(ctx, id, "read"))).toContain("you already read Notes");

    const first = await card(ctx, id, "write");
    expect((await viewOf(first.id)).access).toMatchObject({ asked: "write", levels: ["write"], reads: true });
    // Nothing lower to give: it reads already.
    await expect(
      decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, first.id, {
        decision: "approve",
        access: "read",
      }),
    ).rejects.toMatchObject({ code: "approval.access_unavailable" });
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, first.id, { decision: "refuse" });
    await call(ctx, "notes_create_note");
    expect(said(await call(ctx, "notes_list_notes"))).toContain("ran");
    expect(reached).toEqual(["list_notes"]);

    const later = await runContext(f);
    await approve(later, (await card(later, id, "write")).id);
    await call(later, "notes_create_note");
    expect(reached).toEqual(["list_notes", "create_note"]);
  });
});

describe("requests and access from before", () => {
  test("a card with no level turns the whole connection on, or reading alone when the person says so", async () => {
    const id = await world();
    for (const [given, scopes] of [
      [undefined, ["connector:*"]],
      ["read", [`custom:${id}:read`]],
    ] as const) {
      await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.connectionId, id));
      const ctx = await runContext(f);
      const asked = await card(ctx, id, "write");
      // As the version before wrote it.
      const { access: _, ...params } = asked.params as Record<string, unknown>;
      await f.db
        .update(schema.approvals)
        .set({
          title: "Turn on: Notes",
          params,
          actionHash: actionHash({
            tool: asked.tool,
            scope: asked.scope,
            connectionId: asked.connectionId,
            params,
          }),
        })
        .where(eq(schema.approvals.id, asked.id));
      expect((await viewOf(asked.id)).access).toMatchObject({ asked: null, levels: ["read", "write"] });
      expect(await approve(ctx, asked.id, given)).toContain("Turned on");
      expect(await scopesOf(id)).toEqual([...scopes]);
    }
  });

  test("access given while a card to read waited is never taken away by it", async () => {
    const id = await world();
    const ctx = await runContext(f);
    const asked = await card(ctx, id, "read");
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: id, scope: "connector:*" }]);
    await approve(ctx, asked.id);
    expect(await scopesOf(id)).toContain("connector:*");
    await call(ctx, "notes_create_note");
    expect(reached).toEqual(["create_note"]);
  });
});

describe("a connector that can't tell reading from writing", () => {
  test("is never offered to read only: the agent is told, the card has one level", async () => {
    const id = await world({}, [{ name: "exec", access: "write", label: "Run anything" }]);
    const ctx = await runContext(f);
    expect(said(await request(ctx, id, "read"))).toContain("can't be given to read only");
    const asked = await card(ctx, id, "write");
    expect((await viewOf(asked.id)).access).toMatchObject({ levels: ["write"], reads: false });
    await expect(
      decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asked.id, {
        decision: "approve",
        access: "read",
      }),
    ).rejects.toMatchObject({ code: "approval.access_unavailable" });
    expect((await viewOf(asked.id)).status).toBe("pending");
    expect(await scopesOf(id)).toEqual([]);
  });

  test("a request with no level opens no card", async () => {
    const id = await world();
    const ctx = await runContext(f);
    expect(said(await request(ctx, id))).toContain("Not asked: say the level Notes needs");
    expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
  });
});

describe("who decides, and how", () => {
  test("a member who couldn't approve before can't at either level", async () => {
    const id = await world();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const asked = await card(await runContext(f), id, "write");
    for (const access of ["read", "write"] as const)
      await expect(
        decideApproval({ db: f.db, pubsub: f.pubsub }, bob.id, f.org.id, asked.id, { decision: "approve", access }),
      ).rejects.toBeDefined();
    expect((await viewOf(asked.id)).status).toBe("pending");
  });

  test("many at once: each at what it asked, or all to read only, the one that can't be left waiting", async () => {
    const id = await world();
    const ctx = await runContext(f);
    const asked = await card(ctx, id, "write");
    await decideApprovals({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      ids: [asked.id],
      decision: "approve",
      readOnly: true,
    });
    await resume(ctx, asked.id);
    expect(await scopesOf(id)).toEqual([`custom:${id}:read`]);

    const more = await card(await runContext(f), id, "write");
    const done = await decideApprovals({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      ids: [more.id],
      decision: "approve",
      readOnly: true,
    });
    expect(done.skipped).toHaveLength(1);
    expect((await viewOf(more.id)).status).toBe("pending");
  });

  test("a yes in words that says to read only gives that", async () => {
    const id = await world();
    const ctx = await runContext(f);
    const asked = await card(ctx, id, "write");
    const yes = await runContext(f);
    expect(said(await call(yes, "decide_approvals", { decision: "approve", read_only: true }))).toContain("Approved");
    await resume(ctx, asked.id);
    expect(await scopesOf(id)).toEqual([`custom:${id}:read`]);
  });
});

describe("every way a run executes", () => {
  const box = async (agentId = f.agent.id) => {
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Box",
      hostname: "box",
      os: "linux",
      arch: "x64",
      version: "0.8.0",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/home/agentes/agentes",
      exec: true,
    });
    await f.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, agentId));
    return machineId;
  };

  test("on a computer: the bridge lists no write and refuses one called by name", async () => {
    const id = await world();
    await readsByCard(await runContext(f), id);
    const machineId = await box();
    const ctx = await runContext(f);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, ctx.runId));
    const run = { orgId: f.org.id, agentId: f.agent.id, runId: ctx.runId, machineId };
    const listed = (await bridgeToolsFor(f.jobDeps, run)).map((t) => t.name);
    expect(listed).toContain("notes_list_notes");
    expect(listed).not.toContain("notes_create_note");
    for (const name of ["notes_list_notes", "notes_create_note", "notes_delete_notebook"])
      await executeToolForRun(f.jobDeps, run, { id: `m_${name}`, name, input: { why: WHY } });
    expect(reached).toEqual(["list_notes"]);
  });

  test("the backup AI, by model and on a computer, holds the agent's own level", async () => {
    for (const backup of ["model", "codex"] as const) {
      let step = 0;
      const seen: string[][] = [];
      const id = await world({
        reply: (req) => {
          if (!req.tools?.length) return { chunks: ["ok"] };
          seen.push(req.tools.map((t) => t.name));
          step++;
          if (step === 1) return { chunks: [], toolUses: [{ id: "r1", name: "notes_list_notes", input: {} }] };
          if (step === 2) throw new ProviderError("Insufficient credits", false, 402);
          if (step === 3) return { chunks: [], toolUses: [{ id: "w1", name: "notes_create_note", input: {} }] };
          return { chunks: ["Done."] };
        },
      });
      await readsByCard(await runContext(f), id);
      const machineId = await box();
      const account = crypto.randomUUID();
      await f.db.insert(schema.machineAccounts).values({
        id: account,
        orgId: f.org.id,
        machineId,
        kind: "codex",
        label: "codex",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
      });
      if (backup === "model")
        await f.db
          .update(schema.agents)
          .set({ backupModels: [{ model: "claude-haiku-5-5" }] })
          .where(eq(schema.agents.id, f.agent.id));
      else
        await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, f.agent.id, {
          fallbackMode: "custom",
          fallbacks: [{ kind: "codex", machineId, machineAccountId: account, model: null }],
        });
      let took = false;
      const codex: Brain = {
        kind: "codex",
        async *run(turn: BrainTurn): AsyncGenerator<BrainEvent> {
          took = true;
          const run = { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId };
          seen.push((await bridgeToolsFor(f.jobDeps, run)).map((t) => t.name));
          await executeToolForRun(f.jobDeps, run, { id: "c1", name: "notes_create_note", input: {} });
          yield { type: "done", text: "Done." };
        },
      };
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
        body: "@dev the week's notes",
      });
      await drainOutbox(
        f.db,
        createJobHandlers({
          ...f.jobDeps,
          brains: { codex: () => codex },
          machines: {
            status: async () => ({
              id: machineId,
              orgId: f.org.id,
              name: "Box",
              online: true,
              execAllowed: true,
              os: "linux",
              protocol: MACHINE_PROTOCOL_VERSION,
              executors: { codex: { version: "0.118.0" }, detectedAt: new Date().toISOString() },
            }),
          },
        }),
      );
      // The backup did take over, and tried.
      expect([backup, backup === "codex" ? took : step >= 3]).toEqual([backup, true]);
      expect(seen.every((t) => !t.includes("notes_create_note"))).toBe(true);
      expect(reached).toEqual(["list_notes"]);
      if (backup === "model") await f.close();
    }
  });

  test("another agent it asks works with its own access, never the asker's, either way", async () => {
    for (const writer of ["dev", "infra"] as const) {
      const turns = new Set<string>();
      const id = await world({
        askAgent: true,
        reply: (req) => {
          if (!req.tools?.length) return { chunks: ["ok"] };
          // Told by its own prompt: the asker's conversation holds the same words.
          const asked = systemText(req.system).includes("(@infra)");
          // Each calls its tool once: the answer that wakes the asker isn't a new request.
          const turn = asked ? "infra" : "dev";
          if (turns.has(turn)) return { chunks: ["Done."] };
          turns.add(turn);
          return asked
            ? { chunks: [], toolUses: [{ id: "w1", name: "notes_create_note", input: {} }] }
            : {
                chunks: [],
                toolUses: [
                  { id: "a1", name: "ask_agent", input: { agent: "@infra", question: "write it down for me" } },
                ],
              };
        },
      });
      const infra = await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: "Infra", handle: "infra" },
        NEW_AGENT_DEFAULTS,
      );
      await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.connectionId, id));
      const [reads, writes] = writer === "dev" ? [infra.id, f.agent.id] : [f.agent.id, infra.id];
      await grantScopes(f.db, f.org.id, reads, [{ connectionId: id, scope: `custom:${id}:read` }]);
      await grantScopes(f.db, f.org.id, writes, [{ connectionId: id, scope: "connector:*" }]);
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
        body: "@dev the week's notes",
      });
      await drainOutbox(f.db, createJobHandlers(f.jobDeps));
      const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, infra.id));
      expect(runs.length).toBeGreaterThan(0);
      // Infra's own access decides: held to reading, it writes nothing for an asker who may.
      expect([writer, reached]).toEqual([writer, writer === "dev" ? [] : ["create_note"]]);
      expect(await scopesOf(id, reads)).toEqual([`custom:${id}:read`]);
      if (writer === "dev") await f.close();
    }
  });

  test("a mini-app of the agent: its reads run, a write and a tool only its name says reads don't", async () => {
    const id = await world();
    await readsByCard(await runContext(f), id);
    serverTools.push("get_everything");
    const art = await createArtifact(
      f.artifactDeps,
      { type: "agent", agentId: f.agent.id, channelId: f.general.id },
      f.org.id,
      {
        title: "Notes",
        channelId: f.general.id,
        content: {
          kind: "html",
          html: "<h1>Notes</h1>",
          uses: ["list_notes", "create_note", "get_everything"].map((t) => `notes:${t}`),
        },
      },
    );
    const { app } = await saveLocalApp(
      { db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps },
      f.owner.id,
      f.org.id,
      { artifactId: art.id },
    );
    const rpc = (tool: string) =>
      runLocalAppRpc({ ...deps(), artifacts: f.artifactDeps }, f.owner.id, f.org.id, app.id, {
        method: "dougbot/connectors/call",
        params: { connector: "notes", tool, args: {} },
        engaged: true,
      });
    const [connection] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, id));
    if (!connection) throw new Error("no connection");
    expect(await classifyToolForRpc(f.db, connection, "get_everything")).toEqual({ level: "read", guessed: true });
    for (const tool of ["create_note", "get_everything"])
      expect([tool, await rpc(tool)]).toMatchObject([tool, { ok: false, error: { code: "agent_denied" } }]);
    expect((await rpc("list_notes")).ok).toBe(true);
    expect(reached).toEqual(["list_notes"]);
  });
});
