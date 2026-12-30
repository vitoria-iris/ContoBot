import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { ApiError, type ApprovalAccess } from "@contobot/client";
import { approvalAccess } from "@contobot/client/lib/approval-access";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** The level a connected app's access request is given at, on its card (docs/adr/doug-0244-access-request-level.md). */

afterEach(() => {
  cleanup();
  approvalAccess.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

function withRequest(access: Partial<ApprovalAccess>, label = "Linear") {
  const state = seedState();
  const [first] = state.approvals;
  if (!first) throw new Error("no approval");
  const asked = access.asked === undefined ? "write" : access.asked;
  Object.assign(first, {
    tool: "request_permission",
    scope: "",
    title: `Turn on: ${label}${asked === null ? "" : asked === "read" ? " (read only)" : " (read and write)"}`,
    detail: "",
    params: { permission: "connector:conn-linear", ...(asked ? { access: asked } : {}) },
    connector: null,
    access: { asked, levels: ["read", "write"], reads: false, connector: "linear", ...access },
  });
  return state;
}
const open = async (state: ReturnType<typeof seedState>) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(4);
  return screen().getByRole("group", { name: "Pedido de autorização" });
};
const sent = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "approvals.access").map((c) => c.args);
const approve = (card: HTMLElement) => click(within(card).getByRole("button", { name: "Aprovar" }));

describe("an access request's card", () => {
  test("starts at what was asked, says what each level does, and sends the lower one a person picks", async () => {
    const state = withRequest({});
    const card = await open(state);
    expect(card.textContent).toContain("Ligar: Linear (ler e escrever)");
    const read = within(card).getByRole("radio", { name: "Só leitura" });
    expect(within(card).getByRole("radio", { name: "Ler e escrever" }).getAttribute("aria-checked")).toBe("true");
    expect(card.textContent).toContain("Consulta, cria, altera e apaga.");
    await click(read);
    expect(read.getAttribute("aria-checked")).toBe("true");
    expect(card.textContent).toContain("Consulta e busca. Não cria, altera nem apaga nada.");
    expect(card.textContent).toContain("É menos do que o agente pediu.");
    // Its title says what approving gives now, and so does the line over the composer that approves it too.
    expect(card.textContent).toContain("Ligar: Linear (só leitura)");
    expect(document.body.textContent).not.toContain("Ligar: Linear (ler e escrever)");
    await approve(card);
    expect(sent(state)).toEqual([["ap-merge", "read"]]);
  });

  test("approved as asked, it sends no level of its own", async () => {
    const state = withRequest({ asked: "read" });
    const card = await open(state);
    expect(within(card).getByRole("radio", { name: "Só leitura" }).getAttribute("aria-checked")).toBe("true");
    await approve(card);
    expect(sent(state)).toEqual([]);
    expect(state.approvals.find((a) => a.id === "ap-merge")?.status).toBe("approved");
  });

  test("an app that can't separate them offers no choice and says so; one read already says what approving adds", async () => {
    const card = await open(withRequest({ levels: ["write"] }, "PostHog"));
    expect(within(card).queryByRole("radio")).toBeNull();
    expect(card.textContent).toContain("PostHog não separa ler de escrever. Aprovar libera os dois.");
    cleanup();
    const reads = await open(withRequest({ levels: ["write"], reads: true }));
    expect(within(reads).queryByRole("radio")).toBeNull();
    expect(reads.textContent).toContain("O agente já lê Linear. Aprovar deixa também criar, alterar e apagar.");
  });

  test("Google Workspace says mail stays private", async () => {
    const card = await open(withRequest({ connector: "google-workspace" }, "Google Workspace"));
    expect(card.textContent).toContain("O Gmail continua privado.");
  });

  test("a level no longer offered says so in words", async () => {
    const state = withRequest({});
    const api = createFakeApi(state);
    api.approvals.approve = async () => {
      throw new ApiError(409, "approval.access_unavailable", "This request can't be given at that level");
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    await click(within(card).getByRole("radio", { name: "Só leitura" }));
    await approve(card);
    expect(document.body.textContent).toContain("Este nível de acesso não está mais disponível.");
    // Its pick is gone with it: the card is back at what was asked.
    expect(approvalAccess.get("ap-merge")).toBeUndefined();
  });

  test("a pick goes with its card: nothing keeps it once the picker leaves the screen", async () => {
    const card = await open(withRequest({ asked: "read" }));
    await click(within(card).getByRole("radio", { name: "Ler e escrever" }));
    expect(approvalAccess.get("ap-merge")).toBe("write");
    cleanup();
    expect(approvalAccess.get("ap-merge")).toBeUndefined();
  });
});
