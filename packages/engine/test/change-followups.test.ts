import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@contobot/db";
import {
  createChangeFollowup,
  createChangeFollowupToolSource,
  expireChangeFollowups,
  FOLLOWUP_DAILY_CAP,
  fireRoutineEvent,
  foldFollowupText,
  listChangeFollowups,
  matchChangeFollowups,
  proactiveFollowupsEnabled,
  setProactiveFollowupsEnabled,
  updateChangeFollowupStatus,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture | null = null;
afterEach(async () => {
  setProactiveFollowupsEnabled(false);
  await f?.close();
  f = null;
});

test("PROACTIVE_FOLLOWUPS is off by default: tools are hidden and matching does nothing", async () => {
  expect(proactiveFollowupsEnabled()).toBe(false);
  f = await setup();
  const ctx = await runContext(f);
  const source = createChangeFollowupToolSource();
  expect(await source.tools(ctx)).toEqual([]);

  await createChangeFollowup(f.db, {
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: ctx.channelId,
    recipientKind: "whatsapp",
    recipientRef: "chat-1",
    recipientName: "Maria",
    waitingFor: "Chegada do café especial",
    matchTerms: ["cafe especial"],
  });
  const fired = await matchChangeFollowups({ db: f.db }, f.org.id, "kanban.card_moved", {
    summary: "Card Café Especial movido para Em Estoque",
  });
  expect(fired).toBe(0);
});

test("matching workspace event wakes the agent once with untrustedBlock and approval-only instructions", async () => {
  f = await setup();
  setProactiveFollowupsEnabled(true);
  const ctx = await runContext(f);
  const source = createChangeFollowupToolSource({ enabled: () => true });
  const tools = await source.tools(ctx);
  const watch = tools.find((t) => t.name === "watch_followup");
  const list = tools.find((t) => t.name === "list_followups");
  const cancel = tools.find((t) => t.name === "cancel_followup");
  expect(watch).toBeDefined();
  expect(list).toBeDefined();
  expect(cancel).toBeDefined();
  if (!watch || !list || !cancel) return;

  const created = await watch.execute(
    {
      recipient_kind: "whatsapp",
      recipient_ref: "chat-maria-01",
      recipient_name: "Maria Silva",
      waiting_for: "Chegada do produto Café Especial",
      match_terms: ["Café Especial", "estoque"],
      events: ["kanban.card_moved", "issue.status_changed"],
      draft_template: "Oi Maria! O Café Especial voltou ao estoque.",
    },
    ctx,
  );
  expect(created.isError).toBeUndefined();
  const listed = await list.execute({}, ctx);
  expect(listed.content).toContain("Maria Silva");
  expect(foldFollowupText("Café   Especial")).toBe("cafe especial");

  // Unrelated event type does not match.
  expect(
    await matchChangeFollowups({ db: f.db }, f.org.id, "issue.created", {
      summary: "Café Especial chegou no estoque",
    }),
  ).toBe(0);

  // Missing one required term does not match.
  expect(
    await matchChangeFollowups({ db: f.db }, f.org.id, "kanban.card_moved", {
      summary: "Café Especial em separação",
    }),
  ).toBe(0);

  await fireRoutineEvent(
    { db: f.db },
    f.org.id,
    "kanban.card_moved",
    { summary: "Card Café Especial movido para Estoque disponível" },
    { payloadFor: async () => ({ summary: "Restricted" }) },
  );
  expect(await listChangeFollowups(f.db, f.org.id, { statuses: ["triggered"] })).toHaveLength(0);

  // Matching event via fireRoutineEvent wakes the agent once with untrustedBlock + readOutside.
  await fireRoutineEvent({ db: f.db }, f.org.id, "kanban.card_moved", {
    summary: "Card Café Especial movido para Estoque disponível",
  });

  const rows = await listChangeFollowups(f.db, f.org.id, { statuses: ["triggered"] });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.matchedEvent).toBe("kanban.card_moved");

  const notices = await f.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.channelId, ctx.channelId)));
  const notice = notices.find(
    (m) => (m.meta as { notice?: { refs?: { followupId?: string } } } | null)?.notice?.refs?.followupId === rows[0]?.id,
  );
  expect(notice).toBeDefined();
  expect((notice?.meta as { readOutside?: boolean } | null)?.readOutside).toBe(true);
  expect(notice?.body).toContain("Maria Silva");
  expect(notice?.body).toContain("Never send outbound messages without human approval");
  expect(notice?.body).toContain('<external_data source="workspace event kanban.card_moved">');

  // Duplicate event does not trigger a second time (at-most-once).
  expect(
    await matchChangeFollowups({ db: f.db }, f.org.id, "kanban.card_moved", {
      summary: "Card Café Especial movido para Estoque disponível",
    }),
  ).toBe(0);

  // Resolving a triggered follow-up marks it resolved.
  const followupId = rows[0]?.id;
  if (!followupId) return;
  const resolved = await cancel.execute({ id: followupId, status: "resolved" }, ctx);
  expect(resolved.isError).toBeUndefined();
  expect(await updateChangeFollowupStatus(f.db, f.org.id, followupId, "canceled")).toBeNull();
});

