import { expect, test } from "bun:test";
import { LOCALES } from "../src/locale";
import { marketplaceLabels } from "../src/marketplace";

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
