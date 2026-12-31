import { afterEach, describe, expect, test } from "bun:test";
import { and, desc, eq, inArray, schema, sql } from "@contobot/db";
import { systemText } from "@contobot/providers";
import {
  APP_ACCESS_ENDED_JOB,
  addChannelMember,
  type ConnectorDeps,
  carryOver,
  completeOAuth,
  createAgent,
  createJobHandlers,
  createNativeConnectorToolSource,
  createOrganization,
  createSetupToolSource,
  createToolGateway,
  drainOutbox,
  grantScopes,
  PICKED_ACCESS_VIA,
  setAgentAccess,
  settlePickedAccess,
  startOAuth,
  syncTwins,
} from "../src";
import { addMember, type Fixture, setup, withAgentGoal } from "./fixtures";
import { runContext } from "./mail-fixtures";
import { agentRunRow, channelRoutine, fire, minutesFromNow } from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  const cur = f;
  f = undefined as unknown as Fixture;
  await cur?.close();
});

const { agentScopes, agents, agentTwins, auditLog, connectorConnections, messages, notifications, outbox } = schema;
const READ = "google-workspace:gmail.read";
const WRITE = "google-workspace:gmail.write";
const REST = ["google-workspace:calendar.read", "google-workspace:drive.read"];

const http = (async (input: string | URL) => {
  const url = String(input);
  if (url.startsWith("https://oauth2.googleapis.com/token"))
    return Response.json({
      access_token: "ya29.a",
      refresh_token: "1//r",
      expires_in: 3600,
      scope:
        "openid https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/gmail.modify",
    });
  if (url.includes("/userinfo")) return Response.json({ id: "sub-1", email: "contato@acme.com", name: "Acme" });
  if (url.includes("/profile")) return Response.json({ emailAddress: "contato@acme.com", historyId: "1" });
  return Response.json({});
}) as unknown as typeof fetch;

const connectorsOf = (fx: Fixture): ConnectorDeps => ({
  db: fx.db,
  keyWrappers: [fx.keyWrapper],
  publicUrl: "https://chat.example.com",
  oauthApps: {
    "google-workspace": { clientId: "id", clientSecret: "secret", bundles: ["calendar", "drive", "gmail"] },
  },
  http,
});
const carryOf = (fx: Fixture) => ({
  connectors: connectorsOf(fx),
  skills: () => ({ db: fx.db, blobs: fx.artifactDeps.blobs }),
});

async function connect(fx: Fixture, orgId = fx.org.id) {
  const deps = connectorsOf(fx);
  const { authorizeUrl } = await startOAuth(deps, fx.owner.id, orgId, "google-workspace", {
    returnTo: "/settings/connectors",
    bundles: ["calendar", "drive", "gmail"],
    personal: false,
  });
  const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
  return (await completeOAuth(deps, { id: fx.owner.id }, { state, code: "code" })).connection;
}

const grants = (connectionId: string, scopes: string[]) => scopes.map((scope) => ({ connectionId, scope }));

/** An agent made from a card that read the app whole, its mailbox with it. */
async function fromCard(fx: Fixture, connectionId: string, handle: string) {
  const proposing = createToolGateway({
    sources: [createSetupToolSource({ pubsub: fx.pubsub, ai: { gateway: fx.gateway } })],
  });
  const card = await proposing.invoke(await runContext(fx), {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: "propose_agent",
    input: withAgentGoal("propose_agent", {
      name: handle,
      handle,
      role: "Agenda",
      instructions: "Organiza a agenda.",
      access: [{ connector: "google-workspace", level: "read" }],
      why: "Alguém para a agenda.",
      also_new: true,
    }),
  });
  if (card.type !== "result" || !card.output.data) throw new Error(`no card: ${JSON.stringify(card)}`);
  const { messageId } = (card.output.data as { agentProposal: { messageId: string } }).agentProposal;
  const agent = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: handle, handle, role: "Agenda", instructions: "Organiza a agenda." },
    { model: fx.agent.model },
    { via: fx.agent.id },
  );
  await save(fx, agent.id, connectionId, [...REST, READ]);
  const done = { state: "created", agentId: agent.id, applied: [], decidedByUserId: fx.owner.id };
  await fx.db
    .update(messages)
    .set({
      meta: sql`jsonb_set(${messages.meta}, '{actionCard}', (${messages.meta}->'actionCard') || ${JSON.stringify(done)}::jsonb)`,
    })
    .where(eq(messages.id, messageId));
  return { id: agent.id, messageId };
}

