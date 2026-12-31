import { describe, expect, test } from "bun:test";
import { COMPOSIO_EXECUTOR, SQL_READS } from "../src";
import { leavesCompany } from "../src/approval-leaves";
import { approvalView } from "../src/approvals";

const CONNECTION = "00000000-0000-4000-8000-00000000c001";
const through = (tool: string, scope: string, over: Record<string, unknown> = {}) =>
  leavesCompany({ tool, scope, connectionId: CONNECTION, ...over });
const ours = (tool: string, scope = "") => leavesCompany({ tool, scope, connectionId: null });

describe("what leaves the company (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30b)", () => {
  test("a connection's tool leaves by its level, whatever its name says", () => {
    for (const [tool, scope] of [
      ["crm_add_note", `custom:${CONNECTION}:write`],
      ["crm_new_entry", `custom:${CONNECTION}:approval`],
      ["linear_create_issue", "linear:issues.write"],
      ["open_pull_request", "github:pr.write"],
      ["mail_work_draft", "mail:draft"],
      // No level this server knows.
      ["crm_do", ""],
      ["crm_do", "crm"],
    ] as const)
      expect([tool, through(tool, scope)]).toEqual([tool, true]);
  });

  test("one that reads stays, and so does SQL proved read-only", () => {
    expect(through("crm_list_notes", `custom:${CONNECTION}:read`)).toBe(false);
    expect(through("github_get_file", "github:repo.read")).toBe(false);
    expect(through(`acme_${COMPOSIO_EXECUTOR}`, `custom:${CONNECTION}:read`)).toBe(false);
    const sql = `custom:${CONNECTION}:write`;
    const proved = { approveAlways: { tool: "execute_sql", actions: [`${SQL_READS}project_id=abc`] } };
    expect([through("db_execute_sql", sql), through("db_execute_sql", sql, proved)]).toEqual([true, false]);
    // It runs whatever its input says: its level proves nothing.
    expect(through("acme_COMPOSIO_REMOTE_WORKBENCH", `custom:${CONNECTION}:read`)).toBe(true);
  });

  test("the app's own stay, except the ones that reach someone outside", () => {
    for (const [tool, scope] of [
      ["create_issue", "issues:write"],
      ["save_board_card", ""],
      ["create_routine", ""],
      ["post_message", ""],
      ["request_permission", ""],
      ["archive_review", ""],
      ["generate_image", ""],
      ["search_files", "drive:read"],
    ] as const)
      expect([tool, ours(tool, scope)]).toEqual([tool, false]);
    for (const tool of ["whatsapp_send", "phone_call", "send_for_approval", "contact_support"])
      expect([tool, ours(tool)]).toEqual([tool, true]);
    expect(ours("meeting_schedule", "calendar:write")).toBe(true);
  });

  test("a command, a browser, words of the agent's own and an unknown tool are not told", () => {
    for (const [tool, scope] of [
      ["run_code", "sandbox:run"],
      ["permission_prompt", ""],
      ["browser_click", "browser:use"],
      ["browser_captcha", "browser:use"],
      ["desktop_do", "desktop:use"],
      ["mac_applescript", "sandbox:run"],
      ["request_approval", ""],
      ["request_approval", "mission:run"],
      ["a_tool_of_tomorrow", "tomorrow:write"],
    ] as const)
      expect([tool, ours(tool, scope)]).toEqual([tool, null]);
  });

  test("the apps read it on the request", () => {
    const row = {
      id: "a",
      tool: "crm_add_note",
      scope: `custom:${CONNECTION}:write`,
      connectionId: CONNECTION,
      params: {},
      title: "CRM: add_note",
      why: "",
      status: "pending",
      expiresAt: new Date(),
      createdAt: new Date(),
    } as unknown as Parameters<typeof approvalView>[0];
    expect(approvalView(row).leavesCompany).toBe(true);
    expect(
      approvalView({ ...row, tool: "create_issue", scope: "issues:write", connectionId: null }).leavesCompany,
    ).toBe(false);
  });
});
