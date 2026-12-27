import { expect, test } from "bun:test";
import {
  AGENT_NOTICE_LEVELS,
  agentNoticesOf,
  noticeLevelOf,
  noticesAt,
  withAgentNotices,
} from "../src/lib/agent-notices";

test("each level is its two choices and back", () => {
  for (const level of AGENT_NOTICE_LEVELS) expect(noticeLevelOf(noticesAt(level))).toBe(level);
});

test("one agent changed keeps its place and the other choice; back to everything, it leaves", () => {
  const list = withAgentNotices(withAgentNotices([], "a", { messages: false }), "b", { approvals: false });
  expect(agentNoticesOf(list, "a")).toEqual({ messages: false, approvals: true });
  expect(agentNoticesOf(list, "z")).toEqual({ messages: true, approvals: true });
  expect(withAgentNotices(list, "a", { approvals: false })).toEqual([
    { id: "a", messages: false, approvals: false },
    { id: "b", messages: true, approvals: false },
  ]);
  expect(withAgentNotices(list, "a", { messages: true }).map((a) => a.id)).toEqual(["b"]);
});
