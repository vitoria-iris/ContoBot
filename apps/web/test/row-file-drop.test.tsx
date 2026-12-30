import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { Agent } from "@contobot/client";
import { MAX_UPLOAD_BYTES } from "@contobot/client/lib/files";
import { act, cleanup, createEvent, fireEvent } from "@testing-library/react";
import { KEPT_AWAY, onScreen } from "@/chat/on-screen";
import { loadSidebarState } from "@/components/shell-events";
import { writeComposerDraft, writeDraftAttachments } from "@/hooks/useComposerDraft";
import { conversationAt, handFiles, handoffKey, onFilesHanded, takeFiles } from "@/lib/file-handoff";
import { STORAGE_KEYS } from "@/lib/storage";
import { ATLAS_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, settle } from "./render";

/** A file let go on a conversation's row in the sidebar opens it with the file in its draft; nothing is sent. */

afterEach(() => {
  cleanup();
  localStorage.clear();
  loadSidebarState();
});

type State = ReturnType<typeof seedState>;
const JOAO = "u-joao";
const file = (name: string, { type = "text/plain", size }: { type?: string; size?: number } = {}) => {
  const f = new File(["x"], name, { type });
  if (size) Object.defineProperty(f, "size", { value: size });
  return f;
};
const holding = (...files: File[]) => ({ types: ["Files"], files, dropEffect: "none", getData: () => "" });

const nav = () => document.querySelector("nav.sidebar") as HTMLElement;
const link = (path: string) => {
  const el = nav().querySelector<HTMLElement>(`a[href="/org/${ORG_ID}/${path}"]`);
  if (!el) throw new Error(`No row for ${path}`);
  return el;
};
/** The conversation on screen: the last ones opened stay mounted, out of sight. */
const box = () => onScreen(".ac-composer textarea") as HTMLTextAreaElement;
/** The files in the composer on screen, by their remove buttons ("Remover relatorio.pdf"). */
const attached = () =>
  [...document.querySelectorAll(".ac-composer__file-remove")]
    .filter((b) => !b.closest(KEPT_AWAY))
    .map((b) => (b.getAttribute("aria-label") ?? "").replace("Remover ", ""));
const uploads = (state: State) =>
  state.calls
    .filter((c) => c.method === "artifacts.upload")
    .map((c) => [c.args[1], (c.args[2] as { channelId?: string }).channelId]);
const sent = (state: State) => state.calls.filter((c) => c.method === "chat.post");
const lit = () => [...document.querySelectorAll("[data-file-drop]")];
const type = (value: string) => act(async () => fireEvent.change(box(), { target: { value } }));

/** Holds the files over the element: whether something took the drag, and the cursor it asked for. */
async function hold(el: Element, dataTransfer: ReturnType<typeof holding>) {
  const over = createEvent.dragOver(el, { dataTransfer });
  await act(async () => fireEvent(el, over));
  return { taken: over.defaultPrevented, effect: (over as unknown as DragEvent).dataTransfer?.dropEffect };
}
async function letGo(el: Element, dataTransfer: ReturnType<typeof holding>) {
  await act(async () => fireEvent.drop(el, { dataTransfer }));
  await settle(12);
}
/** The workspace on #general, in the shape with the conversations sidebar (`lab`) or the full one. */
async function open(lab: boolean, state = seedState(), strict = false) {
  if (lab) withChatPrefs(state, {});
  const app = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true, strict });
  await settle(8);
  expect(nav().classList.contains("lab-side")).toBe(lab);
  return { state, at: () => app.router.state.location.pathname };
}

