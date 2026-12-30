import { randomUUID } from "node:crypto";
import type { PlanUsage, PubSub } from "@contobot/adapters";
import { and, type Database, desc, eq, isNull, schema, sql } from "@contobot/db";
import { isAutoModel } from "@contobot/providers";
import { autoPlanModel, claudeCodeModel, ownLimitsModel, planOf } from "@contobot/providers/plans";
import { policyViolation, usedPercentOf } from "./account-policy";
import type { Agent } from "./agents";
import { agentBrainAccess } from "./brain-settings";
import { agentScopeFromDb, createClaudeCodeBrain, recordPlanUsage } from "./brains/claude-code";
import {
  AntigravityBrain,
  CodexBrain,
  type CodexBrainDeps,
  CursorBrain,
  DevinBrain,
  GrokBrain,
  hubBrainLink,
  OpencodeBrain,
} from "./brains/codex";
import {
  accountFailureKey,
  brainModelFor,
  clearProviderFailure,
  computerBrainUnavailable,
  forgetPlanLimit,
  notePlanLimit,
  planThinksFor,
  policyUnavailability,
  storedPlanAccountState,
} from "./brains/select";
import {
  type Brain,
  type BrainAccount,
  type BrainEvent,
  type BrainTurn,
  type ComputerBrainKind,
  isComputerBrain,
} from "./brains/types";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { checkGuardrailPause } from "./guardrails";
import { accountFailureCause, noteAccountFailure, touchMachineAccount } from "./machine-accounts";
import type { MachineCaller } from "./machine-hub";
import { requirePermission } from "./organizations";
import { RIGHT_HAND, RIGHT_HAND_TURN, thinkingAgent } from "./right-hand";
import { standingRefusal } from "./standing";
import { classifyTurnFailure } from "./turn-failure";
import { checkUsageCap } from "./usage-caps";

/**
 * "Connected" is only true once the AI answered (ADR 0059, addendum 2026-12-29): one short turn on the plan just
 * connected, by the path a conversation takes (`brain.turn` on its computer), locked to no tools at all. What stops it
 * is found in the order a person can fix it: the computer, the program, the sign-in, then the answer itself. Nothing
 * is spent until the first three hold and no limit is known.
 */

const { agents, machineAccounts, machines } = schema;

export const AI_TEST_STEPS = ["computer", "program", "login", "test"] as const;
export type AiTestStep = (typeof AI_TEST_STEPS)[number];

/** Why it stopped, said by the apps in the reader's words. The server's own words never leave with it. */
export const AI_TEST_CAUSES = [
  // The computer.
  "no_computer",
  "offline",
  "paused",
  // Not a pause to resume: its runner is root and it is to be connected again (`machine-as-root.ts`).
  "as_root",
  "runner_old",
  "busy",
  // The program.
  "missing",
  "off",
  // The sign-in.
  "signed_out",
  "refused",
  "not_served",
  // The answer.
  "limit",
  "cap",
  "hold",
  "policy",
  "billing",
  "model",
  "network",
  "provider",
  "timeout",
  "empty",
  "unknown",
] as const;
export type AiTestCause = (typeof AI_TEST_CAUSES)[number];

export type AiConnectionTest =
  | { ok: true; ms: number }
  | { ok: false; step: AiTestStep; cause: AiTestCause; resetsAt?: string };

type Stop = Extract<AiConnectionTest, { ok: false }>;

/** Under a proxy's usual 100 seconds, and long enough for a CLI's first start. */
export const AI_TEST_TIMEOUT_MS = 90_000;

const SYSTEM = "This is a connection check. Answer with the single word OK and nothing else. Use no tools.";
const PROMPT = "Reply with OK.";

export interface AiConnectionTestDeps {
  db: Database;
  pubsub: PubSub;
  hub: Pick<MachineCaller, "call" | "status">;
  /** Tests: how long the answer may take. */
  timeoutMs?: number;
}

