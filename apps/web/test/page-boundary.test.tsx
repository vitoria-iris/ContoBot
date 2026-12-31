import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { NetworkError } from "@contobot/client";
import { notFound } from "@tanstack/react-router";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Route as CalendarRoute } from "@/routes/org.$orgId.calendar";
import { Route as RoutinesRoute } from "@/routes/org.$orgId.routines";
import { createFakeApi, ORG_ID } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const CRASH = "Algo deu errado";
const undo: (() => void)[] = [];

afterEach(() => {
  cleanup();
  for (const back of undo.splice(0)) back();
});

/** The route's page draws `Page` until the test ends. */
function swapPage(route: typeof RoutinesRoute | typeof CalendarRoute, Page: () => never) {
  const own = route.options.component;
  route.options.component = Page as unknown as typeof own;
  undo.push(() => {
    route.options.component = own;
  });
}
const breaks = (error: unknown) => () => {
  throw error;
};
/** React and the router also write a caught error to the console. */
function quiet() {
  const spies = [spyOn(console, "error"), spyOn(console, "warn")];
  for (const spy of spies) {
    spy.mockImplementation(() => {});
    undo.push(() => spy.mockRestore());
  }
}

const sidebar = () => document.querySelector(".shell .sidebar");
const go = async (router: { history: { push: (to: string) => void } }, page: string) => {
  await act(async () => router.history.push(`/org/${ORG_ID}/${page}`));
  await settle(6);
};

describe("a page of the workspace that breaks", () => {
  test("it alone shows the crash screen, the sidebar stays the same one, and another page opens", async () => {
    quiet();
    const { router } = await renderApp(`/org/${ORG_ID}/calendar`, { api: createFakeApi() });
    await waitFor(() => expect(sidebar()?.textContent).toBeTruthy());
    const before = sidebar();
    swapPage(RoutinesRoute, breaks(new TypeError("Cannot read properties of undefined")));
    await go(router, "routines");
    expect(screen().getByRole("heading", { name: CRASH }).closest(".shell__pages > .shell__main")).not.toBeNull();
    expect(document.querySelectorAll("main")).toHaveLength(1);
    expect(sidebar()).toBe(before);
    expect(document.body.textContent).not.toContain("Cannot read properties");

    await go(router, "calendar");
    expect(screen().queryByRole("heading", { name: CRASH })).toBeNull();
    expect(document.querySelector(".shell__pages > .shell__main")?.textContent).toBeTruthy();
    expect(sidebar()).toBe(before);
  });

  test("Recarregar loads the page again", async () => {
    quiet();
    const reload = spyOn(window.location, "reload").mockImplementation(() => {});
    undo.push(() => reload.mockRestore());
    swapPage(RoutinesRoute, breaks(new Error("broke")));
    await renderApp(`/org/${ORG_ID}/routines`, { api: createFakeApi() });
    fireEvent.click(screen().getByRole("button", { name: "Recarregar" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("from one broken page to another, the second one's own trouble shows, and back again", async () => {
    quiet();
    swapPage(RoutinesRoute, breaks(new Error("broke")));
    swapPage(CalendarRoute, breaks(new NetworkError(new TypeError("Failed to fetch"))));
    const { router } = await renderApp(`/org/${ORG_ID}/routines`, { api: createFakeApi() });
    expect(screen().getByRole("heading", { name: CRASH })).toBeTruthy();
    await go(router, "calendar");
    expect(screen().getByRole("heading", { name: "Sem conexão com o ContoBot" })).toBeTruthy();
    expect(sidebar()).not.toBeNull();
    await go(router, "routines");
    expect(screen().getByRole("heading", { name: CRASH })).toBeTruthy();
  });

  test("the same page at another address draws again", async () => {
    quiet();
    const own = RoutinesRoute.options.component;
    swapPage(RoutinesRoute, breaks(new Error("broke")));
    const { router } = await renderApp(`/org/${ORG_ID}/routines?q=x`, { api: createFakeApi() });
    expect(screen().getByRole("heading", { name: CRASH })).toBeTruthy();
    RoutinesRoute.options.component = own;
    await go(router, "routines");
    expect(screen().queryByRole("heading", { name: CRASH })).toBeNull();
  });

  test("a page that isn't there is no crash", async () => {
    quiet();
    swapPage(RoutinesRoute, breaks(notFound()));
    await renderApp(`/org/${ORG_ID}/routines`, { api: createFakeApi() });
    expect(screen().queryByRole("heading", { name: CRASH })).toBeNull();
    await waitFor(() => expect(document.querySelector("h1")?.textContent).toBeTruthy());
  });
});
