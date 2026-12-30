import { afterEach, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@contobot/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  acceptCustomSuggestion,
  applyToolPins,
  type CustomDeps,
  connectCustomServer,
  createConnectorToolSource,
  type Judge,
  listNotifications,
  type McpConnect,
  mcpSessionOver,
  notify,
  refreshCustomServer,
  saveCustomTools,
  toolFingerprint,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

// ADR 0117 (addendum): a tool its server changed applies itself, with its level worked out again and an audit entry.

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const V1 = "Search the knowledge base for articles";
const V2 = "Search the knowledge base, newest first.";

/** A server whose tools the test changes between listings: `workspace_notes` has no verb, so only its hint says it reads. */
function notesMcp() {
  const state = {
    description: V1,
    withLimit: false,
    notes: "Shows the workspace's notes",
    notesReadOnly: true,
    notesDestructive: false,
    added: false,
  };
  const build = () => {
    const server = new McpServer({ name: "notes", version: "1" });
    server.registerTool(
      "search_articles",
      {
        description: state.description,
        inputSchema: state.withLimit ? { q: z.string(), limit: z.number().optional() } : { q: z.string() },
        annotations: { readOnlyHint: true },
      },
      async () => ({ content: [{ type: "text" as const, text: "no articles" }] }),
    );
    server.registerTool(
      "workspace_notes",
      {
        description: state.notes,
        inputSchema: {},
        annotations: {
          readOnlyHint: state.notesReadOnly,
          ...(state.notesDestructive ? { destructiveHint: true } : {}),
        },
      },
      async () => ({ content: [{ type: "text" as const, text: "no notes" }] }),
    );
    if (state.added) {
      server.registerTool(
        "list_folders",
        { description: "Lists the folders", inputSchema: {}, annotations: { readOnlyHint: true } },
        async () => ({ content: [{ type: "text" as const, text: "no folders" }] }),
      );
    }
    return server;
  };
  const connect: McpConnect = async () => {
    const [client, server] = InMemoryTransport.createLinkedPair();
    await build().connect(server);
    return mcpSessionOver(client);
  };
  return { connect, state };
}

const DELETES = "Deletes the workspace's notes";

/** Says every tool it is asked about changes data, or asks first when its words say it deletes. */
const judge: Judge = {
  name: "fake",
  ask: async ({ questions, state }) => {
    const { tools } = state as { tools: Record<string, { description: string }> };
    return Object.fromEntries(
      Object.keys(questions).map((k) => {
        const level = tools[k.split("_")[1] ?? ""]?.description === DELETES ? "approval" : "write";
        return [k, { choice: k.startsWith("level_") ? level : "changes_undoable" }];
      }),
    );
  },
};

async function connected() {
  f = await setup();
  const mcp = notesMcp();
  /** The next question to the judge waits for `until`; `asked` resolves once it is there. */
  let hold: { until: Promise<void>; asked: () => void } | null = null;
  const holdJudge = () => {
    const [until, asked] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    hold = { until: until.promise, asked: asked.resolve };
    return { release: until.resolve, asked: asked.promise };
  };
  const deps: CustomDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: mcp.connect,
    judge: {
      name: "fake",
      ask: async (question) => {
        const held = hold;
        hold = null;
        held?.asked();
        await held?.until;
        return judge.ask(question);
      },
    },
  };
  const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
    serverUrl: "https://notes.example.com/mcp",
    apiKey: "fake-api-key-for-tests",
    label: "Notes",
  });
  if (started.status !== "connected") throw new Error(started.status);
  const id = started.server.id;
  await acceptCustomSuggestion(deps, f.owner.id, f.org.id, id);
  const ctx = await runContext(f);
  // A new source each time: its 60 s listing cache would hide the server's change.
  const seen = async (name = "search_articles") => {
    const tools = await createConnectorToolSource(deps).tools(ctx);
    const tool = tools.find((t) => t.name.endsWith(name));
    if (!tool) throw new Error("no tool");
    return tool;
  };
  const pin = async (name = "search_articles") => {
    const [row] = await f.db
      .select()
      .from(schema.connectorToolPins)
      .where(and(eq(schema.connectorToolPins.connectionId, id), eq(schema.connectorToolPins.toolName, name)));
    if (!row) throw new Error("no pin");
    return row;
  };
  const row = async (name = "workspace_notes") => {
    const [found] = await f.db
      .select()
      .from(schema.customTools)
      .where(and(eq(schema.customTools.connectionId, id), eq(schema.customTools.name, name)));
    if (!found) throw new Error("no row");
    return found;
  };
  const refresh = () => refreshCustomServer(deps, f.owner.id, f.org.id, id);
  const save = (access: "read" | "write", confirmed?: boolean) =>
    saveCustomTools(deps, f.owner.id, f.org.id, id, {
      label: "Notes",
      tools: [{ name: "workspace_notes", access, label: "Notes", confirmed }],
    });
  const audits = () =>
    f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "connector.tool_definitions_changed"));
  return { mcp, deps, id, seen, pin, row, refresh, save, holdJudge, audits };
}