for (const [name, lab] of [
  ["the conversations sidebar", true],
  ["the full sidebar", false],
] as const)
  describe(name, () => {
    test("a file let go on another group's row opens it with the file in its draft, both texts kept", async () => {
      writeComposerDraft("u-walter", `channel:${ENG_ID}`, "rascunho de eng");
      const { state, at } = await open(lab);
      await type("rascunho de general");

      const drag = holding(file("plano.txt"));
      expect(await hold(link(`c/${ENG_ID}`), drag)).toEqual({ taken: true, effect: "copy" });
      expect(lit()).toEqual([link(`c/${ENG_ID}`)]);
      await letGo(link(`c/${ENG_ID}`), drag);

      expect(lit()).toEqual([]);
      expect(at()).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
      expect(attached()).toEqual(["plano.txt"]);
      expect(uploads(state)).toEqual([["plano.txt", ENG_ID]]);
      expect(box().value).toBe("rascunho de eng");
      expect(sent(state)).toEqual([]);

      await act(async () => fireEvent.click(link(`c/${GENERAL_ID}`)));
      await settle(8);
      expect(box().value).toBe("rascunho de general");
      expect(attached()).toEqual([]);
    });

    test("an agent's and a person's rows take several files at once", async () => {
      const { state, at } = await open(lab);
      await letGo(link(`dm/agent/${ATLAS_ID}`), holding(file("a.txt"), file("b.txt")));
      expect(at()).toBe(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`);
      expect(attached()).toEqual(["a.txt", "b.txt"]);

      await letGo(link(`dm/person/${JOAO}`), holding(file("c.txt")));
      expect(at()).toBe(`/org/${ORG_ID}/dm/person/${JOAO}`);
      expect(attached()).toEqual(["c.txt"]);
      expect(uploads(state).map(([f]) => f)).toEqual(["a.txt", "b.txt", "c.txt"]);
      expect(sent(state)).toEqual([]);
    });

    test("the open conversation's own row attaches there, once, after the files it had", async () => {
      writeDraftAttachments("u-walter", `channel:${GENERAL_ID}`, [{ id: "f-1", version: 1, title: "antes.pdf" }]);
      const { state, at } = await open(lab);
      await letGo(link(`c/${GENERAL_ID}`), holding(file("depois.txt")));
      expect(at()).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
      expect(attached()).toEqual(["antes.pdf", "depois.txt"]);
      expect(uploads(state)).toHaveLength(1);
    });

    test("a group the person can't write to refuses the file, and no other conversation takes it", async () => {
      const seeded = seedState();
      const eng = seeded.channels.find((c) => c.id === ENG_ID);
      if (eng) eng.can = { ...eng.can, post: false } as typeof eng.can;
      const { state, at } = await open(lab, seeded);
      const drag = holding(file("plano.txt"));
      expect(await hold(link(`c/${ENG_ID}`), drag)).toEqual({ taken: true, effect: "none" });
      expect(lit()).toEqual([]);
      await letGo(link(`c/${ENG_ID}`), drag);
      expect(at()).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
      expect(attached()).toEqual([]);
      expect(uploads(state)).toEqual([]);
    });

    test("a file too large is refused by name and the ones beside it stay", async () => {
      writeComposerDraft("u-walter", `channel:${ENG_ID}`, "rascunho de eng");
      const { state } = await open(lab);
      await letGo(link(`c/${ENG_ID}`), holding(file("filme.mov", { size: MAX_UPLOAD_BYTES + 1 }), file("plano.txt")));
      expect(attached()).toEqual(["plano.txt"]);
      expect(uploads(state)).toHaveLength(1);
      expect(document.body.textContent).toContain("filme.mov");
      expect(box().value).toBe("rascunho de eng");
    });

    test("off the rows the open conversation takes the file, as before", async () => {
      const { state, at } = await open(lab);
      const drag = holding(file("solto.txt"));
      await hold(link(`c/${ENG_ID}`), drag);
      expect(lit()).toHaveLength(1);
      expect(await hold(nav(), drag)).toEqual({ taken: true, effect: "copy" });
      expect(lit()).toEqual([]);
      await letGo(nav(), drag);
      expect(at()).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
      expect(uploads(state)).toEqual([["solto.txt", GENERAL_ID]]);
    });

    test("the row goes out when the file leaves it, and one of the page's own drags never lights it", async () => {
      await open(lab);
      const row = link(`c/${ENG_ID}`);
      const drag = holding(file("plano.txt"));
      await hold(row, drag);
      await act(async () => fireEvent.dragLeave(row, { dataTransfer: drag, relatedTarget: document.body }));
      expect(lit()).toEqual([]);
      for (const own of ["application/x-agentes-channel", "application/x-dougbot-qg"]) {
        await hold(row, { ...drag, types: [own, "Files"] });
        expect(lit()).toEqual([]);
      }
      await hold(row, { ...drag, types: ["text/uri-list"] });
      expect(lit()).toEqual([]);
    });
  });

test("a full draft keeps its files and says no more fit", async () => {
  writeDraftAttachments(
    "u-walter",
    `channel:${ENG_ID}`,
    Array.from({ length: 9 }, (_, i) => ({ id: `f-${i}`, version: 1, title: `${i}.pdf` })),
  );
  const { state } = await open(true);
  await letGo(link(`c/${ENG_ID}`), holding(file("a.txt"), file("b.txt")));
  expect(attached()).toHaveLength(10);
  expect(uploads(state).map(([f]) => f)).toEqual(["a.txt"]);
});

test("in development's double pass the files attach once", async () => {
  const { state } = await open(true, seedState(), true);
  await letGo(link(`c/${ENG_ID}`), holding(file("foto.png", { type: "image/png" })));
  expect(attached()).toEqual(["foto.png"]);
  expect(uploads(state)).toHaveLength(1);
});

test("an agent that doesn't talk to me, listed for who manages it, refuses the file", async () => {
  const seeded = seedState();
  const atlas = seeded.agents.find((a) => a.id === ATLAS_ID) as Agent;
  atlas.ownerUserId = JOAO;
  atlas.audience = { mode: "people", userIds: [JOAO], roleIds: [] };
  seeded.sidebarView = { agentSort: "recent", showAllAgents: true, pins: null };
  const { state, at } = await open(false, seeded);
  const drag = holding(file("a.txt"));
  expect(await hold(link(`dm/agent/${ATLAS_ID}`), drag)).toEqual({ taken: true, effect: "none" });
  await letGo(link(`dm/agent/${ATLAS_ID}`), drag);
  expect(at()).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
  expect(uploads(state)).toEqual([]);
});

describe("the sidebar as a rail", () => {
  test("a face takes the file as its row does", async () => {
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, "1");
    const { at } = await open(true);
    expect(nav().classList.contains("lab-side--rail")).toBe(true);
    await letGo(link(`c/${ENG_ID}`), holding(file("plano.txt")));
    expect(at()).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    expect(attached()).toEqual(["plano.txt"]);
  });
});

describe("the hand-off", () => {
  test("only a conversation's address is one, in this workspace", () => {
    expect(conversationAt(`/org/${ORG_ID}/c/x`, ORG_ID)).toEqual({ kind: "channel", id: "x" });
    expect(conversationAt(`/org/${ORG_ID}/dm/agent/x`, ORG_ID)).toEqual({ kind: "agent", id: "x" });
    expect(conversationAt(`/org/${ORG_ID}/dm/person/x`, ORG_ID)).toEqual({ kind: "person", id: "x" });
    for (const path of ["/org/other/c/x", `/org/${ORG_ID}/drive`, `/org/${ORG_ID}/dm/other/x`, `/org/${ORG_ID}/c/x/y`])
      expect(conversationAt(path, ORG_ID)).toBeNull();
  });

  test("files wait for their conversation alone and are taken once", () => {
    const key = handoffKey("me", "org", { kind: "person", id: "x" });
    let told = 0;
    const off = onFilesHanded(key, () => told++);
    handFiles(key, [file("a.txt")]);
    handFiles(key, [file("b.txt")]);
    off();
    expect(told).toBe(2);
    expect(takeFiles(handoffKey("me", "other-org", { kind: "person", id: "x" }))).toEqual([]);
    expect(takeFiles(key).map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
    expect(takeFiles(key)).toEqual([]);
  });
});
