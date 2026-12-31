import { afterEach, beforeEach, expect, test } from "bun:test";
import { downloadDay } from "../src/http/download-day";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer();
});
afterEach(() => t.close());

test("the day in a downloaded file's name is the person's, never UTC's", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const me = (await (await owner("/api/auth/get-session")).json()) as { user: { id: string } };
  const day = (at: string, tz?: string) => downloadDay(t.db, me.user.id, orgId, tz, new Date(at));

  // 22:17 in São Paulo, already the 31st in UTC; 7:00 of the 31st in Tokyo, still the 30th in UTC.
  expect(await day("2026-12-31T01:17:00.000Z", "America/Sao_Paulo")).toBe("2026-12-30");
  expect(await day("2026-12-30T22:00:00.000Z", "Asia/Tokyo")).toBe("2026-12-31");

  // An app that says no zone, or one nobody knows: the workspace's own.
  const set = await owner(`/api/app/organizations/${orgId}/settings`, {
    method: "PATCH",
    json: { timezone: "America/Sao_Paulo" },
  });
  expect(set.status).toBe(200);
  expect(await day("2026-12-31T01:17:00.000Z")).toBe("2026-12-30");
  expect(await day("2026-12-31T01:17:00.000Z", "Nowhere/Land")).toBe("2026-12-30");
});
