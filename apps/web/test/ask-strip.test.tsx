import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { AgentQuestion, Approval, Message } from "@contobot/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import type { TFunction } from "i18next";
import { cardVisibleInBand, unmountedPendingAsks } from "@/components/AskStrip";
import { COMPACT_QUERY } from "@/components/NavDrawer";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

let restorePhone: (() => void) | null = null;
let restoreIO: (() => void) | null = null;

function onPhone() {
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    query === COMPACT_QUERY || query === "(max-width: 640px)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as unknown as MediaQueryList)
      : real(query)) as typeof window.matchMedia;
  restorePhone = () => {
    window.matchMedia = real;
  };
}

/**
 * Controllable IntersectionObserver for request cards: lets a test drive visible -> out of view -> visible -> out of
 * view transitions deterministically across both `useAsksOutOfView` and `AskDock`.
 */
function controllableIO(initialVisible: boolean) {
  const native = globalThis.IntersectionObserver;
  const watchers = new Map<Element, Set<IntersectionObserverCallback>>();
  const emit = (target: Element, isIntersecting: boolean) => {
    for (const cb of watchers.get(target) ?? []) {
      cb([{ isIntersecting, target } as IntersectionObserverEntry], {} as IntersectionObserver);
    }
  };
  globalThis.IntersectionObserver = class {
    constructor(readonly cb: IntersectionObserverCallback) {}
    observe(target: Element) {
      if (!target.matches("[data-ask-id]")) return;
      let set = watchers.get(target);
      if (!set) {
        set = new Set();
        watchers.set(target, set);
      }
      set.add(this.cb);
      this.cb([{ isIntersecting: initialVisible, target } as IntersectionObserverEntry], this as never);
    }
    unobserve(target: Element) {
      watchers.get(target)?.delete(this.cb);
    }
    disconnect() {
      for (const set of watchers.values()) set.delete(this.cb);
    }
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
  restoreIO = () => {
    globalThis.IntersectionObserver = native;
  };
  return {
    setAllVisible(visible: boolean) {
      for (const el of watchers.keys()) emit(el, visible);
    },
    setCardVisible(askId: string, visible: boolean) {
      for (const el of watchers.keys()) {
        if (el.getAttribute("data-ask-id") === askId) emit(el, visible);
      }
    },
  };
}

function withOpenQuestion(state: ReturnType<typeof seedState>, choices: string[] = []) {
  for (const a of state.approvals) a.status = "approved";
  const createdAt = new Date(Date.now() - 60_000).toISOString();
  state.messages.push({
    id: "m-q-strip",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: "r-q-strip",
    createdAt,
    meta: {
      question: {
        id: "q-strip-1",
        orgId: ORG_ID,
        channelId: ENG_ID,
        threadId: null,
        agentId: ADA_ID,
        runId: "r-q-strip",
        text: "Qual ambiente usar para validar o checkout?",
        choices,
        status: "open",
        answer: null,
        answeredByUserId: null,
        answeredAt: null,
        requestedForUserId: null,
        createdAt,
      },
    },
  } as Message);
  return state;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  restorePhone?.();
  restorePhone = null;
  restoreIO?.();
  restoreIO = null;
});

describe("cardVisibleInBand", () => {
  const scroller = { top: 100, bottom: 700, height: 600 };

  test("true when card overlaps the visible band between top and composer margins", () => {
    expect(cardVisibleInBand({ top: 200, bottom: 380, height: 180 }, scroller)).toBe(true);
    expect(cardVisibleInBand({ top: 50, bottom: 141, height: 91 }, scroller)).toBe(true);
    expect(cardVisibleInBand({ top: 639, bottom: 780, height: 141 }, scroller)).toBe(true);
  });

  test("false when card is scrolled above the top margin or hidden behind the composer fade", () => {
    expect(cardVisibleInBand({ top: -100, bottom: 140, height: 240 }, scroller)).toBe(false);
    expect(cardVisibleInBand({ top: 640, bottom: 820, height: 180 }, scroller)).toBe(false);
  });

  test("false when card or scroller has no laid-out height yet", () => {
    expect(cardVisibleInBand({ top: 200, bottom: 200, height: 0 }, scroller)).toBe(false);
    expect(cardVisibleInBand({ top: 200, bottom: 380, height: 180 }, { top: 0, bottom: 0, height: 0 })).toBe(false);
  });
});

