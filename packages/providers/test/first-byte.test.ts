import { describe, expect, jest, test } from "bun:test";
import {
  createModelProviders,
  FIRST_BYTE,
  type ModelProvider,
  type ModelRequest,
  ProviderError,
  tolerantFetch,
  withFirstByteDeadline,
} from "../src";
import { createGeminiProvider } from "../src/gemini";

const DEADLINE = 60;

const request = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  model: "gemini-3.8-flash",
  system: "s",
  messages: [{ role: "user", content: "hi" }],
  maxTokens: 100,
  ...over,
});
const options = () => ({ apiKey: "k", onDelta: () => {} });

const line = (e: Record<string, unknown>) => `data: ${JSON.stringify(e)}\n\n`;
const CREATED = line({ event_type: "interaction.created", interaction: { model: "gemini-3.8-flash" } });
const DONE =
  line({
    event_type: "step.start",
    index: 0,
    step: { type: "model_output", content: [{ type: "text", text: "ok" }] },
  }) + line({ event_type: "interaction.completed", interaction: { status: "completed" } });

/** Each call answers by its turn: "silent" never answers, "slow" starts at once and finishes past the deadline. */
function transport(...turns: ("silent" | "ok" | "slow" | 500)[]) {
  const calls: RequestInit[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    const turn = turns[calls.length] ?? "ok";
    calls.push(init);
    const signal = init.signal as AbortSignal;
    if (turn === "silent")
      return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    if (turn === 500) return new Response("{}", { status: 500 });
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode(CREATED));
        if (turn === "slow") await Bun.sleep(DEADLINE * 3);
        controller.enqueue(new TextEncoder().encode(DONE));
        controller.close();
      },
    });
    return new Response(body);
  }) as unknown as typeof fetch;
  const provider = withFirstByteDeadline(createGeminiProvider({ fetch: tolerantFetch(fetcher) }), {
    firstMs: DEADLINE,
  });
  return { provider, calls };
}

