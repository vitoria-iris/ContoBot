import { and, type Database, desc, type Executor, eq, gt, isNull, schema, sql } from "@contobot/db";
import { managesAgent, REACH_COLUMNS } from "../audience";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { NotFoundError } from "../errors";
import { requirePermission } from "../organizations";
import { isRightHand } from "../right-hand";

/*
 * Agents that may answer a captcha in their own browser (docs/adr/doug-0252-agents-answer-captchas.md): the switch, who
 * a person chose, the sites approved and what happened. Off for everyone; only an owner or administrator changes it.
 * What an agent does with it is `captcha-tool.ts`. Nothing here is cached: turned off, it is off at the next step.
 */

const { agents, captchaAgents, captchaAttempts, captchaSites, organizationSettings } = schema;

export type CaptchaAttempt = typeof captchaAttempts.$inferSelect;
export type CaptchaEnd = Exclude<CaptchaAttempt["result"], "open">;

/** Answers a site may turn down in one captcha before a person is called. */
export const CAPTCHA_MAX_WRONG = 3;
/** Captchas an agent may pass on one site in a day: reading a site needs few, filling it with accounts needs many. */
export const CAPTCHA_PASSES_PER_DAY = 5;
/** After a site turned an agent away, nobody's agent tries there again for a day. */
const REFUSED_FOR_MS = 24 * 3600_000;
/** After a person was called, the next captcha there is a person's too for an hour. */
const PERSON_FOR_MS = 3600_000;
const HISTORY_ROWS = 50;

export interface CaptchaSettingsView {
  enabled: boolean;
  /** The agents the person may choose, in the team's order, and whether each is chosen. */
  agents: { id: string; name: string; allowed: boolean }[];
  /** The latest first: never a picture, an answer or an address. */
  history: {
    id: string;
    agentId: string;
    agentName: string;
    site: string;
    result: CaptchaAttempt["result"];
    at: string;
  }[];
}

/** Configurações: owners and administrators only, on the agents they reach (`managesAgent`). */
export async function getCaptchaSettings(db: Database, actorId: string, orgId: string): Promise<CaptchaSettingsView> {
  const membership = await requirePermission(db, actorId, orgId, "administrator");
  const [[settings], team, chosen, past] = await Promise.all([
    db
      .select({ on: organizationSettings.captchaEnabled })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId)),
    db
      .select({ id: agents.id, name: agents.name, builtin: agents.builtin, ...REACH_COLUMNS })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.archivedAt), isNull(agents.deletedAt)))
      .orderBy(agents.createdAt, agents.name),
    db.select({ agentId: captchaAgents.agentId }).from(captchaAgents).where(eq(captchaAgents.orgId, orgId)),
    db
      .select({
        id: captchaAttempts.id,
        agentId: captchaAttempts.agentId,
        agentName: agents.name,
        site: captchaAttempts.site,
        result: captchaAttempts.result,
        createdAt: captchaAttempts.createdAt,
        ...REACH_COLUMNS,
      })
      .from(captchaAttempts)
      .innerJoin(agents, and(eq(agents.id, captchaAttempts.agentId), eq(agents.orgId, captchaAttempts.orgId)))
      .where(eq(captchaAttempts.orgId, orgId))
      .orderBy(desc(captchaAttempts.createdAt), desc(captchaAttempts.id))
      .limit(HISTORY_ROWS),
  ]);
  const allowed = new Set(chosen.map((c) => c.agentId));
  return {
    enabled: settings?.on ?? false,
    agents: team
      // The right hand works on each person's own screen, where a captcha is theirs (`RIGHT_HAND_NOT_OFFERED`).
      .filter((a) => !isRightHand(a) && managesAgent(a, actorId, membership))
      .map((a) => ({ id: a.id, name: a.name, allowed: allowed.has(a.id) })),
    history: past
      .filter((h) => managesAgent(h, actorId, membership))
      .map((h) => ({
        id: h.id,
        agentId: h.agentId,
        agentName: h.agentName,
        site: h.site,
        // Its run ended without a word (a restart): it isn't going on any more.
        result: h.result === "open" && Date.now() - h.createdAt.getTime() > PERSON_FOR_MS ? "stopped" : h.result,
        at: h.createdAt.toISOString(),
      })),
  };
}

