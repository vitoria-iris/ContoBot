import type { PubSub } from "@contobot/adapters";
import type { ChangeFollowupStatus, FollowupRecipientKind } from "@contobot/db";
import { and, type Database, desc, eq, gt, gte, inArray, lte, schema, sql } from "@contobot/db";
import { runPerson } from "./authority";
import { deliverNotice, publishDelivery } from "./delivery";
import { ValidationError } from "./errors";
import { cutText } from "./format";
import { ROUTINE_EVENTS, type RoutineEvent } from "./routines";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";
import { untrustedBlock } from "./untrusted";

/**
 * Ready message when something changes (docs/adr/doug-0256-change-followups.md):
 * Off by default (`PROACTIVE_FOLLOWUPS=false`). Lets agents record who is waiting for a workspace change (product
 * back in stock, card moved, issue closed, webhook received) and, when a matching event arrives, wakes the agent once
 * with an `untrustedBlock` notice so it prepares an outbound message for human approval (never sent automatically).
 */

const { changeFollowups } = schema;

export const FOLLOWUP_RECIPIENT_KINDS = ["whatsapp", "email", "channel", "person"] as const;
export const FOLLOWUP_STATUSES = ["waiting", "triggered", "resolved", "canceled", "expired"] as const;
export const MAX_ACTIVE_FOLLOWUPS_PER_ORG = 200;
export const FOLLOWUP_DEFAULT_DAYS = 14;
export const FOLLOWUP_MAX_DAYS = 90;
export const FOLLOWUP_DAILY_CAP = 20;
const MAX_TERMS = 8;
const MAX_PAYLOAD_TEXT = 8_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const isValidEvent = (event: string): event is RoutineEvent => (ROUTINE_EVENTS as readonly string[]).includes(event);

let enabled = false;

/** Process-level switch set at server boot from `PROACTIVE_FOLLOWUPS` (default `false`). */
export function setProactiveFollowupsEnabled(on: boolean) {
  enabled = on;
}

export function proactiveFollowupsEnabled(): boolean {
  return enabled;
}

/** Lowercases, strips diacritics and collapses whitespace so Portuguese/English terms match reliably. */
export function foldFollowupText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeMatchTerms(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const folded = foldFollowupText(item);
    if (folded.length < 2 || folded.length > 120 || seen.has(folded)) continue;
    seen.add(folded);
    out.push(folded);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

/** Flattens an event payload's summary and scalar fields into bounded folded text for keyword matching. */
export function eventSearchText(event: string, payload: Record<string, unknown>): string {
  const parts: string[] = [event];
  const visit = (value: unknown, depth: number) => {
    if (depth > 3 || parts.join(" ").length >= MAX_PAYLOAD_TEXT) return;
    if (typeof value === "string") {
      if (value.trim()) parts.push(value);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const v of value.slice(0, 20)) visit(v, depth + 1);
      return;
    }
    if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
        if (k === "raw" || k === "headers") continue;
        visit(v, depth + 1);
      }
    }
  };
  visit(payload, 0);
  return foldFollowupText(parts.join(" ").slice(0, MAX_PAYLOAD_TEXT));
}

export interface CreateChangeFollowupInput {
  orgId: string;
  agentId: string;
  channelId: string;
  threadId?: string | null;
  createdByUserId?: string | null;
  recipientKind: FollowupRecipientKind;
  recipientRef: string;
  recipientName: string;
  waitingFor: string;
  matchTerms: string[];
  events?: RoutineEvent[];
  draftTemplate?: string | null;
  expiresInDays?: number;
  now?: Date;
}

