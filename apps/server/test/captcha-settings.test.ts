import { afterEach, expect, test } from "bun:test";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

interface View {
  enabled: boolean;
  agents: { id: string; allowed: boolean }[];
  history: unknown[];
}

test("captcha settings API: off at first, an owner turns it on and chooses an agent, nobody else may", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const path = `/api/app/organizations/${orgId}/captcha`;
  const read = async (r: Response | Promise<Response>) => (await (await r).json()) as View;

  const first = await read(owner(path));
  expect(first).toMatchObject({ enabled: false, history: [] });
  expect(first.agents).toContainEqual({ id: agentId, name: expect.any(String), allowed: false } as never);

  expect((await read(owner(path, { method: "PUT", json: { enabled: true } }))).agents.some((a) => a.allowed)).toBe(
    false,
  );
  const chosen = await read(owner(`${path}/agents/${agentId}`, { method: "PUT", json: { allowed: true } }));
  expect(chosen.agents.find((a) => a.id === agentId)?.allowed).toBe(true);

  // Somebody of another workspace, and nobody signed in.
  const other = browser(t);
  await signUp(other, "other@example.com");
  await seedOrg(other);
  for (const [url, json] of [
    [path, undefined],
    [path, { enabled: false }],
    [`${path}/agents/${agentId}`, { allowed: false }],
  ] as const) {
    const init = json ? { method: "PUT", json } : undefined;
    expect([403, 404]).toContain((await other(url, init)).status);
    expect((await browser(t)(url, init)).status).toBe(401);
  }
  // An agent of the other workspace is never reached through this one.
  expect(
    (await owner(`${path}/agents/${crypto.randomUUID()}`, { method: "PUT", json: { allowed: true } })).status,
  ).toBe(404);
  expect((await read(owner(path))).enabled).toBe(true);
});