describe("first-byte deadline", () => {
  test("a call with no reply by its deadline is sent once more, on a new connection", async () => {
    const { provider, calls } = transport("silent", "ok");
    const result = await provider.stream(request(), options());
    expect(result.text).toBe("ok");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.keepalive).toBeUndefined();
    expect(calls[1]?.keepalive).toBe(false);
    expect(calls[1]?.body).toBe(calls[0]?.body as string);
  });

  test("silent twice: a retryable timeout, and no third send", async () => {
    const { provider, calls } = transport("silent", "silent", "ok");
    const error = await provider.stream(request(), options()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ retryable: true, status: 408 });
    expect(calls).toHaveLength(2);
  });

  test("a reply that started is neither cut nor sent again", async () => {
    const { provider, calls } = transport("slow");
    expect((await provider.stream(request(), options())).text).toBe("ok");
    expect(calls).toHaveLength(1);
  });

  test("a refused call is not sent again", async () => {
    const { provider, calls } = transport(500);
    await expect(provider.stream(request(), options())).rejects.toBeInstanceOf(ProviderError);
    await Bun.sleep(DEADLINE * 2);
    expect(calls).toHaveLength(1);
  });

  test("a call the run stops is not sent again", async () => {
    const { provider, calls } = transport("silent");
    const stop = new AbortController();
    setTimeout(() => stop.abort(), DEADLINE / 3);
    await expect(provider.stream(request({ signal: stop.signal }), options())).rejects.toThrow("request aborted");
    expect(calls).toHaveLength(1);
  });

  test("the deadline grows with the request: one second per 32 KB", async () => {
    const { provider, calls } = transport("silent", "ok");
    const started = Date.now();
    await provider.stream(request({ system: "x".repeat(33 * 1024) }), options());
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000 + DEADLINE - 5);
    expect(calls).toHaveLength(2);
  });

  test("each route's numbers", () => {
    expect(FIRST_BYTE).toEqual({
      openai: { firstMs: 30_000 },
      gemini: { firstMs: 65_000, retryWaitMs: 5_000, retryFirstMs: 120_000 },
      other: { firstMs: 180_000 },
    });
  });

  // The server's own adapters, so one added to the registry without the deadline, or without `onStart`, is seen.
  const sse = (event: Record<string, unknown>) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;
  const chunk = line({ id: "c", choices: [{ index: 0, delta: { role: "assistant" } }] });
  const adapters = [
    ["openai", "gpt-5.5", 30_000, sse({ type: "response.created", response: { id: "r", output: [] } })],
    ["gemini", "gemini-3.8-flash", 65_000, CREATED],
    [
      "anthropic",
      "claude-sonnet-5-5",
      180_000,
      sse({
        type: "message_start",
        message: { id: "m", type: "message", role: "assistant", content: [], usage: { input_tokens: 1 } },
      }),
    ],
    ["openrouter", "openrouter:x/y", 180_000, chunk],
    ["custom", "custom:00000000-0000-0000-0000-000000000000:m", 180_000, chunk],
  ] as const;

  /** The registry's adapter over a transport that sends `first` (nothing when absent) and then stays quiet. */
  async function quietCall(id: string, model: string, first: string | undefined, stopAfter?: number) {
    const deadlines: number[] = [];
    let sent = 0;
    const fetcher = (async (_url: string | URL | Request, init: RequestInit) => {
      sent++;
      const signal = init.signal as AbortSignal;
      const stopped = (fail: (reason: unknown) => void) => signal.addEventListener("abort", () => fail(signal.reason));
      if (first === undefined) return new Promise<Response>((_, reject) => stopped(reject));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(first));
          stopped((reason) => controller.error(reason));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const provider = createModelProviders({ fetch: fetcher, endpointFetch: fetcher })[id] as ModelProvider;
    const real = globalThis.setTimeout;
    // The adapters' real deadlines, run in milliseconds.
    globalThis.setTimeout = ((fn: () => void, delay?: number) => {
      // Gemini's pause before its resend, and its longer second deadline.
      if (delay === 5_000) return real(fn, 1);
      if (delay !== 30_000 && delay !== 65_000 && delay !== 120_000 && delay !== 180_000) return real(fn, delay);
      deadlines.push(delay);
      return real(fn, 20);
    }) as typeof setTimeout;
    const stop = new AbortController();
    if (stopAfter) real(() => stop.abort(), stopAfter);
    try {
      const error = await provider
        .stream(request({ model, signal: stop.signal }), {
          ...options(),
          ...(id === "custom" ? { endpoint: { style: "openai", baseURL: "https://models.example/v1" } } : {}),
        })
        .then(
          () => null,
          (e: unknown) => e,
        );
      return { error, sent, deadlines };
    } finally {
      globalThis.setTimeout = real;
    }
  }

  test.each(adapters)("%s sends a silent call again", async (id, model, ms) => {
    const { error, sent, deadlines } = await quietCall(id, model, undefined);
    expect(error).toMatchObject({ status: 408 });
    expect(sent).toBe(2);
    expect(deadlines).toEqual([ms, id === "gemini" ? 120_000 : ms]);
  });

  test.each(adapters)("%s doesn't send again a reply whose first event arrived", async (id, model, _ms, first) => {
    const { error, sent } = await quietCall(id, model, first, 80);
    expect(error).toBeInstanceOf(ProviderError);
    expect(sent).toBe(1);
  });
});