export interface AiConnectionTestInput {
  /** The account just signed in. Alone, its owner's test, whoever thinks with it. */
  accountId?: string;
  /** The agent that will answer: tested with exactly what it thinks with, never an account standing in for it. */
  agentId?: string;
  /** The right hand's (`mine`: the caller's own AI for it). */
  scope?: "mine" | "workspace";
  signal?: AbortSignal;
}

const stop = (step: AiTestStep, cause: AiTestCause, resetsAt?: string | null): Stop => ({
  ok: false,
  step,
  cause,
  ...(resetsAt ? { resetsAt } : {}),
});

const BY_CODE: Readonly<Record<string, readonly [AiTestStep, AiTestCause]>> = {
  no_computer: ["computer", "no_computer"],
  no_session: ["computer", "no_computer"],
  machine_offline: ["computer", "offline"],
  machine_paused: ["computer", "paused"],
  machine_as_root: ["computer", "as_root"],
  runner_outdated: ["computer", "runner_old"],
  busy: ["computer", "busy"],
  runner_restarting: ["computer", "busy"],
  exec_disabled: ["program", "off"],
  tool_off: ["program", "off"],
  not_logged_in: ["login", "signed_out"],
  account_missing: ["login", "signed_out"],
  plan_not_owner: ["login", "not_served"],
  plan_limit: ["test", "limit"],
};

const BY_FAILURE = {
  authentication: ["login", "refused"],
  usage_limit: ["test", "limit"],
  // Too many calls at once, not a plan used up: nothing to hold the account back for.
  rate_limit: ["test", "provider"],
  billing: ["test", "billing"],
  model_not_found: ["test", "model"],
  network: ["test", "network"],
  provider_unavailable: ["test", "provider"],
  timeout: ["test", "timeout"],
  empty_reply: ["test", "empty"],
  invalid_request: ["test", "unknown"],
  other: ["test", "unknown"],
} as const satisfies Record<ReturnType<typeof classifyTurnFailure>, readonly [AiTestStep, AiTestCause]>;

/** Where a refusal or a failed turn stopped, and why. */
export function aiTestStop(
  error: Pick<Extract<BrainEvent, { type: "error" }>, "code" | "message" | "cause" | "httpStatus"> & {
    resetsAt?: string;
  },
): Stop {
  // Every CLI not there has a code of its own (`cli_missing`, `codex_missing`…).
  const known =
    BY_CODE[error.code] ?? (error.code.endsWith("_missing") ? (["program", "missing"] as const) : undefined);
  if (known) return stop(known[0], known[1], error.resetsAt);
  const provider = {
    ...(error.cause ? { cause: error.cause } : {}),
    ...(error.httpStatus ? { httpStatus: error.httpStatus } : {}),
  };
  const [step, cause] = BY_FAILURE[classifyTurnFailure({ code: error.code, message: error.message, provider })];
  return stop(step, cause, error.resetsAt);
}

/** The brain of a kind as a conversation's turn uses it, with no tools, no checkout and nothing kept running. */
function testBrain(deps: AiConnectionTestDeps, kind: ComputerBrainKind): Brain {
  const permissions = async () => RIGHT_HAND_TURN;
  const agentScope = agentScopeFromDb(deps.db);
  if (kind === "claude_code")
    return createClaudeCodeBrain({ hub: deps.hub, pubsub: deps.pubsub, agentScope, permissions, keepAlive: false });
  const cli: CodexBrainDeps = {
    link: hubBrainLink({ hub: deps.hub, pubsub: deps.pubsub }),
    // No run stands behind it, so the token opens nothing: the turn has no tool to call.
    mcp: async () => ({ token: randomUUID() }),
    agent: agentScope,
    permissions,
    keepAlive: false,
  };
  switch (kind) {
    case "codex":
      return new CodexBrain(cli);
    case "cursor":
      return new CursorBrain(cli);
    case "opencode":
      return new OpencodeBrain(cli);
    case "grok":
      return new GrokBrain(cli);
    case "antigravity":
      return new AntigravityBrain(cli);
    case "devin":
      return new DevinBrain(cli);
  }
}

