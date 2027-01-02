/**
 * Mini-apps in the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md) on the web: looked at before they are added,
 * for everyone or only for the person, updated by choice, and one of ours sent only after its author saw the page as it
 * becomes public and said it can.
 */
import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, fakeLocalAppsOf, fakeMarketplaceOf, ORG_ID, seedState } from "./fake-api";
import type { AppSeed, FakeMarketplace } from "./fakes/marketplace";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const seed = (over: Partial<AppSeed> = {}): AppSeed => ({
  id: "feed-11111111-1111-4111-8111-111111111111",
  slug: "contador",
  name: "Contador de folhas",
  summary: "Conta as folhas da varanda",
  description: "",
  category: "operations",
  tags: ["plantas"],
  authorName: "Ana",
  version: 1,
  savesData: true,
  installCount: 0,
  createdAt: "2027-01-02T12:00:00.000Z",
  html: "<!doctype html><p>Folhas: 12</p>",
  ...over,
});

type Opened = { path?: string; manages?: boolean; feed?: boolean; set?: (fake: FakeMarketplace) => void };

async function open({ path = "marketplace", manages = true, feed = true, set }: Opened = {}) {
  const state = seedState({ authConfig: { localApps: true } });
  state.instance = { ...state.instance, marketplaceFeed: feed };
  if (!manages) {
    for (const org of state.me?.organizations ?? []) org.permissions = ["read", "post"];
  }
  const api = createFakeApi(state);
  const fake = fakeMarketplaceOf.get(api);
  const local = fakeLocalAppsOf.get(api);
  if (!fake || !local) throw new Error("no fake");
  fake.apps = [seed()];
  set?.(fake);
  const artifact = await api.artifacts.create(ORG_ID, {
    title: "Página",
    channelId: ENG_ID,
    content: { kind: "html", html: "<!doctype html><p>Cliente: ana@empresa.com.br</p>" },
  });
  const { app: saved } = await api.localApps.save(ORG_ID, { artifactId: artifact.id, name: "Painel da Ana" });
  const { router } = await renderApp(`/org/${ORG_ID}/${path.replace("$saved", saved.id)}`, { api });
  await settle(10);
  const calls = (method: string) => state.calls.filter((c) => c.method === `marketplace.${method}`).map((c) => c.args);
  return { api, fake, local, saved, router, calls };
}

const press = async (scope: ReturnType<typeof within>, name: string | RegExp, role = "button") => {
  fireEvent.click(scope.getByRole(role, { name }));
  await settle(8);
};
const dialog = () => within(screen().getByRole("dialog"));
const card = (name: string) => within(screen().getByRole("article", { name }));
const menu = async (trigger: HTMLElement) => {
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.keyUp(trigger, { key: "Enter" });
  await settle(4);
  return within(screen().getByRole("menu"));
};

test("the tab is there only where the server has mini-apps", async () => {
  await open({
    set: (fake) => {
      fake.apps = undefined;
    },
  });
  expect(screen().queryByRole("radio", { name: "Mini-apps" })).toBeNull();
  expect(screen().queryByRole("tab", { name: "Mini-apps" })).toBeNull();
});

test("one is looked at in its box, then added for everyone with the version looked at", async () => {
  const { calls, router } = await open({ path: "marketplace?tab=apps" });
  await press(card("Contador de folhas"), "Ver Contador de folhas");
  const frame = screen().getByRole("dialog").querySelector("iframe");
  // The box has no more than a page saved as an app has: scripts, and never the app's own origin.
  expect(frame?.getAttribute("sandbox")).toContain("allow-scripts");
  expect(frame?.getAttribute("sandbox")).not.toContain("allow-same-origin");
  expect(dialog().getByText(/Roda isolado.*Guarda o que cada pessoa salvar/)).toBeTruthy();
  await press(dialog(), "Adicionar");
  expect(calls("installApp")).toEqual([[ORG_ID, seed().id, { shared: true, version: 1 }]]);
  expect(screen().queryByRole("dialog")).toBeNull();
  expect(card("Contador de folhas").getByText("Adicionado")).toBeTruthy();
  fireEvent.click(card("Contador de folhas").getByRole("link", { name: "Abrir app" }));
  await settle(10);
  expect(router.state.location.pathname).toStartWith(`/org/${ORG_ID}/apps/la_`);
});

