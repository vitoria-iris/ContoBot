import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  buildRunContext,
  checkAgentRemoveCustomServer,
  createAgent,
  createSetupToolSource,
  createToolGateway,
  decideApproval,
  insertMessage,
  MCP_PRESETS,
  MCP_REMOVE_TOOL,
  MCP_SERVER_VARIABLES_TOOL,
  mcpServerVariables,
  openAgentDm,
  revokeConnection,
  SETUP_SCOPE,
  skipFloor,
  storeCustomConnection,
  type ToolContext,
} from "../src";
import { REFUSALS, toolKind, toolPolicy } from "../src/tools/run-policy";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const WHY = "The user explicitly asked to remove this custom MCP server and delete its credentials.";

async function personRun(
  fx: Fixture,
  options: { agentId?: string; userId?: string; channelId?: string; body?: string } = {},
): Promise<ToolContext> {
  const agentId = options.agentId ?? fx.agent.id;
  const userId = options.userId ?? fx.owner.id;
  const channelId = options.channelId ?? fx.general.id;
  const trigger = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId,
    author: { type: "person", userId },
    body: options.body ?? "remove my custom MCP server",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("run insert failed");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId,
    runId: run.id,
    channelId,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
}

async function seedCustomServer(
  fx: Fixture,
  overrides: {
    serverUrl?: string;
    label?: string;
    createdByAgentId?: string | null;
    headers?: Record<string, string>;
    apiKey?: string;
    oauthClientId?: string | null;
    signInId?: string | null;
    composio?: { accountId: string; name: string | null };
  } = {},
) {
  const stored = await storeCustomConnection(
    {
      db: fx.db,
      keyWrappers: [fx.keyWrapper],
      publicUrl: "https://app.example.test",
    },
    {
      orgId: fx.org.id,
      actorId: fx.owner.id,
      serverUrl: overrides.serverUrl ?? "https://custom.example.test/mcp",
      label: overrides.label ?? "Acme MCP",
      authType: overrides.apiKey === undefined && overrides.headers ? "api_key" : "api_key",
      secret: {
        apiKey: overrides.apiKey ?? "sk-secret-value-never-shown",
        ...(overrides.headers ? { headers: overrides.headers } : {}),
      },
      oauthClientId: overrides.oauthClientId ?? null,
      composio: overrides.composio,
      createdByAgentId: overrides.createdByAgentId === undefined ? fx.agent.id : overrides.createdByAgentId,
    },
  );
  if (overrides.signInId) {
    await fx.db
      .update(schema.connectorConnections)
      .set({ signInId: overrides.signInId })
      .where(eq(schema.connectorConnections.id, stored.connection.id));
  }
  return stored.connection;
}

const gatewayOf = () => createToolGateway({ sources: [createSetupToolSource({})] });

describe("mcpServerVariables", () => {
  test("extracts header names and URL placeholders without ever returning values", () => {
    const vars = mcpServerVariables({
      headerNames: ["X-Api-Key", "x-api-key", "Authorization"],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional literal placeholder syntax
      serverUrl: "https://mcp.example.com/${TENANT_ID}/v1?env=${ENV_NAME:-prod}&t=${TENANT_ID}",
    });
    expect(vars).toEqual([
      { name: "X-Api-Key", source: "header", optional: false },
      { name: "Authorization", source: "header", optional: false },
      { name: "TENANT_ID", source: "url", optional: false },
      { name: "ENV_NAME", source: "url", optional: true },
    ]);
  });
});

