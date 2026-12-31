import type { schema } from "@contobot/db";
import { COMPOSIO_ANY_ACTION } from "./connectors/custom";
import { readsSqlOnly } from "./tools/gateway";
import { toolKind } from "./tools/run-policy";

type Approval = typeof schema.approvals.$inferSelect;

/** The app's own tools that reach someone outside: a message, a call, an invitation, a client's page, a public place. */
const REACHES_OUT = new Set([
  "whatsapp_send",
  "whatsapp_send_poll",
  "phone_call",
  "meeting_join",
  "meeting_schedule",
  "meeting_reschedule",
  "meeting_cancel",
  "propose_event",
  "send_for_approval",
  "send_new_version",
  "edit_portal_post",
  "delete_portal_post",
  "send_feedback",
  "contact_support",
  "publish_bot_to_marketplace",
  "publish_skill_to_marketplace",
]);

/** The app's own tools that speak or act elsewhere (`toolKind`), and only inside the workspace. */
const STAYS_IN = new Set([
  "post_message",
  "send_dm",
  "ask_agent",
  "tell_agent",
  "interrupt_agent",
  "retry_thread",
  "schedule_reminder",
  "schedule_once",
  "cancel_reminder",
  "create_routine",
  "update_routine",
  "delete_routine",
  "run_routine_now",
  "add_agent_to_channel",
  "create_channel",
  "request_secret",
  "request_permission",
  "request_connection",
  "request_settings_change",
  "request_folder_access",
]);

/** Work whose reach is in what it runs (a command, a page's button, an app's screen), which the request can't prove. */
const OPEN_AREAS = new Set(["code", "browser", "desktop"]);

const isReadScope = (scope: string) => /[:.]read$/.test(scope);

/**
 * Whether what a request does leaves the company (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30b), by where
 * its tool comes from and the level it is classified at, never by a word of its name:
 * - through a connection (a catalog connector, a custom server, a mailbox, a database) it leaves unless its level is
 *   read, or it is SQL proved read-only when it asked. One with no level, or that runs whatever its input says, leaves;
 * - one of the app's own stays, except the ones that reach someone outside (`REACHES_OUT`);
 * - null: nothing here can tell (a command, a browser, a request in the agent's own words, a tool this table doesn't
 *   know). The apps treat it as one to be seen first, and claim nothing about it.
 */
export function leavesCompany(
  a: Pick<Approval, "tool" | "scope" | "connectionId"> & Partial<Pick<Approval, "approveAlways">>,
): boolean | null {
  if (a.connectionId) {
    if (readsSqlOnly({ approveAlways: a.approveAlways ?? null })) return false;
    return !isReadScope(a.scope) || [...COMPOSIO_ANY_ACTION].some((name) => a.tool.endsWith(name));
  }
  if (REACHES_OUT.has(a.tool)) return true;
  // In the agent's own words (its own and a mission's): what is approved is a sentence, and what follows is not known.
  if (a.tool === "request_approval") return null;
  const what = toolKind({ name: a.tool, scope: a.scope, sensitive: true });
  switch (what.kind) {
    case "internal":
      return OPEN_AREAS.has(what.area) ? null : false;
    case "elsewhere":
      return STAYS_IN.has(a.tool) ? false : null;
    case "external":
    case "unknown":
    case "computer":
    case "mission":
      return null;
    default:
      return false;
  }
}
