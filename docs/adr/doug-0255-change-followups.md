# doug-0255: Ready message when something changes (`change_followups`)

Status: accepted (2026-12-31) · This instance's own · Builds on ADR doug-0089 (proactive events), ADR doug-0091 (delivery
notices) and ADR doug-0131 (editable outbound approval drafts)

## Context

When a person or customer asks about something that is not ready yet (a product out of stock, a task in progress, a
card waiting on review), ContoBot already detects workspace events (`fireRoutineEvent`, `proactive-events.ts`) and
guards outbound messages behind editable approval cards (`approval-drafts.ts`), but nothing records who was waiting
for which change so the agent wakes up and brings a ready-to-approve message when that change happens.

## Decision

1. **Off by default (`PROACTIVE_FOLLOWUPS=false`):** added to `packages/config/src/schema.ts`. Until turned on, the
   tools are not offered and event matching returns immediately with zero database work.
2. **Additive tenant table (`change_followups`):** defined in `packages/db/src/schema/followups.ts`, created in
   `EXTRA_COLUMNS` (`packages/db/src/client.ts`) with `org_id` cascading on `organizations` and `(org_id, channel_id)`
   cascading on `channels`, and listed in `RESET_ERASES` (`packages/engine/src/workspace-reset.ts`).
3. **Tools (`packages/engine/src/change-followups.ts`):** when enabled, `createChangeFollowupToolSource` offers
   `watch_followup` (`memory:write`), `list_followups` (`context:read`) and `cancel_followup` (`memory:write`). Each
   entry stores who is waiting (`recipient_kind`, `recipient_ref`, `recipient_name`), what they wait for, normalized
   `match_terms` (diacritic-folded, lowercase, all required to match), optional `events` filter, optional
   `draft_template`, and an `expires_at` deadline (default 14 days, max 90).
4. **Safe event matching and approval-only delivery:** `fireRoutineEvent` calls `matchChangeFollowups` after routine
   dispatch. Matching is deterministic in code before any model call, checks `options.visibleTo` when `created_by_user_id`
   is set, enforces a daily cap (`FOLLOWUP_DAILY_CAP`), claims each row atomically (`waiting` → `triggered`) so it fires
   at most once, wraps the event summary in `untrustedBlock`, and wakes the responsible agent via `deliverNotice`
   (`kind: "wait_result"`, `readOutside: true`) instructing it to prepare an approval-gated outbound message
   (`whatsapp_send`, `mail_send`, `request_approval`) and never send automatically.

## Consequences

- Zero impact on existing installations until `PROACTIVE_FOLLOWUPS=true` is enabled.
- No automatic outbound sending: every ready message passes through the existing approval flow where a person can edit
  or decline it before anything leaves the company.
- Deterministic keyword filtering avoids LLM calls on unrelated events; false positives can still wake the agent for a
  draft, mitigated by `events` filtering, requiring all `match_terms`, expiration, and the daily cap.
