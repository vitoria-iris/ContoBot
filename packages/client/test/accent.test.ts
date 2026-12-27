import { describe, expect, test } from "bun:test";
import { ACCENT_TONES, ACCENTS, accentFrom, accentOf, DEFAULT_ACCENT } from "../src/lib/accent";

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const s = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** The stages a highlight's words sit on, and the words that sit on its soft fill (contobot-tokens.css). */
const STAGE = { light: ["#ffffff", "#f6f7f8", "#eef0f2"], dark: ["#0e1114", "#1a1f24", "#20262d"] };
const BODY = { light: "#1f2b2d", dark: "#c9d0d6" };

describe("the highlight color", () => {
  test("ContoBot's green is the default, and an unknown value falls back to it", () => {
    expect(DEFAULT_ACCENT).toBe("verde");
    expect(accentOf(undefined)).toBe("verde");
    expect(accentOf({})).toBe("verde");
    expect(accentOf({ accent: "roxo" })).toBe("roxo");
    expect(accentFrom("lime")).toBe("verde");
  });

  for (const accent of ACCENTS.filter((a) => a !== DEFAULT_ACCENT)) {
    for (const theme of ["light", "dark"] as const) {
      test(`${accent} reads at 4.5:1 in ${theme}`, () => {
        const tones = ACCENT_TONES[accent][theme];
        for (const stage of STAGE[theme]) expect(ratio(tones.primaria, stage)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(tones.tinta, tones.primaria)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(tones.forte, tones.suave)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(BODY[theme], tones.suave)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
