import { expect, test } from "bun:test";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createDatabase, MIGRATIONS_LOCK, migrateInSteps, migrationsFolder } from "../src/client";

/** A real server only (`TEST_DATABASE_URL`): the built-in database is one process's and takes no lock. */
const server = process.env.TEST_DATABASE_URL;

test.skipIf(!server)("processes booting together take turns on the migrations: each one is recorded once", async () => {
  const admin = postgres(server as string, { max: 1, onnotice: () => {} });
  const name = `agenteschat_test_${crypto.randomUUID().replaceAll("-", "")}`;
  await admin.unsafe(`create database ${name}`);
  const url = new URL(server as string);
  url.pathname = `/${name}`;
  const holder = postgres(url.toString(), { max: 1, onnotice: () => {} });
  // A pool of one, as the scripts open: the lock must not take the connection the migrations need.
  const processes = [0, 1].map(() => createDatabase({ url: url.toString(), poolMax: 1 }));
  try {
    await holder`select pg_advisory_lock(${MIGRATIONS_LOCK}::bigint)`;
    const runs = processes.map((p) => p.migrate());
    await Bun.sleep(300);
    const [before] = await holder`select to_regclass('drizzle.__drizzle_migrations') as t`;
    expect(before?.t).toBeNull();
    await holder`select pg_advisory_unlock(${MIGRATIONS_LOCK}::bigint)`;
    await Promise.all(runs);
    const [row] =
      await holder`select count(*)::int as n, count(distinct hash)::int as kinds from drizzle.__drizzle_migrations`;
    expect(row?.n).toBeGreaterThan(0);
    expect(row?.n).toBe(row?.kinds);
  } finally {
    await holder.end({ timeout: 5 });
    for (const p of processes) await p.close();
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.end({ timeout: 5 });
  }
});

test.skipIf(!server)(
  "a migration behind another session's lock lets go of its tables, says who holds it, and is applied after",
  async () => {
    const admin = postgres(server as string, { max: 1, onnotice: () => {} });
    const name = `agenteschat_test_${crypto.randomUUID().replaceAll("-", "")}`;
    await admin.unsafe(`create database ${name}`);
    const url = new URL(server as string);
    url.pathname = `/${name}`;
    const others = postgres(url.toString(), {
      max: 2,
      onnotice: () => {},
      connection: { application_name: "a dump" },
    });
    const handle = createDatabase({ url: url.toString(), poolMax: 1 });
    const applied = async () =>
      (await others`select count(*)::int as n from drizzle.__drizzle_migrations`)[0]?.n as number;
    try {
      const pending = readMigrationFiles({ migrationsFolder }).length - 1;
      await migrateInSteps(drizzle(others, { casing: "snake_case" }), migrationsFolder, pending);
      let release = () => {};
      let gaveUp: (by: object[]) => void = () => {};
      const first = new Promise<object[]>((r) => (gaveUp = r));
      const locked = Promise.withResolvers<void>();
      // Read by all, written by nobody: the migration waits as it records itself, its tables changed and still its own.
      const holder = others.begin(async (tx) => {
        await tx`lock table drizzle.__drizzle_migrations in share mode`;
        locked.resolve();
        await new Promise<void>((r) => (release = r));
      });
      await locked.promise;
      const started = Date.now();
      const run = handle.migrate((by) => gaveUp(by));
      expect(await first).toMatchObject([{ app: "a dump", state: "idle in transaction" }]);
      expect(Date.now() - started).toBeLessThan(9_000);
      // Rolled back: it holds nothing the app's queries would wait for.
      const [held] = await others`select count(*)::int as n from pg_locks l join pg_class c on c.oid = l.relation
        where l.database = (select oid from pg_database where datname = current_database())
          and l.mode = 'AccessExclusiveLock' and c.relkind = 'r'`;
      expect(held?.n).toBe(0);
      expect(await applied()).toBe(pending);
      release();
      await holder;
      await run;
      expect(await applied()).toBe(pending + 1);
    } finally {
      await others.end({ timeout: 5 });
      await handle.close();
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end({ timeout: 5 });
    }
  },
  120_000,
);