export async function createChangeFollowup(db: Database, input: CreateChangeFollowupInput) {
  if (!FOLLOWUP_RECIPIENT_KINDS.includes(input.recipientKind)) {
    throw new ValidationError("Invalid recipient_kind");
  }
  const recipientRef = input.recipientRef.trim().slice(0, 240);
  const recipientName = input.recipientName.trim().slice(0, 160);
  const waitingFor = input.waitingFor.trim().slice(0, 500);
  if (!recipientRef) throw new ValidationError("recipient_ref is required");
  if (!recipientName) throw new ValidationError("recipient_name is required");
  if (!waitingFor) throw new ValidationError("waiting_for is required");

  const matchTerms = normalizeMatchTerms(input.matchTerms);
  if (matchTerms.length === 0) {
    throw new ValidationError("Provide at least one match_terms keyword (2+ characters)");
  }

  const events = [...new Set((input.events ?? []).filter((e) => isValidEvent(e)))];
  if ((input.events ?? []).length > 0 && events.length !== (input.events ?? []).length) {
    throw new ValidationError("Unknown event type in events");
  }

  const draftTemplate = input.draftTemplate?.trim() ? input.draftTemplate.trim().slice(0, 2000) : null;
  const days = Math.min(FOLLOWUP_MAX_DAYS, Math.max(1, Math.round(input.expiresInDays ?? FOLLOWUP_DEFAULT_DAYS)));
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + days * DAY_MS);

  const [countRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(changeFollowups)
    .where(and(eq(changeFollowups.orgId, input.orgId), eq(changeFollowups.status, "waiting")));
  if ((countRow?.n ?? 0) >= MAX_ACTIVE_FOLLOWUPS_PER_ORG) {
    throw new ValidationError(`At most ${MAX_ACTIVE_FOLLOWUPS_PER_ORG} active follow-ups per workspace`);
  }

  const [row] = await db
    .insert(changeFollowups)
    .values({
      id: crypto.randomUUID(),
      orgId: input.orgId,
      agentId: input.agentId,
      channelId: input.channelId,
      threadId: input.threadId ?? null,
      createdByUserId: input.createdByUserId ?? null,
      status: "waiting",
      recipientKind: input.recipientKind,
      recipientRef,
      recipientName,
      waitingFor,
      events,
      matchTerms,
      draftTemplate,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("Failed to create change follow-up");
  return row;
}

export async function listChangeFollowups(
  db: Database,
  orgId: string,
  options: { agentId?: string; statuses?: ChangeFollowupStatus[]; limit?: number } = {},
) {
  const statuses =
    options.statuses && options.statuses.length > 0 ? options.statuses : (["waiting", "triggered"] as const);
  const limit = Math.min(100, Math.max(1, options.limit ?? 50));
  return db
    .select()
    .from(changeFollowups)
    .where(
      and(
        eq(changeFollowups.orgId, orgId),
        inArray(changeFollowups.status, [...statuses]),
        ...(options.agentId ? [eq(changeFollowups.agentId, options.agentId)] : []),
      ),
    )
    .orderBy(desc(changeFollowups.createdAt))
    .limit(limit);
}

export async function updateChangeFollowupStatus(
  db: Database,
  orgId: string,
  id: string,
  status: "canceled" | "resolved",
  options: { agentId?: string } = {},
) {
  const [updated] = await db
    .update(changeFollowups)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(changeFollowups.orgId, orgId),
        eq(changeFollowups.id, id),
        inArray(changeFollowups.status, ["waiting", "triggered"]),
        ...(options.agentId ? [eq(changeFollowups.agentId, options.agentId)] : []),
      ),
    )
    .returning();
  return updated ?? null;
}

export async function expireChangeFollowups(db: Database, now = new Date()): Promise<number> {
  const rows = await db
    .update(changeFollowups)
    .set({ status: "expired", updatedAt: now })
    .where(and(eq(changeFollowups.status, "waiting"), lte(changeFollowups.expiresAt, now)))
    .returning({ id: changeFollowups.id });
  return rows.length;
}

function buildTriggerNoticeText(row: typeof changeFollowups.$inferSelect, event: string, summary: string): string {
  const lines = [
    `A workspace change matched a waiting follow-up (${row.id}).`,
    untrustedBlock(
      "follow-up details",
      [
        `Who was waiting: ${row.recipientName} (${row.recipientKind}: ${row.recipientRef})`,
        `Waiting for: ${row.waitingFor}`,
        ...(row.draftTemplate ? [`Suggested draft hint: ${row.draftTemplate}`] : []),
      ].join("\n"),
    ),
    `Matched event (${event}):`,
    untrustedBlock(`workspace event ${event}`, cutText(summary, 1500)),
    `Prepare a draft for the recipient above and use request_approval to show it to a person. Do not call any sending tool in this run. Never send outbound messages without human approval. If this event is a false match, do not message the recipient and explain why briefly.`,
  ];
  return lines.join("\n");
}

/**
 * Matches an incoming workspace event against active waiting follow-ups for `orgId`.
 * Returns how many follow-ups triggered. No-op when `PROACTIVE_FOLLOWUPS` is off (unless `options.force` is set).
 */
