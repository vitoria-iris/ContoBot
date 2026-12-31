import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { AppUpdateCard } from "@/components/AppUpdateCard";
import { COMPACT_QUERY } from "@/components/NavDrawer";
import { createI18n } from "@/i18n";
import {
  type AppUpdateChoices,
  appUpdateChoices,
  cardOf,
  createAppUpdateChoices,
  LATER_MS,
  listenForAppUpdates,
  noteLines,
} from "@/lib/app-update";
import type { ContobotUpdateAnswer } from "@/lib/desktop-env";
import { createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, settle } from "./render";

/**
 * The desktop app's new version, said in the window (apps/desktop `github-update.ts`): the note at the sidebar's foot,
 * and the button that stands in for it while it is put away. Never both.
 */

type Desk = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown; __contobotUpdateChanged?: () => boolean };
const desk = () => window as Desk;
const VERSION = "1.0.0.14010";

/** The app: what it answers now, and what the page asked of it. */
let answer: ContobotUpdateAnswer;
let asked: Record<string, unknown>[];
let working: "yes" | "no" | "unknown";

const offered = (over: Partial<ContobotUpdateAnswer> = {}): ContobotUpdateAnswer => ({
  update: { version: VERSION },
  busy: false,
  progress: null,
  card: { notes: "feat: Mensagens agendadas\nfix: Busca no chat", waiting: false, problem: null },
  ...over,
});
const card = (over: Partial<NonNullable<ContobotUpdateAnswer["card"]>>) => ({
  notes: "feat: Mensagens agendadas",
  waiting: false,
  problem: null,
  ...over,
});

beforeEach(() => {
  answer = offered();
  asked = [];
  working = "no";
  desk().__agentesDesktop = { platform: "macos", version: "1.0.0" };
  desk().__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
      const request = args?.request;
      if (cmd !== "this_mac" || request?.kind !== "contobotUpdate") return { orgs: [] };
      asked.push(request);
      if (request.install && request.card) {
        if (working !== "no" && !request.anyway) return { started: false, working };
        answer = offered({ busy: true });
        return { started: true };
      }
      if (request.install || request.later || request.restart) return {};
      return answer;
    },
  };
});

afterEach(() => {
  cleanup();
  delete desk().__agentesDesktop;
  delete desk().__TAURI_INTERNALS__;
  delete desk().__contobotUpdateChanged;
  act(() => {
    appUpdateChoices.show();
    appUpdateChoices.ask(null);
  });
  localStorage.clear();
});

const wait = () => act(() => new Promise((done) => setTimeout(done, 40)));