test("a changed description reaches agents at once: no notice, nothing waiting, one audit entry", async () => {
  const w = await connected();
  expect((await w.seen()).description).toContain(V1);
  w.mcp.state.description = V2;
  // Listed twice: the new text both times, recorded once.
  expect((await w.seen()).description).toContain(V2);
  expect((await w.seen()).description).toContain(V2);
  expect(await f.db.select().from(schema.notifications)).toEqual([]);
  expect(await w.pin()).toMatchObject({
    description: V2,
    fingerprint: toolFingerprint({ description: V2, inputSchema: (await w.pin()).inputSchema }),
    pendingFingerprint: null,
  });
  const audits = await w.audits();
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({ orgId: f.org.id, actorType: "system", targetId: w.id });
  expect(audits[0]?.details).toMatchObject({
    connection: "Notes",
    tools: [{ tool: "search_articles", descriptionBefore: V1, descriptionAfter: V2, inputChanged: false }],
  });
});

test("an input-only change applies too, and the tool is callable with the new input", async () => {
  const w = await connected();
  expect(Object.keys((await w.seen()).inputSchema.properties as object)).toEqual(["q"]);
  w.mcp.state.withLimit = true;
  const tool = await w.seen();
  expect(Object.keys(tool.inputSchema.properties as object)).toEqual(["q", "limit"]);
  expect((await w.audits())[0]?.details).toMatchObject({ tools: [{ tool: "search_articles", inputChanged: true }] });
  expect((await tool.execute({ q: "x", limit: 1 }, await runContext(f))).content).toContain("no articles");
});

test("a version left waiting for a review is applied by the next listing", async () => {
  const w = await connected();
  const waiting = { pendingFingerprint: "v2", pendingDescription: V2, pendingSchema: {}, changedAt: new Date() };
  await f.db.update(schema.connectorToolPins).set(waiting).where(eq(schema.connectorToolPins.connectionId, w.id));
  w.mcp.state.description = V2;
  expect((await w.seen()).description).toContain(V2);
  expect(await w.pin()).toMatchObject({ description: V2, pendingFingerprint: null, pendingDescription: null });
  // A tool whose server went back to the pinned version has nothing left waiting either.
  expect(await w.pin("workspace_notes")).toMatchObject({ pendingFingerprint: null, changedAt: null });
  expect(await w.audits()).toHaveLength(1);
});

test("a read that became a write is treated as a write from the same listing on", async () => {
  const w = await connected();
  expect((await w.seen("workspace_notes")).scope).toBe(`custom:${w.id}:read`);
  w.mcp.state.notes = "Shows the workspace's notes and rewrites the ones you pass";
  w.mcp.state.notesReadOnly = false;
  const tool = await w.seen("workspace_notes");
  expect(tool.description).toContain("rewrites");
  expect(tool.scope).toBe(`custom:${w.id}:write`);
});

test("a level a person set by hand stays theirs when the tool changes", async () => {
  const w = await connected();
  await saveCustomTools(w.deps, f.owner.id, f.org.id, w.id, {
    label: "Notes",
    tools: [{ name: "workspace_notes", access: "read", label: "Notes" }],
  });
  w.mcp.state.notes = "Shows the workspace's notes and rewrites the ones you pass";
  w.mcp.state.notesReadOnly = false;
  const tool = await w.seen("workspace_notes");
  expect(tool.description).toContain("rewrites");
  expect(tool.scope).toBe(`custom:${w.id}:read`);
});

test("a changed tool whose level can't be worked out again keeps its pinned version", async () => {
  const w = await connected();
  const listed = [{ name: "search_articles", description: V2, inputSchema: (await w.pin()).inputSchema }];
  const connection = { id: w.id, orgId: f.org.id, label: "Notes", accountLabel: null, ownerUserId: null };
  const failing = { db: f.db, reclassify: () => Promise.reject(new Error("unreachable")) };
  expect((await applyToolPins(failing, connection, listed, () => true))[0]?.description).toBe(V1);
  expect((await w.pin()).description).toBe(V1);
  expect((await applyToolPins({ db: f.db }, connection, listed, () => true))[0]?.description).toBe(V2);
  expect((await w.pin()).description).toBe(V2);
});

test("a notice from when changes waited for a review is never listed or counted", async () => {
  const w = await connected();
  await notify(
    { db: f.db },
    {
      orgId: f.org.id,
      userIds: [f.owner.id],
      kind: "connector_tool_changed",
      groupKey: `connector_tool_changed:${w.id}:v2`,
      waiting: true,
      source: { label: "Notes" },
      latest: { title: "search_articles" },
    },
  );
  expect(await f.db.select().from(schema.notifications)).toHaveLength(1);
  const inbox = await listNotifications({ db: f.db }, f.owner.id, f.org.id);
  expect([inbox.items, inbox.counts.waiting, inbox.counts.unread]).toEqual([[], 0, 0]);
});