interface Target {
  agent: Agent;
  kind: ComputerBrainKind;
  machineId: string | null;
  account?: BrainAccount;
}

const kindOfAccount = (kind: string): ComputerBrainKind => (isComputerBrain(kind) ? kind : "claude_code");

async function accountRow(db: Database, orgId: string, accountId: string) {
  const [row] = await db
    .select()
    .from(machineAccounts)
    .where(and(eq(machineAccounts.orgId, orgId), eq(machineAccounts.id, accountId)));
  // A sign-in still under way, or one being removed, is no account yet.
  if (!row || (row.status !== "active" && row.status !== "signed_out"))
    throw new NotFoundError("Account not found", "account.not_found");
  return row;
}

const brainAccount = (row: typeof machineAccounts.$inferSelect): BrainAccount => ({
  id: row.id,
  label: row.label,
  status: row.status === "active" ? "active" : "signed_out",
  ...(row.provider ? { provider: row.provider } : {}),
});

/** What is tested, and that the caller may spend it: a plan answers a test only for the person who pays for it. */
async function targetOf(db: Database, userId: string, orgId: string, input: AiConnectionTestInput): Promise<Target> {
  const ownOnly = (ownerId: string | null) => {
    if (ownerId !== userId) throw new ForbiddenError("Only the account's owner can test it", "account.not_owner");
  };
  if (input.agentId) {
    const { agent: found, scope } = await agentBrainAccess(db, userId, orgId, input.agentId, input.scope);
    const agent = await thinkingAgent(db, found, scope === "mine" ? userId : null);
    if (!isComputerBrain(agent.brain)) throw new ValidationError("This agent doesn't think with a plan");
    if (agent.brainAccountId) {
      const row = await accountRow(db, orgId, agent.brainAccountId);
      ownOnly(row.createdBy);
      return { agent, kind: agent.brain, machineId: row.machineId, account: brainAccount(row) };
    }
    const [machine] = agent.machineId
      ? await db
          .select({ pairedByUserId: machines.pairedByUserId })
          .from(machines)
          .where(and(eq(machines.orgId, orgId), eq(machines.id, agent.machineId)))
      : [];
    // A computer's own sign-in is of whoever connected it; one nobody connected has only OpenCode's free tier.
    if (machine?.pairedByUserId) ownOnly(machine.pairedByUserId);
    return { agent, kind: agent.brain, machineId: agent.machineId };
  }
  if (!input.accountId) throw new ValidationError("Say which account or agent to test");
  await requirePermission(db, userId, orgId, "read");
  const row = await accountRow(db, orgId, input.accountId);
  ownOnly(row.createdBy);
  // The turn needs an agent's name and folder: one that thinks with the account, else the team's right hand.
  const [agent] = await db
    .select()
    .from(agents)
    .where(
      and(
        eq(agents.orgId, orgId),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        sql`(${agents.brainAccountId} = ${row.id} or ${agents.builtin} = ${RIGHT_HAND})`,
      ),
    )
    .orderBy(desc(sql`(${agents.brainAccountId} is not distinct from ${row.id})`), agents.createdAt)
    .limit(1);
  if (!agent) throw new NotFoundError("Agent not found");
  return {
    agent: { ...agent, ownerUserId: userId, machineId: row.machineId },
    kind: kindOfAccount(row.kind),
    machineId: row.machineId,
    account: brainAccount(row),
  };
}

/** What its turns run on this account, as a conversation's do (`selectBrain`). */
function modelOf(kind: ComputerBrainKind, agent: Agent, account: BrainAccount | undefined, usage: PlanUsage | null) {
  const chosen = brainModelFor(kind, agent);
  const model =
    kind === "claude_code" && chosen && !isAutoModel(chosen)
      ? claudeCodeModel(planOf(account?.provider), chosen)
      : chosen;
  return isAutoModel(model) ? autoPlanModel(account?.provider, model, usage) : model;
}