export async function matchChangeFollowups(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  event: RoutineEvent,
  payload: { summary: string; [key: string]: unknown },
  options: {
    visibleTo?: (userId: string) => Promise<boolean>;
    now?: Date;
    force?: boolean;
  } = {},
): Promise<number> {
  if (!options.force && !enabled) return 0;
  const now = options.now ?? new Date();
  const candidates = await deps.db
    .select()
    .from(changeFollowups)
    .where(
      and(eq(changeFollowups.orgId, orgId), eq(changeFollowups.status, "waiting"), gt(changeFollowups.expiresAt, now)),
    );
  if (candidates.length === 0) return 0;

  const haystack = eventSearchText(event, payload);
  const matching = candidates.filter((row) => {
    if (row.events.length > 0 && !row.events.includes(event)) return false;
    return row.matchTerms.length > 0 && row.matchTerms.every((term) => haystack.includes(term));
  });
  if (matching.length === 0) return 0;

  const since = new Date(now.getTime() - DAY_MS);
  const [recent] = await deps.db
    .select({ n: sql<number>`count(*)::int` })
    .from(changeFollowups)
    .where(
      and(
        eq(changeFollowups.orgId, orgId),
        eq(changeFollowups.status, "triggered"),
        gte(changeFollowups.matchedAt, since),
      ),
    );
  let remaining = Math.max(0, FOLLOWUP_DAILY_CAP - (recent?.n ?? 0));
  if (remaining === 0) return 0;

  const summary = cutText(payload.summary || event, 1500);
  let triggered = 0;

  for (const candidate of matching) {
    if (remaining <= 0) break;
    if (options.visibleTo) {
      if (!candidate.createdByUserId) continue;
      const visible = await options.visibleTo(candidate.createdByUserId).catch(() => false);
      if (!visible) continue;
    }
    const [claimed] = await deps.db
      .update(changeFollowups)
      .set({
        status: "triggered",
        matchedEvent: event,
        matchedSummary: summary,
        matchedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(changeFollowups.id, candidate.id),
          eq(changeFollowups.orgId, orgId),
          eq(changeFollowups.status, "waiting"),
        ),
      )
      .returning();
    if (!claimed) continue;

    const text = buildTriggerNoticeText(claimed, event, summary);
    const delivered = await deliverNotice(deps.db, {
      orgId,
      agentId: claimed.agentId,
      channelId: claimed.channelId,
      threadId: claimed.threadId,
      hop: 0,
      stretchId: null,
      readOutside: true,
      trigger: "mention",
      notice: {
        kind: "wait_result",
        text,
        refs: {
          followupId: claimed.id,
          event,
          recipientKind: claimed.recipientKind,
          recipientRef: claimed.recipientRef,
        },
      },
    });
    await publishDelivery(deps.pubsub, delivered).catch(() => {});
    triggered++;
    remaining--;
  }

  return triggered;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Built-in tools for waiting follow-ups: offered only when `PROACTIVE_FOLLOWUPS` is enabled. */
export function createChangeFollowupToolSource(options: { enabled?: () => boolean } = {}): ToolSource {
  const isOn = () => (options.enabled ? options.enabled() : proactiveFollowupsEnabled());

  let cachedDefinitions: ToolDefinition[] | null = null;
  const getDefinitions = (): ToolDefinition[] => {
    if (cachedDefinitions) return cachedDefinitions;
    cachedDefinitions = [
      {
        name: "watch_followup",
        description:
          "Record someone who is waiting for a specific change (a product arriving, a task closing, a card moving, or a webhook). When a matching workspace event arrives, you will wake up to prepare a ready message for human approval — never sent automatically.",
        scope: "memory:write",
        inputSchema: {
          type: "object",
          properties: {
            recipient_kind: {
              type: "string",
              enum: [...FOLLOWUP_RECIPIENT_KINDS],
              description:
                "Where the ready message will go when approved (`whatsapp`, `email`, `channel`, or `person`).",
            },
            recipient_ref: {
              type: "string",
              description: "Recipient identifier (WhatsApp chatId, email address, channel id, or contact reference).",
              maxLength: 240,
            },
            recipient_name: {
              type: "string",
              description: "Human-readable name of the person waiting.",
              maxLength: 160,
            },
            waiting_for: {
              type: "string",
              description: "Plain description of what they are waiting for.",
              maxLength: 500,
            },
            match_terms: {
              type: "array",
              minItems: 1,
              maxItems: MAX_TERMS,
              items: { type: "string", minLength: 2, maxLength: 120 },
              description:
                "Keywords that must all appear in the change event before waking you (e.g. ['produto x', 'estoque']).",
            },
            events: {
              type: "array",
              items: { type: "string", enum: [...ROUTINE_EVENTS] },
              description: "Optional workspace event types to listen to; omit to match any workspace event.",
            },
            draft_template: {
              type: "string",
              description: "Optional message draft hint to start from once the change happens.",
              maxLength: 2000,
            },
            expires_in_days: {
              type: "integer",
              minimum: 1,
              maximum: FOLLOWUP_MAX_DAYS,
              description: `Days to keep watching before expiring (default ${FOLLOWUP_DEFAULT_DAYS}, max ${FOLLOWUP_MAX_DAYS}).`,
            },
          },
          required: ["recipient_kind", "recipient_ref", "recipient_name", "waiting_for", "match_terms"],
          additionalProperties: false,
        },
        async execute(input, ctx: ToolContext) {
          if (!isOn()) return { content: "Proactive follow-ups are disabled on this server.", isError: true };
          const personId = await runPerson(ctx.db, ctx.orgId, ctx.runId).catch(() => null);
          const matchTerms = Array.isArray(input.match_terms)
            ? input.match_terms.filter((v): v is string => typeof v === "string")
            : [];
          const events = Array.isArray(input.events)
            ? input.events.filter((v): v is RoutineEvent => typeof v === "string" && isValidEvent(v))
            : [];
          try {
            const row = await createChangeFollowup(ctx.db, {
              orgId: ctx.orgId,
              agentId: ctx.agentId,
              channelId: ctx.channelId,
              threadId: ctx.threadId ?? null,
              createdByUserId: personId,
              recipientKind: str(input.recipient_kind) as FollowupRecipientKind,
              recipientRef: str(input.recipient_ref),
              recipientName: str(input.recipient_name),
              waitingFor: str(input.waiting_for),
              matchTerms,
              events,
              draftTemplate: str(input.draft_template) || null,
              expiresInDays: typeof input.expires_in_days === "number" ? input.expires_in_days : undefined,
            });
            return {
              content: `Watching for "${row.waitingFor}" for ${row.recipientName} (id ${row.id}, terms: ${row.matchTerms.join(", ")}, expires ${row.expiresAt.toISOString().slice(0, 10)}). When a matching change arrives, you will wake up to propose a ready message for approval.`,
              data: { followupId: row.id },
            };
          } catch (error) {
            return {
              content: error instanceof Error ? error.message : "Could not create follow-up.",
              isError: true,
            };
          }
        },
      },
      {
        name: "list_followups",
        description: "List waiting or recently triggered change follow-ups registered by you in this workspace.",
        scope: "context:read",
        inputSchema: {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["waiting", "triggered", "all"],
              description: "Filter by status (default waiting + triggered).",
            },
          },
          additionalProperties: false,
        },
        async execute(input, ctx: ToolContext) {
          if (!isOn()) return { content: "Proactive follow-ups are disabled on this server.", isError: true };
          const st = str(input.status);
          const statuses: ChangeFollowupStatus[] =
            st === "waiting"
              ? ["waiting"]
              : st === "triggered"
                ? ["triggered"]
                : st === "all"
                  ? [...FOLLOWUP_STATUSES]
                  : ["waiting", "triggered"];
          const rows = await listChangeFollowups(ctx.db, ctx.orgId, { agentId: ctx.agentId, statuses });
          if (rows.length === 0) return { content: "No follow-ups found." };
          const lines = rows.map(
            (r) =>
              `- ${r.id} [${r.status}] ${r.recipientName} (${r.recipientKind}: ${r.recipientRef}) — waiting for "${r.waitingFor}" (terms: ${r.matchTerms.join(", ")}, expires ${r.expiresAt.toISOString().slice(0, 10)})`,
          );
          return { content: lines.join("\n"), data: { count: rows.length } };
        },
      },
      {
        name: "cancel_followup",
        description: "Cancel or mark resolved a change follow-up so it no longer watches for changes.",
        scope: "memory:write",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string", description: "Follow-up UUID from list_followups." },
            status: {
              type: "string",
              enum: ["canceled", "resolved"],
              description: "Default `canceled`; use `resolved` after the person has been answered.",
            },
          },
          required: ["id"],
          additionalProperties: false,
        },
        async execute(input, ctx: ToolContext) {
          if (!isOn()) return { content: "Proactive follow-ups are disabled on this server.", isError: true };
          const id = str(input.id).trim();
          if (!UUID.test(id)) return { content: "Give a valid follow-up id.", isError: true };
          const nextStatus = str(input.status) === "resolved" ? "resolved" : "canceled";
          const updated = await updateChangeFollowupStatus(ctx.db, ctx.orgId, id, nextStatus, {
            agentId: ctx.agentId,
          });
          if (!updated) return { content: `Follow-up ${id} not found or already closed.`, isError: true };
          return { content: `Follow-up ${id} marked as ${updated.status}.`, data: { followupId: updated.id } };
        },
      },
    ];
    return cachedDefinitions;
  };

  return {
    name: "change_followups",
    async tools() {
      return isOn() ? getDefinitions() : [];
    },
  };
}