/** The server's Gemini adapter on a simulated clock: what is sent when, and how each call ends. */
describe("Gemini's deadlines", () => {
  /** Lets the adapter's promises and streams run without moving the clock. */
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const pass = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    await settle();
  };

  /** Each send answers only when the test says so, by `reply`. */
  async function onClock(
    run: (call: {
      sends: { init: RequestInit; reply(...events: string[]): void; end(): void }[];
      outcome(): unknown;
      stop(): void;
    }) => Promise<void>,
    over: Partial<ModelRequest> = {},
  ) {
    jest.useFakeTimers();
    try {
      const sends: { init: RequestInit; reply(...events: string[]): void; end(): void }[] = [];
      const fetcher = ((_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init.signal as AbortSignal;
          let body: ReadableStreamDefaultController<Uint8Array> | undefined;
          signal.addEventListener("abort", () => (body ? body.error(signal.reason) : reject(signal.reason)));
          sends.push({
            init,
            reply(...events) {
              if (!body) {
                const stream = new ReadableStream<Uint8Array>({
                  start(controller) {
                    body = controller;
                  },
                });
                resolve(new Response(stream));
              }
              for (const event of events) body?.enqueue(new TextEncoder().encode(event));
            },
            end: () => body?.close(),
          });
        })) as unknown as typeof fetch;
      const provider = createModelProviders({ fetch: fetcher }).gemini as ModelProvider;
      const stop = new AbortController();
      let outcome: unknown;
      void provider.stream(request({ signal: stop.signal, ...over }), options()).then(
        (result) => {
          outcome = result.text;
        },
        (error: unknown) => {
          outcome = error;
        },
      );
      await settle();
      await run({ sends, outcome: () => outcome, stop: () => stop.abort() });
    } finally {
      jest.useRealTimers();
    }
  }

  test("silent for 65 s: cut, 5 s of pause, one resend on a new connection that answers", () =>
    onClock(async ({ sends, outcome }) => {
      await pass(64_999);
      expect(sends[0]?.init.signal?.aborted).toBe(false);
      await pass(1);
      expect(sends[0]?.init.signal?.aborted).toBe(true);
      await pass(4_999);
      expect(sends).toHaveLength(1);
      await pass(1);
      expect(sends).toHaveLength(2);
      expect(sends[1]?.init.keepalive).toBe(false);
      // Past the first window: the second one is its own.
      await pass(119_000);
      sends[1]?.reply(CREATED, DONE);
      sends[1]?.end();
      await settle();
      expect(outcome()).toBe("ok");
      await pass(600_000);
      expect(sends).toHaveLength(2);
    }));

  test("silent again for 120 s: it fails saying why, and nothing else is sent", () =>
    onClock(async ({ sends, outcome }) => {
      await pass(65_000);
      await pass(5_000);
      await pass(119_999);
      expect(outcome()).toBeUndefined();
      await pass(1);
      expect(outcome()).toMatchObject({
        retryable: true,
        status: 408,
        message: "the model sent nothing before its deadline, sent twice",
      });
      await pass(600_000);
      expect(sends).toHaveLength(2);
    }));

  test("a reply that started is left alone, however long it takes", () =>
    onClock(async ({ sends, outcome }) => {
      sends[0]?.reply(CREATED);
      await settle();
      await pass(600_000);
      sends[0]?.reply(DONE);
      sends[0]?.end();
      await settle();
      expect(outcome()).toBe("ok");
      expect(sends).toHaveLength(1);
    }));

  test("stopped during the pause: no resend", () =>
    onClock(async ({ sends, outcome, stop }) => {
      await pass(65_000);
      stop();
      await settle();
      expect(outcome()).toMatchObject({ message: "request aborted", retryable: false });
      await pass(600_000);
      expect(sends).toHaveLength(1);
    }));

  test("a request so large its first window passes 120 s never gets a shorter second one", () =>
    onClock(
      async ({ sends, outcome }) => {
        // 64 s for its size on top of 65 s.
        await pass(129_000);
        await pass(5_000);
        expect(sends).toHaveLength(2);
        await pass(128_999);
        expect(outcome()).toBeUndefined();
        await pass(1);
        expect(outcome()).toMatchObject({ status: 408 });
      },
      { system: "x".repeat(64 * 32 * 1024) },
    ));
});