/** Tests under way, by what they spend: two at once would only spend the plan twice. */
const underWay = new Map<string, Promise<unknown>>();

/** "Test now" right after "Skip": the one before is still being stopped, so it is waited for this long. */
const LAST_ONE_MS = 2000;

/**
 * Tests what a person just connected. Always an answer, never a throw, once the caller may ask: what stopped it is the
 * news. A caller that goes away (`signal`: "Skip") ends the turn on the computer too.
 */
export async function testAiConnection(
  deps: AiConnectionTestDeps,
  userId: string,
  orgId: string,
  input: AiConnectionTestInput,
): Promise<AiConnectionTest> {
  const { db } = deps;
  const target = await targetOf(db, userId, orgId, input);
  const { agent, kind, machineId, account } = target;
  const now = Date.now();

  // The same gates a conversation's turn passes, before anything is spent.
  if (await standingRefusal(db, orgId, agent.id)) return stop("test", "hold");
  if (await checkGuardrailPause(db, orgId, { agentId: agent.id, personWaiting: true })) return stop("test", "hold");
  const { blocked } = await checkUsageCap(db, orgId, { agentId: agent.id, personWaiting: true });
  if (blocked) return stop("test", "cap", blocked.resetsAt);

  const status = machineId ? await deps.hub.status(machineId).catch(() => null) : null;
  const state = machineId ? await storedPlanAccountState(db, orgId, machineId, kind, account?.id) : null;
  const usage = state?.usage ?? null;
  const model = modelOf(kind, agent, account, usage);
  const labFree = Boolean(agent.labFrom) && kind === "opencode" && !account;
  const serves = machineId ? await planThinksFor(db, agent, machineId, account) : true;
  const refusal = computerBrainUnavailable(kind, machineId, status, now, account, serves, usage, model, labFree);
  // A limit is read before the computer is: the first step that fails is the one to say.
  if (refusal) {
    const first = aiTestStop(refusal);
    if (first.cause !== "limit" || !machineId) return first;
    const under = !status?.online
      ? stop("computer", "offline")
      : status.paused
        ? stop("computer", status.paused.asRoot ? "as_root" : "paused")
        : account?.status === "signed_out"
          ? stop("login", "signed_out")
          : null;
    return under ?? first;
  }
  if (!machineId) return stop("computer", "no_computer");
  const violation =
    account && state
      ? policyViolation(state, { origin: "chat", agentId: agent.id, model }, usedPercentOf(usage, now, kind, model))
      : null;
  if (violation && account) {
    const { resetsAt } = policyUnavailability(
      violation,
      account,
      usage,
      now,
      kind,
      model,
      state?.policy?.maxWindowPercent,
    );
    return violation === "ceiling" ? stop("test", "limit", resetsAt) : stop("test", "policy");
  }

  const key = accountFailureKey(machineId, kind, account?.id);
  const last = underWay.get(key);
  if (last) await Promise.race([last, new Promise((resolve) => setTimeout(resolve, LAST_ONE_MS))]);
  if (underWay.has(key)) return stop("computer", "busy");
  const mine = answer(deps, userId, { ...target, machineId }, model, labFree, input.signal);
  underWay.set(
    key,
    mine.catch(() => {}),
  );
  try {
    return await mine;
  } finally {
    underWay.delete(key);
  }
}