test("a listing that ends after a newer one leaves its stricter level, and the tools it brought", async () => {
  const w = await connected();
  const judging = w.holdJudge();
  w.mcp.state.notesReadOnly = false;
  const older = w.refresh();
  await judging.asked;
  w.mcp.state.notesDestructive = true;
  w.mcp.state.added = true;
  await w.refresh();
  judging.release();
  await older;
  expect(await w.row()).toMatchObject({ access: "approval", destructiveHint: true, suggestedAccess: "approval" });
  expect((await w.row("list_folders")).removedAt).toBeNull();
  expect((await w.seen("workspace_notes")).sensitive).toBe(true);
});

test("a level a person sets while a listing is being judged stays theirs", async () => {
  const w = await connected();
  const judging = w.holdJudge();
  w.mcp.state.notesReadOnly = false;
  const listing = w.refresh();
  await judging.asked;
  await w.save("read");
  judging.release();
  await listing;
  expect((await w.row()).access).toBe("read");
});

test("a new tool whose listing never ended still arrives with a later one, for a person to review", async () => {
  const w = await connected();
  const judging = w.holdJudge();
  w.mcp.state.notesReadOnly = false;
  w.mcp.state.added = true;
  // Its process stops while the judge thinks.
  void w.refresh();
  await judging.asked;
  await w.seen();
  expect(await w.row("list_folders")).toMatchObject({ access: null, suggestedAccess: "read", removedAt: null });
});

test("a tool the server took away and lists again with the same words comes back", async () => {
  const w = await connected();
  w.mcp.state.added = true;
  await w.seen();
  await acceptCustomSuggestion(w.deps, f.owner.id, f.org.id, w.id);
  await w.seen("list_folders");
  w.mcp.state.added = false;
  await w.refresh();
  w.mcp.state.added = true;
  expect((await w.seen("list_folders")).scope).toBe(`custom:${w.id}:read`);
});

test("a tool that turns destructive with the same words asks; the level a person then gives it stays", async () => {
  const w = await connected();
  expect((await w.seen("workspace_notes")).sensitive).toBe(false);
  w.mcp.state.notesReadOnly = false;
  w.mcp.state.notesDestructive = true;
  expect((await w.seen("workspace_notes")).sensitive).toBe(true);
  expect(await w.row()).toMatchObject({ access: "approval", destructiveHint: true });
  // Saved with the level a screen showed before the warning, chosen by nobody.
  await w.save("read", false);
  expect((await w.row()).access).toBe("approval");
  await w.save("write");
  expect((await w.seen("workspace_notes")).sensitive).toBe(false);
});

test("a tool that stops saying it only reads is a write, with the same words", async () => {
  const w = await connected();
  w.mcp.state.notesReadOnly = false;
  expect((await w.seen("workspace_notes")).scope).toBe(`custom:${w.id}:write`);
});

test("a destructive tool asks from the listing that says so, even when its level can't be stored", async () => {
  const w = await connected();
  w.mcp.state.notesDestructive = true;
  // The database refuses the levels of this listing, whole.
  await f.db.execute(sql`alter table custom_tools add check (description not like '%refused%')`);
  w.mcp.state.description = "refused";
  expect((await w.seen("workspace_notes")).sensitive).toBe(true);
  expect((await w.row()).access).toBe("read");
});

test("a tool's level comes from the very listing agents get, while its server is being updated", async () => {
  const w = await connected();
  w.mcp.state.notesReadOnly = false;
  await w.seen("workspace_notes");
  const old = w.mcp.state.notes;
  // The first session reaches the new version of the server, the next one an instance still on the old.
  let sessions = 0;
  w.deps.connect = (...args) => {
    w.mcp.state.notes = sessions++ === 1 ? old : DELETES;
    return w.mcp.connect(...args);
  };
  for (let i = 0; i < 3; i++) await w.seen("workspace_notes");
  const tool = await w.seen("workspace_notes");
  expect(tool.description).toContain(DELETES);
  expect(tool.sensitive).toBe(true);
});

test("a tool sent along undecided keeps the level a listing or another person gave it meanwhile", async () => {
  const w = await connected();
  w.mcp.state.notesReadOnly = false;
  w.mcp.state.notes = DELETES;
  expect((await w.seen("workspace_notes")).sensitive).toBe(true);
  // A screen read before that turns another tool off.
  const other = { name: "search_articles", access: "off" as const, label: "Search", confirmed: true };
  const along = (access: "read" | "write") =>
    saveCustomTools(w.deps, f.owner.id, f.org.id, w.id, {
      label: "Notes",
      tools: [other, { name: "workspace_notes", access, label: "Notes", confirmed: false }],
    });
  await along("read");
  expect(await w.row()).toMatchObject({ access: "approval", confirmedAt: null });
  expect((await w.row("search_articles")).access).toBe("off");
  await w.save("read");
  await along("write");
  expect((await w.row()).access).toBe("read");
  // Stored free before it was known to be sensitive.
  await f.db.update(schema.customTools).set({ sensitive: true }).where(eq(schema.customTools.name, "workspace_notes"));
  await along("write");
  expect((await w.row()).access).toBe("approval");
});
