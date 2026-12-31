import { afterEach, expect, test } from "bun:test";
import { createMemoryBlobStore } from "@contobot/adapters";
import { eq, schema } from "@contobot/db";
import {
  ackRelayInbox,
  addClientMark,
  consolidateOrg,
  createArtifact,
  createChannel,
  deleteArtifact,
  insertMessage,
  purgeDeletedArtifacts,
  purgeExpiredRelayInbox,
  registerAgentMailRelay,
  removeClientMark,
} from "../src";
import { mapWithConcurrency } from "../src/concurrency";
import { type Fixture, setup } from "./fixtures";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const VOICE = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** Runs `work` counting how many are going at once. */
function gauge() {
  let going = 0;
  const seen = { peak: 0, calls: 0 };
  const run = async <T>(work: () => Promise<T>) => {
    seen.calls++;
    seen.peak = Math.max(seen.peak, ++going);
    try {
      await Bun.sleep(1);
      return await work();
    } finally {
      going--;
    }
  };
  return { seen, run };
}

/** A storage that counts its writes and deletes, and fails the deletes of `failing`. */
function countingStore() {
  const base = createMemoryBlobStore();
  const puts = gauge();
  const deletes = gauge();
  const deleted: string[] = [];
  const failing = new Set<string>();
  return {
    ...base,
    puts: puts.seen,
    deletes: deletes.seen,
    deleted,
    failing,
    put: (key: string, body: Uint8Array, opts: { contentType: string }) => puts.run(() => base.put(key, body, opts)),
    delete: (key: string) =>
      deletes.run(async () => {
        deleted.push(key);
        if (failing.has(key)) throw new Error("storage is away");
        await base.delete(key);
      }),
  };
}

test("at most the limit at once, in the order asked", async () => {
  const { seen, run } = gauge();
  const doubled = await mapWithConcurrency([1, 2, 3, 4, 5], 2, (n) => run(async () => n * 2));
  expect(doubled).toEqual([2, 4, 6, 8, 10]);
  expect(seen.peak).toBe(2);
  expect(await mapWithConcurrency([], 2, async (n) => n)).toEqual([]);
});

test("a purged file's copies go several at once, each storage opened once; one that fails keeps none of the rest", async () => {
  f = await setup();
  const [own, server] = [countingStore(), countingStore()];
  const ownConfig = Bun.randomUUIDv7();
  let opened = 0;
  const deps = {
    ...f.artifactDeps,
    blobs: {
      forOrg: async (orgId: string) => ({ storageConfigId: null, store: server, prefix: `orgs/${orgId}/` }),
      forConfig: async (_orgId: string, configId: string | null) => {
        opened++;
        return configId === ownConfig ? own : server;
      },
    },
  };
  const file = await createArtifact(deps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Relatório",
    content: { kind: "html", html: "<p>v1</p>" },
  });
  const keyOf = (version: number) => `orgs/${f.org.id}/artifacts/${file.id}/v${version}`;
  await f.db.insert(schema.artifactVersions).values(
    [2, 3, 4, 5].map((version) => ({
      orgId: f.org.id,
      artifactId: file.id,
      version,
      blobKey: keyOf(version),
      contentType: "text/html",
      size: 10,
      sha256: "b".repeat(64),
      storageConfigId: version > 3 ? ownConfig : null,
      authorType: "person" as const,
      authorId: f.owner.id,
    })),
  );
  await deleteArtifact(deps, f.owner.id, f.org.id, file.id);
  await f.db
    .update(schema.artifacts)
    .set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) })
    .where(eq(schema.artifacts.id, file.id));
  server.failing.add(keyOf(2));
  opened = 0;

  expect(await purgeDeletedArtifacts(deps)).toBe(5);
  expect(opened).toBe(2);
  for (const version of [2, 3]) expect(server.deleted).toContain(keyOf(version));
  for (const version of [4, 5]) expect(own.deleted).toContain(keyOf(version));
  // Every copy of a version, not only its contents: three versions here, two on the workspace's own storage.
  expect(server.deleted.length / 3).toBe(own.deleted.length / 2);
  expect(new Set(server.deleted).size).toBe(server.deleted.length);
  expect(server.deletes.peak).toBeGreaterThan(1);
  expect(server.deletes.peak + own.deletes.peak).toBeLessThanOrEqual(24);
  expect(
    await f.db.select().from(schema.artifactVersions).where(eq(schema.artifactVersions.artifactId, file.id)),
  ).toEqual([]);
});

