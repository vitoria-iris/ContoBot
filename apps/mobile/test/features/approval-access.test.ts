import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ptBR } from "@contobot/i18n/pt-BR";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");

/** docs/adr/doug-0244-access-request-level.md, the same choice as the web's card (`approval-access.test.tsx` there). */
test("every place of the phone that shows an access request in full offers its level over its buttons", () => {
  const cards = src("chat/cards.tsx");
  const item = cards.slice(cards.indexOf("function ApprovalGroupItem("), cards.indexOf("function ApprovalAsk("));
  const one = cards.slice(cards.indexOf("function ApprovalAsk("), cards.indexOf("// ── Question"));
  for (const part of [item, one, src("approvals/ApprovalSheet.tsx")]) {
    expect(part).toContain("<ApprovalAccess approval={a}");
    expect(part.indexOf("<ApprovalAccess")).toBeLessThan(part.lastIndexOf('"mobile.approval.refuse"'));
  }
});

test("the choice is the shared one: the system's segmented control, what each level does, and an honest line without one", () => {
  const access = src("approvals/ApprovalAccess.tsx");
  expect(access).toContain("accessOffer(approval)");
  expect(access).toContain("useApprovalAccess(approval)");
  expect(access).toMatch(/<Segmented\s+wide\b/);
  // Two short labels: each fits half of a 320 screen's card.
  for (const label of [ptBR.approval.access.read, ptBR.approval.access.write]) expect(label.length).toBeLessThan(16);
});
