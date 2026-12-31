import { expect, test } from "bun:test";

const sheet = (path: string) => Bun.file(new URL(`../src/${path}`, import.meta.url).pathname).text();
/** The declarations of every top-level rule whose selector list ends with `selector {`, one after another. */
const rule = (css: string, selector: string) =>
  css
    .split(`\n${selector} {`)
    .slice(1)
    .map((after) => after.split("}")[0])
    .join("");

// The desktop app's title bar is a grid of three columns (DesktopTitleBar.tsx). The lab's shape hides the search, the
// middle one, while the conversations are open (lab.css); a part placed by order would then slide one column over and
// Windows' minimize, maximize and close buttons would stand in the middle of the window. Each part names its column.
test("the title bar's parts keep their columns when the search is hidden", async () => {
  const css = await sheet("desktop.css");
  expect(rule(css, ".titlebar")).toContain("grid-template-columns:");
  expect(rule(css, ".titlebar__start")).toContain("grid-column: 1;");
  expect(rule(css, ".titlebar__search")).toContain("grid-column: 2;");
  expect(rule(css, ".titlebar__end")).toContain("grid-column: 3;");
  const lab = await sheet("lab.css");
  expect(lab).toContain(":is(.titlebar__workspace, .titlebar__search) {\n  display: none;");
});

// The Mac draws its three buttons over the bar's left end at every width, and ⌘+ alone takes the page under 760: the
// narrow bar's 8 px would put the sidebar toggle under them, and a closed sidebar could not be opened again.
test("the narrow bar still leaves the Mac's window buttons their room", async () => {
  const css = await sheet("desktop.css");
  const lights = css.match(/--titlebar-lights: (calc\(78px[^;]*\));/)?.[1];
  const narrow = css.match(/@media \(max-width: 760px\) \{\n {2}\.titlebar \{[\s\S]*?\n\}/)?.[0] ?? "";
  const mac = narrow.split('html[data-desktop="mac"]:not([data-fullscreen]) .titlebar {')[1]?.split("}")[0] ?? "";
  expect(lights).toBe("calc(78px / var(--app-zoom, 1))");
  expect(mac).toContain(`--titlebar-lights: ${lights};`);
  expect(mac).toContain("padding-left: var(--titlebar-lights);");
  // After the narrow bar's own padding, which it corrects.
  expect(narrow.indexOf("padding-inline: 8px;")).toBeLessThan(narrow.indexOf('[data-desktop="mac"]'));
});