describe("mcp_remove and mcp_server_variables", () => {
  test("lists only own custom MCP servers and variable names, never secret values", async () => {
    f = await setup();
    const own = await seedCustomServer(f, {
      label: "My CRM",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional literal placeholder syntax
      serverUrl: "https://crm.example.test/${REGION}/mcp",
      headers: { "X-Tenant-Token": "super-secret-header-value" },
      apiKey: "sk-super-secret-api-key",
    });
    const peer = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Peer", handle: "peer", role: "Helper", instructions: "Help.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await seedCustomServer(f, {
      label: "Peer CRM",
      serverUrl: "https://peer-crm.example.test/mcp",
      createdByAgentId: peer.id,
    });
    await seedCustomServer(f, {
      label: "Human CRM",
      serverUrl: "https://human-crm.example.test/mcp",
      createdByAgentId: null,
    });

    const ctx = await personRun(f);
    const res = await gatewayOf().invoke(ctx, {
      toolUseId: "tu_vars",
      name: MCP_SERVER_VARIABLES_TOOL,
      input: {},
    });
    expect(res.type).toBe("result");
    if (res.type !== "result") return;
    expect(res.output.isError).toBeFalsy();
    expect(res.output.content).toContain(own.id);
    expect(res.output.content).toContain("My CRM");
    expect(res.output.content).toContain("X-Tenant-Token (header)");
    expect(res.output.content).toContain("REGION (url)");
    expect(res.output.content).not.toContain("Peer CRM");
    expect(res.output.content).not.toContain("Human CRM");
    expect(res.output.content).not.toContain("super-secret-header-value");
    expect(res.output.content).not.toContain("sk-super-secret-api-key");
  });

  test("happy path: requires approval (never skipped, never remembered), then hard-deletes server and credentials", async () => {
    f = await setup();
    const [oauthClient] = await f.db
      .insert(schema.oauthClients)
      .values({
        orgId: f.org.id,
        issuer: "https://auth.example.test",
        authorizationEndpoint: "https://auth.example.test/authorize",
        tokenEndpoint: "https://auth.example.test/token",
        redirectUri: "https://app.example.test/callback",
        clientId: "client-orphan",
      })
      .returning();
    const [sharedClient] = await f.db
      .insert(schema.oauthClients)
      .values({
        orgId: f.org.id,
        issuer: "https://auth-shared.example.test",
        authorizationEndpoint: "https://auth-shared.example.test/authorize",
        tokenEndpoint: "https://auth-shared.example.test/token",
        redirectUri: "https://app.example.test/callback",
        clientId: "client-shared",
      })
      .returning();
    const [signIn] = await f.db.insert(schema.connectorSignIns).values({ userId: f.owner.id }).returning();
    if (!oauthClient || !sharedClient || !signIn) throw new Error("seed failed");

    const own = await seedCustomServer(f, {
      label: "Own MCP",
      oauthClientId: oauthClient.id,
      signInId: signIn.id,
    });
    const other = await seedCustomServer(f, {
      label: "Other MCP",
      serverUrl: "https://other.example.test/mcp",
      oauthClientId: sharedClient.id,
      createdByAgentId: null,
    });
    await f.db.insert(schema.customTools).values({
      orgId: f.org.id,
      connectionId: own.id,
      name: "ping",
      label: "Ping",
    });
    await f.db.insert(schema.oauthStates).values({
      orgId: f.org.id,
      connector: own.connector,
      userId: f.owner.id,
      stateHash: "hash-own",
      connectionId: own.id,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const ctx = await personRun(f);
    const gateway = gatewayOf();
    const toolDef = (await gateway.granted(ctx)).find((t) => t.name === MCP_REMOVE_TOOL);
    expect(toolDef).toBeDefined();
    if (!toolDef) return;
    expect(toolDef.sensitive).toBe(true);
    expect(toolDef.alwaysAsk).toBe(true);
    expect(skipFloor(toolDef, { server_id: own.id })).toBe("always");
    expect(toolDef.rememberTarget?.({ server_id: own.id })).toBeNull();

    // Missing `why` is refused before any approval card is created.
    const noWhy = await gateway.invoke(ctx, {
      toolUseId: "tu_nowhy",
      name: MCP_REMOVE_TOOL,
      input: { server_id: own.id },
    });
    expect(noWhy.type).toBe("result");
    if (noWhy.type === "result") expect(noWhy.output.isError).toBe(true);

    // Valid call opens an approval card with approveAlways disabled.
    const asked = await gateway.invoke(ctx, {
      toolUseId: "tu_ask",
      name: MCP_REMOVE_TOOL,
      input: { server_id: own.label, why: WHY },
    });
    expect(asked.type).toBe("approval");
    if (asked.type !== "approval") return;
    expect(asked.approval.approveAlways).toBeNull();
    expect(asked.approval.highRisk).toBe(true);

    // Before approval, the server still exists.
    const [before] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, own.id));
    expect(before).toBeDefined();

    // Approve and execute.
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asked.approval.id, {
      decision: "approve",
    });
    const [approvedRow] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, asked.approval.id));
    if (!approvedRow) throw new Error("missing approved row");
    const exec = await gateway.executeApproved(ctx, approvedRow);
    expect({ isError: exec.isError, content: exec.content }).toMatchObject({ isError: undefined });
    expect(exec.content).toContain("Own MCP");

    // Hard-deleted: connection, custom_tools, oauth_states, orphan oauth_client, orphan sign_in are gone.
    const [afterConn] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, own.id));
    expect(afterConn).toBeUndefined();
    const toolsLeft = await f.db.select().from(schema.customTools).where(eq(schema.customTools.connectionId, own.id));
    expect(toolsLeft).toEqual([]);
    const statesLeft = await f.db.select().from(schema.oauthStates).where(eq(schema.oauthStates.connectionId, own.id));
    expect(statesLeft).toEqual([]);
    const [clientLeft] = await f.db
      .select()
      .from(schema.oauthClients)
      .where(eq(schema.oauthClients.id, oauthClient.id));
    expect(clientLeft).toBeUndefined();
    const [signInLeft] = await f.db
      .select()
      .from(schema.connectorSignIns)
      .where(eq(schema.connectorSignIns.id, signIn.id));
    expect(signInLeft).toBeUndefined();

    // Unrelated connection and its OAuth client stay untouched.
    const [otherLeft] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, other.id));
    expect(otherLeft).toBeDefined();
    const [sharedClientLeft] = await f.db
      .select()
      .from(schema.oauthClients)
      .where(eq(schema.oauthClients.id, sharedClient.id));
    expect(sharedClientLeft).toBeDefined();

    // Audit recorded.
    const rows = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "connector.agent_removed"));
    expect(rows.length).toBe(1);
    expect(rows[0]?.details).toMatchObject({
      removedByAgent: true,
      deletedCredentials: true,
      label: "Own MCP",
    });
  });

  test("refuses Vault, catalog, preset, Composio, person-owned, other-agent, missing, and ambiguous servers before any card", async () => {
    f = await setup();
    const peer = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Peer", handle: "peer", role: "Helper", instructions: "Help.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );

    // Vault connection and Vault item
    const [vaultConn] = await f.db
      .insert(schema.vaultConnections)
      .values({
        orgId: f.org.id,
        kind: "bitwarden",
        label: "Team Bitwarden",
        config: {},
        secretCiphertext: "sealed",
        wrappedDataKey: "key",
        kekId: "kek-1",
      })
      .returning();
    const [vaultItem] = await f.db
      .insert(schema.vaultItems)
      .values({
        orgId: f.org.id,
        kind: "key",
        title: "API Key",
        keyName: "ACME_KEY",
      })
      .returning();
    if (!vaultConn || !vaultItem) throw new Error("vault seed failed");

    // Native catalog connector
    const [github] = await f.db
      .insert(schema.connectorConnections)
      .values({
        orgId: f.org.id,
        connector: "github",
        label: "GitHub",
        toolPrefix: "github",
        serverUrl: "https://api.githubcopilot.com/mcp/",
        authType: "oauth",
        createdByUserId: f.owner.id,
        createdByAgentId: f.agent.id,
      })
      .returning();
    if (!github) throw new Error("github seed failed");

    // One-click preset connector (stored as custom: but URL matches MCP_PRESETS)
    const preset = MCP_PRESETS[0];
    if (!preset) throw new Error("missing preset");
    const presetConn = await seedCustomServer(f, {
      label: "Preset App",
      serverUrl: preset.serverUrl,
      createdByAgentId: f.agent.id,
    });

    // Composio connector
    const composioConn = await seedCustomServer(f, {
      label: "Composio App",
      serverUrl: "https://composio.example.test/mcp",
      composio: { accountId: "ca_123", name: "Composio" },
      createdByAgentId: f.agent.id,
    });

    // Human-registered custom server
    const humanConn = await seedCustomServer(f, {
      label: "Human MCP",
      serverUrl: "https://human.example.test/mcp",
      createdByAgentId: null,
    });

    // Another agent's custom server
    const peerConn = await seedCustomServer(f, {
      label: "Peer MCP",
      serverUrl: "https://peer.example.test/mcp",
      createdByAgentId: peer.id,
    });

    // Ambiguous label (inserted directly because freeLabel normally suffixes duplicates).
    await seedCustomServer(f, {
      label: "Dup",
      serverUrl: "https://dup1.example.test/mcp",
      createdByAgentId: f.agent.id,
    });
    const dup2Id = crypto.randomUUID();
    await f.db.insert(schema.connectorConnections).values({
      id: dup2Id,
      orgId: f.org.id,
      connector: `custom:${dup2Id}`,
      label: "Dup",
      toolPrefix: "dup_direct",
      serverUrl: "https://dup2.example.test/mcp",
      authType: "api_key",
      createdByUserId: f.owner.id,
      createdByAgentId: f.agent.id,
    });

    const ctx = await personRun(f);
    const gateway = gatewayOf();
    const cases: [string, string][] = [
      [vaultConn.id, "mcp_remove.vault"],
      [vaultItem.id, "mcp_remove.vault"],
      [github.id, "mcp_remove.catalog"],
      [presetConn.id, "mcp_remove.catalog"],
      [composioConn.id, "mcp_remove.catalog"],
      [humanConn.id, "mcp_remove.not_agent_owned"],
      [peerConn.id, "mcp_remove.other_agent"],
      ["00000000-0000-4000-8000-000000000099", "mcp_remove.not_found"],
      ["Dup", "mcp_remove.ambiguous"],
    ];
    for (const [serverId, code] of cases) {
      const out = await gateway.invoke(ctx, {
        toolUseId: `tu_${code}_${serverId.slice(0, 6)}`,
        name: MCP_REMOVE_TOOL,
        input: { server_id: serverId, why: WHY },
      });
      expect({ code, serverId, type: out.type }).toEqual({ code, serverId, type: "result" });
      if (out.type === "result") {
        expect(out.output.isError).toBe(true);
        expect(out.output.data?.code).toBe(code);
      }
    }

    // No approval card was created for any refusal.
    const approvals = await f.db.select().from(schema.approvals).where(eq(schema.approvals.orgId, f.org.id));
    expect(approvals).toEqual([]);
  });

  test("refuses routine, webhook/app, and unattended executions", async () => {
    f = await setup();
    const own = await seedCustomServer(f, { label: "Own MCP" });

    // Policy layer checks
    const tool = { name: MCP_REMOVE_TOOL, scope: SETUP_SCOPE, connectionId: null, sensitive: true };
    expect(toolKind(tool)).toEqual({ kind: "elsewhere" });
    expect(toolPolicy({ kind: "routine", personId: null, brief: null }, tool)).toEqual({
      action: "refuse",
      reason: REFUSALS.noPersonMcpRemove,
    });
    expect(toolPolicy({ kind: "unattended", personId: null, reason: "app", appId: "app_1" }, tool)).toEqual({
      action: "refuse",
      reason: REFUSALS.noPersonMcpRemove,
    });
    expect(toolPolicy({ kind: "unattended", personId: null, reason: "agent" }, tool)).toEqual({
      action: "refuse",
      reason: REFUSALS.noPersonMcpRemove,
    });
    expect(toolPolicy({ kind: "person", personId: "u_1" }, tool, "risky", false, false, false, false, true)).toEqual({
      action: "refuse",
      reason: REFUSALS.agentCalledMcpRemove,
    });

    // Engine check on a real unattended (routine) run
    const [schedMsg] = await f.db
      .insert(schema.messages)
      .values({
        orgId: f.org.id,
        channelId: f.general.id,
        authorType: "agent",
        authorAgentId: f.agent.id,
        hop: 1,
        body: "scheduled check",
      })
      .returning();
    if (!schedMsg) throw new Error("sched message insert failed");
    const [routineRun] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: schedMsg.id,
        triggerMessageId: schedMsg.id,
        trigger: "mention",
        background: true,
        hop: 0,
        status: "running",
      })
      .returning();
    if (!routineRun) throw new Error("routine run insert failed");

    const check = await checkAgentRemoveCustomServer(
      f.db,
      { orgId: f.org.id, agentId: f.agent.id, runId: routineRun.id, channelId: f.general.id },
      own.id,
    );
    expect(check).toMatchObject({ ok: false, code: "mcp_remove.no_person" });
  });

  test("agent called by another agent (ask_agent or tell_agent) cannot use mcp_remove and is warned in prompt", async () => {
    f = await setup();
    const own = await seedCustomServer(f, { label: "Own MCP" });
    const asker = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Asker", handle: "asker", role: "Helper", instructions: "Ask.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    const dm = await openAgentDm(f.db, f.org.id, asker.id, f.agent.id);

    const askerCtx = await personRun(f, { agentId: asker.id, body: "ask target to remove MCP" });

    for (const kind of ["question", "note"] as const) {
      const targetMsg = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "agent", agentId: asker.id, runId: askerCtx.runId, hop: 1 },
        body: kind === "question" ? "remove your MCP?" : "remove your MCP now",
      });
      const [targetRun] = await f.db
        .insert(schema.agentRuns)
        .values({
          orgId: f.org.id,
          agentId: f.agent.id,
          channelId: dm.id,
          threadRootId: targetMsg.id,
          triggerMessageId: targetMsg.id,
          trigger: "mention",
          hop: 2,
          status: "running",
        })
        .returning();
      if (!targetRun) throw new Error("target run insert failed");
      await f.db.insert(schema.agentConsultations).values({
        orgId: f.org.id,
        askerAgentId: asker.id,
        askerRunId: askerCtx.runId,
        targetAgentId: f.agent.id,
        targetRunId: targetRun.id,
        channelId: dm.id,
        messageId: targetMsg.id,
        kind,
        chain: [asker.id],
        status: "open",
        question: "remove your MCP",
        waitId: `wait_${kind}_${crypto.randomUUID()}`,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const targetCtx: ToolContext = {
        db: f.db,
        orgId: f.org.id,
        agentId: f.agent.id,
        runId: targetRun.id,
        channelId: dm.id,
        threadRootId: targetMsg.id,
        triggerMessageId: targetMsg.id,
      };
      const gateway = gatewayOf();

      // Hidden from listed tools.
      const listed = await gateway.granted(targetCtx);
      expect(listed.map((t) => t.name)).not.toContain(MCP_REMOVE_TOOL);

      // Refused if invoked directly.
      const out = await gateway.invoke(targetCtx, {
        toolUseId: `tu_called_${kind}`,
        name: MCP_REMOVE_TOOL,
        input: { server_id: own.id, why: WHY },
      });
      expect(out.type).toBe("result");
      if (out.type === "result") {
        expect(out.output.isError).toBe(true);
        expect(out.output.content).toContain("called by another agent");
      }

      // Engine helper also refuses.
      const check = await checkAgentRemoveCustomServer(
        f.db,
        { orgId: f.org.id, agentId: f.agent.id, runId: targetRun.id, channelId: dm.id },
        own.id,
      );
      expect(check).toMatchObject({ ok: false, code: "mcp_remove.called_by_agent" });

      // Prompt warns the consulted agent.
      const assembled = await buildRunContext(f.db, targetRun, f.agent, {
        maxMessages: 20,
        toolsAvailable: true,
      });
      const promptText = assembled.system.map((s) => s.text).join("\n");
      expect(promptText).toContain("cannot modify or remove your own MCP servers in a turn started by another agent");
    }

    // Server still exists untouched.
    const [still] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, own.id));
    expect(still).toBeDefined();
  });

  test("manual person revokeConnection continues working unchanged", async () => {
    f = await setup();
    const humanConn = await seedCustomServer(f, { label: "Manual MCP", createdByAgentId: null });
    await revokeConnection(f.db, f.owner.id, f.org.id, humanConn.id);
    const [row] = await f.db
      .select()
      .from(schema.connectorConnections)
      .where(eq(schema.connectorConnections.id, humanConn.id));
    expect(row).toBeDefined();
    expect(row?.revokedAt).not.toBeNull();
  });
});
