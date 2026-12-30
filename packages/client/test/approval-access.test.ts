import { afterEach, describe, expect, test } from "bun:test";
import { ptBR } from "@contobot/i18n/pt-BR";
import type { TFunction } from "i18next";
import i18next from "i18next";
import type { Approval, ApprovalAccess } from "../src/api/types";
import { accessOffer, approvalAccess } from "../src/lib/approval-access";
import { approvalLead } from "../src/lib/approval-lead";
import { accessName, approvalTitle, approvalValues } from "../src/lib/approval-words";

/** The level of a connector's access request on its card (docs/adr/doug-0244-access-request-level.md). */

const i18n = i18next.createInstance();
await i18n.init({ lng: "pt-BR", resources: { "pt-BR": { translation: ptBR } }, interpolation: { escapeValue: false } });
const t = i18n.t as unknown as TFunction;

const ask = (access: Partial<ApprovalAccess> | null, extra: Partial<Approval> = {}) =>
  ({
    id: "a1",
    status: "pending",
    canDecide: true,
    access: access && { asked: "write", levels: ["read", "write"], reads: false, connector: "linear", ...access },
    ...extra,
  }) as Approval;

afterEach(() => approvalAccess.clear());

describe("what the card offers", () => {
  test("both levels only where the app separates them; else it says what approving gives", () => {
    expect(accessOffer(ask({}))).toBe("choose");
    expect(accessOffer(ask({ asked: null }))).toBe("choose");
    expect(accessOffer(ask({ levels: ["write"] }))).toBe("only");
    expect(accessOffer(ask({ levels: ["write"], reads: true }))).toBe("adds");
    // Asked to read where only the whole is left: approving gives no more than was asked, so nothing says it does.
    expect(accessOffer(ask({ asked: "read", levels: ["write"] }))).toBeNull();
  });

  test("nothing to who can't decide, once decided, or for any other request", () => {
    expect(accessOffer(ask({}, { canDecide: false }))).toBeNull();
    expect(accessOffer(ask({}, { status: "approved" }))).toBeNull();
    expect(accessOffer(ask(null))).toBeNull();
  });
});

test("only a level other than the one asked goes with the approval", () => {
  const a = ask({});
  approvalAccess.pick(a, "read");
  expect(approvalAccess.get("a1")).toBe("read");
  approvalAccess.pick(a, "write");
  expect(approvalAccess.get("a1")).toBeUndefined();
  // A request from before levels asked for the whole.
  approvalAccess.pick(ask({ asked: null }), "write");
  expect(approvalAccess.get("a1")).toBeUndefined();
  approvalAccess.pick(ask({ asked: null }), "read");
  expect(approvalAccess.get("a1")).toBe("read");
});

test("its title says the level in the reader's words, a request from before says none", () => {
  const row = (title: string, params: Record<string, unknown>) =>
    ({ tool: "request_permission", title, params: { permission: "connector:c1", ...params }, connector: null }) as Pick<
      Approval,
      "tool" | "title" | "params" | "connector"
    >;
  expect(approvalTitle(t, row("Turn on: Linear (read only)", { access: "read" }) as Approval)).toBe(
    "Ligar: Linear (só leitura)",
  );
  expect(approvalTitle(t, row("Turn on: Linear (read and write)", { access: "write" }) as Approval)).toBe(
    "Ligar: Linear (ler e escrever)",
  );
  expect(approvalTitle(t, row("Turn on: Linear", {}) as Approval)).toBe("Ligar: Linear");
  expect(accessName("Turn on: Notes (Acme) (read only)")).toBe("Notes (Acme)");
  const values = approvalValues(row("Turn on: Linear (read only)", { access: "read" }) as Approval, { long: true });
  expect(values).toEqual([]);
  // The why is the reason under it, never the title.
  expect(approvalLead({ tool: "request_permission", why: "Preciso ver as tarefas da semana." })).toBeNull();
});