describe("unmountedPendingAsks", () => {
  const t = ((key: string) => key) as unknown as TFunction;
  const future = new Date(Date.now() + 3600_000).toISOString();
  const past = new Date(Date.now() - 3600_000).toISOString();

  const questionMsg = (id: string, status: "open" | "answered" = "open", forUser: string | null = null): Message =>
    ({
      id: `m-${id}`,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "",
      mentionedAgentIds: [],
      agentRunId: `r-${id}`,
      createdAt: future,
      meta: {
        question: {
          id,
          orgId: ORG_ID,
          channelId: ENG_ID,
          threadId: null,
          agentId: ADA_ID,
          runId: `r-${id}`,
          text: `Pergunta ${id}`,
          choices: [],
          status,
          answer: null,
          answeredByUserId: null,
          answeredAt: null,
          requestedForUserId: forUser,
          createdAt: future,
        } satisfies AgentQuestion,
      },
    }) as Message;

  const approvalMsg = (messageId: string, approvalId: string): Message =>
    ({
      id: messageId,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "",
      mentionedAgentIds: [],
      agentRunId: "r-ap",
      createdAt: future,
      meta: { approvalId },
    }) as Message;

  const approval = (id: string, messageId: string, over: Partial<Approval> = {}): Approval =>
    ({
      id,
      orgId: ORG_ID,
      channelId: ENG_ID,
      threadId: null,
      messageId,
      agentId: ADA_ID,
      runId: "r-ap",
      tool: "request_approval",
      title: "Fazer um merge",
      params: { action: "merge" },
      status: "pending",
      canDecide: true,
      expiresAt: future,
      createdAt: future,
      decidedAt: null,
      decidedByUserId: null,
      ...over,
    }) as Approval;

  test("collects open questions and decidable pending approvals from unmounted messages", () => {
    const asks = unmountedPendingAsks({
      messages: [questionMsg("q-1"), approvalMsg("m-ap-1", "ap-1")],
      meId: "u-walter",
      liveQuestions: {},
      approvals: [approval("ap-1", "m-ap-1")],
      registeredIds: new Set(),
      t,
    });
    expect(asks.map((a) => ({ id: a.id, kind: a.kind, messageId: a.messageId }))).toEqual([
      { id: "q-1", kind: "question", messageId: "m-q-1" },
      { id: "ap-1", kind: "approval", messageId: "m-ap-1" },
    ]);
  });

  test("ignores live-answered questions, other people's questions, expired approvals, and already-registered cards", () => {
    const answeredLive: AgentQuestion = {
      ...(questionMsg("q-live").meta?.question as AgentQuestion),
      status: "answered",
      answer: "Staging",
    };
    const asks = unmountedPendingAsks({
      messages: [
        questionMsg("q-live"),
        questionMsg("q-other", "open", "u-joao"),
        questionMsg("q-mounted"),
        approvalMsg("m-exp", "ap-exp"),
        approvalMsg("m-nope", "ap-nope"),
      ],
      meId: "u-walter",
      liveQuestions: { "q-live": answeredLive },
      approvals: [
        approval("ap-exp", "m-exp", { expiresAt: past }),
        approval("ap-nope", "m-nope", { canDecide: false }),
      ],
      registeredIds: new Set(["q-mounted"]),
      t,
    });
    expect(asks).toEqual([]);
  });
});

