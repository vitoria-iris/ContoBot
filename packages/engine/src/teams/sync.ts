import { and, type Database, eq, schema } from "@contobot/db";
import { enqueue } from "../outbox";

const { teamsBots } = schema;

export const TEAMS_SYNC_PROFILE_JOB = "teams.sync_bot_profile";

/** The agent's name or photo changed: its bot in Teams, when it has one, takes it too (`syncAgentTeamsBotProfile`). */
export async function syncTeamsBotOf(db: Database, orgId: string, agentId: string) {
  const [bot] = await db
    .select({ id: teamsBots.id })
    .from(teamsBots)
    .where(and(eq(teamsBots.orgId, orgId), eq(teamsBots.agentId, agentId), eq(teamsBots.status, "active")))
    .limit(1);
  if (bot) await enqueue(db, { orgId, kind: TEAMS_SYNC_PROFILE_JOB, payload: { agentId } });
}
