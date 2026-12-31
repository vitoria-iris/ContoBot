import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  createArtifact,
  createChannel,
  getLocalApp,
  getLocalAppDocument,
  listLocalApps,
  NotFoundError,
  openDm,
  removeLocalApp,
  runLocalAppRpc,
  saveLocalApp,
  setFileSharing,
  updateArtifact,
  updateLocalApp,
} from "../src";
import { addMember, type Fixture, setup as openFixture } from "./fixtures";

/** Who sees a saved mini-app follows the conversation it came from (ADR 0151, docs/adr/doug-0133-mini-apps.md). */
let opened: Fixture | null = null;
const setup = async () => {
  opened = await openFixture();
  return opened;
};
afterEach(async () => {
  await opened?.close();
  opened = null;
});

const depsOf = (f: Fixture) => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
const page = (html: string) => ({ kind: "html" as const, html, uses: ["state"] });

/** An agent's page kept in the conversation and saved by `ownerId`, with two versions. */
async function appIn(f: Fixture, channelId: string, ownerId: string) {
  const actor = { type: "agent" as const, agentId: f.agent.id, channelId };
  const art = await createArtifact(f.artifactDeps, actor, f.org.id, {
    title: "Simulador",
    channelId,
    content: page("<h1>v1</h1>"),
  });
  const { app } = await saveLocalApp(depsOf(f), ownerId, f.org.id, { artifactId: art.id });
  await updateArtifact(f.artifactDeps, actor, f.org.id, art.id, { content: page("<h1>v2</h1>") });
  return { app, art };
}

const sees = async (f: Fixture, userId: string, appId: string) =>
  (await listLocalApps(depsOf(f), userId, f.org.id)).some((a) => a.id === appId);

/** Every way into one app, each answering as if it didn't exist. */
async function expectClosed(f: Fixture, userId: string, appId: string) {
  const deps = depsOf(f);
  const rpc = { db: f.db, keyWrappers: [f.keyWrapper], publicUrl: "https://chat.example.com" };
  const state = (method: string, params: Record<string, unknown>) =>
    runLocalAppRpc(rpc, userId, f.org.id, appId, { method, params });
  expect(await sees(f, userId, appId)).toBe(false);
  for (const open of [
    () => getLocalApp(deps, userId, f.org.id, appId),
    () => getLocalAppDocument(deps, userId, f.org.id, appId),
    () => getLocalAppDocument(deps, userId, f.org.id, appId, 1),
    () => updateLocalApp(deps, userId, f.org.id, appId, { name: "Outro nome" }),
    () => updateLocalApp(deps, userId, f.org.id, appId, { pinnedRev: 1 }),
    () => state("contobot/state/keys", {}),
    () => state("contobot/state/get", { key: "k" }),
    () => state("contobot/state/set", { key: "k", value: 1 }),
    () => state("contobot/connectors/list", {}),
    () => state("contobot/connectors/call", { connector: "github", tool: "pull_request_read", args: {} }),
    () => removeLocalApp(deps, userId, f.org.id, appId),
  ]) {
    await expect(open()).rejects.toBeInstanceOf(NotFoundError);
  }
}

describe("who sees a saved mini-app", () => {
  test("one from a direct conversation is its people's, on every path", async () => {
    const f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const admin = await addMember(f.db, f.org.id, "admin", "Admin");
    const withAgent = await openDm(f.db, bob.id, f.org.id, { agentId: f.agent.id });
    const { app } = await appIn(f, withAgent.id, bob.id);

    await expectClosed(f, admin.id, app.id);
    await expectClosed(f, f.owner.id, app.id);
    expect(await sees(f, bob.id, app.id)).toBe(true);
    expect((await getLocalAppDocument(depsOf(f), bob.id, f.org.id, app.id)).html).toBe("<h1>v2</h1>");

    // Between two people: both see it, whoever saved it.
    const carol = await addMember(f.db, f.org.id, "member", "Carol");
    const between = await openDm(f.db, bob.id, f.org.id, { userId: carol.id });
    const theirs = await createArtifact(f.artifactDeps, { type: "person", userId: bob.id }, f.org.id, {
      title: "Comparador",
      channelId: between.id,
      content: page("<h1>v1</h1>"),
    });
    const { app: shared } = await saveLocalApp(depsOf(f), bob.id, f.org.id, { artifactId: theirs.id });
    expect(await sees(f, carol.id, shared.id)).toBe(true);
    await expectClosed(f, admin.id, shared.id);
  });

  test("an app whose conversation is gone, or that a live file of a direct conversation holds, stays closed", async () => {
    const f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const dm = await openDm(f.db, bob.id, f.org.id, { agentId: f.agent.id });
    const { app } = await appIn(f, dm.id, bob.id);

    // The conversation of a live file kept in the DM is read by who reads that file.
    const [talk] = await f.db
      .insert(schema.channels)
      .values({ orgId: f.org.id, name: "file-talk", kind: "file", visibility: "private" })
      .returning();
    if (!talk) throw new Error("no conversation");
    const doc = await createArtifact(
      f.artifactDeps,
      { type: "agent", agentId: f.agent.id, channelId: dm.id },
      f.org.id,
      { title: "Notas", channelId: dm.id, content: { kind: "document", markdown: "# Notas" } },
    );
    await f.db.update(schema.artifacts).set({ conversationChannelId: talk.id }).where(eq(schema.artifacts.id, doc.id));
    await f.db.update(schema.localApps).set({ channelId: talk.id }).where(eq(schema.localApps.id, app.id));
    await expectClosed(f, f.owner.id, app.id);
    expect(await sees(f, bob.id, app.id)).toBe(true);

    await f.db.update(schema.localApps).set({ channelId: crypto.randomUUID() }).where(eq(schema.localApps.id, app.id));
    await expectClosed(f, f.owner.id, app.id);
    expect(await sees(f, bob.id, app.id)).toBe(true);
  });

  test("whoever saved one from a file shared with them keeps it while the file is shared", async () => {
    const f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const carol = await addMember(f.db, f.org.id, "member", "Carol");
    const dm = await openDm(f.db, bob.id, f.org.id, { agentId: f.agent.id });
    const actor = { type: "agent" as const, agentId: f.agent.id, channelId: dm.id };
    const art = await createArtifact(f.artifactDeps, actor, f.org.id, {
      title: "Simulador",
      channelId: dm.id,
      content: page("<h1>v1</h1>"),
    });
    const share = (mode: "everyone" | "conversation") =>
      setFileSharing(f.artifactDeps, bob.id, f.org.id, art.id, { mode, userIds: [], roleIds: [] });
    await share("everyone");
    const { app } = await saveLocalApp(depsOf(f), carol.id, f.org.id, { artifactId: art.id });
    expect(app.ownerUserId).toBe(carol.id);
    await share("conversation");
    await expectClosed(f, carol.id, app.id);
    expect(await sees(f, bob.id, app.id)).toBe(true);
  });

  test("administrators keep seeing the ones from any channel", async () => {
    const f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const admin = await addMember(f.db, f.org.id, "admin", "Admin");
    const carol = await addMember(f.db, f.org.id, "member", "Carol");
    const priv = await createChannel(f.db, bob.id, f.org.id, { name: "carteira", visibility: "private" });
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: priv.id, agentId: f.agent.id });
    const { app } = await appIn(f, priv.id, bob.id);
    expect(await sees(f, admin.id, app.id)).toBe(true);
    expect((await getLocalApp(depsOf(f), admin.id, f.org.id, app.id)).canChange).toBe(true);
    await expectClosed(f, carol.id, app.id);
  });
});
