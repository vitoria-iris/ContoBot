import type { AgentNotices, NoticePrefs } from "../api/types";

/** What one agent notifies me of (docs/adr/doug-0232-mute-an-agent.md), as the one choice the settings show. */
export const AGENT_NOTICE_LEVELS = ["all", "messages", "approvals", "none"] as const;
export type AgentNoticeLevel = (typeof AGENT_NOTICE_LEVELS)[number];

type Chosen = NonNullable<NoticePrefs["agents"]>;

/** An agent nobody silenced is in no list: it notifies of everything. */
export function agentNoticesOf(agents: Chosen, agentId: string): AgentNotices {
  const { messages = true, approvals = true } = agents.find((a) => a.id === agentId) ?? {};
  return { messages, approvals };
}

export function noticeLevelOf({ messages, approvals }: AgentNotices): AgentNoticeLevel {
  if (messages) return approvals ? "all" : "messages";
  return approvals ? "approvals" : "none";
}

export const noticesAt = (level: AgentNoticeLevel): AgentNotices => ({
  messages: level === "all" || level === "messages",
  approvals: level === "all" || level === "approvals",
});

/** The list with one agent's choice changed, in its place; back to everything, it leaves the list. */
export function withAgentNotices(agents: Chosen, agentId: string, notices: Partial<AgentNotices>): Chosen {
  const next = { id: agentId, ...agentNoticesOf(agents, agentId), ...notices };
  if (next.messages && next.approvals) return agents.filter((a) => a.id !== agentId);
  return agents.some((a) => a.id === agentId) ? agents.map((a) => (a.id === agentId ? next : a)) : [...agents, next];
}
