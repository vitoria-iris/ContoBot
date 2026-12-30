import type { Approval } from "../api/types";
import { pendingDraftEdits } from "./approval-draft";
import { approvalRisk, approvalTraits } from "./approval-kind";
import { approvalWarning } from "./approval-review";

/**
 * What a list of what waits may do with a request on its row (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30),
 * the same on the web and the phone:
 * - `here`: a common one, approved or refused on the row;
 * - `open`: it is seen on its own screen or card before it is decided, where a high-risk one is held. So is all that
 *   leaves the company, whatever its risk;
 * - `waits`: someone else decides it, so the row only says who;
 * - `ended`: decided or past its deadline, so the row says how it ended.
 */
export type ApprovalInList = "here" | "open" | "waits" | "ended";

/** An approval that spends money (ads, a payment, a budget). */
export const approvalSpends = (a: { scope?: string | null; tool?: string | null } | null | undefined) =>
  /spend|pay|charge|budget|billing/i.test(`${a?.scope ?? ""} ${a?.tool ?? ""}`);

/** What leaves the company (its warning, `approvalWarning`): never approved from a list, at a normal risk too. */
export const approvalLeaves = (a: Pick<Approval, "tool" | "scope" | "params">) =>
  approvalTraits(a).includes("external");

/** The built-in tool that asks for an access: what it gives is read, and its level chosen, where it opens. */
const ACCESS_TOOL = "request_permission";

/** What no list approves, at any width nor several at once: what leaves the company, and an access (its level is chosen). */
export const approvalSeenFirst = (a: Pick<Approval, "tool" | "scope" | "params">) =>
  approvalLeaves(a) || a.tool === ACCESS_TOOL;

export function approvalInList(
  a: Pick<Approval, "id" | "status" | "expiresAt" | "canDecide" | "tool" | "scope" | "params" | "post">,
  { onCard = 1, now = Date.now() }: { onCard?: number; now?: number } = {},
): ApprovalInList {
  if (a.status !== "pending" || new Date(a.expiresAt).getTime() <= now) return "ended";
  if (!a.canDecide) return "waits";
  const seenFirst =
    approvalRisk(a) === "high" ||
    approvalWarning(a)?.warning === "production" ||
    approvalSeenFirst(a) ||
    approvalSpends(a) ||
    // A post shows as it goes out, and words the person changed go with the approval: neither fits a row.
    Boolean(a.post) ||
    Boolean(pendingDraftEdits(a.id)) ||
    // Several on one card are told apart there.
    onCard > 1;
  return seenFirst ? "open" : "here";
}