test("only for oneself: by choice, or because the person doesn't manage agents", async () => {
  const first = await open({ path: "marketplace?tab=apps" });
  await press(card("Contador de folhas"), "Ver Contador de folhas");
  await press(dialog(), "Só eu", "radio");
  await press(dialog(), "Adicionar");
  expect(first.calls("installApp")[0]?.[2]).toEqual({ shared: false, version: 1 });
  cleanup();

  const second = await open({ path: "marketplace?tab=apps", manages: false });
  await press(card("Contador de folhas"), "Ver Contador de folhas");
  expect(dialog().queryByRole("radio")).toBeNull();
  expect(dialog().getByText(/^Só você vai ver/)).toBeTruthy();
  await press(dialog(), "Adicionar");
  expect(second.calls("installApp")[0]?.[2]).toEqual({ shared: false, version: 1 });
});

test("a new version is looked at and taken by choice", async () => {
  const { api, fake, calls } = await open({ path: "marketplace?tab=apps" });
  await press(card("Contador de folhas"), "Ver Contador de folhas");
  await press(dialog(), "Adicionar");
  cleanup();
  fake.apps = [seed({ version: 2, html: "<p>Folhas: 13</p>" })];
  await renderApp(`/org/${ORG_ID}/marketplace?tab=apps`, { api });
  await settle(10);
  expect(calls("updateApp")).toEqual([]);
  expect(card("Contador de folhas").getByText("Versão nova")).toBeTruthy();
  await press(card("Contador de folhas"), "Ver Contador de folhas");
  expect(dialog().getByText(/Você tem a versão 1 e esta é a versão 2/)).toBeTruthy();
  await press(dialog(), "Atualizar");
  expect(calls("updateApp")).toEqual([[ORG_ID, expect.stringMatching(/^la_/), { version: 2 }]]);
  expect(card("Contador de folhas").queryByText("Versão nova")).toBeNull();
});

test("one of ours goes only after its page was shown and confirmed, and can be taken back", async () => {
  const { calls } = await open({
    path: "apps/$saved",
    set: (fake) => {
      fake.appAlerts = [{ kind: "email", count: 1, examples: ["ana@empresa.com.br"] }];
    },
  });
  const more = () => screen().getByRole("button", { name: "Mais ações" });
  fireEvent.click((await menu(more())).getByRole("menuitem", { name: "Enviar para o Marketplace" }));
  await settle(8);
  const see = dialog().getByRole("button", { name: "Ver a página" }) as HTMLButtonElement;
  expect(see.disabled).toBe(true);
  fireEvent.change(dialog().getByLabelText("O que ele faz, em uma frase"), { target: { value: "Mostra o painel" } });
  await press(dialog(), "Ver a página");
  expect(calls("sendApp")).toEqual([]);
  expect(dialog().getByRole("alert").textContent).toContain("ana@empresa.com.br");
  expect(dialog().getByText(/É assim que fica público/)).toBeTruthy();
  await press(dialog(), "Código", "radio");
  expect(dialog().getByRole("region", { name: "Código" }).textContent).toContain("Cliente: ana@empresa.com.br");
  const send = dialog().getByRole("button", { name: "Enviar para revisão" }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  await press(dialog(), /^Eu conferi a página/, "checkbox");
  await press(dialog(), "Enviar para revisão");
  expect(calls("sendApp")[0]?.[2]).toMatchObject({
    confirmedPublic: true,
    pageHash: expect.stringMatching(/^hash-/),
    name: "Painel da Ana",
    summary: "Mostra o painel",
  });
  expect(screen().getByText("Em revisão")).toBeTruthy();

  fireEvent.click((await menu(more())).getByRole("menuitem", { name: "Retirar do Marketplace" }));
  await settle(8);
  await press(dialog(), "Retirar do Marketplace");
  expect(calls("takeAppBack")).toHaveLength(1);
  expect(screen().queryByText("Em revisão")).toBeNull();
});

test("a server that reads no feed offers no sending", async () => {
  await open({ path: "apps/$saved", feed: false });
  const items = await menu(screen().getByRole("button", { name: "Mais ações" }));
  expect(items.queryByRole("menuitem", { name: /Marketplace/ })).toBeNull();
});
