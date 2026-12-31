import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { AppNotification } from "@contobot/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

/**
 * What waits, a new conversation and a new agent on the site at a phone's width
 * (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30).
 */

let media: Mock<typeof window.matchMedia> | null = null;
beforeEach(() => {
  const real = window.matchMedia.bind(window);
  const narrow = { matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList;
  media = spyOn(window, "matchMedia").mockImplementation((q: string) =>
    q === "(max-width: 760px)" ? narrow : real(q),
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  media?.mockRestore();
  media = null;
});

const WHY = "O estorno sai da conta da loja e não dá para desfazer depois.";
const waits = (id: string, over: Partial<AppNotification> & Pick<AppNotification, "kind">) =>
  notification({ id, waiting: true, actors: [{ type: "agent", id: ADA_ID }], ...over });

/** The seed, its first request an internal one of the app's own (a task), which a row may approve. */
function withTask() {
  const state = seedState();
  const merge = state.approvals.find((a) => a.id === "ap-merge");
  if (!merge) throw new Error("no approval");
  Object.assign(merge, {
    tool: "create_issue",
    scope: "issues:write",
    title: "Criar uma tarefa",
    params: { title: "Fechar o mês" },
    connector: null,
    leavesCompany: false,
  });
  return state;
}

/** With what leaves the company at a normal risk: a post by its name, or a connector's write by its origin. */
function withPost(over: Partial<ReturnType<typeof seedState>["approvals"][number]> = {}) {
  const state = withTask();
  const merge = state.approvals.find((a) => a.id === "ap-merge");
  if (!merge) throw new Error("no approval");
  state.approvals.push({
    ...merge,
    id: "ap-post",
    messageId: null,
    tool: "instagram_post",
    scope: "instagram:publish",
    title: "Publicar no Instagram",
    params: {},
    leavesCompany: true,
    ...over,
  });
  return state;
}

async function waiting(calls = seedState()) {
  const state = calls;
  state.notifications = [
    waits("n-merge", { kind: "approval", source: { approvalId: "ap-merge", channelId: ENG_ID } }),
    waits("n-deploy", { kind: "approval", source: { approvalId: "ap-deploy", channelId: ENG_ID } }),
    ...(state.approvals.some((a) => a.id === "ap-post")
      ? [waits("n-post", { kind: "approval", source: { approvalId: "ap-post", channelId: ENG_ID } })]
      : []),
    waits("n-q", {
      kind: "agent_question",
      source: { channelId: ENG_ID, messageId: "msg-q", questionId: "q-1" },
      latest: { text: "Posso fazer o estorno do pedido?", suggestions: ["Sim, pode fazer", "Ainda não"] },
    }),
  ];
  state.messages.push({
    id: "msg-q",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: "r-q",
    meta: {
      why: WHY,
      question: {
        id: "q-1",
        agentId: ADA_ID,
        channelId: ENG_ID,
        threadId: null,
        messageId: "msg-q",
        text: "Posso fazer o estorno do pedido?",
        choices: ["Sim, pode fazer", "Ainda não"],
        status: "open",
        answer: null,
        answeredByUserId: null,
        explainable: true,
      },
    },
    createdAt: new Date().toISOString(),
  } as (typeof state.messages)[number]);
  await renderApp(`/org/${ORG_ID}/waiting`, { api: createFakeApi(state) });
  await settle(10);
  return state;
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-n="${id}"]`) as HTMLElement;
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

describe("what waits, at a phone's width", () => {
  test("a common request is approved on its row; a high-risk one only opens its card, where it is held", async () => {
    const state = await waiting(withTask());
    const deploy = row("n-deploy").querySelector(".dc-row__act button") as HTMLButtonElement;
    expect(deploy.textContent).toBe("Ver");
    await click(deploy);
    expect(row("n-deploy").querySelector(".dc-item__card")).toBeTruthy();
    expect(state.calls.some((c) => c.method === "approvals.approve")).toBe(false);

    await click(row("n-merge").querySelector(".dc-row__act button") as Element);
    expect(state.calls.filter((c) => c.method === "approvals.approve").map((c) => c.args[1])).toEqual(["ap-merge"]);
  });

  for (const width of ["a phone's", "a desk's"])
    test(`what leaves the company has only See on its row, at ${width} width, and is approved on its open card`, async () => {
      if (width === "a desk's") media?.mockRestore();
      const state = await waiting(withPost());
      const post = row("n-post");
      expect(post.querySelector(".dc-row .rq__warning")?.textContent).toContain("Sai da empresa");
      const acts = [...post.querySelectorAll<HTMLElement>(".dc-row__act button")];
      expect(acts.map((b) => b.textContent)).toEqual(["Ver"]);
      await click(acts[0] as Element);
      expect(state.calls.some((c) => c.method === "approvals.approve")).toBe(false);
      // Its card says it from here on, with the gesture it always had.
      expect(post.querySelector(".dc-row .rq__warning")).toBeNull();
      const card = post.querySelector(".dc-item__card") as HTMLElement;
      expect(card.textContent).toContain("Sai da empresa");
      await click(card.querySelector('[data-approve="ap-post"]') as Element);
      expect(state.calls.filter((c) => c.method === "approvals.approve").map((c) => c.args[1])).toEqual(["ap-post"]);
      // An internal one keeps its Approve on the row.
      expect(row("n-merge").querySelector(".dc-row__act .ac-btn--primary")).toBeTruthy();
    });

  for (const width of ["a phone's", "a desk's"])
    test(`a connector's write leaves by its origin, whatever its name, at ${width} width; what nobody can tell opens too`, async () => {
      if (width === "a desk's") media?.mockRestore();
      const written = {
        tool: "crm_add_note",
        scope: "custom:c1:write",
        title: "CRM: add_note",
        connector: "custom:c1",
      };
      const state = await waiting(withPost(written));
      const acts = (id: string) => [...row(id).querySelectorAll<HTMLElement>(".dc-row__act button")];
      // Nothing says whether it can be undone, so its warning doesn't either.
      expect(row("n-post").querySelector(".dc-row .rq__warning")?.textContent).toBe("Sai da empresa");
      expect(acts("n-post").map((b) => b.textContent)).toEqual(["Ver"]);
      cleanup();

      const command = { tool: "run_code", scope: "sandbox:run", title: "Rodar um comando", leavesCompany: null };
      const unknown = await waiting(withPost(command));
      expect(acts("n-post").map((b) => b.textContent)).toEqual(["Ver"]);
      expect(row("n-post").textContent).not.toContain("Sai da empresa");
      expect([...state.calls, ...unknown.calls].some((c) => c.method === "approvals.approve")).toBe(false);
    });

  for (const width of ["a phone's", "a desk's"])
    test(`an access request has only See on its row, at ${width} width: its level is chosen on its open card`, async () => {
      if (width === "a desk's") media?.mockRestore();
      const seeded = seedState();
      const merge = seeded.approvals.find((a) => a.id === "ap-merge");
      if (!merge) throw new Error("no approval");
      Object.assign(merge, {
        tool: "request_permission",
        scope: "",
        title: "Turn on: Linear (read and write)",
        params: { permission: "connector:conn-linear", access: "write" },
        connector: null,
        access: { asked: "write", levels: ["read", "write"], reads: false, connector: "linear" },
      });
      const state = await waiting(seeded);
      const acts = [...row("n-merge").querySelectorAll<HTMLElement>(".dc-row__act button")];
      expect(acts.map((b) => b.textContent)).toEqual(["Ver"]);
      await click(acts[0] as Element);
      expect(state.calls.some((c) => c.method === "approvals.approve")).toBe(false);
      const card = row("n-merge").querySelector(".dc-item__card") as HTMLElement;
      await click(within(card).getByRole("radio", { name: "Só leitura" }));
      await click(card.querySelector('[data-approve="ap-merge"]') as Element);
      expect(state.calls.filter((c) => c.method === "approvals.access").map((c) => c.args)).toEqual([
        ["ap-merge", "read"],
      ]);
    });

  test("a question's card says why it is asked and takes I don't understand, once", async () => {
    const state = await waiting();
    await click(row("n-q").querySelector(".dc-row__main") as Element);
    const card = row("n-q").querySelector(".dc-item__card") as HTMLElement;
    expect(card.textContent).toContain(WHY);
    const unclear = within(card).getByRole("button", { name: "Não entendi" });
    await act(async () => {
      fireEvent.click(unclear);
      fireEvent.click(unclear);
    });
    await settle(6);
    expect(state.calls.filter((c) => c.method === "questions.explain").map((c) => c.args[1])).toEqual(["q-1"]);
    expect(state.calls.some((c) => c.method === "questions.answer")).toBe(false);
  });
});

