import { expect, test } from "bun:test";
import { LOCALES } from "../src/locale";
import { marketplaceLabels } from "../src/marketplace";
import { marketplaceReviewOf, marketplaceReviewWords } from "../src/marketplace-review";

test("every language has every label of its own, the suggested AI's included", () => {
  const en = marketplaceLabels("en");
  for (const { code } of LOCALES) {
    const l = marketplaceLabels(code);
    for (const [key, value] of Object.entries(l)) {
      const said = typeof value === "function" ? value("X") : value;
      expect([code, key, Boolean(said?.trim())]).toEqual([code, key, true]);
      expect([code, key, /[;—]/.test(said)]).toEqual([code, key, false]);
    }
    if (!code.startsWith("en")) expect([code, l.suggestedNote === en.suggestedNote]).toEqual([code, false]);
  }
});

test("every language says what the review means before sending, and how it stands after", () => {
  const all = (code: string) => {
    const w = marketplaceReviewWords(code);
    return {
      ...w,
      notice: `${w.notice("bot", "Ana $& Lia")} ${w.notice("skill", "Ana $& Lia")}`,
      newer: w.newer(3),
      reason: w.reason("50% #1"),
      sent: w.sent("Ana"),
      live: w.live("Ana"),
      unsent: w.unsent("#A%", "B"),
    };
  };
  const en = all("en");
  for (const { code } of LOCALES) {
    const w = all(code);
    for (const [key, said] of Object.entries(w)) {
      expect([code, key, Boolean(said.trim()), /[;—]/.test(said)]).toEqual([code, key, true, false]);
      if (!code.startsWith("en")) expect([code, key, said === en[key as keyof typeof en]]).toEqual([code, key, false]);
    }
    expect(w.notice.split("Ana $& Lia")).toHaveLength(3);
    expect([w.newer.includes("3"), w.reason.includes("50% #1"), w.unsent.includes("#A%")]).toEqual([true, true, true]);
  }
});

test("only what can be sent offers it: never sent, a newer version, or declined", () => {
  const w = marketplaceReviewWords("pt-BR");
  const at = (state: string, version = 2, note: string | null = null) =>
    marketplaceReviewOf("pt-BR", { version: 2, feed: { state, version, note } });
  expect(marketplaceReviewOf("pt-BR", { version: 2 })).toEqual({ chip: null, text: w.offer, send: w.send });
  expect(at("approved", 1)).toEqual({ chip: null, text: w.newer(2), send: w.send });
  expect([at("pending").send, at("approved").send]).toEqual([null, null]);
  expect(at("rejected", 2, "Curto")).toEqual({ chip: "Recusado", text: "Motivo: Curto", send: "Enviar de novo" });
});
