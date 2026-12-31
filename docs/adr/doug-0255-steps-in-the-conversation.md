# ADR doug-0255: Steps in the conversation, "Como foi feito" card, and on-demand summaries

**Status:** Accepted  
**Date:** 2026-12-31

## Context

Previously, following an agent's live work relied on opening the right-hand sidebar (or a quiet single-line indicator under the last message) and long-work progress cards disappeared when the run finished. Users asked to see what an agent is doing directly inside the conversation under its name, keep a compact summary card under finished replies that took real work, show agent-to-agent exchanges with a clear multi-agent card, and open the right-hand summary panel only when a person clicks a card.

## Decision

1. **Live steps in the conversation (`RunSteps` on web, `RunProgress` on mobile):**
   - While an agent works, its row under its name shows the current action, elapsed clock, "Direcionar" and "Parar" controls (with existing permissions), the last sentence the agent itself wrote (never synthesized or exposing internal reasoning, with credentials masked), the latest three finished steps in everyday words (`chat.did.*`, folding consecutive repeats as `×N`), and a toggle ("Ver os N passos") for the rest.
   - The right-hand sidebar no longer opens automatically to show live progress.
   - Screen readers are not interrupted as steps stream (`aria-live="off"` / `accessibilityLiveRegion="none"`).
   - While the reply is being written, steps collapse to one line so the reply stays prominent; if a run ends in error, the error shows first with the steps folded beneath it.

2. **"Como foi feito" card (`HowCard` on web, `HowWork` on mobile):**
   - Any finished reply that ran steps leaves a compact card below it (agent face, bar in the agent's colour, total duration) that stays after completion. Immediate replies with no steps leave no card, and older messages without step data stay unchanged.

3. **Agent-to-agent exchange card (`ConsultPairRow` / `ExchangeRow`):**
   - Shows the agents' faces together, subject, active state, elapsed time, and a segmented bar with one colour per participating agent. Updates while running and stays after completion.

4. **On-demand summary in the right-hand panel (or modal sheet on mobile):**
   - Clicking "Como foi feito" opens the single-agent summary: title, total duration, segmented timeline rail with start/end times per stage, interactive stage list (highlighting on hover/focus/click with step counts), and expandable step details.
   - Clicking an exchange card opens the exchange summary with one track per agent, findings, completed/failed steps, "Acompanhar" (with "Voltar"), and "Cancelar pedido" using existing task permissions.
   - Server-side visibility (`visibleConsultations` in `packages/engine/src/task-manager.ts`) enforces that people without access to the consulted agent's conversation do not see its content in the summary, and masks credentials across all returned text.

## Consequences

- People can follow work without losing conversation width to an auto-opening sidebar.
- Technical step details, approvals, and files remain one click away.
- All new user-facing copy lives in `packages/i18n` across all 14 languages.
