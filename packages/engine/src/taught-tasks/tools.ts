import { BROWSER_SCOPE } from "../browser/types";
import { grantedScopeKeys, isAllowed, toolAccess } from "../tools/scopes";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { listTaughtTasks, runTaughtTask, type TaughtTaskDeps } from "./service";

/**
 * Built-in agent tools for taught browser tasks:
 * - `task_list`: lists tasks recorded by people in the agent's browser.
 * - `task_run`: replays a taught task deterministically with other values and ZERO model calls.
 */
export function createTaughtTasksToolSource(deps: TaughtTaskDeps): ToolSource {
  const definitions: ToolDefinition[] = [
    {
      name: "task_list",
      description:
        "List taught browser tasks (recorded once by a person by field name) that can be replayed with task_run without model calls.",
      scope: BROWSER_SCOPE,
      inputSchema: {
        type: "object",
        properties: {
          agent_only: {
            type: "boolean",
            description: "Only list tasks recorded on this agent's browser (default false).",
          },
        },
        additionalProperties: false,
      },
      async execute(input, ctx): Promise<ToolOutput> {
        const tasks = await listTaughtTasks(deps.db, null, ctx.orgId, {
          agentId: input.agent_only === true ? ctx.agentId : undefined,
        });
        if (tasks.length === 0) {
          return { content: "No taught browser tasks are saved in this workspace yet." };
        }
        const lines = tasks.map((t) => {
          const vars =
            t.inputs.length > 0
              ? ` | inputs: ${t.inputs.map((i) => `${i.name}${i.kind === "secret" ? " (secret)" : ""}`).join(", ")}`
              : " | inputs: none";
          const desc = t.description ? ` — ${t.description}` : "";
          return `- ${t.slug} (${t.name}${desc}; ${t.steps.length} steps${vars})`;
        });
        return {
          content: `Taught browser tasks:\n${lines.join("\n")}`,
          data: {
            tasks: tasks.map((t) => ({
              id: t.id,
              slug: t.slug,
              name: t.name,
              steps: t.steps.length,
              inputs: t.inputs.map((i) => ({ name: i.name, label: i.label, kind: i.kind, required: i.required })),
            })),
          },
        };
      },
    },
    {
      name: "task_run",
      description:
        "Replay a taught browser task by slug with new input values and zero extra model calls. Stops on the first step the page refuses or if a field was renamed (naming the field and stating whether anything was submitted). Never sends a form unless a submit step was explicitly recorded.",
      scope: BROWSER_SCOPE,
      inputSchema: {
        type: "object",
        properties: {
          slug: {
            type: "string",
            description: "The taught task slug (from task_list).",
            maxLength: 64,
          },
          inputs: {
            type: "object",
            description: "Variable values keyed by input name.",
            additionalProperties: { type: ["string", "boolean"] },
          },
          post_to_chat: {
            type: "boolean",
            description: "Also post the line-by-line summary card directly to this conversation (default false).",
          },
        },
        required: ["slug"],
        additionalProperties: false,
      },
      async execute(input, ctx: ToolContext): Promise<ToolOutput> {
        const slug = typeof input.slug === "string" ? input.slug.trim() : "";
        if (!slug) return { content: "Provide the taught task `slug`.", isError: true };
        const rawInputs =
          input.inputs && typeof input.inputs === "object" && !Array.isArray(input.inputs)
            ? (input.inputs as Record<string, string | boolean>)
            : {};
        try {
          const outcome = await runTaughtTask(deps, {
            orgId: ctx.orgId,
            slugOrId: slug,
            triggeredBy: "agent",
            agentId: ctx.agentId,
            inputs: rawInputs,
            channelId: input.post_to_chat === true ? ctx.channelId : null,
            threadId: input.post_to_chat === true ? (ctx.threadRootId ?? null) : null,
            signal: ctx.signal,
          });
          return {
            content: outcome.text,
            isError: outcome.run.status !== "ok",
            data: {
              taughtTaskRun: {
                runId: outcome.run.id,
                taskId: outcome.run.taskId,
                slug: outcome.run.slug,
                name: outcome.run.name,
                status: outcome.run.status,
                submitted: outcome.run.submitted,
                stoppedReason: outcome.run.stoppedReason,
                stoppedField: outcome.run.stoppedField,
                stoppedStepIndex: outcome.run.stoppedStepIndex,
                pageReason: outcome.run.pageReason,
                summaryLines: outcome.run.summaryLines,
                durationMs: outcome.run.durationMs,
              },
            },
          };
        } catch (error) {
          return {
            content: error instanceof Error ? error.message : String(error),
            isError: true,
          };
        }
      },
    },
  ];

  return {
    name: "taught-tasks",
    loadPart: "computer",
    async tools(ctx) {
      const granted = await grantedScopeKeys(ctx.db, ctx.orgId, ctx.agentId);
      if (!isAllowed(toolAccess(granted, { name: "task_run", scope: BROWSER_SCOPE }))) return [];
      return definitions;
    },
  };
}
