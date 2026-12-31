import { afterEach, expect, test } from "bun:test";
import {
  BLOCK_MANUAL,
  blockManual,
  createBlockToolSource,
  LOCAL_APP_HINT,
  LOCAL_APP_MANUAL,
  setLocalAppsOn,
  type ToolContext,
  validateUses,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** What agents read of mini-apps, only on a server that has them (`LOCAL_APPS`, docs/adr/doug-0133-mini-apps.md §5). */
let f: Fixture | null = null;
afterEach(async () => {
  setLocalAppsOn(false);
  await f?.close();
  f = null;
});

const showBlock = async (fx: Fixture) => {
  const tools = await createBlockToolSource(fx.artifactDeps).tools({} as ToolContext);
  const show = tools.find((t) => t.name === "show_block");
  if (!show) throw new Error("no show_block");
  return show;
};

test("off, the default: an agent reads exactly what it read before mini-apps", async () => {
  f = await setup();
  const show = await showBlock(f);
  expect(blockManual()).toBe(BLOCK_MANUAL);
  expect((await show.execute({ title: "Oi" }, {} as ToolContext)).content).toBe(BLOCK_MANUAL);
  for (const text of [BLOCK_MANUAL, show.description]) {
    expect(text).not.toContain("contobot.");
    expect(text.toLowerCase()).not.toContain("mini-app");
  }
});

test("on: the tool says when to make an app, and the manual teaches its state and its reads", async () => {
  f = await setup();
  // One source made before the switch is set, as at boot.
  const source = createBlockToolSource(f.artifactDeps);
  setLocalAppsOn(true);
  const show = (await source.tools({} as ToolContext)).find((t) => t.name === "show_block");
  expect(show?.description.endsWith(LOCAL_APP_HINT)).toBe(true);
  expect(show?.description.length).toBeLessThan(800);
  const manual = await show?.execute({ title: "Oi" }, {} as ToolContext);
  expect(manual?.content).toBe(`${BLOCK_MANUAL}\n\n${LOCAL_APP_MANUAL}`);
  for (const taught of ["contobot.state.get", "contobot.state.set", "contobot.connectors.call", "always refused"])
    expect(LOCAL_APP_MANUAL).toContain(taught);
  expect(LOCAL_APP_MANUAL.length).toBeLessThan(3200);
});

test("the manual's own example is a call the tool takes, and its page keeps working outside a saved app", () => {
  const example = JSON.parse(LOCAL_APP_MANUAL.slice(LOCAL_APP_MANUAL.indexOf("Example: ") + "Example: ".length));
  expect(validateUses(example.uses)).toEqual(["state"]);
  expect(example.html).toContain("if(app)");
  const script = /<script>(.*)<\/script>/s.exec(example.html)?.[1] ?? "";
  expect(() => new Function(script)).not.toThrow();
});
