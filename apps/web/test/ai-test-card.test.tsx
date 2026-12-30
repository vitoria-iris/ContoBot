import { afterEach, expect, test } from "bun:test";
import type { AiComputer, AiConnectionTest, MachineAccount } from "@contobot/client";
import { ApiError } from "@contobot/client";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { chooseAi, payWith } from "./ai-picker";
import { ADA_ID, createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// A sign-in ends with one real answer (ADR 0059, addendum 2026-12-29): "Tudo certo" only for it, a failure says why
// and asks its own step again, and a skipped test never reads as tested. The fakes answer: no account is spent.

afterEach(cleanup);

const click = async (el: Element) => {
  await act(async () => void fireEvent.click(el));
  await settle(4);
};

/** Waits for what the test goes on from, however long this machine takes to read and load it. */
const shown = <T,>(what: () => T) => waitFor(what, { timeout: 10_000 });

const LONG = "maria-fernanda.albuquerque-vasconcelos@escritorio-contabil-exemplo.com.br";
const signedIn: MachineAccount = {
  id: "acct_new",
  kind: "claude_code",
  label: "GLM Coding",
  email: LONG,
  plan: null,
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  lastSuccessAt: null,
  provider: "zai",
  keyHint: null,
} as unknown as MachineAccount;

const MAC: AiComputer = {
  machineId: "machine_1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
};

type Ask = { step?: string; signal?: AbortSignal; answer: (result: AiConnectionTest) => Promise<void> };

/** Connects a plan for Ada by its key and stops where the card shows; each test answers for the AI by hand. */
async function connected(fail?: () => Promise<AiConnectionTest>) {
  const state = seedState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.ownerUserId = "u-walter";
  const api = createFakeApi(state);
  const machines = fakeMachinesOf.get(api);
  machines?.pair({ id: "machine_1", name: "MacBook", agents: [{ id: ADA_ID, name: "Ada", handle: "ada" }] });
  machines?.setAiAccounts({ accounts: [], computers: [MAC] });
  const viewOf = api.agents.brain;
  api.agents.brain = async (orgId, agentId) => ({ ...(await viewOf(orgId, agentId)), ownSignIn: false });
  const asks: Ask[] = [];
  const log = api.machines.testAi;
  api.machines.testAi = async (orgId, input, signal) => {
    await log(orgId, input);
    if (fail) return fail();
    return new Promise<AiConnectionTest>((resolve) => {
      asks.push({
        ...(signal ? { signal } : {}),
        answer: async (result) => {
          await act(async () => resolve(result));
          await settle(4);
        },
      });
    });
  };
  await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
  await click(await shown(() => screen().getByRole("button", { name: "Conectar uma IA" })));
  // Until the agents, their AI and the computers are read, the dialog is another one ("para o time", a spinner), which
  // this one replaces: held too early, it is no longer on the screen.
  const dialog = await shown(() => {
    const open = screen().getByRole("dialog");
    payWith(open, "Com um plano");
    return open;
  });
  machines?.endLogin("login_1", { state: "done", account: signedIn });
  await chooseAi(dialog, "GLM Coding");
  const key = await shown(() => within(dialog).getByLabelText("Chave do GLM Coding"));
  await act(async () =>
    fireEvent.change(key, { target: { value: "0123456789abcdef0123456789abcdef.AbCdEfGhIjKlMnOp" } }),
  );
  await click(within(dialog).getByRole("button", { name: "Enviar ao MacBook" }));
  await shown(() => expect(dialog.querySelector(".ai-test")).not.toBeNull());
  await settle(6);
  const card = () => dialog.querySelector(".ai-test") as HTMLElement;
  const calls = () => state.calls.filter((c) => c.method === "machines.testAi");
  const marks = () => [...card().querySelectorAll(".ai-test__step")].map((li) => li.getAttribute("data-mark"));
  const button = (name: string) => within(card()).getByRole("button", { name });
  return { asks, dialog, card, calls, marks, button };
}

test("nothing says all set until the AI answered, once and for the agent just connected", async () => {
  const { asks, card, calls, marks } = await connected();
  expect(calls().map((c) => c.args)).toEqual([[ORG_ID, expect.objectContaining({ agentId: ADA_ID })]]);
  expect(marks()).toEqual(["done", "done", "done", "running"]);
  expect(card().textContent).toContain("Testando a conexão");
  expect(card().textContent).toContain("conta no uso do seu plano");
  expect(card().textContent).not.toContain("Tudo certo");
  await asks[0]?.answer({ ok: true, ms: 2400 });
  expect(marks()).toEqual(["done", "done", "done", "done"]);
  expect(within(card()).getByRole("status").textContent).toContain("Tudo certo");
  expect(card().textContent).toContain("Respondeu em 2 s");
  expect(calls()).toHaveLength(1);
});

test("skipped: the test stops on the computer, reads as not tested, a late answer changes nothing, and it can be run later", async () => {
  const { asks, card, calls, marks, button } = await connected();
  await click(button("Pular teste"));
  expect(asks[0]?.signal?.aborted).toBe(true);
  expect(marks()).toEqual(["done", "done", "done", "untested"]);
  expect(card().textContent).toContain("Conectada, mas sem teste");
  expect(card().textContent).toContain("Não testado");
  await asks[0]?.answer({ ok: true, ms: 900 });
  expect(card().textContent).not.toContain("Tudo certo");
  await click(button("Testar agora"));
  expect(calls()).toHaveLength(2);
  await asks[1]?.answer({ ok: true, ms: 900 });
  expect(card().textContent).toContain("Tudo certo");
});

test("a failure says why and asks only its own step again", async () => {
  const { asks, card, marks, button } = await connected();
  await asks[0]?.answer({ ok: false, step: "computer", cause: "offline" });
  expect(marks()).toEqual(["failed", "waiting", "waiting", "waiting"]);
  expect(card().textContent).toContain("O computador está desligado ou sem internet.");
  expect(card().textContent).not.toContain("agora pensa com");
  await click(button("Verificar de novo"));
  expect(marks()).toEqual(["running", "waiting", "waiting", "waiting"]);
  await asks[1]?.answer({ ok: false, step: "test", cause: "limit", resetsAt: "2099-01-01T00:00:00.000Z" });
  expect(marks()).toEqual(["done", "done", "done", "failed"]);
  expect(card().textContent).toContain("O plano chegou ao limite de uso. Ele renova");
  await click(button("Testar de novo"));
  await asks[2]?.answer({ ok: true, ms: 1200 });
  expect(card().textContent).toContain("Tudo certo");
});

test("a refused sign-in offers the same account's sign-in, not the whole connection again", async () => {
  const { asks, card, marks, button } = await connected();
  await asks[0]?.answer({ ok: false, step: "login", cause: "refused" });
  expect(marks()).toEqual(["done", "done", "failed", "waiting"]);
  expect(card().textContent).toContain("A IA recusou esta conta.");
  await click(button("Entrar de novo"));
  expect(within(card()).getByLabelText("Chave do GLM Coding")).toBeTruthy();
});

test("leaving stops the test", async () => {
  const { asks, dialog } = await connected();
  await click(within(dialog).getByRole("button", { name: "Pronto" }));
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(asks[0]?.signal?.aborted).toBe(true);
});

test("a server older than the app has no test: not tested, never a failure nor all set", async () => {
  const { card, marks } = await connected(() => Promise.reject(new ApiError(404, "not_found", "Not found")));
  expect(marks()).toEqual(["done", "done", "done", "untested"]);
  expect(card().textContent).not.toMatch(/Tudo certo|não funciona/);
});