describe("Conversas, at a phone's width", () => {
  const open = async (state = seedState()) => {
    const { router } = await renderApp(`/org/${ORG_ID}/conversations`, { api: createFakeApi(state) });
    await settle(10);
    return router;
  };

  /** "+", then one of its lines. */
  const openMenu = async (line: string) => {
    const plus = screen().getByRole("button", { name: "Mais" });
    await act(async () => {
      fireEvent.pointerDown(plus, { button: 0, ctrlKey: false, pointerType: "mouse" });
      fireEvent.click(plus);
    });
    await click(screen().getByRole("menuitem", { name: line }));
    await settle(6);
  };

  test("New conversation opens the palette", async () => {
    await open();
    await openMenu("Nova conversa");
    expect(screen().getByRole("combobox")).toBeTruthy();
  });

  test("a new agent: asking the right hand first, with the words started, then the form", async () => {
    const state = seedState();
    withRightHand(state);
    const router = await open(state);
    await openMenu("Adicionar um agente");
    const dialog = screen().getByRole("dialog", { name: "Adicionar um agente" });
    const ways = [...dialog.querySelectorAll<HTMLElement>(".inbox__ways > *")];
    expect(ways.map((w) => w.textContent?.replace(/ao .+/, "ao X"))).toEqual(["Pedir ao X", "Preencher eu mesmo"]);
    expect(ways[1]?.getAttribute("href")).toBe(`/org/${ORG_ID}/agents/new`);
    await click(ways[0] as Element);
    expect(router.state.location.pathname).toContain("/dm/agent/");
  });

  test("with no right hand it goes straight to the form", async () => {
    const router = await open();
    await openMenu("Adicionar um agente");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/new`);
  });
});