describe("pending ask strip above the composer", () => {
  test("desktop approval: hides while card is visible, shows when out of view, 1 click scrolls & hides, reappears when scrolled away", async () => {
    const io = controllableIO(true);
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(6);
    await act(async () => r.sockets.last().open());
    await settle(2);

    const card = document.querySelector('[data-ask-id="ap-merge"]') as HTMLElement;
    expect(card).not.toBeNull();
    // Card is visible: neither dock nor strip renders.
    expect(document.querySelector(".ask-dock")).toBeNull();
    expect(document.querySelector(".ask-strip")).toBeNull();

    // Card scrolls out of view: dock appears with agent name, waiting label, and action title.
    await act(async () => io.setCardVisible("ap-merge", false));
    await settle(2);
    const dock = document.querySelector(".ask-dock") as HTMLElement;
    expect(dock).not.toBeNull();
    expect(dock.querySelector(".ask-dock__who")?.textContent).toBe("Ada");
    expect(dock.querySelector(".ask-dock__kind")?.textContent).toBe("Pede sua autorização");
    expect(dock.querySelector(".ask-dock__what")?.textContent).toContain("Fazer um merge");

    // 1 click on the head jumps to the card and flashes it.
    let scrolled = false;
    card.scrollIntoView = () => {
      scrolled = true;
    };
    await act(async () => fireEvent.click(dock.querySelector(".ask-dock__head") as HTMLElement));
    expect(scrolled).toBe(true);
    expect(card.classList.contains("rq--flash")).toBe(true);

    // Once the scroll brings the card back into view, the bar disappears.
    await act(async () => io.setCardVisible("ap-merge", true));
    await settle(2);
    expect(document.querySelector(".ask-dock")).toBeNull();
    expect(document.querySelector(".ask-strip")).toBeNull();

    // Scrolling away again while still pending brings it back.
    await act(async () => io.setCardVisible("ap-merge", false));
    await settle(2);
    expect(document.querySelector(".ask-dock")).not.toBeNull();
  });

  test("desktop calm free-text question: whole-line AskStrip appears out of view, 1 click scrolls to card, hides in view, returns when scrolled away", async () => {
    const io = controllableIO(true);
    const state = withOpenQuestion(seedState(), []);
    const org = state.me?.organizations[0];
    if (org) org.showActivity = false;
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await act(async () => r.sockets.last().open());
    await settle(2);

    const card = document.querySelector('[data-ask-id="q-strip-1"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(document.querySelector(".ask-strip")).toBeNull();

    // Scroll question out of view: single-line strip appears.
    await act(async () => io.setCardVisible("q-strip-1", false));
    await settle(2);
    const strip = document.querySelector(".ask-strip") as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain("Ada");
    expect(strip.textContent).toContain("espera uma resposta");
    expect(strip.textContent).toContain("Qual ambiente usar para validar o checkout?");

    // 1 click directly on the text (anywhere on the line) brings the card back.
    let scrolled = false;
    card.scrollIntoView = () => {
      scrolled = true;
    };
    await act(async () => fireEvent.click(strip.querySelector(".ask-strip__text") as HTMLElement));
    expect(scrolled).toBe(true);
    expect(card.classList.contains("rq--flash")).toBe(true);

    // Card back in view -> strip disappears.
    await act(async () => io.setCardVisible("q-strip-1", true));
    await settle(2);
    expect(document.querySelector(".ask-strip")).toBeNull();

    // Card out of view again -> strip reappears.
    await act(async () => io.setCardVisible("q-strip-1", false));
    await settle(2);
    expect(document.querySelector(".ask-strip")).not.toBeNull();
  });

  test("phone web: approval and question use the compact single-line AskStrip instead of AskDock, and composer still sends", async () => {
    onPhone();
    const io = controllableIO(false);
    const state = seedState();
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await act(async () => r.sockets.last().open());
    await settle(2);

    // Compact screens use the single-line AskStrip (never the multi-button AskDock).
    expect(document.querySelector(".ask-dock")).toBeNull();
    const strip = document.querySelector(".ask-strip") as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain("Ada");
    expect(strip.textContent).toContain("espera sua autorização");
    expect(strip.textContent).toContain("Fazer um merge");

    // Composer stays fully usable while the strip is shown.
    const box = screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
    await act(async () => fireEvent.change(box, { target: { value: "Olhando agora" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle(4);
    expect(state.calls.some((c) => c.method === "chat.post")).toBe(true);

    // 1 tap on the strip jumps to the card and hides once the card is visible.
    const card = document.querySelector('[data-ask-id="ap-merge"]') as HTMLElement;
    let scrolled = false;
    card.scrollIntoView = () => {
      scrolled = true;
    };
    await act(async () => fireEvent.click(strip));
    expect(scrolled).toBe(true);
    expect(card.classList.contains("rq--flash")).toBe(true);
    await act(async () => io.setCardVisible("ap-merge", true));
    await settle(2);
    expect(document.querySelector(".ask-strip")).toBeNull();
  });

  test("phone web: pending question out of view shows AskStrip, hides when visible, and returns when scrolled away", async () => {
    onPhone();
    const io = controllableIO(true);
    const state = withOpenQuestion(seedState(), ["Staging", "Produção"]);
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    await act(async () => r.sockets.last().open());
    await settle(2);

    expect(document.querySelector(".ask-dock")).toBeNull();
    expect(document.querySelector(".ask-strip")).toBeNull();

    await act(async () => io.setCardVisible("q-strip-1", false));
    await settle(2);
    const strip = document.querySelector(".ask-strip") as HTMLElement;
    expect(strip).not.toBeNull();
    expect(document.querySelector(".ask-dock")).toBeNull();
    expect(strip.textContent).toContain("Ada");
    expect(strip.textContent).toContain("espera uma resposta");
    expect(strip.textContent).toContain("Qual ambiente usar para validar o checkout?");

    const card = document.querySelector('[data-ask-id="q-strip-1"]') as HTMLElement;
    let scrolled = false;
    card.scrollIntoView = () => {
      scrolled = true;
    };
    await act(async () => fireEvent.click(strip));
    expect(scrolled).toBe(true);

    await act(async () => io.setCardVisible("q-strip-1", true));
    await settle(2);
    expect(document.querySelector(".ask-strip")).toBeNull();

    await act(async () => io.setCardVisible("q-strip-1", false));
    await settle(2);
    expect(document.querySelector(".ask-strip")).not.toBeNull();
  });
});
