# doug-0229: A model call with no first byte is sent once more

## Context

Only "Automático" had a deadline for the first output (doug-0122). A model a person chose that never started to
answer held the run until the SDK's own timeout (10 minutes) and was never sent again on another connection. Gemini
was asked for `thinking_summaries: "none"`, and with it the Interactions API says nothing while the model thinks.

## Decision

1. Every adapter of `createModelProviders` has a deadline for the first event of its reply: 30 s for OpenAI's
   Responses and for Gemini, 180 s for Anthropic Messages, Chat Completions, compatible APIs and workspaces'
   endpoints, plus 1 s per full 32 KB of request. The values and the rule come from
   [CopilotKit/OpenBot#4509](https://github.com/CopilotKit/OpenBot/pull/4509).
2. A call that passes it is dropped and sent once more on a new connection (`keepalive: false`). A second silence
   fails as a retryable timeout (408): from there the run's own rules apply, as for any provider timeout.
3. A reply that started is never cut nor sent again. "Started" is the first stream event the adapter reads
   (`StreamOptions.onStart`), bookkeeping included; an SSE keep-alive comment is not one. A refused call (an HTTP
   error) stops the clock, so the SDK's backoff is not counted.
4. Gemini is asked for `generation_config.thinking_summaries: "auto"`, the Interactions API's own field (its other
   value is `none`, the default), so a `thought` step streams as the model thinks
   ([thinking](https://ai.google.dev/gemini-api/docs/thinking),
   [Interactions API](https://ai.google.dev/api/interactions-api), read 2026-12-26). The summaries stay inside the
   thought steps, which are already replayed as received, and are shown to nobody.

See the addendum below for Gemini's numbers, which replace those of items 1 and 2.

The deadlines of "Automático" (`GatewayCall.firstOutputMs`) and the model fallback are unchanged.

## Consequences

- A provider may bill the dropped request; the server records nothing for it, having received no usage.
- A model that thinks for more than 180 s without sending any event, on a route with that deadline, now fails after
  two tries instead of answering late.
- A provider a module adds or replaces gets no deadline unless it wraps itself with `withFirstByteDeadline`.
- Gemini transcripts keep the summaries, and they go back to Google with the history.

## Addendum 2026-12-27: Gemini waits longer, and pauses before its resend

With 30 s and an immediate resend, OpenBot measured on 2026-12-26 that 91 calls were cut in 45 minutes and sent
again into the same queue: 4 answered, 42 stayed silent, about 37 were refused as busy, and `gemini-3.8-flash` 504s
rose from 9.5% to 21.7%. Its [v1.4.2](https://github.com/CopilotKit/OpenBot/releases/tag/v1.4.2)
([#4524](https://github.com/CopilotKit/OpenBot/pull/4524)) changes Gemini's row only. These are OpenBot's figures,
not measured here.

| Route | First window | Pause before the resend | Second window |
| --- | --- | --- | --- |
| Gemini | 65 s (was 30 s) | 5 s | 120 s |
| OpenAI Responses | 30 s | none | 30 s |
| Every other | 180 s | none | 180 s |

Every window adds 1 s per full 32 KB of request. Gemini's second window is the longer of 120 s and its first one, so a
very large request never gets less time on the resend. A run stopped during the pause ends there, with no resend.

A Gemini call that never answers now fails after about 190 s (65 + 5 + 120). Under "Automático", whose own deadline
(90 s for a stand-in, 180 s for its pick) is unchanged and still rules, a silent stand-in is cut at 90 s with about
20 s of its resend run, and a silent pick at 180 s with 110 s of it.
