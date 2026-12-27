import { afterEach, describe, expect, test } from "bun:test";
import { ACCENT_TONES, ACCENTS, DEFAULT_ACCENT } from "@contobot/client/lib/accent";
import { accented, setCurrentAccent } from "../src/ui/accent";
import { bottomEdgeGlowLook, glassInk, glassLook, headerCarbonLook } from "../src/ui/glass-look";
import { appColors } from "../src/ui/palette";

/** ContoBot's green, however a screen writes it. */
const GREEN =
  /#(33aca2|0e7c7b|0b6e6d|7adbd1|aae7e0|143634|e6f4f1)|(51, ?172, ?162|14, ?124, ?123|122, ?219, ?209)(?![\d.])/i;
const GLASS = ["card", "clear", "green", "own", "plate", "well"] as const;

const everything = () =>
  (["light", "dark"] as const).map((scheme) => [
    appColors(scheme),
    GLASS.map((kind) => glassLook(scheme, kind)),
    glassInk(scheme),
    headerCarbonLook(scheme),
    bottomEdgeGlowLook(scheme),
  ]);

afterEach(() => setCurrentAccent(DEFAULT_ACCENT));

describe("the highlight color on the phone", () => {
  test("the default changes nothing: the very same values", () => {
    const look = { a: ["#33ACA2"] };
    expect(accented(look)).toBe(look);
  });

  test("each tone of the green goes to the same tone of the chosen palette, alpha kept", () => {
    const { light, dark } = ACCENT_TONES.roxo;
    expect(accented("#33ACA2", "roxo")).toBe(dark.primaria);
    expect(accented("#0E7C7B", "roxo")).toBe(light.primaria);
    expect(accented("#0b6e6d80", "roxo")).toBe(`${light.forte}80`);
    expect(accented("#143634", "roxo")).toBe(dark.suave);
    expect(accented("rgba(51, 172, 162, 0.35)", "roxo")).toBe("rgba(171, 139, 234, 0.35)");
    expect(accented("0px 0px 4px rgba(14, 124, 123, 0.2)", "roxo")).toBe("0px 0px 4px rgba(107, 60, 194, 0.2)");
  });

  test("an agent's own color and the neutrals stay as they are", () => {
    for (const color of ["#7b49d6", "#23875A", "#0ca49c", "rgba(255, 255, 255, 0.24)", "#0B3B3C"])
      expect(accented(color, "rosa")).toBe(color);
  });

  test("the theme and the glass carry no green once another palette is chosen, in both themes", () => {
    expect(JSON.stringify(everything())).toMatch(GREEN);
    for (const accent of ACCENTS.filter((a) => a !== DEFAULT_ACCENT)) {
      setCurrentAccent(accent);
      expect(JSON.stringify(everything())).not.toMatch(GREEN);
      expect(appColors("light").green).toBe(ACCENT_TONES[accent].light.primaria);
      expect(appColors("dark").green).toBe(ACCENT_TONES[accent].dark.primaria);
    }
  });
});
