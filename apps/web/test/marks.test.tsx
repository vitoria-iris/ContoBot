import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { objectUrls } from "@/components/artifacts/FileView";
import { clearMarks } from "@/lib/marks";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// Pointing at a picture and at a line of code (docs/adr/doug-0087-browser-annotation-mode.md): numbered pins with
// notes, one message with both, and nothing sent until the send button.

const realCreate = objectUrls.create;
const realRevoke = objectUrls.revoke;
const realContext = HTMLCanvasElement.prototype.getContext;
const realBlob = HTMLCanvasElement.prototype.toBlob;
/** The numbers drawn on the composited picture. */
const drawn: string[] = [];
beforeAll(() => {
  objectUrls.create = () => "blob:preview";
  objectUrls.revoke = () => {};
  // happy-dom paints nothing: a canvas that takes the calls and keeps what it was asked to write.
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (to, key: string) => (key === "fillText" ? (text: string) => drawn.push(text) : (to[key] ?? (() => {}))),
    set: (to, key: string, value) => {
      to[key] = value;
      return true;
    },
  });
  HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as typeof realContext;
  HTMLCanvasElement.prototype.toBlob = (done: BlobCallback) => {
    done(new Blob([new Uint8Array([255, 216, 255])], { type: "image/jpeg" }));
  };
});
afterAll(() => {
  objectUrls.create = realCreate;
  objectUrls.revoke = realRevoke;
  HTMLCanvasElement.prototype.getContext = realContext;
  HTMLCanvasElement.prototype.toBlob = realBlob;
});
afterEach(() => {
  cleanup();
  clearMarks();
  drawn.length = 0;
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

async function channel() {
  const state = seedState();
  const api = createFakeApi(state);
  const picture = await api.artifacts.upload(
    ORG_ID,
    new File([new Uint8Array([137, 80, 78, 71])], "tela.png", { type: "image/png" }),
  );
  state.messages.push({
    id: "m-shot",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "A tela e o trecho:\n\n```ts\nconst a = 1;\nconst b = 2;\n```",
    mentionedAgentIds: [],
    agentRunId: "r-shot",
    meta: { artifacts: [{ id: picture.id, version: 1 }] },
    createdAt: new Date().toISOString(),
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(10);
  const before = new Set(state.messages.map((m) => m.id));
  const posted = () => state.messages.filter((m) => !before.has(m.id));
  return { state, api, picture, posted };
}

const last = () => screen().getAllByRole("dialog").at(-1) as HTMLElement;
/** Waits for what a press opens: on a busy machine a fixed number of turns isn't enough. */
const found = <T,>(get: () => T) => waitFor(get, { timeout: 10_000 });

describe("pointing at what to change", () => {
  test("a picture and a code line go numbered in one message, only when send is pressed", async () => {
    const { api, picture, posted } = await channel();

    await click(await found(() => screen().getByRole("button", { name: "Abrir tela.png" })));
    await click(await found(() => within(last()).getByRole("button", { name: "Apontar" })));
    const img = await found(() => within(last()).getByRole("img", { name: /pressione/ }) as HTMLImageElement);
    await act(async () => fireEvent.load(img));
    await click(img.closest("button") as HTMLElement);
    await click(img.closest("button") as HTMLElement);
    const notes = within(last()).getAllByRole("textbox");
    expect(notes).toHaveLength(2);
    await type(notes[0] as HTMLElement, "botão maior");
    await act(async () => fireEvent.keyDown(notes[0] as HTMLElement, { key: "Enter" }));
    await click(within(last()).getByRole("button", { name: "Pronto" }));

    await click(await found(() => screen().getByRole("button", { name: "Apontar uma linha" })));
    await click(await found(() => within(last()).getByRole("button", { name: "Linha 2: const b = 2;" })));
    const inDialog = within(last()).getByRole("textbox", { name: "Nota do pino #3" });
    await type(inDialog, "por que 2?");
    await click(within(last()).getByRole("button", { name: "Pronto" }));

    // Over the composer, numbered across both, and nothing sent yet.
    expect(await found(() => screen().getByText("3 apontamentos"))).toBeTruthy();
    expect(posted()).toHaveLength(0);

    await click(screen().getByRole("button", { name: "Enviar" }));
    await found(() => expect(posted()).toHaveLength(1));
    await settle(12);
    expect(posted()).toHaveLength(1);
    const meta = posted()[0]?.meta as { marks: Record<string, unknown>[]; artifacts: { id: string }[] };
    expect(meta.marks).toMatchObject([
      { kind: "image", index: 1, note: "botão maior", artifactId: picture.id, version: 1 },
      { kind: "image", index: 2, note: "" },
      { kind: "code", index: 3, note: "por que 2?", source: "TypeScript", line: 2, text: "const b = 2;" },
    ]);
    // The marked copy of the picture went along, with both of its numbers drawn.
    expect(meta.artifacts).toHaveLength(1);
    expect(meta.artifacts[0]?.id).not.toBe(picture.id);
    expect((await api.artifacts.get(ORG_ID, meta.artifacts[0]?.id as string)).title).toContain("#1 #2");
    expect(drawn).toEqual(["1", "2"]);
    expect(screen().queryByRole("textbox", { name: "Nota do pino #1" })).toBeNull();
  });
});
