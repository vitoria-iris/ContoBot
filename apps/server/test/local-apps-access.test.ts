import { afterEach, expect, test } from "bun:test";
import { createApiKeyConnection, createArtifact, openDm } from "@contobot/engine";
import { fakeGithubMcp } from "../../../packages/engine/test/fake-mcp";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** Mini-apps over HTTP: who opens one (ADR 0151) and what one may do in a connected service (doug-0133). */
let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const idOf = async (b: ReturnType<typeof browser>) =>
  ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;

test("an app saved from a direct conversation answers only its people, and none changes a connected service", async () => {
  const github = fakeGithubMcp({ issueWrite: true });
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", LOCAL_APPS: "true" }, mcpConnect: github.connect });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const base = `/api/app/organizations/${orgId}/local-apps`;
  const save = async (b: ReturnType<typeof browser>, where: string, uses: string[]) => {
    const art = await createArtifact(t!.engine.artifacts, { type: "agent", agentId, channelId: where }, orgId, {
      title: "Simulador",
      channelId: where,
      content: { kind: "html", html: "<!doctype html><h1>Simulador</h1>", uses },
    });
    const res = await b(base, { json: { artifactId: art.id } });
    expect(res.status).toBe(201);
    return ((await res.json()) as { app: { id: string } }).app.id;
  };

  const dm = await openDm(t.db, await idOf(member), orgId, { agentId });
  const direct = await save(member, dm.id, ["state"]);
  const listed = async (b: ReturnType<typeof browser>) =>
    ((await (await b(base)).json()) as { apps: { id: string }[] }).apps.map((a) => a.id);
  expect(await listed(member)).toContain(direct);
  expect((await member(`${base}/${direct}/document`)).status).toBe(200);

  expect(await listed(owner)).not.toContain(direct);
  const rpc = { method: "contobot/state/keys", params: {} };
  for (const [method, path, json] of [
    ["GET", "", undefined],
    ["GET", "/document", undefined],
    ["GET", "/document?rev=1", undefined],
    ["PATCH", "", { name: "Outro" }],
    ["POST", "/rpc", rpc],
    ["DELETE", "", undefined],
  ] as const) {
    const res = await owner(`${base}/${direct}${path}`, json ? { method, json } : { method });
    expect([method, path, res.status]).toEqual([method, path, 404]);
  }
  expect(await listed(member)).toContain(direct);

  await createApiKeyConnection(
    { db: t.db, keyWrappers: [t.adapters.keyWrapper], publicUrl: t.config.PUBLIC_URL },
    await idOf(owner),
    orgId,
    { connector: "github", apiKey: "ghp_fakeKeyForTests_123456789" },
  );
  const open = await save(owner, channelId, ["github:pull_request_read", "github:issue_write"]);
  const call = (tool: string, args: object, extra: object = {}) =>
    owner(`${base}/${open}/rpc`, {
      json: { method: "contobot/connectors/call", params: { connector: "github", tool, args }, ...extra },
    });
  const issue = { owner: "acme", repo: "app", title: "Teste" };
  for (const extra of [{}, { engaged: true }]) {
    const res = await call("issue_write", issue, extra);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: "local_app.read_only" } });
  }
  expect((await call("pull_request_read", { owner: "acme", repo: "app", pullNumber: 1 })).status).toBe(200);
  expect(github.calls.map((c) => c.tool)).toEqual(["pull_request_read"]);
});