async function show(store = createAppUpdateChoices()) {
  const client = new QueryClient();
  const { container } = render(
    <I18nextProvider i18n={createI18n("pt-BR")}>
      <QueryClientProvider client={client}>
        <AppUpdateCard store={store} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await wait();
  const again = async () => {
    await act(() => client.invalidateQueries());
    await wait();
  };
  const press = async (name: string) => {
    fireEvent.click(within(container).getByRole("button", { name }));
    await wait();
  };
  return { ui: within(container), root: () => container.querySelector<HTMLElement>(".ac-appup"), again, press };
}

describe("the card", () => {
  test("a real new version: what it is, what it brings, and no promise of seconds", async () => {
    const { ui, root } = await show();
    expect(ui.getByText(`ContoBot ${VERSION} chegou`)).toBeTruthy();
    expect(
      ui.getByText("Leva alguns minutos e reinicia no final. Dá para continuar usando enquanto isso."),
    ).toBeTruthy();
    expect(root()?.textContent).not.toContain("segundos");
    expect([...(root()?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "Mensagens agendadas",
      "Busca no chat",
    ]);
    expect(ui.getByRole("button", { name: "Atualizar agora" })).toBeTruthy();
    expect(ui.getByRole("button", { name: "Depois" })).toBeTruthy();
  });

  test("nothing without a version, from an app older than the card, or outside the app", async () => {
    const none: AppUpdateChoices = { later: null, hidden: null, asked: null };
    expect(cardOf(undefined, none, 0)).toBeNull();
    expect(cardOf(offered({ update: null }), none, 0)).toBeNull();
    expect(cardOf({ update: { version: VERSION }, busy: false }, none, 0)).toBeNull();
    delete desk().__agentesDesktop;
    delete desk().__TAURI_INTERNALS__;
    expect((await show()).root()).toBeNull();
  });

  test("Update now starts it, and the card says the percent the app gives", async () => {
    const { ui, again, press } = await show();
    await press("Atualizar agora");
    expect(asked).toContainEqual({ kind: "contobotUpdate", install: true, card: true, anyway: false });
    expect(ui.getByText("Preparando a atualização…")).toBeTruthy();
    expect(ui.getByRole("progressbar").hasAttribute("data-known")).toBe(false);
    answer = offered({ busy: true, progress: 42 });
    await again();
    expect(ui.getByText("Atualizando… 42%")).toBeTruthy();
    expect(ui.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    expect(ui.queryByRole("button", { name: "Atualizar agora" })).toBeNull();
  });

  test("each reason it stopped has its words and a way to try again", async () => {
    const words = {
      download: "A atualização não baixou. Confira a internet e tente de novo.",
      build: "Não deu para montar a atualização. Confira a internet, o espaço livre e se este Mac tem Git, Bun e Node.",
      backup: "O backup não terminou, então nada foi trocado. Tente de novo.",
      applications: "Mova o ContoBot para a pasta Aplicativos e abra por lá para atualizar.",
      other: "A atualização não terminou. O ContoBot continua na versão que você já usa.",
      "one of a newer app": "A atualização não terminou. O ContoBot continua na versão que você já usa.",
    };
    const { ui, again, press } = await show();
    for (const [problem, text] of Object.entries(words)) {
      answer = offered({ card: card({ problem }) });
      await again();
      expect(ui.getByText(text)).toBeTruthy();
    }
    await press("Tentar de novo");
    expect(ui.getByRole("progressbar")).toBeTruthy();
  });

  test("an agent at work: it asks first, Later being the main button, and only a clear yes goes on", async () => {
    working = "yes";
    const { ui, root, press } = await show();
    await press("Atualizar agora");
    expect(answer.busy).toBe(false);
    expect(ui.getByText("Há agente trabalhando neste computador. Atualizar agora interrompe o trabalho.")).toBeTruthy();
    const buttons = [...(root()?.querySelectorAll(".ac-acts button") ?? [])];
    expect(buttons.map((b) => b.textContent)).toEqual(["Depois", "Atualizar mesmo assim"]);
    expect(buttons[0]?.className).toContain("primary");
    expect(buttons[1]?.className).not.toContain("primary");
    await press("Atualizar mesmo assim");
    expect(asked).toContainEqual({ kind: "contobotUpdate", install: true, card: true, anyway: true });
    expect(ui.getByRole("progressbar")).toBeTruthy();
  });

  test("when the app can't tell whether an agent works, it asks too, and Later puts it all away", async () => {
    working = "unknown";
    const { ui, root, press } = await show();
    await press("Atualizar agora");
    expect(ui.getByText(/Não deu para saber se há agente trabalhando/)).toBeTruthy();
    await press("Depois");
    expect(root()).toBeNull();
    expect(answer.busy).toBe(false);
  });

  test("ready with agents at work: it says it waits, and restarting now is the person's to ask", async () => {
    answer = offered({ busy: true, progress: 94, card: card({ waiting: true }) });
    const { ui, press } = await show();
    expect(ui.getByText(/O app reinicia quando os agentes terminarem/)).toBeTruthy();
    expect(ui.queryByRole("progressbar")).toBeNull();
    await press("Reiniciar agora");
    expect(asked).toContainEqual({ kind: "contobotUpdate", restart: true });
  });

  test("Hide puts away only the step under way: the next one shows", async () => {
    answer = offered({ busy: true, progress: 10 });
    const { root, again, press } = await show();
    await press("Esconder");
    answer = offered({ busy: true, progress: 60 });
    await again();
    expect(root()).toBeNull();
    answer = offered({ card: card({ problem: "build" }) });
    await again();
    expect(root()?.dataset.stage).toBe("failed");
  });
});

describe("Later", () => {
  test("a day away, kept across a reload and told to the app; a newer version shows at once", async () => {
    let now = Date.now();
    const store = createAppUpdateChoices(() => now);
    const { root, press } = await show(store);
    await press("Depois");
    expect(root()).toBeNull();
    expect(asked).toContainEqual({ kind: "contobotUpdate", later: true });
    const reloaded = createAppUpdateChoices(() => now).get();
    expect(cardOf(answer, reloaded, now)?.shown).toBe(false);
    expect(cardOf(offered({ update: { version: "1.0.0.14011" } }), reloaded, now)?.shown).toBe(true);
    now += LATER_MS + 1;
    expect(cardOf(answer, reloaded, now)?.shown).toBe(true);
  });
});

describe("one notice at a time", () => {
  const button = () => document.querySelector("#app-nav .sidebar__footbar-update");
  const shown = () => document.querySelector(".ac-appup");

  test("the sidebar reopens a hidden update even while it is busy", async () => {
    answer = offered({ busy: true, progress: 42 });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    await waitFor(() => expect(document.querySelector("#app-nav .ac-appup--side")).toBeTruthy());
    fireEvent.click(within(shown() as HTMLElement).getByRole("button", { name: "Esconder" }));
    await waitFor(() => expect(button()?.textContent).toContain("42%"));
    expect(button()?.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button() as Element);
    await waitFor(() => expect(shown()?.querySelector('[role="progressbar"]')).toBeTruthy());
    expect(asked.some((request) => request.install)).toBe(false);
  });

  test("the card, then the sidebar's button once it is put away, which brings the card back", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    await waitFor(() => expect(document.querySelector("#app-nav .ac-appup--side")).toBeTruthy());
    expect(shown()?.closest("#app-nav")).toBeTruthy();
    expect(shown()?.classList.contains("ac-appup--side")).toBe(true);
    expect(button()).toBeNull();
    fireEvent.click(within(shown() as HTMLElement).getByRole("button", { name: "Depois" }));
    await waitFor(() => expect(button()?.textContent).toBe("Atualizar ContoBot"));
    expect(shown()).toBeNull();
    fireEvent.click(button() as Element);
    await waitFor(() => expect(shown()).toBeTruthy());
    expect(button()).toBeNull();
    // The button never starts the update by itself.
    expect(asked.some((request) => request.install)).toBe(false);
  });

  test("the lab list, which everyone sees, holds the same note at its foot", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(withChatPrefs(seedState())) });
    await settle(8);
    await waitFor(() => expect(document.querySelector(".lab-side .ac-appup--side")).toBeTruthy());
    expect(shown()?.closest(".lab-side")).toBeTruthy();
    expect(document.querySelectorAll(".ac-appup")).toHaveLength(1);
  });

  test("a closed drawer keeps the toast; opening it puts the note in the list", async () => {
    const media = spyOn(window, "matchMedia").mockImplementation(
      (q: string) =>
        ({
          matches: q === COMPACT_QUERY,
          media: q,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    try {
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(withChatPrefs(seedState())) });
      await settle(8);
      await waitFor(() => expect(document.querySelector(".ac-toast.ac-appup")).toBeTruthy());
      expect(document.querySelector(".ac-appup--side")).toBeNull();
      const open = document.querySelector<HTMLElement>("[aria-label='Abrir menu'], [data-sidebar-toggle]");
      if (open) fireEvent.click(open);
      await waitFor(() => expect(document.querySelector(".lab-side .ac-appup--side")).toBeTruthy());
      expect(document.querySelector(".ac-toast.ac-appup")).toBeNull();
    } finally {
      media.mockRestore();
    }
  });
});

