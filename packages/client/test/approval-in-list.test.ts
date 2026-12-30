import { describe, expect, test } from "bun:test";
import type { Approval } from "../src/api/types";
import { approvalInList, approvalSeenFirst } from "../src/lib/approval-in-list";
import { approvalLeaves, approvalRisk } from "../src/lib/approval-kind";
import { approvalWarning } from "../src/lib/approval-review";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const request = (over: Partial<Approval> = {}) =>
  ({
    id: "ap-1",
    status: "pending",
    expiresAt: "2026-12-30T18:00:00Z",
    canDecide: true,
    tool: "create_issue",
    scope: "issues:write",
    params: {},
    // The app's own tool: the server says it stays in.
    leavesCompany: false,
    ...over,
  }) as Approval;
const where = (over: Partial<Approval> = {}, onCard?: number) =>
  approvalInList(request(over), { now: NOW, ...(onCard ? { onCard } : {}) });

describe("what a list may do with a request", () => {
  test("a common one is decided on its row", () => {
    expect(where()).toBe("here");
    expect(where({ tool: "save_board_card", scope: "" })).toBe("here");
  });

  test("a high-risk one is never approved from the list: it opens, to be held", () => {
    for (const [tool, scope] of [
      ["deploy_site", "vercel:write"],
      ["rollback_release", "vercel:write"],
      ["delete_file", "drive:write"],
      ["send_email", "gmail:write"],
      ["reply", "mail:send"],
    ] as const)
      expect([tool, where({ tool, scope })]).toEqual([tool, "open"]);
    expect(where({ params: { environment: "production" } })).toBe("open");
  });

  test("what leaves the company is seen first at a normal risk too, and an internal one stays on its row", () => {
    for (const [tool, scope] of [
      ["instagram_post", "instagram:publish"],
      ["share_file", "drive:write"],
      ["publish_page", "site:write"],
    ] as const) {
      const a = request({ tool, scope });
      expect([tool, approvalRisk(a), approvalWarning(a)?.warning, approvalLeaves(a)]).toEqual([
        tool,
        "normal",
        "leaves",
        true,
      ]);
      expect([tool, where({ tool, scope })]).toEqual([tool, "open"]);
    }
    expect([approvalLeaves(request()), approvalSeenFirst(request())]).toEqual([false, false]);
    // An access is no exit, and is seen first as one: its level is chosen where it opens.
    const access = request({ tool: "request_permission", scope: "" });
    expect([approvalLeaves(access), approvalSeenFirst(access)]).toEqual([false, true]);
    expect(where()).toBe("here");
  });

  test("a connector's write leaves by its origin, whatever it is called; its reading stays on the row", () => {
    // Names that say nothing of a send: a message, a comment, a post by another word.
    for (const tool of ["chat_create_entry", "crm_add_note", "social_new_item", "github_merge_pull_request"]) {
      const a = request({ tool, scope: "custom:c1:write", connector: "custom:c1", leavesCompany: true });
      expect([tool, approvalRisk(a), approvalLeaves(a), approvalSeenFirst(a)]).toEqual([tool, "normal", true, true]);
      expect(approvalInList(a, { now: NOW })).toBe("open");
    }
    expect(approvalWarning(request({ tool: "crm_add_note", leavesCompany: true }))).toEqual({
      warning: "outside",
      tone: "warn",
    });
    const read = { tool: "crm_list_notes", scope: "custom:c1:read", connector: "custom:c1", leavesCompany: false };
    expect([where(read), approvalWarning(request(read))]).toEqual(["here", null]);
  });

  test("what nobody can tell is seen first, and claims nothing", () => {
    const a = request({ tool: "run_code", scope: "sandbox:run", leavesCompany: null });
    expect([approvalLeaves(a), approvalSeenFirst(a), approvalWarning(a)]).toEqual([false, true, null]);
    expect(approvalInList(a, { now: NOW })).toBe("open");
  });

  test("a server that doesn't say falls on the safe side: only what reads by its scope stays on the row", () => {
    const old = { leavesCompany: undefined };
    const write = request({ ...old, tool: "crm_add_note", scope: "custom:c1:write", connector: "custom:c1" });
    expect([approvalLeaves(write), approvalInList(write, { now: NOW })]).toEqual([true, "open"]);
    // One of the app's own, as far as the request says: seen first, and no claim that it leaves.
    expect([approvalLeaves(request(old)), where(old)]).toEqual([false, "open"]);
    expect(where({ ...old, tool: "crm_list_notes", scope: "custom:c1:read", connector: "custom:c1" })).toBe("here");
    expect(where({ ...old, tool: "list_issues", scope: "issues:read" })).toBe("here");
  });

  test("money, an access, a post and several on one card are seen first", () => {
    expect(where({ tool: "meta_ads_set_budget", scope: "ads:spend" })).toBe("open");
    expect(where({ tool: "request_permission", scope: "notion:read" })).toBe("open");
    expect(where({ post: { text: "Oi" } as unknown as NonNullable<Approval["post"]> })).toBe("open");
    expect(where({}, 2)).toBe("open");
  });

  test("who may not decide only reads who it waits for, whatever the risk", () => {
    expect(where({ canDecide: false })).toBe("waits");
    expect(where({ canDecide: false, tool: "delete_file" })).toBe("waits");
  });

  test("decided by someone else or past its deadline, it offers nothing", () => {
    expect(where({ status: "approved" })).toBe("ended");
    expect(where({ status: "refused" })).toBe("ended");
    expect(where({ expiresAt: "2026-12-30T11:59:59Z" })).toBe("ended");
  });
});
