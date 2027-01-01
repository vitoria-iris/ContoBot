import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@contobot/db";
import {
  createTaughtTask,
  createTaughtTasksToolSource,
  deleteTaughtTask,
  getTaughtTask,
  listTaughtTasks,
  MASKED_SECRET,
  observeSnapshot,
  postTaughtTaskCard,
  replayTaughtTask,
  runTaughtTask,
  type ScreenAction,
  type ScreenObservation,
  type ScreenSurface,
  sanitizeTaughtTaskDefinition,
  type TaughtTaskDeps,
  type TaughtTaskStep,
  tryTaughtTaskRoutine,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { channelRoutine, routineDeps, routineRunRow } from "./routine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

/**
 * Deterministic in-memory fake ScreenSurface driven by accessibility snapshots (no browser process, no LLM).
 */
function createFakeBrowserSurface(opts: {
  initialUrl?: string;
  initialSnapshot: string;
  onPerform?: (
    action: ScreenAction,
    state: { url: string; snapshot: string; actions: ScreenAction[] },
  ) => { ok: true; snapshot?: string; url?: string } | { ok: false; error: string } | undefined;
}) {
  const state = {
    url: opts.initialUrl ?? "https://app.example.com/form",
    snapshot: opts.initialSnapshot,
    actions: [] as ScreenAction[],
  };
  const makeObs = (): ScreenObservation => observeSnapshot({ text: state.snapshot, url: state.url });
  const surface: ScreenSurface = {
    kind: "browser",
    async observe() {
      return makeObs();
    },
    async perform(action) {
      state.actions.push(action);
      const custom = opts.onPerform?.(action, state);
      if (custom && !custom.ok) return { ok: false, error: custom.error };
      if (action.kind === "open") state.url = action.url;
      if (custom?.url) state.url = custom.url;
      if (custom?.snapshot) state.snapshot = custom.snapshot;
      return { ok: true, observation: makeObs() };
    },
    async capture() {
      return null;
    },
  };
  return { surface, state };
}

describe("taught tasks: deterministic replay & secret hygiene", () => {
  test("sanitizes password and credit card values so secrets never enter stored steps or inputs", () => {
    const raw: TaughtTaskStep[] = [
      { kind: "open", url: "https://portal.example.com/checkout" },
      { kind: "fill", field: "Nome", value: "Ana Costa" },
      { kind: "fill", field: "Senha", value: "SuperSegredo#99" },
      { kind: "fill", field: "Número do cartão", value: "4111 1111 1111 1111" },
      { kind: "fill", field: "Observação", value: "4532 0151 1283 0366" }, // unlabelled Luhn card!
      { kind: "click", field: "Confirmar", submits: true },
    ];
    const { steps, inputs } = sanitizeTaughtTaskDefinition(raw);

    const serialized = JSON.stringify({ steps, inputs });
    expect(serialized).not.toContain("SuperSegredo#99");
    expect(serialized).not.toContain("4111 1111 1111 1111");
    expect(serialized).not.toContain("4532 0151 1283 0366");

    const secretSteps = steps.filter((s) => s.secret === true);
    expect(secretSteps).toHaveLength(3);
    for (const s of secretSteps) {
      expect(s.value).toBeUndefined();
      expect(s.inputName).toBeTruthy();
    }
    expect(inputs.filter((i) => i.kind === "secret")).toHaveLength(3);
    for (const inp of inputs) {
      if (inp.kind === "secret") expect(inp.defaultValue).toBeUndefined();
    }
  });

  test("replays by field name (even when field order changes) with zero model calls and separate submit", async () => {
    // Fields on the page are in a DIFFERENT order than the recorded steps (proving matching is by name, not position!).
    const snapshot = [
      '- textbox "Valor" [ref=e10]',
      '- textbox "Cliente" [ref=e2]',
      '- combobox "Categoria" [ref=e5]',
      '- checkbox "Enviar recibo" [ref=e7]',
      '- button "Emitir nota" [ref=e9]',
    ].join("\n");

    const fake = createFakeBrowserSurface({ initialSnapshot: snapshot });
    const steps: TaughtTaskStep[] = [
      { kind: "fill", field: "Cliente", inputName: "cliente" },
      { kind: "fill", field: "Valor", inputName: "valor" },
      { kind: "select", field: "Categoria", value: "Serviços" },
      { kind: "check", field: "Enviar recibo", value: true },
    ];

    // Replay WITHOUT a submit step: fills fields, submits NOTHING!
    const fillOnly = await replayTaughtTask({
      surface: fake.surface,
      steps,
      inputs: { cliente: "Padaria Central", valor: "1500,00" },
    });
    expect(fillOnly.status).toBe("ok");
    expect(fillOnly.submitted).toBe(false);
    expect(fake.state.actions).toEqual([
      { kind: "fill", at: { ref: "e2" }, text: "Padaria Central" },
      { kind: "fill", at: { ref: "e10" }, text: "1500,00" },
      { kind: "select", at: { ref: "e5" }, value: "Serviços" },
      { kind: "check", at: { ref: "e7" } },
    ]);

    // Now replay WITH an explicit submit step recorded:
    fake.state.actions.length = 0;
    const withSubmit = await replayTaughtTask({
      surface: fake.surface,
      steps: [...steps, { kind: "click", field: "Emitir nota", submits: true }],
      inputs: { cliente: "Mercado Sul", valor: "890,00" },
    });
    expect(withSubmit.status).toBe("ok");
    expect(withSubmit.submitted).toBe(true);
    expect(fake.state.actions.at(-1)).toEqual({ kind: "click", at: { ref: "e9" } });
  });

  test("stops immediately when a field was renamed, names the field, and never submits anything", async () => {
    const snapshot = [
      '- textbox "Cliente" [ref=e1]',
      '- textbox "Valor líquido" [ref=e2]', // renamed from "Valor"!
      '- button "Enviar" [ref=e3]',
    ].join("\n");

    const fake = createFakeBrowserSurface({ initialSnapshot: snapshot });
    const steps: TaughtTaskStep[] = [
      { kind: "fill", field: "Cliente", inputName: "cliente" },
      { kind: "fill", field: "Valor", inputName: "valor" },
      { kind: "click", field: "Enviar", submits: true },
    ];

    const res = await replayTaughtTask({
      surface: fake.surface,
      steps,
      inputs: { cliente: "ACME", valor: "500" },
    });

    expect(res.status).toBe("stopped");
    expect(res.stoppedReason).toBe("field_renamed");
    expect(res.stoppedField).toBe("Valor");
    expect(res.submitted).toBe(false);
    // Crucial: the submit button e3 was NEVER clicked!
    expect(fake.state.actions.some((a) => a.kind === "click")).toBe(false);
  });

  test("stops on the first step refused by the page, reporting why and whether anything was submitted", async () => {
    // Case A: page refuses BEFORE submission (disabled button / rejected action)
    const beforeSubmit = createFakeBrowserSurface({
      initialSnapshot: ['- textbox "Cliente" [ref=e1]', '- button "Enviar" [disabled, ref=e2]'].join("\n"),
    });
    const resBefore = await replayTaughtTask({
      surface: beforeSubmit.surface,
      steps: [
        { kind: "fill", field: "Cliente", value: "Loja A" },
        { kind: "click", field: "Enviar", submits: true },
      ],
    });
    expect(resBefore.status).toBe("stopped");
    expect(resBefore.stoppedReason).toBe("page_refused");
    expect(resBefore.stoppedField).toBe("Enviar");
    expect(resBefore.pageReason).toContain("disabled");
    expect(resBefore.submitted).toBe(false);

    // Case B: page refuses AFTER an earlier submit step already ran
    let stepCalls = 0;
    const afterSubmit = createFakeBrowserSurface({
      initialSnapshot: [
        '- textbox "Código" [ref=e1]',
        '- button "Enviar" [ref=e2]',
        '- button "Confirmar etapa 2" [ref=e3]',
      ].join("\n"),
      onPerform(action) {
        stepCalls++;
        if (action.kind === "click" && "ref" in action.at && action.at.ref === "e3") {
          return { ok: false, error: "Page rejected step: rate limit exceeded" };
        }
        return undefined;
      },
    });
    const resAfter = await replayTaughtTask({
      surface: afterSubmit.surface,
      steps: [
        { kind: "fill", field: "Código", value: "ABC-123" },
        { kind: "click", field: "Enviar", submits: true },
        { kind: "click", field: "Confirmar etapa 2" },
      ],
    });
    expect(stepCalls).toBe(3);
    expect(resAfter.status).toBe("stopped");
    expect(resAfter.stoppedReason).toBe("page_refused");
    expect(resAfter.pageReason).toContain("rate limit exceeded");
    expect(resAfter.submitted).toBe(true);
  });

  test("scrubs secrets from summaryLines, chat messages, DB rows, audit logs and browser errors", async () => {
    f = await setup();
    const secretVal = "MinhaSenhaUltraSecreta!77";
    let typedIntoBrowser: string | null = null;
    const fake = createFakeBrowserSurface({
      initialSnapshot: ['- textbox "Email" [ref=e1]', '- textbox "Senha" [ref=e2]', '- button "Entrar" [ref=e3]'].join(
        "\n",
      ),
      onPerform(action) {
        if (action.kind === "fill" && "ref" in action.at && action.at.ref === "e2") {
          typedIntoBrowser = action.text;
        }
        return undefined;
      },
    });

    const created = await createTaughtTask(f.db, f.owner.id, f.org.id, {
      name: "Login Portal",
      agentId: f.agent.id,
      steps: [
        { kind: "fill", field: "Email", inputName: "email" },
        { kind: "fill", field: "Senha", value: secretVal }, // must be stripped on save!
        { kind: "click", field: "Entrar", submits: true },
      ],
    });

    // Verify stored task row has NO secret value
    const [storedTask] = await f.db.select().from(schema.taughtTasks).where(eq(schema.taughtTasks.id, created.id));
    expect(JSON.stringify(storedTask)).not.toContain(secretVal);

    const deps: TaughtTaskDeps = {
      db: f.db,
      pubsub: f.pubsub,
      resolveBrowser: async () => ({ ok: true, surface: fake.surface }),
    };

    const outcome = await runTaughtTask(deps, {
      orgId: f.org.id,
      slugOrId: created.slug,
      triggeredBy: "person",
      userId: f.owner.id,
      inputs: { email: "vitoria@contobot.app" },
      secrets: { senha: secretVal },
      channelId: f.general.id,
    });

    expect(outcome.run.status).toBe("ok");
    expect(outcome.run.submitted).toBe(true);
    // Secret was actually typed into the browser field
    expect(typedIntoBrowser as string | null).toBe(secretVal);
    // Secret is NEVER in the text output, summary lines, DB run, chat message, or audit log!
    expect(outcome.text).toContain("Email: vitoria@contobot.app");
    expect(outcome.text).toContain(`Senha: ${MASKED_SECRET}`);
    expect(outcome.text).not.toContain(secretVal);
    expect(JSON.stringify(outcome.run)).not.toContain(secretVal);

    const [savedRun] = await f.db
      .select()
      .from(schema.taughtTaskRuns)
      .where(eq(schema.taughtTaskRuns.id, outcome.run.id));
    expect(JSON.stringify(savedRun)).not.toContain(secretVal);

    const msgs = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, f.general.id));
    const runMsg = msgs.find((m) => m.id === outcome.run.messageId);
    expect(runMsg).toBeDefined();
    expect(runMsg?.body).toContain("Email: vitoria@contobot.app");
    expect(runMsg?.body).toContain(`Senha: ${MASKED_SECRET}`);
    expect(JSON.stringify(runMsg)).not.toContain(secretVal);

    const audits = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));
    expect(JSON.stringify(audits)).not.toContain(secretVal);
  });

  test("agent task_list/task_run tools and card posting work end to end", async () => {
    f = await setup();
    await f.db.insert(schema.agentScopes).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      scope: "browser:use",
    });

    const fake = createFakeBrowserSurface({
      initialSnapshot: ['- textbox "Assunto" [ref=e1]', '- button "Salvar rascunho" [ref=e2]'].join("\n"),
    });
    const deps: TaughtTaskDeps = {
      db: f.db,
      pubsub: f.pubsub,
      resolveBrowser: async () => ({ ok: true, surface: fake.surface }),
    };

    const task = await createTaughtTask(f.db, f.owner.id, f.org.id, {
      name: "Criar rascunho",
      agentId: f.agent.id,
      steps: [
        { kind: "fill", field: "Assunto", inputName: "assunto" },
        { kind: "click", field: "Salvar rascunho", submits: false },
      ],
    });

    const listed = await listTaughtTasks(f.db, f.owner.id, f.org.id);
    expect(listed.map((t) => t.slug)).toContain(task.slug);

    const cardMsg = await postTaughtTaskCard(deps, f.owner.id, f.org.id, task.slug, f.general.id);
    expect(cardMsg.meta?.taughtTaskCard).toMatchObject({ slug: task.slug, name: "Criar rascunho" });

    const source = createTaughtTasksToolSource(deps);
    const fakeMsgId = Bun.randomUUIDv7();
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: fakeMsgId,
      triggerMessageId: fakeMsgId,
      runId: Bun.randomUUIDv7(),
    };
    const tools = await source.tools(ctx);
    const listTool = tools.find((t) => t.name === "task_list");
    const runTool = tools.find((t) => t.name === "task_run");
    expect(listTool).toBeDefined();
    expect(runTool).toBeDefined();

    const listOut = await listTool?.execute({}, ctx);
    expect(listOut?.content).toContain(task.slug);

    const runOut = await runTool?.execute({ slug: task.slug, inputs: { assunto: "Relatório Q1" } }, ctx);
    expect(runOut?.isError).toBe(false);
    expect(runOut?.content).toContain("Assunto: Relatório Q1");
    expect(runOut?.data?.taughtTaskRun).toMatchObject({ status: "ok", submitted: false });

    const fetched = await getTaughtTask(f.db, f.owner.id, f.org.id, task.slug);
    expect(fetched.runs.length).toBe(1);

    await deleteTaughtTask(f.db, f.owner.id, f.org.id, task.id);
    expect(await listTaughtTasks(f.db, f.owner.id, f.org.id)).toHaveLength(0);
  });

  test("routine bound to a taught task replays with ZERO model calls", async () => {
    let modelCalls = 0;
    f = await setup({
      // If any model call were ever attempted, this test fails!
      reply: () => {
        modelCalls++;
        throw new Error("Model must NOT be called for taught task routine");
      },
    });
    const fake = createFakeBrowserSurface({
      initialSnapshot: ['- textbox "Competência" [ref=e1]', '- button "Gerar guia" [ref=e2]'].join("\n"),
    });
    const deps: TaughtTaskDeps = {
      db: f.db,
      pubsub: f.pubsub,
      resolveBrowser: async () => ({ ok: true, surface: fake.surface }),
    };

    const task = await createTaughtTask(f.db, f.owner.id, f.org.id, {
      name: "Gerar guia mensal",
      agentId: f.agent.id,
      steps: [
        { kind: "fill", field: "Competência", inputName: "mes" },
        { kind: "click", field: "Gerar guia", submits: true },
      ],
    });

    const routine = await channelRoutine(f, {
      name: "Guia automática",
      prompt: "Gerar guia mensal",
      taughtTaskId: task.id,
      taughtTaskInputs: { mes: "2027-01" },
    });

    const [rr] = await f.db
      .insert(schema.routineRuns)
      .values({
        orgId: f.org.id,
        routineId: routine.id,
        at: new Date(),
        trigger: "schedule",
        status: "started",
      })
      .returning();
    const runId = Bun.randomUUIDv7();
    const triggerMsgId = Bun.randomUUIDv7();
    await f.db.insert(schema.agentRuns).values({
      id: runId,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: triggerMsgId,
      triggerMessageId: triggerMsgId,
      trigger: "mention",
      hop: 0,
      status: "running",
      background: true,
    });
    await f.db
      .update(schema.routineRuns)
      .set({ agentRunId: runId })
      .where(eq(schema.routineRuns.id, (rr as typeof schema.routineRuns.$inferSelect).id));

    const res = await tryTaughtTaskRoutine(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: triggerMsgId,
        triggerMessageId: triggerMsgId,
        runId,
      },
      f.agent,
      {
        routineId: routine.id,
        routineRunId: (rr as typeof schema.routineRuns.$inferSelect).id,
        name: routine.name,
        creatorUserId: f.owner.id,
        deliverTo: { channelId: f.general.id, threadId: null },
        access: "act",
        report: "always",
        trigger: "schedule",
        dueAt: new Date().toISOString(),
        taughtTask: { taskId: task.id, slug: task.slug, inputs: { mes: "2027-01" } },
      },
      deps,
    );

    expect(modelCalls).toBe(0);
    expect(res?.record).toContain("Competência: 2027-01");
    expect(fake.state.actions).toEqual([
      { kind: "fill", at: { ref: "e1" }, text: "2027-01" },
      { kind: "click", at: { ref: "e2" } },
    ]);

    const updatedRun = await routineRunRow(f, (rr as typeof schema.routineRuns.$inferSelect).id);
    expect(updatedRun?.status).toBe("reported");
    expect(updatedRun?.brain).toBe("script");
    expect(routineDeps(f)).toBeDefined();
  });
});
