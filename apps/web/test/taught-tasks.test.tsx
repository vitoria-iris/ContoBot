import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { TaughtTask, TaughtTaskCardMeta, TaughtTaskRunMeta } from "@contobot/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { ApiProvider } from "@/api/context";
import { TaughtTaskChatCard, TaughtTaskRunCard, TaughtTasksSection } from "@/components/browser/TaughtTaskCard";
import {
  draftsToSavePayload,
  recordElementInteraction,
  recordKeyOnActiveField,
  recordOpenStep,
  recordPasteOnActiveField,
} from "@/components/browser/taught-task-recorder";
import { OrgProvider } from "@/components/org-context";
import { createI18n } from "@/i18n";
import { createToastStore, ToastProvider } from "@/lib/toast";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";

afterEach(() => {
  cleanup();
});

function wrap(ui: React.ReactNode, tasks: TaughtTask[] = []) {
  const state = seedState();
  const baseApi = createFakeApi(state);
  const api = {
    ...baseApi,
    taughtTasks: {
      list: async () => tasks,
      get: async () => ({ task: tasks[0] as TaughtTask, runs: [] }),
      create: async (_orgId: string, input: Parameters<NonNullable<typeof baseApi.taughtTasks>["create"]>[1]) => ({
        id: "tt-1",
        orgId: ORG_ID,
        slug: input.slug ?? "tarefa",
        name: input.name,
        description: input.description ?? "",
        agentId: input.agentId,
        startUrl: input.startUrl ?? null,
        steps: input.steps,
        inputs: input.inputs ?? [],
        createdByUserId: state.me?.user.id ?? null,
        useCount: 0,
        lastRunAt: null,
        lastRunStatus: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      update: async () => tasks[0] as TaughtTask,
      remove: async () => undefined,
      run: async () => ({
        run: {
          id: "run-1",
          taskId: "tt-1",
          slug: "emitir-nota",
          name: "Emitir nota",
          agentId: state.agents[0]?.id ?? "a1",
          triggeredBy: "person" as const,
          channelId: null,
          messageId: null,
          status: "ok" as const,
          submitted: true,
          stoppedReason: null,
          stoppedField: null,
          stoppedStepIndex: null,
          pageReason: null,
          summaryLines: [],
          durationMs: 120,
          createdAt: new Date().toISOString(),
        },
        text: "ok",
      }),
      postCard: async () => ({ messageId: "msg-1" }),
    },
  };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const org = state.me?.organizations?.[0] ?? {
    id: ORG_ID,
    name: "Acme",
    slug: "acme",
    role: "owner" as const,
    permissions: [],
    can: {},
  };
  const i18n = createI18n("pt-BR");
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>
        <ApiProvider client={api}>
          <ToastProvider store={createToastStore()} closeLabel="Fechar">
            <OrgProvider org={org as never} me={state.me as never}>
              {ui}
            </OrgProvider>
          </ToastProvider>
        </ApiProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe("taught task browser recorder", () => {
  test("records steps by field name, never stores passwords or credit card numbers, and keeps submit separate", () => {
    let steps = recordOpenStep([], "https://portal.example.com/login");

    // Click and type into regular "Email" field
    const emailHit = recordElementInteraction(steps, {
      tag: "input",
      inputType: "email",
      fieldName: "Email",
      selector: "#email",
      rect: { x: 10, y: 20, width: 200, height: 32 },
    });
    steps = emailHit.steps;
    steps = recordPasteOnActiveField(steps, emailHit.activeField, "ana@empresa.com");

    // Click and type into sensitive "Senha" field — characters must NEVER be retained
    const passHit = recordElementInteraction(steps, {
      tag: "input",
      inputType: "password",
      sensitive: true,
      fieldName: "Senha",
      selector: "#pass",
      rect: { x: 10, y: 60, width: 200, height: 32 },
    });
    steps = passHit.steps;
    for (const ch of "Segredo99!") {
      steps = recordKeyOnActiveField(steps, passHit.activeField, ch);
    }

    // Paste a credit card number into an unlabelled input — must immediately wipe & mark secret!
    const cardHit = recordElementInteraction(steps, {
      tag: "input",
      inputType: "text",
      fieldName: "Dados extras",
      selector: "#extra",
      rect: { x: 10, y: 100, width: 200, height: 32 },
    });
    steps = cardHit.steps;
    steps = recordPasteOnActiveField(steps, cardHit.activeField, "4111 1111 1111 1111");

    // Click submit button
    const btnHit = recordElementInteraction(steps, {
      tag: "button",
      fieldName: "Enviar",
      isSubmit: true,
      selector: "button[type=submit]",
      rect: { x: 10, y: 150, width: 100, height: 36 },
    });
    steps = btnHit.steps;

    const payload = draftsToSavePayload(steps);
    const json = JSON.stringify(payload);
    expect(json).not.toContain("Segredo99!");
    expect(json).not.toContain("4111 1111 1111 1111");
    expect(json).not.toContain('"x"'); // never stores coordinates!
    expect(payload.steps.find((s) => s.field === "Email")).toMatchObject({ kind: "fill", value: "ana@empresa.com" });
    expect(payload.steps.find((s) => s.field === "Senha")).toMatchObject({ kind: "fill", secret: true });
    expect(payload.steps.find((s) => s.field === "Dados extras")).toMatchObject({ kind: "fill", secret: true });
    expect(payload.steps.find((s) => s.field === "Enviar")).toMatchObject({ kind: "click", submits: true });
  });
});

describe("taught task UI cards and Skills list", () => {
  test("TaughtTaskRunCard shows line-by-line form summary with hidden password and renamed-field stop details", () => {
    const okRun: TaughtTaskRunMeta = {
      runId: "r-1",
      taskId: "t-1",
      slug: "emitir-nota",
      name: "Emitir nota",
      status: "ok",
      submitted: true,
      stoppedReason: null,
      stoppedField: null,
      stoppedStepIndex: null,
      pageReason: null,
      summaryLines: [
        { stepIndex: 0, kind: "fill", field: "Cliente", value: "Padaria Central", masked: false, status: "done" },
        { stepIndex: 1, kind: "fill", field: "Senha", value: "••••••••", masked: true, status: "done" },
        { stepIndex: 2, kind: "click", field: "Enviar", submits: true, status: "done" },
      ],
      durationMs: 250,
    };

    wrap(<TaughtTaskRunCard run={okRun} />);
    expect(screen.getByText("Emitir nota")).toBeTruthy();
    expect(screen.getByText("Cliente")).toBeTruthy();
    expect(screen.getByText("Padaria Central")).toBeTruthy();
    expect(screen.getByText("Senha")).toBeTruthy();
    expect(screen.getByText("••••••••")).toBeTruthy();

    cleanup();

    const stoppedRun: TaughtTaskRunMeta = {
      ...okRun,
      status: "stopped",
      submitted: false,
      stoppedReason: "field_renamed",
      stoppedField: "CNPJ do cliente",
      stoppedStepIndex: 1,
      summaryLines: [
        { stepIndex: 0, kind: "fill", field: "Cliente", value: "Padaria Central", masked: false, status: "done" },
        { stepIndex: 1, kind: "fill", field: "CNPJ do cliente", status: "stopped", reason: "field_renamed" },
      ],
    };

    wrap(<TaughtTaskRunCard run={stoppedRun} />);
    expect(screen.getByRole("alert").textContent).toContain("CNPJ do cliente");
  });

  test("TaughtTaskChatCard and Skills TaughtTasksSection show Run button", async () => {
    const card: TaughtTaskCardMeta = {
      taskId: "t-1",
      slug: "emitir-nota",
      name: "Emitir nota",
      description: "Preenche a nota mensal",
      agentId: "a-1",
      startUrl: "https://portal.example.com/nota",
      inputs: [{ name: "cliente", label: "Cliente", kind: "text", required: true }],
      stepCount: 4,
    };
    wrap(<TaughtTaskChatCard card={card} channelId="ch-1" />);
    expect(screen.getByText("Emitir nota")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Rodar|Run/i })).toBeTruthy();

    cleanup();

    const task: TaughtTask = {
      id: "t-1",
      orgId: ORG_ID,
      slug: "emitir-nota",
      name: "Emitir nota",
      description: "",
      agentId: "a-1",
      startUrl: "https://portal.example.com/nota",
      steps: [{ kind: "fill", field: "Cliente", inputName: "cliente" }],
      inputs: [{ name: "cliente", label: "Cliente", kind: "text", required: true }],
      createdByUserId: "u-1",
      useCount: 3,
      lastRunAt: new Date().toISOString(),
      lastRunStatus: "ok",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    wrap(<TaughtTasksSection />, [task]);
    expect(await screen.findByText("Emitir nota")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Rodar|Run/i })).toBeTruthy();
  });
});
