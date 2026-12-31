import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { ApiError } from "@contobot/client";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { pick } from "./catalog";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const snapshot = () => (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
const REFUSED = "Esta chave não foi aceita. Copie de novo ou crie outra.";
const UNCHECKED = "O serviço não respondeu, então não deu para conferir a chave. Tente de novo daqui a pouco.";
const NO_SERVER = "Não foi possível conectar ao servidor MCP. Confira o endereço e tente de novo.";

/** Conectores, and a server whose answer to a key is the last code put in `refusals` (none: it connects). */
async function connectors() {
  const api = createFakeApi(seedState({ connections: [] }));
  const refusals: string[] = [];
  const answer = <A extends [string, { apiKey?: string }], R>(connect: (...args: A) => Promise<R>) =>
    (async (...args: A) => {
      const code = args[1].apiKey ? refusals.pop() : undefined;
      if (code) throw new ApiError(400, code, "The server's own words");
      return connect(...args);
    }) as (...args: A) => Promise<R>;
  api.customConnectors.connect = answer(api.customConnectors.connect);
  api.connectors.connectWithKey = answer(api.connectors.connectWithKey);
  await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  await screen().findByRole("button", { name: "Conectar um app" });
  return { refusals };
}

const flow = () => document.querySelector(".cflow") as HTMLElement;
const key = () => within(flow()).getByLabelText("Chave de API") as HTMLInputElement;
const address = () => within(flow()).getByLabelText("Endereço do servidor MCP") as HTMLInputElement;
const toasts = () => [...document.querySelectorAll(".ac-toast")].map((el) => el.textContent);
const connect = async () => {
  await click(within(flow()).getByRole("button", { name: "Conectar com a chave" }));
  await settle(8);
};
/** What the field says is wrong with it, as a screen reader hears it. */
const said = (field: HTMLElement) =>
  field.getAttribute("aria-invalid") === "true"
    ? document.getElementById(field.getAttribute("aria-describedby")?.split(" ")[0] ?? "")?.textContent
    : null;

/** Sentry's form (our catalog), or "Adicionar MCP" with an address typed; the key's part open. */
async function openSentry() {
  await click(screen().getByRole("button", { name: "Conectar um app" }));
  await pick(await screen().findByRole("dialog", { name: "Conectar um app" }), "Sentry");
  await waitFor(() => key());
}
async function openAddress() {
  await click(within(screen().getByRole("region", { name: "MCPs" })).getByRole("button", { name: "Adicionar MCP" }));
  await waitFor(() => address());
  await type(address(), "https://tickets.example.com/mcp");
  await click(within(flow()).getByText("Conectar com uma chave de API"));
}

describe("a key that doesn't connect", () => {
  test("refused: the form stays with the key and says so under it, until another is typed that works", async () => {
    const page = await connectors();
    await openSentry();
    await type(key(), "made-up-half");
    page.refusals.push("connector.key_refused");
    await connect();
    expect(said(key())).toBe(REFUSED);
    expect(key().value).toBe("made-up-half");
    expect(toasts()).toEqual([]);
    snapshot();

    await type(key(), "made-up-whole");
    expect(said(key())).toBeNull();
    await connect();
    expect(screen().getByRole("dialog", { name: "Sentry conectado" })).toBeTruthy();
  });

  test("the service didn't answer: said apart from a refusal, and the same key goes again", async () => {
    const page = await connectors();
    await openSentry();
    await type(key(), "made-up-whole");
    page.refusals.push("connector.busy");
    await connect();
    expect(said(key())).toBe(UNCHECKED);
    expect(toasts()).toEqual([]);
    snapshot();
    await connect();
    expect(screen().getByRole("dialog", { name: "Sentry conectado" })).toBeTruthy();
  });

  test("a server by address: a refused key is under the key, a server that isn't there under the address", async () => {
    const page = await connectors();
    await openAddress();
    await type(key(), "made-up-key");
    page.refusals.push("connector.key_refused");
    await connect();
    expect([said(address()), said(key())]).toEqual([null, REFUSED]);
    page.refusals.push("connector.mcp_unreachable");
    await connect();
    expect([said(address()), said(key())]).toEqual([NO_SERVER, null]);
    expect(key().value).toBe("made-up-key");
    expect(toasts()).toEqual([]);
    snapshot();
  });
});
