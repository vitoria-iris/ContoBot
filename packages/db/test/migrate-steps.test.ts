import { expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { migrateInSteps, migrationsFolder } from "../src/client";

const migrations = readMigrationFiles({ migrationsFolder });
/** 0215 adds channel_kind's `task`, and 0229 uses it: a server from before 0215 meets both in one update. */
const beforeTask = migrations.findIndex((m) => m.sql.some((s) => s.includes("ADD VALUE 'task'")));
/** The migration that builds the outbox's indexes, and so must not hold the queue's writes while it does. */
const beforeBusy = migrations.findIndex((m) => m.sql.some((s) => s.includes('"outbox_created_idx"')));
/** The indexes it builds concurrently. */
const BUSY = "array['outbox_created_idx', 'outbox_run_jobs_idx', 'agent_run_steps_tool_calls_idx']::regclass[]";

/** Why Postgres refuses the pending migrations as Drizzle's own migrate runs them: all in one transaction. */
const refusal = (db: Parameters<typeof migrate>[0]) =>
  migrate(db, { migrationsFolder }).then(
    () => "",
    (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
  );

test("a database several versions behind migrates in one go, enum values added and used on the way", async () => {
  expect(beforeTask).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  try {
    await migrateInSteps(db, migrationsFolder, beforeTask);
    expect(await refusal(db)).toContain('unsafe use of new value "task"');
    await migrateInSteps(db, migrationsFolder);
    const { rows } = await pg.query<{ n: number }>("select count(*)::int as n from drizzle.__drizzle_migrations");
    expect(rows[0]?.n).toBe(migrations.length);
  } finally {
    await pg.close();
  }
}, 180_000);

test("an index of a busy table is built in no transaction, and again when a build left it invalid", async () => {
  expect(beforeBusy).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  const state = async () => {
    const { rows } = await pg.query(
      `select (select count(*)::int from drizzle.__drizzle_migrations) as applied,
              (select count(*)::int from pg_index where indexrelid = any (${BUSY}) and indisvalid) as valid`,
    );
    return rows[0];
  };
  try {
    await migrateInSteps(db, migrationsFolder, beforeBusy);
    expect(await refusal(db)).toContain("CONCURRENTLY cannot run inside a transaction block");
    await migrateInSteps(db, migrationsFolder, beforeBusy + 1);
    expect(await state()).toEqual({ applied: beforeBusy + 1, valid: 3 });
    // Builds that were cut short: their indexes are there, invalid, and the migration unrecorded.
    await pg.exec(
      `update pg_index set indisvalid = false where indexrelid = any (${BUSY});
       delete from drizzle.__drizzle_migrations where created_at = ${migrations[beforeBusy]?.folderMillis}`,
    );
    await migrateInSteps(db, migrationsFolder);
    expect(await state()).toEqual({ applied: migrations.length, valid: 3 });
  } finally {
    await pg.close();
  }
}, 180_000);

/**
 * PGlite is one session, so nothing there can hold a lock against a migration: this one ends as `lock_timeout` ends it,
 * by its SQLSTATE, on its first `locked` tries, counted by a sequence, which no rollback takes back.
 */
async function lockedMigration(locked: number, code = "55P03") {
  const folder = mkdtempSync(join(tmpdir(), "agentes-migrations-"));
  mkdirSync(join(folder, "meta"));
  const entries = ["0000_first", "0001_locked"].map((tag, idx) => ({ idx, version: "7", when: idx + 1, tag }));
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ entries }));
  writeFileSync(join(folder, "0000_first.sql"), "create table first (id int);");
  writeFileSync(
    join(folder, "0001_locked.sql"),
    `do $$ begin if nextval('tries') <= ${locked} then raise exception 'locked' using errcode = '${code}'; end if; end $$;`,
  );
  const pg = new PGlite();
  await pg.exec("create sequence tries");
  let now = Date.now();
  setSystemTime(now);
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => {
    now += Number(ms);
    setSystemTime(now);
  });
  /** Whether each try that gave up had left the first migration's table behind. */
  const left: Promise<unknown>[] = [];
  /** What each of them was told to be. */
  const deadlocks: boolean[] = [];
  // The two of this folder alone: ContoBot's own columns need its tables.
  const failed = await migrateInSteps(drizzle(pg), folder, 2, (deadlock) => {
    deadlocks.push(deadlock);
    left.push(pg.query("select to_regclass('first') as t").then(({ rows }) => (rows[0] as { t: unknown }).t));
  }).then(
    () => null,
    (e: Error & { cause?: { code?: string } }) => e.cause?.code,
  );
  const [state] = (
    await pg.query<{ tries: number; applied: number }>(
      `select (select last_value::int from tries) as tries,
              (select count(*)::int from drizzle.__drizzle_migrations) as applied`,
    )
  ).rows;
  sleep.mockRestore();
  setSystemTime();
  await pg.close();
  rmSync(folder, { recursive: true });
  return { failed, left: await Promise.all(left), deadlocks, ...state };
}

test("a step that waited too long for a lock is rolled back whole and tried again, for minutes at most", async () => {
  expect(await lockedMigration(2)).toEqual({
    failed: null,
    left: [null, null],
    deadlocks: [false, false],
    tries: 3,
    applied: 2,
  });
  const stuck = await lockedMigration(1_000);
  expect(stuck).toMatchObject({ failed: "55P03", applied: 0 });
  expect(stuck.left.length).toBe(30);
  // Of two that wait for each other, Postgres may end the migration.
  expect(await lockedMigration(1, "40P01")).toEqual({
    failed: null,
    left: [null],
    deadlocks: [true],
    tries: 2,
    applied: 2,
  });
  // Any other error is final.
  expect(await lockedMigration(1, "23505")).toEqual({
    failed: "23505",
    left: [],
    deadlocks: [],
    tries: 1,
    applied: 0,
  });
}, 60_000);

test("a migration that is wrong stops the update at once, and the error says which statement and why", async () => {
  const folder = mkdtempSync(join(tmpdir(), "agentes-migrations-"));
  mkdirSync(join(folder, "meta"));
  const entries = ["0000_first", "0001_wrong"].map((tag, idx) => ({ idx, version: "7", when: idx + 1, tag }));
  writeFileSync(join(folder, "meta/_journal.json"), JSON.stringify({ entries }));
  writeFileSync(join(folder, "0000_first.sql"), "create table first (id int);");
  writeFileSync(join(folder, "0001_wrong.sql"), "alter table missing add column more int;");
  const pg = new PGlite();
  let locked = 0;
  try {
    const error = await migrateInSteps(drizzle(pg), folder, undefined, () => locked++).catch((e) => e);
    expect(error.message).toContain("alter table missing add column more int");
    expect(error.cause.message).toBe('relation "missing" does not exist');
    expect(locked).toBe(0);
    const { rows } = await pg.query("select to_regclass('first') as t, to_regclass('drizzle.__extra_schema') as extra");
    expect(rows).toEqual([{ t: null, extra: null }]);
  } finally {
    await pg.close();
    rmSync(folder, { recursive: true });
  }
}, 60_000);
