import { AsyncLocalStorage } from "node:async_hooks";
import { type ModelProvider, ProviderError } from "./types";

/** A route's deadline for the first event of a reply, and how its one resend goes (docs/adr/doug-0229-first-byte-deadline.md). */
export interface FirstBytePolicy {
  firstMs: number;
  /** The pause before the resend; absent: it goes at once. */
  retryWaitMs?: number;
  /** The resend's own deadline, when longer than the first's. */
  retryFirstMs?: number;
}

/**
 * OpenAI's Responses say they started within seconds. Gemini may stay quiet for longer, and a call sent again at once
 * joins the same busy queue: it waits, then gives the second one more room. The rest may think in silence.
 */
export const FIRST_BYTE = {
  openai: { firstMs: 30_000 },
  gemini: { firstMs: 65_000, retryWaitMs: 5_000, retryFirstMs: 120_000 },
  other: { firstMs: 180_000 },
} as const satisfies Record<string, FirstBytePolicy>;
/** A large request takes longer to be read: one more second per this many bytes of it. */
const BYTES_PER_EXTRA_SECOND = 32 * 1024;

/** The attempt under way, as the adapters' HTTP calls see it. */
interface Attempt {
  /** The resend: its requests go on a new connection. */
  fresh: boolean;
  /** A request of `bytes` goes out: its deadline runs from now. */
  sending(bytes: number): void;
  /** Nothing is being waited for: a failed request, before the SDK's own backoff. */
  idle(): void;
}

const attempts = new AsyncLocalStorage<Attempt>();

const sizeOf = (body: RequestInit["body"]) =>
  typeof body === "string" ? Buffer.byteLength(body) : body instanceof Uint8Array ? body.byteLength : 0;

/** Waits `ms`, or fails as a stopped call the moment the run stops it. */
const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stopped = () => {
      clearTimeout(timer);
      reject(new ProviderError("request aborted", false));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stopped);
      resolve();
    }, ms);
    if (signal?.aborted) stopped();
    else signal?.addEventListener("abort", stopped, { once: true });
  });

/** `http` that runs the deadline of the attempt it is called in; outside one it is `http` itself. */
export function watchedFetch(http: typeof fetch = fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const attempt = attempts.getStore();
    if (!attempt) return http(input, init);
    attempt.sending(sizeOf(init?.body));
    try {
      const res = await http(input, attempt.fresh ? { ...init, keepalive: false } : init);
      if (!res.ok) attempt.idle();
      return res;
    } catch (error) {
      attempt.idle();
      throw error;
    }
  }) as typeof fetch;
}

/**
 * A provider whose call, when nothing of a reply arrives by its deadline, is dropped and sent once more on a new
 * connection, after the route's pause. A reply that started (`StreamOptions.onStart`) is never cut nor sent again. The adapter's HTTP goes
 * through `watchedFetch`, which starts the clock.
 */
export function withFirstByteDeadline(inner: ModelProvider, policy: FirstBytePolicy): ModelProvider {
  return {
    ...inner,
    async stream(request, options) {
      for (let fresh = false; ; fresh = true) {
        const late = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let started = false;
        const idle = () => clearTimeout(timer);
        const attempt: Attempt = {
          fresh,
          sending(bytes) {
            idle();
            if (started) return;
            const extra = Math.floor(bytes / BYTES_PER_EXTRA_SECOND) * 1000;
            const first = policy.firstMs + extra;
            const window = fresh ? Math.max(first, policy.retryFirstMs ?? 0) : first;
            timer = setTimeout(() => late.abort(), window);
          },
          idle,
        };
        const signal = request.signal ? AbortSignal.any([request.signal, late.signal]) : late.signal;
        try {
          return await attempts.run(attempt, () =>
            inner.stream(
              { ...request, signal },
              {
                ...options,
                onStart() {
                  started = true;
                  idle();
                  options.onStart?.();
                },
              },
            ),
          );
        } catch (error) {
          if (!late.signal.aborted || started || request.signal?.aborted) throw error;
          if (fresh) throw new ProviderError("the model sent nothing before its deadline, sent twice", true, 408);
          if (policy.retryWaitMs) await pause(policy.retryWaitMs, request.signal);
        } finally {
          idle();
        }
      }
    },
  };
}
