import { afterEach, expect, test } from "bun:test";
import {
  MASKED_SECRET,
  observeSnapshot,
  type ScreenAction,
  type ScreenSurface,
  type TaughtTaskDeps,
} from "@contobot/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

function fakeSurface(initialSnapshot: string) {
  let url = "https://forms.example.com/novo";
  const actions: ScreenAction[] = [];
  const surface: ScreenSurface = {
    kind: "browser",
    async observe() {
      return observeSnapshot({ text: initialSnapshot, url });
    },
    async perform(action) {
      actions.push(action);
      if (action.kind === "open") url = action.url;
      return { ok: true, observation: observeSnapshot({ text: initialSnapshot, url }) };
    },
    async capture() {
      return null;
    },
  };
  return { surface, actions };
}

test("app API and integration API save, list, post card and replay taught tasks without model calls", async () => {
  const fake = fakeSurface(
    ['- textbox "Nome" [ref=e1]', '- textbox "Senha" [ref=e2]', '- button "Salvar" [ref=e3]'].join("\n"),
  );

  const taughtTasks: TaughtTaskDeps = {
    db: undefined as never,
    resolveBrowser: async () => ({ ok: true, surface: fake.surface }),
  };

  t = await createTestServer({ taughtTasks });
  taughtTasks.db = t.db;

  const b = browser(t);
  await signUp(b, "vitoria@example.com");
  const { orgId, channelId, agentId } = await seedOrg(b);

  // 1. Create taught task — password value is stripped before saving
  const created = await b(`/api/app/organizations/${orgId}/taught-tasks`, {
    json: {
      name: "Cadastrar cliente",
      agentId,
      steps: [
        { kind: "fill", field: "Nome", inputName: "nome" },
        { kind: "fill", field: "Senha", value: "SegredoGravacao123" },
        { kind: "click", field: "Salvar", submits: true },
      ],
    },
  });
  expect(created.status).toBe(201);
  const task = (await created.json()) as { slug: string; id: string };
  expect(task.slug).toBe("cadastrar-cliente");
  expect(JSON.stringify(task)).not.toContain("SegredoGravacao123");

  // 2. List taught tasks
  const listRes = await b(`/api/app/organizations/${orgId}/taught-tasks`);
  expect(listRes.status).toBe(200);
  const listed = (await listRes.json()) as { tasks: unknown[] };
  expect(listed.tasks).toHaveLength(1);

  // 3. Post interactive card in conversation
  const cardRes = await b(`/api/app/organizations/${orgId}/taught-tasks/${task.slug}/card`, {
    json: { channelId },
  });
  expect(cardRes.status).toBe(201);

  // 4. Replay via app API with new values and secret
  const runRes = await b(`/api/app/organizations/${orgId}/taught-tasks/${task.slug}/run`, {
    json: {
      inputs: { nome: "Empresa Alpha" },
      secrets: { senha: "NovaSenhaSecreta!42" },
      channelId,
    },
  });
  expect(runRes.status).toBe(200);
  const runBody = (await runRes.json()) as { run: { status: string; submitted: boolean }; text: string };
  expect(runBody.run.status).toBe("ok");
  expect(runBody.run.submitted).toBe(true);
  expect(runBody.text).toContain("Nome: Empresa Alpha");
  expect(runBody.text).toContain(`Senha: ${MASKED_SECRET}`);
  expect(JSON.stringify(runBody)).not.toContain("NovaSenhaSecreta!42");

  // 5. Replay via Integration API POST /api/v1/taught-tasks/:slug/run
  const appRes = await b(`/api/app/organizations/${orgId}/integration-apps`, {
    json: { name: "ERP Sync", channels: [{ channelId, canPost: true }] },
  });
  expect(appRes.status).toBe(201);
  const integration = (await appRes.json()) as { token: string };
  const v1Run = await t.app.request(`/api/v1/taught-tasks/${task.slug}/run`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${integration.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      inputs: { nome: "Empresa Beta" },
      secrets: { senha: "OutraSenha!99" },
    }),
  });
  expect(v1Run.status).toBe(200);
  const v1Body = (await v1Run.json()) as { status: string; submitted: boolean; text: string };
  expect(v1Body.status).toBe("ok");
  expect(v1Body.submitted).toBe(true);
  expect(v1Body.text).toContain("Nome: Empresa Beta");
  expect(JSON.stringify(v1Body)).not.toContain("OutraSenha!99");
});
