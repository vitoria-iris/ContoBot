import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

/** What the page sent, and whether it was answered. */
let posted: { body: Record<string, unknown>; headers: Headers }[] = [];
const realFetch = globalThis.fetch;

function stubFetch(): void {
  posted = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/waitlist") || url.endsWith("/api/waitlist/confirm")) {
      posted.push({ body: JSON.parse(String(init?.body ?? "{}")), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ ok: true }), { status: url.endsWith("confirm") ? 200 : 202 });
    }
    if (url.endsWith("/api/companies")) {
      posted.push({ body: JSON.parse(String(init?.body ?? "{}")), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    }
    if (url.endsWith("/api/companies/delete")) {
      posted.push({ body: JSON.parse(String(init?.body ?? "{}")), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 });
  }) as unknown as typeof fetch;
}

describe("the links sent by email", () => {
  test("on agentes.chat Cloud the page is not found: neither the form nor its links exist there", async () => {
    stubFetch();
    try {
      window.history.replaceState(null, "", "/empresas?delete=abc");
      // The fake server is on the Cloud by default (`instance.cloud`).
      await renderApp("/empresas?delete=abc", { api: createFakeApi(seedState({ me: null })) });
      expect(screen().getByText(/Página não encontrada|Page not found/)).toBeDefined();
      expect(screen().queryByRole("button", { name: /Apagar meu pedido|Delete my request/ })).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("with no link in the address there is nothing to show: sign-in", async () => {
    stubFetch();
    try {
      window.history.replaceState(null, "", "/empresas");
      const { router } = await renderApp("/empresas", {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      expect(router.state.location.pathname).toBe("/login");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the list's link confirms the address on a POST and lands on the page saying so", async () => {
    stubFetch();
    try {
      const token = "Kp3vTz8bRnW2sQyL6mXj0AdCg4HeFuN1";
      window.history.replaceState(null, "", `/empresas?lista=${token}`);
      await renderApp(`/empresas?lista=${token}`, {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      await settle(4);
      expect(posted.map((p) => p.body)).toEqual([{ token }]);
      expect(screen().getByRole("heading", { level: 1, name: "E-mail confirmado." })).toBeDefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the delete link asks first, and only its button posts the token to erase", async () => {
    stubFetch();
    try {
      const token = "Kp3vTz8bRnW2sQyL6mXj0AdCg4HeFuN1";
      window.history.replaceState(null, "", `/empresas?delete=${token}`);
      await renderApp(`/empresas?delete=${token}`, {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      // Opening the page posts nothing: a scanner that only fetches the link deletes nothing.
      expect(posted).toHaveLength(0);
      // The button sends the token, on a POST, and the page says it is gone.
      await act(async () =>
        fireEvent.click(screen().getByRole("button", { name: /Apagar meu pedido|Delete my request/ })),
      );
      await settle(4);
      const [erase] = posted;
      expect(erase?.body).toMatchObject({ token });
      expect(erase?.headers.get("content-type")).toContain("application/json");
      expect(screen().getByText(/Pedido apagado|Request deleted/)).toBeDefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