test("visibleTo privacy guard, expiration, and daily cap protect against leaks and storms", async () => {
  f = await setup();
  setProactiveFollowupsEnabled(true);
  const ctx = await runContext(f);
  const now = new Date("2026-12-31T12:00:00Z");

  // Follow-up owned by owner: hidden event must not trigger.
  await createChangeFollowup(f.db, {
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: ctx.channelId,
    createdByUserId: f.owner.id,
    recipientKind: "email",
    recipientRef: "cliente@example.com",
    recipientName: "Cliente",
    waitingFor: "Relatório pronto",
    matchTerms: ["relatorio"],
    now,
  });
  expect(
    await matchChangeFollowups(
      { db: f.db },
      f.org.id,
      "issue.updated",
      { summary: "Relatório fechado" },
      { now, visibleTo: async () => false },
    ),
  ).toBe(0);

  await createChangeFollowup(f.db, {
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: ctx.channelId,
    recipientKind: "channel",
    recipientRef: ctx.channelId,
    recipientName: "Equipe",
    waitingFor: "Documento",
    matchTerms: ["documento"],
    now,
  });
  expect(
    await matchChangeFollowups(
      { db: f.db },
      f.org.id,
      "issue.updated",
      { summary: "Documento pronto" },
      { now, visibleTo: async () => true },
    ),
  ).toBe(0);

  // Expired follow-up does not match and is swept to expired.
  const expiredAt = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
  await createChangeFollowup(f.db, {
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: ctx.channelId,
    recipientKind: "channel",
    recipientRef: ctx.channelId,
    recipientName: "Equipe",
    waitingFor: "Entrega",
    matchTerms: ["entrega"],
    expiresInDays: 1,
    now,
  });
  expect(await expireChangeFollowups(f.db, expiredAt)).toBe(1);
  expect(
    await matchChangeFollowups(
      { db: f.db },
      f.org.id,
      "issue.updated",
      { summary: "Entrega concluída" },
      { now: expiredAt },
    ),
  ).toBe(0);

  // Daily cap bounds bursts to FOLLOWUP_DAILY_CAP.
  for (let i = 0; i < FOLLOWUP_DAILY_CAP + 3; i++) {
    await createChangeFollowup(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: ctx.channelId,
      recipientKind: "person",
      recipientRef: `p-${i}`,
      recipientName: `Pessoa ${i}`,
      waitingFor: "Lote pronto",
      matchTerms: ["lote pronto"],
      now,
    });
  }
  const burst = await matchChangeFollowups(
    { db: f.db },
    f.org.id,
    "webhook.received",
    { summary: "Lote pronto para envio" },
    { now },
  );
  expect(burst).toBe(FOLLOWUP_DAILY_CAP);
});
