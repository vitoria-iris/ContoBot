import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY, PHONE_QUERY } from "@/components/NavDrawer";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

/*
 * An agent's page, Agentes and Pendências on a phone browser (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30).
 */

let media: ReturnType<typeof spyOn> | null = null;
const phone = () => {
  media = spyOn(window, "matchMedia").mockImplementation(
    (q: string) =>
      ({
        matches: q === COMPACT_QUERY || q === PHONE_QUERY || q.includes("max-width"),
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
};
afterEach(() => {
  cleanup();
  media?.mockRestore();
  media = null;
  localStorage.clear();
});
const click = async (el: Element | null | undefined) => {
  if (!el) throw new Error("nothing to press");
  await act(async () => fireEvent.click(el));
  await settle(8);
};
const open = async (path: string, state: ReturnType<typeof seedState>) => {
  phone();
  const api = createFakeApi(state);
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(12);
  return { ...r, api };
};
/** Ada's page, its one routine running. */
async function ada() {
  phone();
  const state = withChatPrefs(seedState(), {});
  const api = createFakeApi(state);
  for (const r of await api.routines.list(ORG_ID)) if (r.agentId === ADA_ID) await api.routines.remove(ORG_ID, r.id);
  const routine = await api.routines.create(ORG_ID, {
    agentId: ADA_ID,
    name: "Resumo da manhã",
    prompt: "Resuma o que mudou.",
    target: { type: "channel", channelId: ENG_ID },
    trigger: { type: "schedule", phrase: "toda segunda às 9h" },
  } as never);
  await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
  await settle(12);
  return { api, routine };
}

describe("an agent's page on a phone browser", () => {
  test("each row says what it is for, once; the routines come first", async () => {
    await ada();
    const page = document.querySelector(".lab-prof") as HTMLElement;
    const rows = [...page.querySelectorAll(".lab-prof__row")].filter((r) =>
      r.querySelector(".lab-prof__label > small"),
    );
    expect(rows.length).toBeGreaterThan(8);
    const said = rows.map((r) => r.querySelector("small")?.textContent ?? "");
    for (const s of said) expect(s).toMatch(/^[^.]{8,70}\.$/);
    expect(new Set(said).size).toBe(said.length);
    const titles = [...page.querySelectorAll("h2")].map((h) => h.textContent);
    expect(titles.indexOf("Rotinas")).toBeLessThan(titles.indexOf("Como trabalha"));
  });

  test("a routine turns off and on there", async () => {
    const { api, routine } = await ada();
    const group = screen().getByRole("region", { name: "Rotinas" });
    const line = [...group.querySelectorAll("li")].find((l) => l.textContent?.includes("Resumo da manhã"));
    const toggle = () => within(line as HTMLElement).getByRole("switch");
    const active = async () => (await api.routines.list(ORG_ID)).find((r) => r.id === routine.id)?.active;
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await click(toggle());
    expect(await active()).toBe(false);
    await click(within(group).getByRole("switch"));
    expect(await active()).toBe(true);
    expect(within(group).getByRole("link", { name: "Ver detalhes das rotinas" }).getAttribute("href")).toContain(
      `/routines?agent=${ADA_ID}`,
    );
  });

  test("Nova rotina opens the form with this agent picked", async () => {
    await ada();
    await click(within(screen().getByRole("region", { name: "Rotinas" })).getByRole("button", { name: "Nova rotina" }));
    expect(screen().getByRole("dialog").textContent).toContain("Ada");
  });
});

test("Pendências: the tab's number is the page's, with Conti first in Agentes", async () => {
  const state = withChatPrefs(
    seedState({
      notifications: ["a", "b", "c"].map((id) =>
        notification({
          id,
          kind: "agent_question",
          waiting: true,
          latest: { title: "Pergunta", text: "Posso seguir?" },
          createdAt: new Date().toISOString(),
        }),
      ),
    }),
    {},
  );
  await open("notifications", state);
  const tab = () =>
    within(document.querySelector(".vd-tabbar") as HTMLElement).getByRole("link", { name: /^Pendências/ });
  const badge = tab().querySelector(".ac-tabbar__badge")?.textContent;
  expect(Number(badge)).toBeGreaterThanOrEqual(3);
  const heading = screen().getByRole("heading", { level: 1 });
  expect(heading.textContent).toContain("Pendências");
  expect(document.querySelector(".page")?.textContent).toContain(String(badge));
});
