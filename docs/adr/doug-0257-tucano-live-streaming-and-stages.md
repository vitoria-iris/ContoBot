# ADR doug-0257: Immediate live streaming, ephemeral reasoning, and optional `_stage`

**Status:** Accepted  
**Date:** 2026-12-31  
**Amends:** ADR 0010 (`agent.draft`), `docs/adr/doug-0037-conversation-pace.md`, `docs/adr/doug-0054-rich-answers.md`, `docs/adr/doug-0256-steps-in-the-conversation.md`

## Context

Even after `RunSteps` (`doug-0256`) and `agent.draft` (`doug-0054`), people still experienced a long silent pause before seeing anything from an agent:

1. `agent.draft` waited until a stretch reached `WORKING_TEXT_MAX` (280 chars) and throttled at 120 ms, hiding short replies and the opening of every reply until it finished.
2. Reasoning/thinking deltas were dropped at the provider and runner boundaries, so reasoning models appeared frozen while thinking.
3. Pre-tool narration was clipped to 120 chars (`STEP_WORDS_MAX`).
4. Silent brains waited 30 s (`PROGRESS_QUIET_MS`) before `progress-line.ts` synthesized a status line, with no way for a tool call to carry its own stage label without an extra model call.
5. `quick_ack` (`doug-0037`) remained off by default and required a calibrated Jev judge (`calibrated: true`), so installations without Jev saw no early feedback.

Following the interaction model used by Tucano (`github.com/eduwxyz/tucano`), responsiveness should come directly from the active run's own stream — with zero extra pre-turn model calls and zero dependency on Jev.

## Decision

1. **Immediate live text streaming (`agent.draft`):**
   - Lower `DRAFT_EVERY_MS` from `120` to `40` ms.
   - Remove the `WORKING_TEXT_MAX` gate in `draftNow()` so non-empty text streams live from the first chunk (still holding back prefixes of `NO_REPLY`, house-material matches, and guarded claim checks).
   - Keep `WORKING_TEXT_MAX = 280` in `showable()` so interrupted-reply persistence is unchanged.
   - Pre-tool stretches continue to clear from the live draft when the tool starts (`endDraft()`), while `takeStepWords` carries the narration to the step row (`RunSteps`).

2. **Ephemeral live thinking/reasoning stream (`agent.thought`):**
   - Providers (`anthropic`, `openai`, `gemini`, `fake`) expose optional `onThinking?(text: string)`.
   - `ModelGateway`, `BrainEvent` (`thinking_delta`), `ModelBrain`, `machine-protocol.ts` (`WireBrainEvent`), Claude Code runner (`brain.ts`), and Codex app-server runner (`brain-codex-app.ts` `item/reasoning/summaryTextDelta`) forward reasoning deltas.
   - `executor.ts` buffers thinking in `createTurnText`, masks credentials and sign-ins (`maskCredentials` / `scrubSignIns`), flushes every `40 ms` or at `240` chars (`THOUGHT_FLUSH`, chunks ≤ `1500` chars), skips quiet/background runs and `NO_REPLY`, and emits `{ reset: true }` when a tool call starts, reply text begins, or the turn finishes.
   - `agent.thought` is ephemeral (never stored in Postgres). Older servers ignore unknown runner events cleanly.
   - `RunSteps` renders a compact collapsible `.run-steps__thought` block (`aria-live="off"`), open and auto-scrolling while thinking and hidden once reply text streams.

3. **Longer narration & faster quiet fallback:**
   - Raise `STEP_WORDS_MAX` from `120` to `600` chars (still picking the first sentence).
   - Lower `PROGRESS_QUIET_MS` from `30_000` to `10_000` ms.

4. **Optional `_stage` on tool calls:**
   - `ToolGateway` accepts and strips an optional `_stage` input field when the tool itself does not define one, before schema validation and execution (so strict `additionalProperties: false` tools keep working).
   - `invokeWithChip` prefers `stepWordsOf(input._stage)` over `takeStepWords` / `progressWords` when populating `agent.tool`'s `said` field (marked `own: true`).

## Consequences

- Every client — with or without Jev, on API models or CLI runners — sees live feedback from the start of a run with zero extra pre-turn LLM calls.
- Short replies and opening sentences stream smoothly and disappear cleanly into step narration if a tool runs next.
- No database migrations or breaking wire-protocol changes are required.