/** Turns it on or off for the workspace. Off ends what is under way: no step of it runs after this. */
export async function setCaptchaEnabled(db: Database, actorId: string, orgId: string, enabled: boolean) {
  await requirePermission(db, actorId, orgId, "administrator");
  await db.transaction(async (tx) => {
    await tx
      .insert(organizationSettings)
      .values({ orgId, captchaEnabled: enabled })
      .onConflictDoUpdate({
        target: organizationSettings.orgId,
        set: { captchaEnabled: enabled, updatedAt: new Date() },
      });
    if (!enabled) await stopOpen(tx, orgId);
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "organization.captcha",
      target: { type: "organization", id: orgId },
      details: { on: enabled },
    });
  });
  return getCaptchaSettings(db, actorId, orgId);
}

/** Lets one agent answer captchas, or takes it back: with it go the sites approved for that agent. */
export async function setCaptchaAgent(db: Database, actorId: string, orgId: string, agentId: string, allowed: boolean) {
  const membership = await requirePermission(db, actorId, orgId, "administrator");
  const [agent] = await db
    .select({ id: agents.id, builtin: agents.builtin, ...REACH_COLUMNS })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.archivedAt), isNull(agents.deletedAt)));
  if (!agent || isRightHand(agent) || !managesAgent(agent, actorId, membership))
    throw new NotFoundError("Agent not found");
  await db.transaction(async (tx) => {
    if (allowed) {
      await tx.insert(captchaAgents).values({ orgId, agentId, addedByUserId: actorId }).onConflictDoNothing();
    } else {
      const mine = (t: typeof captchaAgents | typeof captchaSites) => and(eq(t.orgId, orgId), eq(t.agentId, agentId));
      await tx.delete(captchaAgents).where(mine(captchaAgents));
      await tx.delete(captchaSites).where(mine(captchaSites));
      await stopOpen(tx, orgId, agentId);
    }
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "agent.captcha",
      target: { type: "agent", id: agentId },
      details: { allowed },
    });
  });
  return getCaptchaSettings(db, actorId, orgId);
}

const stopOpen = (tx: Executor, orgId: string, agentId?: string) =>
  tx
    .update(captchaAttempts)
    .set({ result: "stopped", endedAt: new Date() })
    .where(
      and(
        eq(captchaAttempts.orgId, orgId),
        eq(captchaAttempts.result, "open"),
        agentId ? eq(captchaAttempts.agentId, agentId) : undefined,
      ),
    );

export interface CaptchaAgent {
  orgId: string;
  agentId: string;
}

/** Whether this agent may answer captchas right now: on for the workspace, and chosen by a person. Read each time. */
export async function mayAnswerCaptchas(db: Executor, { orgId, agentId }: CaptchaAgent): Promise<boolean> {
  const [row] = await db
    .select({ id: captchaAgents.agentId })
    .from(captchaAgents)
    .innerJoin(
      organizationSettings,
      and(eq(organizationSettings.orgId, captchaAgents.orgId), eq(organizationSettings.captchaEnabled, true)),
    )
    .innerJoin(
      agents,
      and(
        eq(agents.orgId, captchaAgents.orgId),
        eq(agents.id, captchaAgents.agentId),
        isNull(agents.archivedAt),
        isNull(agents.deletedAt),
      ),
    )
    .where(and(eq(captchaAgents.orgId, orgId), eq(captchaAgents.agentId, agentId)));
  return Boolean(row);
}

export async function captchaSiteApproved(db: Executor, { orgId, agentId }: CaptchaAgent, site: string) {
  const [row] = await db
    .select({ site: captchaSites.site })
    .from(captchaSites)
    .where(and(eq(captchaSites.orgId, orgId), eq(captchaSites.agentId, agentId), eq(captchaSites.site, site)));
  return Boolean(row);
}

