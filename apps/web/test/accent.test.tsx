import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { applyStoredAccent } from "@/lib/accent";
import { STORAGE_KEYS } from "@/lib/storage";
import { createFakeApi, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.accent;
});

const painted = () => document.documentElement.dataset.accent;

describe("the highlight color in Sua conta", () => {
  test("green by default; a choice paints the app, is saved, and is there again on reload", async () => {
    const api = createFakeApi(withChatPrefs(seedState()));
    await renderApp(`/org/${ORG_ID}/settings/account`, { api });
    await settle(8);
    const green = screen().getByRole("radio", { name: "Verde ContoBot" }) as HTMLInputElement;
    expect(green.checked).toBe(true);
    expect(painted()).toBeUndefined();

    await act(async () => fireEvent.click(screen().getByRole("radio", { name: "Roxo" })));
    await settle(6);
    expect(painted()).toBe("roxo");
    expect(localStorage.getItem(STORAGE_KEYS.accent)).toBe("roxo");
    const me = await api.account.me();
    expect(me?.organizations.find((o) => o.id === ORG_ID)?.chatPrefs?.accent).toBe("roxo");

    // A reload: painted from this browser before `me` arrives.
    delete document.documentElement.dataset.accent;
    applyStoredAccent();
    expect(painted()).toBe("roxo");

    await act(async () => fireEvent.click(screen().getByRole("radio", { name: "Verde ContoBot" })));
    await settle(6);
    expect(painted()).toBeUndefined();
    expect(localStorage.getItem(STORAGE_KEYS.accent)).toBeNull();
  });
});
