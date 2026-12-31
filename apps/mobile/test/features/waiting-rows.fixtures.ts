import type { Approval } from "@contobot/client";

const request = (over: Partial<Approval> = {}) =>
  ({
    id: "ap",
    status: "pending",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    canDecide: true,
    tool: "create_issue",
    scope: "issues:write",
    params: {},
    leavesCompany: false,
    ...over,
  }) as Approval;

/** A request the list decides, and the kinds it only opens. */
export const APPROVAL_LOOKS = {
  common: request(),
  opens: {
    deploy: request({ tool: "deploy_site", scope: "vercel:write" }),
    delete: request({ tool: "delete_file", scope: "drive:write" }),
    send: request({ tool: "send_email", scope: "gmail:write" }),
    spend: request({ tool: "meta_ads_set_budget", scope: "ads:spend" }),
    // Leaves the company at a normal risk.
    publish: request({ tool: "instagram_post", scope: "instagram:publish" }),
    // A connector's write whose name says nothing of a send, and what the server can't tell.
    connector: request({ tool: "crm_add_note", scope: "custom:c1:write", connector: "custom:c1", leavesCompany: true }),
    command: request({ tool: "run_code", scope: "sandbox:run", leavesCompany: null }),
    access: request({ tool: "request_permission", scope: "notion:read" }),
  },
};
