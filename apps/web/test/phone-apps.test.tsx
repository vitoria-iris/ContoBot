import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { Instance } from "@contobot/client";
import { PHONE_STORES } from "@contobot/client/lib/phone-stores";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

/*
 * The iPhone app's link by setting (`IOS_APP_STORE_URL`), and a server that offers no phone app at all
 * (docs/adr/doug-0055-plug-and-play-install.md, addendum 2026-12-30).
 */

const HOST = "servidor-da-padaria-do-bairro.example.com";
/** Every phone app turned off, on a server at the longest kind of address. */
const OFF: Partial<Instance> = {
  appStore: null,
  testflight: null,
  androidApk: null,
  cloud: false,
  url: `https://${HOST}`,
};
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";

const realAgent = navigator.userAgent;
const browseWith = (userAgent: string) =>
  Object.defineProperty(navigator, "userAgent", { value: userAgent, configurable: true });

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  browseWith(realAgent);
});

async function open(path: string, instance: Partial<Instance>) {
  const state = seedState();
  state.instance = instance;
  await renderApp(path, { api: createFakeApi(state) });
  await arrived(PAGE_READY[path] ?? "h1, h2");
  return state;
}
/** What each page draws once its own chunk is in: the first test to open one waits for it, however busy the machine. */
const PAGE_READY: Record<string, string> = {
  [`/org/${ORG_ID}/settings/download`]: ".gapps",
  "/download": ".dlp__hero",
  [`/org/${ORG_ID}/settings/notifications`]: "#notice-phone-status",
};
async function arrived(selector: string) {
  await waitFor(() => expect(document.querySelector(selector)).not.toBeNull(), { timeout: 10_000 });
  await settle(6);
}
const links = () => [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") ?? "");
/** No way to a phone app anywhere on the screen: no store, no TestFlight, no APK. */
const offersNoApp = () =>
  expect(links().filter((href) => /apps\.apple\.com|testflight|play\.google|\.apk/.test(href))).toEqual([]);

describe("Apps do ContoBot", () => {
  const path = `/org/${ORG_ID}/settings/download`;
  const storeLink = () =>
    within(screen().getByRole("region", { name: "Celular" }))
      .getByRole("link", { name: /App Store/ })
      .getAttribute("href");

  test("a server that doesn't say offers the App Store's page, as it always did", async () => {
    await open(path, {});
    expect(storeLink()).toBe(PHONE_STORES.appStore);
    expect(document.body.textContent).not.toContain("ainda não está disponível");
  });

  test("the address the server gives is the one linked", async () => {
    await open(path, { appStore: "https://apps.apple.com/br/app/exemplo/id1" });
    expect(storeLink()).toBe("https://apps.apple.com/br/app/exemplo/id1");
  });

  test("with every phone app off: not available yet, and how to use the browser with its notifications", async () => {
    await open(path, OFF);
    const card = screen().getByRole("region", { name: "Celular" });
    expect(card.textContent).toContain("O app do celular ainda não está disponível.");
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      `No celular, abra ${HOST} e entre na sua conta.`,
      "No iPhone, os avisos precisam de um atalho: no Safari, toque em Compartilhar, depois em Adicionar à Tela de Início, e abra o ContoBot por ele.",
      "Para receber avisos, abra Configurações › Notificações e ligue “Este navegador”.",
    ]);
    offersNoApp();
  });

  test("off at a plain http address: a phone needs HTTPS, so no steps that would not work", async () => {
    await open(path, { ...OFF, url: "http://localhost:3000" });
    const card = screen().getByRole("region", { name: "Celular" });
    expect(card.textContent).toContain("este servidor está em localhost:3000, sem HTTPS");
    expect(within(card).queryAllByRole("listitem")).toEqual([]);
  });

  test("the App Store off alone leaves the other phones' apps as they are", async () => {
    await open(path, { ...OFF, androidApk: "https://example.com/app.apk" });
    expect(screen().getByRole("region", { name: "Android" })).toBeTruthy();
    expect(screen().queryByRole("region", { name: "Celular" })).toBeNull();
  });
});

describe("/download on a phone", () => {
  test("an iPhone: the App Store by default, and the browser's steps with the apps off", async () => {
    browseWith(IPHONE);
    await open("/download", {});
    expect(links()).toContain(PHONE_STORES.appStore ?? "");
    expect(document.querySelector(".dlp__browser")).toBeNull();
    cleanup();
    await open("/download", OFF);
    expect(document.body.textContent).toContain("Este servidor ainda não oferece o app para iPhone.");
    expect([...document.querySelectorAll(".dlp__browser li")].map((li) => li.textContent)).toEqual([
      expect.stringContaining("Adicionar à Tela de Início"),
      expect.stringContaining("ligue “Este navegador”"),
    ]);
    expect(screen().getByRole("link", { name: "Usar no navegador" })).toBeTruthy();
    offersNoApp();
  });

  test("an Android with the apps off: only the switch, no iPhone shortcut", async () => {
    browseWith(ANDROID);
    await open("/download", OFF);
    expect(document.querySelectorAll(".dlp__browser li")).toHaveLength(1);
    offersNoApp();
  });
});

describe("the other ways to the phone app", () => {
  test("Parear celular: no store to wait for, and the code still signs in a phone that has the app", async () => {
    const state = await open(`/org/${ORG_ID}/settings/account`, OFF);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Parear celular/ })));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Parear celular" });
    expect(dialog.textContent).toContain("ainda não está disponível para baixar");
    expect(dialog.textContent).not.toContain("Em breve");
    expect(within(dialog).getByRole("img", { name: /QR code/ })).toBeTruthy();
    expect(state.calls.some((c) => c.method === "account.phoneSignIn")).toBe(true);
    offersNoApp();
  });

  test("Notificações: the phone's row says so, with no button to an app", async () => {
    await open(`/org/${ORG_ID}/settings/notifications`, OFF);
    const row = document.getElementById("notice-phone-status")?.closest(".settings-row") as HTMLElement;
    expect(row.textContent).toContain("No celular, ative pelo navegador dele.");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  test("Meu Início's line names the computers alone", async () => {
    await open(`/org/${ORG_ID}/dashboards/home`, OFF);
    expect(screen().getByRole("region", { name: "Use o ContoBot no Mac e no Windows" })).toBeTruthy();
  });

  test("an invitation on a phone offers the app only where there is one", async () => {
    browseWith(IPHONE);
    const invite = async (instance: Partial<Instance>) => {
      const state = seedState({ me: null });
      state.instance = instance;
      await renderApp("/invite/valid", { api: createFakeApi(state), auth: createFakeAuth().auth });
      await settle(6);
      return screen().queryByRole("link", { name: "Baixar o app do celular" });
    };
    expect(await invite({})).toBeTruthy();
    cleanup();
    expect(await invite(OFF)).toBeNull();
  });
});
