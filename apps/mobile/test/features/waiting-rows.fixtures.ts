import type { Approval } from "@contobot/client";

const request = (over: Partial<Approval> = {}) =>
  ({
    id: "ap",
    status: "pending",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    canDecide: true,
    tool: "update_page",
    scope: "notion:write",
    params: {},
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
    access: request({ tool: "request_permission", scope: "notion:read" }),
  },
};
