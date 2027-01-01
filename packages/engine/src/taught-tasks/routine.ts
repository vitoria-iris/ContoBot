import { and, eq, schema } from "@contobot/db";
import type { Agent } from "../agents";
import type { RoutineBrief } from "../routine-brief";
import { addRunStep } from "../runs";
import type { ToolContext } from "../tools/types";
import { runTaughtTask, type TaughtTaskDeps } from "./service";

const { routineRuns } = schema;

/**
 * Runs a routine bound to a taught browser task deterministically with ZERO model calls.
 * Invoked in `executor.ts` before embeddings, tool loading, judges, or model calls.
 */
export async function tryTaughtTaskRoutine(
  ctx: ToolContext,
  agent: Agent,
  brief: RoutineBrief,
  deps?: TaughtTaskDeps,
): Promise<{ record: string } | null> {
  const binding = brief.taughtTask;
  if (!binding || !deps) return null;

  const outcome = await runTaughtTask(deps, {
    orgId: ctx.orgId,
    slugOrId: binding.taskId,
    triggeredBy: "routine",
    agentId: agent.id,
    inputs: binding.inputs ?? {},
    channelId: brief.deliverTo.channelId,
    threadId: brief.deliverTo.threadId,
    signal: ctx.signal,
  });

  const firing = and(
    eq(routineRuns.orgId, ctx.orgId),
    eq(routineRuns.routineId, brief.routineId),
    eq(routineRuns.id, brief.routineRunId),
    eq(routineRuns.agentRunId, ctx.runId),
  );

  await ctx.db.transaction(async (tx) => {
    await tx
      .update(routineRuns)
      .set({
        brain: "script",
        status: outcome.run.status === "ok" ? "reported" : "failed",
        summary: outcome.text.slice(0, 500),
        ...(outcome.run.messageId ? { messageId: outcome.run.messageId } : {}),
        ...(outcome.run.status !== "ok" ? { code: outcome.run.stoppedReason ?? "failed" } : {}),
        finishedAt: new Date(),
      })
      .where(firing);
    await addRunStep(tx, { id: ctx.runId, orgId: ctx.orgId }, "context", {
      taughtTask: {
        taskId: outcome.run.taskId,
        slug: outcome.run.slug,
        status: outcome.run.status,
        submitted: outcome.run.submitted,
        ...(outcome.run.stoppedReason ? { stoppedReason: outcome.run.stoppedReason } : {}),
        ...(outcome.run.stoppedField ? { stoppedField: outcome.run.stoppedField } : {}),
      },
    });
  });

  return { record: outcome.text };
}
