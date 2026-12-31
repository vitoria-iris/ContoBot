import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { approvalInList } from "@contobot/client/lib/approval-in-list";
import { approvalLeaves, approvalRisk } from "@contobot/client/lib/approval-kind";
import { decideOnce } from "../../src/features/approvals/decide-once";
import { APPROVAL_LOOKS } from "./waiting-rows.fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");
const rows = src("features/activity/WaitingRows.tsx");

/** The branch of the row's foot that starts at `from`, up to the next one. */
const branch = (from: string, to: string) => rows.slice(rows.indexOf(from), rows.indexOf(to, rows.indexOf(from)));

describe("what waits, settled on its list (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30)", () => {
  test("a high-risk request is never approved from the list: its row only opens it, to be held there", () => {
    for (const [what, request] of Object.entries(APPROVAL_LOOKS.opens))
      expect([what, approvalInList(request)]).toEqual([what, "open"]);
    const open = branch('} else if (place === "open") {', "} else {");
    expect(open).toContain("router.push(`/approval/${a.id}`)");
    expect(open).not.toContain("approve(");
    // The one place the list approves from is the common request's.
    expect(rows.match(/approve\(/g)?.length).toBe(1);
    expect(rows.slice(rows.indexOf("approve()") - 700, rows.indexOf("approve()"))).toContain("} else {");
    // An access's level is chosen on that screen, and stays put while the decision is under way.
    expect(src("features/approvals/ApprovalSheet.tsx")).toContain(
      "<ApprovalAccess approval={a} disabled={decide.pending} />",
    );
    // Held, never tapped, on the request's own screen.
    expect(src("features/approvals/ApprovalSheet.tsx")).toContain('onConfirm={() => void done("approve", always)}');
  });

  test("what leaves the company says so on its row, with See alone, in both lists", () => {
    const { publish, connector } = APPROVAL_LOOKS.opens;
    for (const a of [publish, connector])
      expect([approvalRisk(a), approvalLeaves(a), approvalInList(a)]).toEqual(["normal", true, "open"]);
    expect(rows).toContain("{ended ? null : <ApprovalWarningLine approval={a} />}");
    const open = branch('} else if (place === "open") {', "} else {");
    expect(open.match(/<Button/g)?.length).toBe(1);
    expect(src("features/activity/ActivityScreen.tsx")).toContain(
      '(approvalInList(request, { onCard }) !== "open" || approvalLeaves(request))',
    );
  });

  test("a common one is approved or refused there, and refusing never leaves the list", () => {
    expect(approvalInList(APPROVAL_LOOKS.common)).toBe("here");
    expect(rows).toContain("useRefuseApproval(a, undefined, sheet)");
  });

  test("who may not decide, and a decided or expired one, get no button", () => {
    expect(approvalInList({ ...APPROVAL_LOOKS.common, canDecide: false })).toBe("waits");
    expect(approvalInList({ ...APPROVAL_LOOKS.common, status: "approved" })).toBe("ended");
    expect(branch("  if (ended) {\n    foot", '} else if (place === "waits")')).not.toContain("<Button");
    expect(branch('} else if (place === "waits")', '} else if (place === "open")')).not.toContain("<Button");
  });

  test("a question is the conversation's own card, with its reason", () => {
    expect(rows).toContain("<QuestionCard");
    expect(rows).toContain("why={question.why}");
    // Where it can't be read, the row that opens the conversation.
    expect(rows).toContain("if (!question) return children;");
  });

  test("a second tap sends nothing while the first is under way, whatever screen it is on", async () => {
    let sent = 0;
    let finish = () => {};
    const send = () => {
      sent++;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    };
    const first = decideOnce("ap-1", send);
    expect(await decideOnce("ap-1", send)).toEqual({ went: "busy" });
    finish();
    expect(await first).toEqual({ went: "sent" });
    expect(sent).toBe(1);
  });

  test("decided by someone else says it is over; no connection leaves it waiting, to try again", async () => {
    expect(await decideOnce("ap-2", () => Promise.reject({ status: 409 }))).toEqual({ went: "over" });
    expect(await decideOnce("ap-2", () => Promise.reject({ status: 409, code: "conflict" }))).toEqual({ went: "over" });
    // An access level no longer offered (docs/adr/doug-0244-access-request-level.md) decides nothing: it says so.
    const level = { status: 409, code: "approval.access_unavailable" };
    expect(await decideOnce("ap-2", () => Promise.reject(level))).toEqual({ went: "failed", error: level });
    const offline = new TypeError("Network request failed");
    expect(await decideOnce("ap-2", () => Promise.reject(offline))).toEqual({ went: "failed", error: offline });
    expect(await decideOnce("ap-2", () => Promise.resolve())).toEqual({ went: "sent" });
  });
});

describe("New conversation and creating an agent", () => {
  test("Conversas opens New from its title's main button, for everyone", () => {
    const chats = src("features/chats/ChatsScreen.tsx");
    const at = chats.indexOf('label: t("places.clean.newChat")');
    expect(at).toBeGreaterThan(0);
    expect(chats.slice(at, at + 160)).toContain('router.push("/new")');
  });

  test("in New a tap on someone opens the conversation ready to type, and a new group stands over them", () => {
    const screen = src("features/new/NewScreen.tsx");
    expect(screen.match(/\{ compose: true, replace: true \}/g)?.length).toBe(2);
    const group = screen.indexOf('t("lab.newGroup")');
    expect(group).toBeGreaterThan(0);
    expect(group).toBeLessThan(screen.indexOf('t("mobile.find.agents")'));
    expect(screen.indexOf("<CreateList")).toBeGreaterThan(screen.indexOf('t("mobile.new.people")'));
  });

  test("creating an agent asks the right hand first, then the form; with none to ask, the form at once", () => {
    const create = src("features/agents/elsewhere.ts");
    const fn = create.slice(create.indexOf("export function useCreateAgent"));
    expect(fn).toContain("if (!name) return fill();");
    expect(fn).toContain("mayAsk(org, doug)");
    expect(fn).toContain('t("issues.askButton"');
    expect(fn.indexOf('t("issues.askButton"')).toBeLessThan(fn.indexOf('t("newAgent.fillMyself")'));
  });

  test("the form keeps what was typed when creating fails, and opens the agent's page when it works", () => {
    const form = src("features/agents/AgentNewScreen.tsx");
    const submit = form.slice(form.indexOf("const submit = async"), form.indexOf("const shownName"));
    expect(submit).toContain("router.replace(`/agent/${created.id}`)");
    const failed = submit.slice(submit.indexOf("} catch (error)"));
    expect(failed).toContain("failed(error)");
    expect(failed).not.toMatch(/router|goBack|setName|setRole|setInstructions/);
  });
});

test("the list of conversations, on a phone or as an iPad's left pane, opens what waits and never decides it", () => {
  const src = (f: string) => readFileSync(new URL(`../../src/features/${f}`, import.meta.url), "utf8");
  // The band over the list opens the page of decisions, and a row's button ("Publicar ↗") opens its request.
  expect(src("chats/DecisionsBand.tsx")).toContain("onPress={() => router.push(NOTICES_ROUTE)}");
  expect(src("chats/ConversationRowView.tsx")).toContain("status.href ? router.push(status.href) : open()");
  for (const f of ["ChatsScreen", "DecisionsBand", "ConversationRowView", "TodayStrip"])
    expect(src(`chats/${f}.tsx`)).not.toMatch(/useDecideApprovals?|useApproveNow/);
});