describe("the app's word that something changed", () => {
  test("the page asks again and says it shows it; outside the app there is no such name", () => {
    let asks = 0;
    listenForAppUpdates(() => asks++);
    expect(desk().__contobotUpdateChanged?.()).toBe(true);
    expect(asks).toBe(1);
    delete desk().__contobotUpdateChanged;
    delete desk().__agentesDesktop;
    delete desk().__TAURI_INTERNALS__;
    listenForAppUpdates(() => asks++);
    expect(desk().__contobotUpdateChanged).toBeUndefined();
  });

  test("all lines without bullets or headings are available to the summary", () => {
    expect(noteLines("## 0.8.34\n- Aviso\n* Downloads com pasta\n\n• Mais leve")).toEqual([
      "Aviso",
      "Downloads com pasta",
      "Mais leve",
    ]);
  });
});

describe("prebuilt Mac update ready to restart", () => {
  test("shows 'Pronto, reiniciar', warns when an agent works here, and puts away with Later", async () => {
    answer = offered({ card: card({ ready: true }) });
    const store = createAppUpdateChoices();
    const { ui, press } = await show(store);
    expect(ui.getByText(`ContoBot ${VERSION} pronto`)).toBeTruthy();
    expect(ui.getByText("Reinicie agora ou ela entra quando você fechar o app.")).toBeTruthy();
    expect(ui.getByRole("button", { name: "Pronto, reiniciar" })).toBeTruthy();

    // Clicking "Pronto, reiniciar" while an agent is working asks confirmation with Later as the primary button.
    working = "yes";
    await press("Pronto, reiniciar");
    expect(ui.getByText("Há agente trabalhando neste computador. Atualizar agora interrompe o trabalho.")).toBeTruthy();
    expect(ui.getByRole("button", { name: "Depois" })).toBeTruthy();
    expect(ui.getByRole("button", { name: "Atualizar mesmo assim" })).toBeTruthy();

    // Later hides a ready card just like an offer card.
    const choices: AppUpdateChoices = { later: { version: VERSION, until: 2000 }, hidden: null, asked: null };
    expect(cardOf(offered({ card: card({ ready: true }) }), choices, 1000)?.shown).toBe(false);
    expect(cardOf(offered({ card: card({ ready: true }) }), choices, 3000)?.stage).toEqual({ kind: "ready" });
  });
});