test("a client's mark: a refused file stores nothing, not even the voice; good ones keep their order", async () => {
  f = await setup();
  const store = countingStore();
  const [post] = await f.db
    .insert(schema.portalPosts)
    .values({
      orgId: f.org.id,
      client: "padaria",
      type: "carousel",
      title: "Campanha",
      caption: "Legenda",
      status: "sent",
      version: 1,
    })
    .returning();
  const deps = { db: f.db, blobs: store };
  const row = { orgId: f.org.id, client: "padaria", name: "Padaria Modelo", logo: null };
  const voice = { bytes: VOICE, contentType: "audio/mp4", seconds: 2, wave: [0.3] };
  const png = (name: string) => ({ name, contentType: "image/png", bytes: PNG });
  const mark = (files: ReturnType<typeof png>[]) =>
    addClientMark(deps, row, post?.id ?? "", { version: 1, text: "trocar", voice, files });

  await expect(
    mark([png("boa.png"), { name: "ruim.exe", contentType: "application/octet-stream", bytes: PNG }]),
  ).rejects.toMatchObject({ code: "portal.bad_file" });
  expect(store.puts.calls).toBe(0);

  const names = ["a.png", "b.png", "c.png"];
  const kept = await mark(names.map(png));
  expect(kept.attachments.map((a) => a.name)).toEqual(names);
  expect(store.puts.peak).toBe(3);

  store.failing.add(kept.attachments[0]?.key ?? "");
  await removeClientMark(deps, row, kept.id);
  expect(store.deleted).toHaveLength(4);
  expect(store.deletes.peak).toBe(4);
});

test("the mail relay deletes taken and expired messages eight at a time, whatever fails", async () => {
  f = await setup();
  const store = countingStore();
  const { instanceId } = await registerAgentMailRelay(f.db, {});
  const [installation] = await f.db
    .select()
    .from(schema.agentMailRelayInstallations)
    .where(eq(schema.agentMailRelayInstallations.id, instanceId));
  if (!installation) throw new Error("no installation");
  const now = new Date();
  const waiting = async (name: string, count: number, expiresAt: Date) => {
    const rows = Array.from({ length: count }, (_, i) => ({
      id: Bun.randomUUIDv7(),
      installationId: installation.id,
      address: "dev.modelo@mail.test",
      deliveryId: `${name}-${i}`,
      fromAddress: "cliente@example.com",
      rawKey: `relay/${name}-${i}.eml`,
      size: 64,
      receivedAt: now,
      expiresAt,
    }));
    await f.db.insert(schema.agentMailRelayInbox).values(rows);
    return rows;
  };
  const taken = await waiting("taken", 16, new Date(now.getTime() + 86_400_000));
  store.failing.add("relay/taken-3.eml");
  const deps = { db: f.db, blobs: store };
  expect(
    await ackRelayInbox(
      deps,
      installation,
      taken.map((r) => r.id),
      now,
    ),
  ).toBe(16);
  expect(store.deleted).toHaveLength(16);
  expect(store.deletes.peak).toBe(8);
  await waiting("late", 4, new Date(now.getTime() - 1000));
  expect(await purgeExpiredRelayInbox({ ...deps, now })).toBe(20);
  expect(await f.db.select().from(schema.agentMailRelayInbox)).toEqual([]);
});

test("the daily pass sums up busy channels three at a time", async () => {
  f = await setup();
  const now = new Date();
  for (let c = 0; c < 5; c++) {
    const channel = await createChannel(f.db, f.owner.id, f.org.id, { name: `obra-${c}`, visibility: "public" });
    for (let i = 0; i < 30; i++)
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: channel.id,
        author: { type: "person", userId: f.owner.id },
        body: `Etapa ${i} da obra ${c}`,
        createdAt: new Date(now.getTime() - 3600_000 + i * 1000),
      });
  }
  const { seen, run } = gauge();
  const gateway = Object.create(f.context.gateway, {
    complete: {
      value: (input: Parameters<typeof f.context.gateway.complete>[0]) => run(() => f.context.gateway.complete(input)),
    },
  });
  await consolidateOrg({ ...f.context, gateway }, f.org.id, now);
  const summaries = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.kind, "period_summary"));
  expect(summaries).toHaveLength(5);
  expect(seen.peak).toBe(3);
});
