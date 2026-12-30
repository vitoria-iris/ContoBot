import { expect, test } from "bun:test";
import { rowsOf, sql } from "@contobot/db";
import { followsThreadSql } from "../src/follows";
import { setup } from "./fixtures";

test("whether a person wrote in a thread is one look in an index of both", async () => {
  const f = await setup();
  const rootId = crypto.randomUUID();
  // Enough to tell the indexes apart: a long thread of others, much the person wrote elsewhere, and most messages neither.
  await f.db.execute(sql`insert into messages (id, org_id, channel_id, thread_id, author_type, author_user_id, body)
    select gen_random_uuid(), ${f.org.id}::uuid, ${f.general.id}::uuid,
      case when n % 100 = 0 then ${rootId}::uuid else gen_random_uuid() end,
      'person', case when n % 20 = 1 then ${f.owner.id} end, 'x'
    from generate_series(1, 4000) n`);
  await f.db.execute(sql`analyze messages`);
  await f.db.execute(sql`set enable_seqscan = off`);
  await f.db.execute(sql`set enable_bitmapscan = off`);
  const root = sql`${rootId}::uuid`;
  const plan = rowsOf<{ "QUERY PLAN": string }>(
    await f.db.execute(sql`explain select ${followsThreadSql(f.org.id, f.owner.id, root)} as following`),
  ).map((r) => r["QUERY PLAN"]);
  await f.close();
  // By the thread alone Postgres reads all of it, by the person alone everything they ever wrote.
  const wrote = plan.filter((line) => /Index Cond: .*\bthread_id = /.test(line));
  expect(wrote.length).toBeGreaterThan(0);
  expect(wrote.filter((line) => !line.includes("author_user_id = "))).toEqual([]);
});
