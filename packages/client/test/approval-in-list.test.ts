import { describe, expect, test } from "bun:test";
import type { Approval } from "../src/api/types";
import { approvalInList, approvalLeaves, approvalSeenFirst } from "../src/lib/approval-in-list";
import { approvalRisk } from "../src/lib/approval-kind";
import { approvalWarning } from "../src/lib/approval-review";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const request = (over: Partial<Approval> = {}) =>
  ({
    id: "ap-1",
    status: "pending",
    expiresAt: "2026-12-30T18:00:00Z",
    canDecide: true,
    tool: "update_page",
    scope: "notion:write",
    params: {},
    ...over,
  }) as Approval;
const where = (over: Partial<Approval> = {}, onCard?: number) =>
  approvalInList(request(over), { now: NOW, ...(onCard ? { onCard } : {}) });

describe("what a list may do with a request", () => {
  test("a common one is decided on its row", () => {
    expect(where()).toBe("here");
    expect(where({ tool: "merge_pull_request", scope: "github:write" })).toBe("here");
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
