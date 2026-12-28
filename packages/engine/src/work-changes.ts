import { isUuid } from "@contobot/adapters";
import { isSecretRead } from "@contobot/adapters/command-policy";
import { and, asc, type Executor, eq, inArray, isNull, or, schema, sql } from "@contobot/db";
import { can, getMembership } from "./organizations";
import type { ComputerHandle } from "./sandbox";
import { redactCredentials, scrubSignIns } from "./tool-detail";
import type { ToolContext } from "./tools/types";

const { agentWorks, agentRuns, agentRunSteps, runFileChanges, artifacts, artifactVersions } = schema;
const safePath = (path: string) =>
  path.length <= 200 &&
  !isSecretRead(path) &&
  /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(path) &&
  !path.includes("..") &&
  !/(^|\/)\.|secret|credential|password|token|\.pem$|\.key$|\.env/i.test(path);
const clean = (text: string) => scrubSignIns(redactCredentials(text), "••••").text;
const limit = 16384;
export async function saveChange(
  ctx: Pick<ToolContext, "orgId" | "runId"> & { db: Executor },
  path: string,
  before: string,
  after: string,
) {
  if (
    !safePath(path) ||
    before === after ||
    [before, after].some(
      (s) =>
        s.length > limit ||
        s.includes("\0") ||
        s.includes("\uFFFD") ||
        s.split("\n").length > 400 ||
        /PRIVATE KEY|(?:password|secret|api[_-]?key|token)["']?\s*[:=]/i.test(s),
    )
  )
    return;
  await ctx.db
    .insert(runFileChanges)
    .values({ orgId: ctx.orgId, runId: ctx.runId, path, before: clean(before), after: clean(after) });
}

// Fixed Git commands only. Never interpolate a shell argument from a tool input.
async function git(c: ComputerHandle, args: string) {
  const r = await c.provider.exec(c.id, { command: `git -c core.fsmonitor=false ${args}`, timeoutSeconds: 3 });
  if (r.exitCode !== 0 || r.timedOut || r.stdout.length > limit) throw new Error("Git snapshot unavailable");
  return r.stdout;
}
const names = async (c: ComputerHandle, base: string) =>
  (
    (await git(c, `diff --no-ext-diff --no-textconv --relative --name-only --no-renames ${base} -- .`)) +
    "\n" +
    (await git(c, "ls-files --others --exclude-standard -- ."))
  )
    .split("\n")
    .filter(safePath);
export async function gitBaseline(c: ComputerHandle) {
  const base = (await git(c, "rev-parse --verify HEAD")).trim();
  if (!/^[a-f0-9]{40,64}$/.test(base)) return null;
  return { base, dirty: new Set(await names(c, base)) };
}
export async function captureGit(
  ctx: ToolContext,
  c: ComputerHandle,
  start: NonNullable<Awaited<ReturnType<typeof gitBaseline>>>,
  guard: (path: string) => Promise<void>,
) {
  for (const path of (await names(c, start.base)).filter((p) => !start.dirty.has(p)).slice(0, 8)) {
    try {
      await guard(path);
      const exists = await git(c, `ls-tree --name-only ${start.base} -- ${path}`);
      const before = exists ? await git(c, `show --no-textconv ${start.base}:./${path}`) : "";
      const data = await c.provider.readFile(c.id, path);
      if (data && data.length > limit) continue;
      await saveChange(ctx, path, before, data ? new TextDecoder("utf-8", { fatal: true }).decode(data) : "");
    } catch {
      /* An inaccessible or binary file never fails the command. */
    }
  }
}

export async function workChanges(db: Executor, userId: string, orgId: string, id: string, summary = false) {
  if (!isUuid(id) || !isUuid(orgId)) return null;
  const member = await getMembership(db, userId, orgId);
  if (!member) return null;
  const [work] = await db
    .select()
    .from(agentWorks)
    .where(and(eq(agentWorks.orgId, orgId), eq(agentWorks.id, id)));
  if (!work || (work.requestedByUserId !== userId && !can(member, "administrator"))) return null;
  const runs = db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.workId, id)));
  const files = await db
    .select()
    .from(runFileChanges)
    .where(and(eq(runFileChanges.orgId, orgId), inArray(runFileChanges.runId, runs)))
    .orderBy(runFileChanges.id)
    .limit(summary ? 1 : 24);
  const images = await db
    .select({ id: artifacts.id, title: artifacts.title, version: artifactVersions.version })
    .from(artifactVersions)
    .innerJoin(artifacts, eq(artifacts.id, artifactVersions.artifactId))
    .where(
      and(
        eq(artifacts.orgId, orgId),
        eq(artifactVersions.orgId, orgId),
        inArray(artifactVersions.runId, runs),
        sql`${artifactVersions.contentType} like 'image/%'`,
        isNull(artifacts.deletedAt),
        eq(artifacts.inDrive, true),
        or(isNull(artifacts.channelId), eq(artifacts.channelId, work.channelId)),
      ),
    )
    .orderBy(artifactVersions.id)
    .limit(summary ? 1 : 40);
  const available = !!(files.length || images.length);
  if (summary || !available) return { available, files: [], images: [], stages: [] };
  const s = agentRunSteps;
  const steps = await db
    .select({
      run: s.runId,
      kind: s.kind,
      at: s.createdAt,
      call: sql<string>`${s.data}->>'toolUseId'`,
      name: sql<string>`${s.data}->>'name'`,
    })
    .from(s)
    .where(and(eq(s.orgId, orgId), inArray(s.runId, runs), inArray(s.kind, ["tool_call", "tool_result"])))
    .orderBy(asc(s.runId), asc(s.seq))
    .limit(1000);
  const tasks = schema.machineTasks;
  const completed = await db
    .select({ id: tasks.id, title: tasks.title, seconds: tasks.seconds })
    .from(tasks)
    .where(and(eq(tasks.orgId, orgId), inArray(tasks.runId, runs)))
    .orderBy(tasks.startedAt)
    .limit(100);
  const starts = new Map<string, (typeof steps)[number]>();
  const stages: { id: string; name: string; ms: number }[] = [];
  for (const step of steps) {
    if (!step.call) continue;
    const key = `${step.run}:${step.call}`;
    if (step.kind === "tool_call") {
      starts.set(key, step);
      continue;
    }
    const start = starts.get(key);
    if (!start?.name) continue;
    starts.delete(key);
    stages.push({
      id: key,
      name: clean(start.name).slice(0, 80),
      ms: Math.max(0, step.at.getTime() - start.at.getTime()),
    });
  }
  for (const task of completed) {
    if (task.seconds !== null)
      stages.push({ id: task.id, name: clean(task.title).slice(0, 120), ms: task.seconds * 1000 });
  }
  return {
    available,
    files: files.map(({ id, path, before, after }) => ({ id, path, before, after })),
    images,
    stages,
  };
}
