import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { createSnapshot, keys, type Me, meQuery, readSnapshot, SNAPSHOT_VERSION } from "@contobot/client/boot";
import { RELEASES } from "@contobot/client/lib/changelog";
import { useNews } from "@contobot/client/lib/use-news";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { ApiProvider } from "@/api/context";
import { createQueryClient } from "@/app/query-client";
import { NEWS_OPENS_AFTER_MS, openNews } from "@/components/news/open-news";
import { createFakeApi, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* Novidades (docs/adr/doug-0166-novidades.md): one version at a time, by itself once per person after an update. */

const SEEN = "dougbot.updates.seen";
beforeEach(() => localStorage.removeItem(SEEN));
afterEach(() => {
  cleanup();
  localStorage.removeItem(SEEN);
});

const newest = RELEASES[0].version;
const dialog = () => screen().queryByRole("dialog", { name: "Novidades do ContoBot" });

function person(createdAt: string | undefined, chatPrefs = {}) {
  const state = withChatPrefs(seedState(), chatPrefs);
  if (state.me && createdAt) state.me.user.createdAt = createdAt;
  return state;
}
async function start(state: ReturnType<typeof seedState>) {
  await renderApp(`/org/${ORG_ID}/home`, { api: createFakeApi(state) });
  await settle(8);
  await act(async () => new Promise((r) => setTimeout(r, NEWS_OPENS_AFTER_MS + 100)));
  await settle(4);
}
/** The window comes in its own chunk: on a busy machine it takes longer than any fixed wait. */
async function shown() {
  for (let n = 0; n < 80 && !dialog(); n++) await act(async () => new Promise((r) => setTimeout(r, 50)));
  return dialog();
}
async function open() {
  await renderApp(`/org/${ORG_ID}/home`, { api: createFakeApi(person(undefined)) });
  await settle(8);
  await act(async () => openNews());
  const d = await shown();
  if (!d) throw new Error("not open");
  return d;
}
const press = (name: string) =>
  act(async () => fireEvent.click(within(screen().getByRole("dialog")).getByRole("button", { name })));

describe("by itself", () => {
  test("once for who was here before the update, kept for every device", async () => {
    const state = person("2026-01-05T10:00:00.000Z");
    await start(state);
    expect(await shown()).toBeTruthy();
    expect(state.me?.organizations.find((o) => o.id === ORG_ID)?.chatPrefs?.updatesSeen).toBe(newest);
    expect(localStorage.getItem(SEEN)).toBe(newest);
  });

  test("never again once seen on another device", async () => {
    await start(person("2026-01-05T10:00:00.000Z", { updatesSeen: newest }));
    expect(dialog()).toBeNull();
  });

  test("never for someone who just arrived, nor where the server doesn't say", async () => {
    await start(person("2099-01-01T10:00:00.000Z"));
    expect(dialog()).toBeNull();
    cleanup();
    await start(person(undefined));
    expect(dialog()).toBeNull();
  });

  test("never over another dialog: the menu keeps the mark", async () => {
    const over = document.createElement("div");
    over.setAttribute("role", "dialog");
    document.body.append(over);
    try {
      await start(person("2026-01-05T10:00:00.000Z"));
      expect(dialog()).toBeNull();
      expect(localStorage.getItem(SEEN)).toBeNull();
    } finally {
      over.remove();
    }
  });

  test("opens when me finished fetching before the news module loaded, and waits while me is only a snapshot", async () => {
    const state = person("2026-01-05T10:00:00.000Z");
    const api = createFakeApi(state);
    const makeClient = () =>
      createQueryClient({
        onUnauthorized: () => {},
        onMutationError: () => {},
        describeError: (e) => String(e),
      });
    const memory = () => {
      let value: string | null = null;
      return {
        read: async () => value,
        write: async (v: string) => {
          value = v;
        },
        remove: async () => {
          value = null;
        },
        get: () => value,
      };
    };
    const Probe = () => {
      const { opens } = useNews(ORG_ID, "web", { read: () => null, write: () => {} });
      return <div data-testid="opens">{String(opens)}</div>;
    };

    // 1. Fresh me whose timestamp is earlier than module load (early fetch beat lazy shell chunk).
    const earlyClient = makeClient();
    earlyClient.setQueryData<Me | null>(keys.me, state.me as Me, { updatedAt: Date.now() - 60_000 });
    render(
      <QueryClientProvider client={earlyClient}>
        <ApiProvider client={api}>
          <Probe />
        </ApiProvider>
      </QueryClientProvider>,
    );
    expect(screen().getByTestId("opens").textContent).toBe("true");
    cleanup();

    // 2. Snapshot-restored me waits until the server answers in this visit.
    const store = memory();
    const saved = makeClient();
    saved.setQueryData<Me | null>(keys.me, state.me as Me, { updatedAt: Date.now() - 60_000 });
    const seedSnap = createSnapshot(saved, store);
    const stopSeed = seedSnap.start();
    await seedSnap.flush();
    stopSeed();

    const parsed = readSnapshot(store.get());
    if (!parsed) throw new Error("expected snapshot");
    expect(parsed.v).toBe(SNAPSHOT_VERSION);

    const restored = makeClient();
    const snap = createSnapshot(restored, store, { revalidate: "stale" });
    const stop = snap.start();
    snap.restoreSaved(parsed);
    render(
      <QueryClientProvider client={restored}>
        <ApiProvider client={api}>
          <Probe />
        </ApiProvider>
      </QueryClientProvider>,
    );
    expect(screen().getByTestId("opens").textContent).toBe("false");

    await act(async () => {
      await restored.fetchQuery({ ...meQuery(api), staleTime: 0 });
    });
    await settle(3);
    expect(screen().getByTestId("opens").textContent).toBe("true");
    stop();
  });
});

describe("the window", () => {
  test("the version and its day, a few changes each with its kind, and the way through the versions", async () => {
    const d = await open();
    expect(d.textContent).toContain("Versão 2026.12.30 · 30 de dez. de 2026");
    expect(within(d).getAllByRole("listitem")).toHaveLength(5);
    expect(within(d).getAllByText("Novo").length).toBeGreaterThan(0);
    expect(within(d).getAllByText("Melhorado").length).toBeGreaterThan(0);
    const newer = within(d).getByRole("button", { name: "Versão mais nova" });
    expect(newer.getAttribute("aria-disabled")).toBe("true");
    expect(d.textContent).toContain(`1 de ${RELEASES.length}`);
    await press("Próxima");
    expect(d.textContent).toContain("Versão 2026.12.29");
    expect(within(d).getByRole("button", { name: "Versão mais antiga" }).getAttribute("aria-disabled")).toBe("true");
    await press("Versão mais nova");
    expect(d.textContent).toContain(`1 de ${RELEASES.length}`);
    // The arrow keys, and no further than the ends.
    await act(async () => fireEvent.keyDown(d, { key: "ArrowLeft" }));
    expect(d.textContent).toContain(`1 de ${RELEASES.length}`);
    for (const _ of RELEASES) await act(async () => fireEvent.keyDown(d, { key: "ArrowRight" }));
    expect(d.textContent).toContain(`${RELEASES.length} de ${RELEASES.length}`);
    await press("Entendi");
    await settle(2);
    expect(dialog()).toBeNull();
  });

  test("the full notes: every version with its fixes, in the same window, and back", async () => {
    await open();
    await press("Ver as notas completas");
    const all = screen().getByRole("dialog", { name: "Notas completas" });
    expect(within(all).getAllByRole("heading", { level: 3 })).toHaveLength(RELEASES.length);
    expect(within(all).getAllByText("Corrigido").length).toBeGreaterThan(0);
    // The phone's own change is not told here.
    expect(all.textContent).not.toContain("Conversas em uma lista só");
    expect(within(all).getByRole("button", { name: "Abrir: Escolha a cor de destaque" })).toBeTruthy();
    await press("Voltar");
    expect(dialog()).toBeTruthy();
  });
});

test("a phone's browser has it in the menu behind the face, with how many versions are unseen", async () => {
  await renderApp(`/org/${ORG_ID}/menu`, { api: createFakeApi(person(undefined)) });
  await settle(8);
  const row = () => screen().getByRole("button", { name: /^Novidades/ });
  expect(row().querySelector(".inbox-menu__value")?.textContent).toBe(String(RELEASES.length));
  await act(async () => fireEvent.click(row()));
  expect(await shown()).toBeTruthy();
});
