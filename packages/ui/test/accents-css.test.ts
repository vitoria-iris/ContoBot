import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ACCENT_TONES, ACCENTS, DEFAULT_ACCENT } from "../../client/src/lib/accent";

const css = readFileSync(join(import.meta.dir, "../src/styles/accents.css"), "utf8");

/** The declarations of the block whose selector list ends with `selector`. */
const block = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

test("accents.css holds the tones of packages/client/src/lib/accent.ts, one block per theme", () => {
  for (const accent of ACCENTS.filter((a) => a !== DEFAULT_ACCENT)) {
    const root = `html[data-accent="${accent}"]`;
    for (const [theme, selector] of [
      ["dark", `${root} [data-theme="dark"]`],
      ["light", `${root} [data-theme="light"]`],
    ] as const) {
      const tones = ACCENT_TONES[accent][theme];
      const rules = block(selector);
      expect(rules).toContain(`--cb-primaria: ${tones.primaria};`);
      expect(rules).toContain(`--cb-primaria-forte: ${tones.forte};`);
      expect(rules).toContain(`--cb-primaria-tinta: ${tones.tinta};`);
      expect(rules).toContain(`--cb-primaria-suave: ${tones.suave};`);
    }
  }
});

test("the default green sets no attribute, and nothing here touches an agent's color", () => {
  expect(css).not.toContain(`html[data-accent="${DEFAULT_ACCENT}"]`);
  expect(css).not.toMatch(/--cb-m-|--agent|--db-rosa|--db-azul/);
});