/** A person said yes on the card: this agent, this site, from now on. */
export async function approveCaptchaSite(db: Database, who: CaptchaAgent, site: string, approvedByUserId: string) {
  await db
    .insert(captchaSites)
    .values({ orgId: who.orgId, agentId: who.agentId, site, approvedByUserId })
    .onConflictDoNothing();
}

/**
 * Why a site is a person's for now, from what happened there: it turned an agent of the workspace away in the last day,
 * this agent called a person in the last hour, or passed as many as it may today. Null: it may try.
 */
export async function captchaPause(
  db: Executor,
  { orgId, agentId }: CaptchaAgent,
  site: string,
  now: Date,
): Promise<"refused" | "person" | "limit" | null> {
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const [row] = await db
    .select({
      refused: sql<number>`count(*) filter (where ${captchaAttempts.result} = 'refused')::int`,
      person: sql<number>`count(*) filter (where ${captchaAttempts.result} = 'person' and ${captchaAttempts.agentId} = ${agentId} and ${captchaAttempts.endedAt} > ${ago(PERSON_FOR_MS)}::timestamptz)::int`,
      passed: sql<number>`count(*) filter (where ${captchaAttempts.result} = 'passed' and ${captchaAttempts.agentId} = ${agentId})::int`,
    })
    .from(captchaAttempts)
    .where(
      and(
        eq(captchaAttempts.orgId, orgId),
        eq(captchaAttempts.site, site),
        gt(captchaAttempts.createdAt, new Date(now.getTime() - REFUSED_FOR_MS)),
      ),
    );
  if (row?.refused) return "refused";
  if (row?.person) return "person";
  return (row?.passed ?? 0) >= CAPTCHA_PASSES_PER_DAY ? "limit" : null;
}

/** The captcha this run is answering on the site; a new one when it has none open. */
export async function captchaAttempt(
  db: Database,
  who: CaptchaAgent & { runId: string },
  site: string,
): Promise<CaptchaAttempt> {
  const [open] = await db
    .select()
    .from(captchaAttempts)
    .where(
      and(
        eq(captchaAttempts.orgId, who.orgId),
        eq(captchaAttempts.agentId, who.agentId),
        eq(captchaAttempts.runId, who.runId),
        eq(captchaAttempts.site, site),
        eq(captchaAttempts.result, "open"),
      ),
    )
    .orderBy(desc(captchaAttempts.createdAt))
    .limit(1);
  if (open) return open;
  const [made] = await db
    .insert(captchaAttempts)
    .values({ orgId: who.orgId, agentId: who.agentId, runId: who.runId, site })
    .returning();
  if (!made) throw new Error("captcha attempt not created");
  return made;
}

/** Counts on an open captcha. Null: it was ended meanwhile (switched off), so nothing more may be done in it. */
export async function noteCaptcha(
  db: Executor,
  id: string,
  step: "ticked" | "answered",
): Promise<CaptchaAttempt | null> {
  const [row] = await db
    .update(captchaAttempts)
    .set(step === "ticked" ? { ticked: true } : { tries: sql`${captchaAttempts.tries} + 1` })
    .where(and(eq(captchaAttempts.id, id), eq(captchaAttempts.result, "open")))
    .returning();
  return row ?? null;
}

/** Ends an open captcha; one already ended keeps how it did. */
export async function endCaptcha(db: Executor, id: string, result: CaptchaEnd) {
  await db
    .update(captchaAttempts)
    .set({ result, endedAt: new Date() })
    .where(and(eq(captchaAttempts.id, id), eq(captchaAttempts.result, "open")));
}

/** Whether the captcha is still this agent's to answer: read before every press. */
export async function captchaStillOn(db: Executor, who: CaptchaAgent, id: string): Promise<boolean> {
  if (!(await mayAnswerCaptchas(db, who))) return false;
  const [row] = await db
    .select({ result: captchaAttempts.result })
    .from(captchaAttempts)
    .where(eq(captchaAttempts.id, id));
  return row?.result === "open";
}