/** The turn itself, and what a turn leaves behind: its usage, the account's last answer or failure, a limit met. */
async function answer(
  deps: AiConnectionTestDeps,
  userId: string,
  target: Target & { machineId: string },
  model: string | undefined,
  labFree: boolean,
  signal: AbortSignal | undefined,
): Promise<AiConnectionTest> {
  const { db } = deps;
  const { agent, kind, machineId, account } = target;
  const late = AbortSignal.timeout(deps.timeoutMs ?? AI_TEST_TIMEOUT_MS);
  const ends = signal ? AbortSignal.any([signal, late]) : late;
  const turn: BrainTurn = {
    runId: randomUUID(),
    orgId: agent.orgId,
    agentId: agent.id,
    personId: userId,
    channelId: "",
    threadRootId: null,
    system: SYSTEM,
    messages: [{ role: "user", content: PROMPT }],
    tools: [],
    trigger: PROMPT,
    personWaiting: true,
    session: { id: randomUUID(), resume: false, machineId, cwd: "" },
    ...(model ? { model } : {}),
    ...(account ? { account } : {}),
    ...(labFree ? { freeTierOnly: true } : {}),
  };
  const started = Date.now();
  let said = "";
  let limit: { resetsAt?: string } | null = null;
  let failure: Extract<BrainEvent, { type: "error" }> | null = null;
  // Usage reported before the turn was cut counts too: what was spent is recorded, whatever came of it.
  const recorded: Promise<unknown>[] = [];
  const read = async () => {
    const io = { signal: ends, executeTool: async () => ({ content: "No tools here.", isError: true }) };
    for await (const event of testBrain(deps, kind).run(turn, io)) {
      if (event.type === "text_delta") said += event.text;
      else if (event.type === "done") said = event.text.trim() ? event.text : said;
      else if (event.type === "limit") limit ??= event.resetsAt ? { resetsAt: event.resetsAt } : {};
      else if (event.type === "error") failure = event;
      else if (event.type === "usage") {
        recorded.push(
          recordPlanUsage(db, {
            orgId: agent.orgId,
            agentId: agent.id,
            personId: userId,
            provider: kind,
            machineId,
            accountId: account?.id ?? null,
            ...(event.model ? { model: event.model } : {}),
            inputTokens: event.input,
            outputTokens: event.output,
            cacheReadTokens: event.cacheRead ?? 0,
            cacheWriteTokens: event.cacheWrite ?? 0,
          }),
        );
      }
    }
  };
  // A computer that never answers a cancel still ends here.
  const cut = new Promise<"cut">((resolve) => {
    if (ends.aborted) resolve("cut");
    else ends.addEventListener("abort", () => resolve("cut"), { once: true });
  });
  const reading = read();
  reading.catch(() => {});
  const ended = await Promise.race([reading.then(() => "ended" as const), cut]);
  await Promise.all(recorded);
  if (ended === "cut") return stop("test", late.aborted && !signal?.aborted ? "timeout" : "unknown");

  const met = limit as { resetsAt?: string } | null;
  const failed = failure as Extract<BrainEvent, { type: "error" }> | null;
  if (failed || met) {
    const out = met ? stop("test", "limit", met.resetsAt) : aiTestStop(failed ?? { code: "unknown", message: "" });
    // One model's own limit isn't the account's: the next conversation asks it for itself.
    if (out.cause === "limit" && !ownLimitsModel(account?.provider, model))
      notePlanLimit(machineId, kind, out.resetsAt, Date.now(), account?.id, model);
    const cause = failed ? accountFailureCause(failed.code, failed.cause) : null;
    if (failed && cause && account && kind === "claude_code")
      await noteAccountFailure(db, {
        orgId: agent.orgId,
        accountId: account.id,
        code: failed.code,
        cause,
        ...(failed.httpStatus ? { httpStatus: failed.httpStatus } : {}),
      });
    return out;
  }
  if (!said.trim()) return stop("test", "empty");
  forgetPlanLimit(machineId, kind, account?.id, model);
  clearProviderFailure(accountFailureKey(machineId, kind, account?.id));
  if (account) await touchMachineAccount(db, agent.orgId, account.id);
  return { ok: true, ms: Date.now() - started };
}