/** The agent's page saved with these scopes of the app. */
const save = (fx: Fixture, agentId: string, connectionId: string, scopes: string[]) =>
  setAgentAccess(fx.db, fx.owner.id, fx.org.id, agentId, {
    all: false,
    connectors: {},
    tools: { allow: [], deny: [] },
    scopes: grants(connectionId, scopes),
  });

const held = async (fx: Fixture, agentId: string) =>
  (await fx.db.select().from(agentScopes).where(eq(agentScopes.agentId, agentId)))
    .flatMap((g) => (g.scope.startsWith("google-workspace:") ? [g.scope] : []))
    .sort();
const settledRows = (fx: Fixture) =>
  fx.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, "agent.access_changed"), sql`${auditLog.details}->>'via' = ${PICKED_ACCESS_VIA}`));
const jobsOf = (fx: Fixture) => fx.db.select().from(outbox).where(eq(outbox.kind, APP_ACCESS_ENDED_JOB));

describe("an app's private access is the one a person picked (doug-0099)", () => {
  test("one that came with the card is settled once, the rest of its access stays, and one given later stays", async () => {
    f = await setup();
    const conn = await connect(f);
    const a = await fromCard(f, conn.id, "caio");
    const everything = () => f.db.select().from(agentScopes).orderBy(agentScopes.id);
    const before = await everything();
    expect(await held(f, a.id)).toEqual([...REST, READ].sort());

    // Two servers at once, then again.
    const both = await Promise.all([settlePickedAccess(f.db), settlePickedAccess(f.db)]);
    expect(both.flatMap((r) => r.failed)).toEqual([]);
    expect(both.flatMap((r) => r.settled)).toEqual([{ orgId: f.org.id, agentId: a.id, connectionId: conn.id }]);
    const gone = before.filter((g) => g.agentId === a.id && g.scope === READ);
    expect(gone).toHaveLength(1);
    expect(await everything()).toEqual(before.filter((g) => !gone.includes(g)));
    expect(await settlePickedAccess(f.db)).toEqual({ settled: [], kept: [], later: 0, failed: [] });

    // The trail holds what it takes to give it back.
    const rows = await settledRows(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetId: a.id, actorType: "system" });
    expect(rows[0]?.details).toMatchObject({
      removed: [
        {
          connectionId: conn.id,
          scope: READ,
          grantedByUserId: f.owner.id,
          grantedAt: gone[0]?.createdAt.toISOString(),
        },
      ],
    });
    expect(await jobsOf(f)).toHaveLength(1);

    // Given by a person since, on any path: theirs.
    await grantScopes(f.db, f.org.id, a.id, grants(conn.id, [READ]), f.owner.id);
    expect(await settlePickedAccess(f.db)).toMatchObject({ settled: [], kept: [{ agentId: a.id, why: "picked" }] });
    expect(await held(f, a.id)).toContain(READ);
  }, 60_000);

  test("one a person picked, or whose history doesn't say, stays and is counted", async () => {
    f = await setup();
    const conn = await connect(f);
    const again = await fromCard(f, conn.id, "again");
    await save(f, again.id, conn.id, REST);
    await save(f, again.id, conn.id, [...REST, READ]);
    const writes = await fromCard(f, conn.id, "writes");
    await save(f, writes.id, conn.id, [...REST, READ, WRITE]);
    const wrote = await fromCard(f, conn.id, "wrote");
    await save(f, wrote.id, conn.id, [...REST, READ, WRITE]);
    await save(f, wrote.id, conn.id, [...REST, READ]);
    const noCard = await fromCard(f, conn.id, "nocard");
    await f.db.delete(messages).where(eq(messages.id, noCard.messageId));
    // Made by hand and given it on its page.
    const byHand = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Hand", handle: "hand", role: "Mail", instructions: "Lê." },
      { model: f.agent.model },
    );
    await save(f, byHand.id, conn.id, [...REST, READ]);
    // Saved again with the same access, as a person who only changed something else there does.
    const same = await fromCard(f, conn.id, "same");
    await save(f, same.id, conn.id, [...REST, READ]);

    const { settled, kept, failed } = await settlePickedAccess(f.db);
    expect(failed).toEqual([]);
    expect(settled.map((s) => s.agentId)).toEqual([same.id]);
    expect(Object.fromEntries(kept.map((k) => [k.agentId, k.why]))).toEqual({
      [again.id]: "picked",
      [writes.id]: "picked",
      [wrote.id]: "picked",
      [noCard.id]: "card_gone",
      [byHand.id]: "unproven",
    });
    for (const id of [again.id, writes.id, wrote.id, noCard.id, byHand.id]) expect(await held(f, id)).toContain(READ);
    expect(await settledRows(f)).toHaveLength(1);
  }, 60_000);

  test("one that can't be settled leaves the others to their turn and is settled the next time", async () => {
    f = await setup();
    const conn = await connect(f);
    const stuck = await fromCard(f, conn.id, "stuck");
    const fine = await fromCard(f, conn.id, "fine");
    await f.db.execute(
      sql.raw(`create function hold() returns trigger language plpgsql as $$ begin
        if old.agent_id = '${stuck.id}' then raise exception 'held'; end if; return old; end $$`),
    );
    await f.db.execute(sql`create trigger hold before delete on agent_scopes for each row execute function hold()`);
    const first = await settlePickedAccess(f.db);
    expect(first.settled.map((s) => s.agentId)).toEqual([fine.id]);
    expect(first.failed.map((x) => x.agentIds)).toEqual([[stuck.id]]);
    expect(await held(f, stuck.id)).toContain(READ);
    await f.db.execute(sql`drop trigger hold on agent_scopes`);
    expect((await settlePickedAccess(f.db)).settled.map((s) => s.agentId)).toEqual([stuck.id]);
  }, 60_000);

  test("copies of one agent are settled together, their sync keeps it so, and one picked later reaches both", async () => {
    f = await setup();
    const conn = await connect(f);
    const a = await fromCard(f, conn.id, "caio");
    const { organization: second } = await createOrganization(f.db, f.owner.id, { name: "Second" });
    const brought = await carryOver(carryOf(f), f.owner.id, second.id, { agentIds: [a.id] });
    const copyId = brought.agents[0]?.id ?? "";
    const [there] = await f.db
      .select()
      .from(connectorConnections)
      .where(and(eq(connectorConnections.orgId, second.id), eq(connectorConnections.connector, "google-workspace")));
    if (!there) throw new Error("the connection wasn't brought");
    const twinOf = async () => {
      const [row] = await f.db.select().from(agents).where(eq(agents.id, a.id));
      return row?.twinId ?? "";
    };
    const sync = async () => syncTwins({ db: f.db, carry: carryOf(f) }, await twinOf());
    await sync();
    expect([await held(f, a.id), await held(f, copyId)]).toEqual([[...REST, READ].sort(), [...REST, READ].sort()]);

    // Not while their sync has them.
    await f.db
      .update(agentTwins)
      .set({ syncingUntil: new Date(Date.now() + 60_000) })
      .where(eq(agentTwins.id, await twinOf()));
    expect(await settlePickedAccess(f.db)).toMatchObject({ settled: [], later: 1 });
    await f.db
      .update(agentTwins)
      .set({ syncingUntil: null })
      .where(eq(agentTwins.id, await twinOf()));

    const { settled, failed } = await settlePickedAccess(f.db);
    expect(failed).toEqual([]);
    expect(settled.map((s) => s.agentId).sort()).toEqual([a.id, copyId].sort());
    await sync();
    await sync();
    expect([await held(f, a.id), await held(f, copyId)]).toEqual([REST, REST]);
    expect((await settledRows(f)).map((r) => r.orgId).sort()).toEqual([f.org.id, second.id].sort());

    await grantScopes(f.db, second.id, copyId, grants(there.id, [READ]), f.owner.id);
    await sync();
    expect((await settlePickedAccess(f.db)).settled).toEqual([]);
    expect([await held(f, a.id), await held(f, copyId)]).toEqual([[...REST, READ].sort(), [...REST, READ].sort()]);
  }, 60_000);

  test("a copy somebody picked it for keeps it in every copy", async () => {
    f = await setup();
    const conn = await connect(f);
    const a = await fromCard(f, conn.id, "caio");
    const { organization: second } = await createOrganization(f.db, f.owner.id, { name: "Second" });
    const brought = await carryOver(carryOf(f), f.owner.id, second.id, { agentIds: [a.id] });
    const copyId = brought.agents[0]?.id ?? "";
    const [there] = await f.db.select().from(connectorConnections).where(eq(connectorConnections.orgId, second.id));
    await setAgentAccess(f.db, f.owner.id, second.id, copyId, {
      all: false,
      connectors: {},
      tools: { allow: [], deny: [] },
      scopes: grants(there?.id ?? "", [...REST, READ, WRITE]),
    });
    const { settled, kept } = await settlePickedAccess(f.db);
    expect(settled).toEqual([]);
    expect(kept.map((k) => [k.agentId, k.why]).sort()).toEqual(
      [
        [a.id, "picked"],
        [copyId, "picked"],
      ].sort(),
    );
  }, 60_000);

  test("who connected the account and who has the agent hear it once, not who can't see the agent", async () => {
    f = await setup();
    const conn = await connect(f);
    const a = await fromCard(f, conn.id, "caio");
    const connector = await addMember(f.db, f.org.id, "member", "connector");
    const owner = await addMember(f.db, f.org.id, "member", "owns");
    await addMember(f.db, f.org.id, "member", "bystander");
    await f.db
      .update(connectorConnections)
      .set({ createdByUserId: connector.id })
      .where(eq(connectorConnections.id, conn.id));
    await f.db.update(agents).set({ ownerUserId: owner.id }).where(eq(agents.id, a.id));
    await settlePickedAccess(f.db);
    const [job] = await jobsOf(f);
    if (!job) throw new Error("no job");
    const handler = createJobHandlers({
      db: f.db,
      pubsub: f.pubsub,
      gateway: f.gateway,
    } as unknown as Parameters<typeof createJobHandlers>[0])[APP_ACCESS_ENDED_JOB];
    const told = async () => {
      const rows = await f.db.select().from(notifications).where(eq(notifications.kind, "app_access_ended"));
      return rows.map((n) => [n.userId, n.count, n.latest.title]).sort();
    };
    const people = [f.owner.id, connector.id, owner.id].map((id) => [id, 1, "contato@acme.com"]).sort();
    await handler?.(job, { finalAttempt: false });
    expect(await told()).toEqual(people);
    await handler?.(job, { finalAttempt: false });
    expect(await told()).toEqual(people);

    // An agent only its owner's: who connected the account doesn't see it, so hears nothing of it.
    await f.db.delete(notifications).where(inArray(notifications.kind, ["app_access_ended"]));
    await f.db.update(agents).set({ audienceMode: "owner" }).where(eq(agents.id, a.id));
    await handler?.(job, { finalAttempt: false });
    expect((await told()).map(([id]) => id)).not.toContain(connector.id);
    expect((await told()).map(([id]) => id)).toContain(owner.id);
  }, 60_000);

  test("a routine that read the mailbox still runs: the agent is told what is off, who turns it on and where", async () => {
    const seen: string[] = [];
    const QUIET = "Nada novo no e-mail.";
    const OFF = "Não li o Gmail: o acesso está desligado. Um admin liga em Ferramentas e acesso.";
    f = await setup({
      toolSources: [
        {
          name: "connectors",
          tools: (ctx) => createNativeConnectorToolSource({ ...connectorsOf(f), artifacts: f.artifactDeps }).tools(ctx),
        },
      ],
      reply: (req) => {
        const said = JSON.stringify([req.messages, req.notes ?? ""]);
        // The report's turn in the conversation: says again what the run found.
        if (!systemText(req.system).includes("# This is a routine run"))
          return { chunks: [said.includes(OFF) ? OFF : QUIET] };
        if (said.includes("exists, but this agent's access")) {
          seen.push(said);
          return { chunks: [OFF] };
        }
        if (said.includes("google_gmail_search")) return { chunks: [QUIET] };
        return { chunks: [], toolUses: [{ name: "google_gmail_search", input: { query: "nota" } }] };
      },
    });
    const conn = await connect(f);
    const a = await fromCard(f, conn.id, "caio");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: a.id });
    const routine = await channelRoutine(f, { agentId: a.id, prompt: "Veja as notas no e-mail.", report: "always" });
    const run = async (at: number) => {
      const rr = await fire(f, routine.id, minutesFromNow(at), "schedule");
      await drainOutbox(f.db, f.handlers);
      const [said] = await f.db
        .select()
        .from(messages)
        .where(and(eq(messages.authorAgentId, a.id), eq(messages.channelId, f.general.id)))
        .orderBy(desc(messages.createdAt))
        .limit(1);
      return { status: (await agentRunRow(f, rr.agentRunId)).status, said: said?.body };
    };
    // Twice the same, so its reads are kept as the routine's own steps.
    await run(-30);
    expect(await run(-20)).toEqual({ status: "done", said: QUIET });
    expect((await settlePickedAccess(f.db)).settled).toHaveLength(1);
    expect(await run(-10)).toEqual({
      status: "done",
      said: OFF,
    });
    expect(seen.at(-1)).toContain("Only an admin can change that");
    expect(seen.at(-1)).toContain("Ferramentas e acesso");
  }, 60_000);
});
