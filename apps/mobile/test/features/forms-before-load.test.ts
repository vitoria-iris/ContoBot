import { expect, test } from "bun:test";

/*
 * A form that starts from saved data is drawn once that data is here: each field saves by itself, so one changed while
 * empty would replace what is saved. A failed read says so, with Try again.
 */

const source = (file: string) => Bun.file(new URL(`../../src/features/${file}`, import.meta.url)).text();
/** What the screen draws, from its check of the saved data on. */
const gated = (code: string, from: string) => {
  const at = code.indexOf("{!settings.data ? (", code.indexOf(from));
  return { before: code.slice(code.indexOf(from), at), after: code.slice(at) };
};

test("Geral: the name, the zone, the check and the context wait for the settings", async () => {
  const { before, after } = gated(await source("settings/GeneralScreen.tsx"), "    <SettingsPage\n");
  for (const part of ["{nameField}", "{zoneField}", "{checks}", "{contextPart}"]) {
    expect(before).not.toContain(part);
    expect(after).toContain(part);
  }
  expect(after.indexOf("<LoadFailed onRetry={() => void settings.refetch()} />")).toBeLessThan(
    after.indexOf("{contextPart}"),
  );
});

test("Geral: a name left untouched is never sent, and a save that failed is sent again on leaving", async () => {
  const code = await source("settings/GeneralScreen.tsx");
  const leave = code.slice(code.indexOf("const leaveName"), code.indexOf("const changeContext"));
  expect(leave).toContain("if (!typed.current.name) return;");
  expect(code).toContain("now.context === patch.context) typed.current.context = true;");
});

test("About you: nothing to pick, write or save before the saved context is here", async () => {
  const code = await source("agents/setup/SetupStepScreen.tsx");
  const { before, after } = gated(code, "function AboutYouStep");
  expect(before).toContain("disabled: !text || save.isPending || !settings.data");
  expect(before).not.toContain("LIFE_AREAS.map");
  expect(after.indexOf("LIFE_AREAS.map")).toBeGreaterThan(after.indexOf("<LoadFailed"));
});

test("the right hand's budget: an untouched field follows the saved one", async () => {
  const code = await source("right-hand/SettingsScreen.tsx");
  expect(code).toContain("const budget = budgetDraft ?? savedBudget;");
});
