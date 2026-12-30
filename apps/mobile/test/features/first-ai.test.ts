import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firstAis } from "@contobot/client/lib/no-ai";
import { translator } from "./fixtures";

// "I don't subscribe to any AI" on the phone (ADR 0160, addendum 2026-12-30): the web's order, words and links.

const t = await translator("pt-BR");
const read = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");
const flow = read("features/ai/ConnectAiSteps.tsx");
const help = flow.slice(flow.indexOf("function NoSubscription("), flow.indexOf("/** The plans, the most used first"));

test("the phone's words: the free models with their notices, then Claude, then ChatGPT", () => {
  const ways = firstAis(t);
  expect(ways.map((w) => w.action)).toEqual(["Usar modelos grátis", "Conectar o Claude", "Conectar o ChatGPT"]);
  expect(ways[0]?.text).toContain("O uso tem limite");
  expect(ways[0]?.text).toContain("não envie dados confidenciais");
});

test("it opens and closes in place, and keeps no order, words or links of its own", () => {
  expect(flow).toContain("<NoSubscription first={first} dims={dims} onView={onView} />");
  expect(help).toContain("onPress={() => setOpen(!open)}");
  expect(help).toContain("expanded={open}");
  expect(help).toContain("firstAis(t).map(");
  expect(help).not.toContain("https://");
});

test("each way goes on to that plan's own page, and its link opens the official one", () => {
  expect(help).toContain('onView({ page: "plan", choice: way.choice, first: true })');
  expect(help).toContain("openLink(way.href)");
});

test("a row that opens something under it says so to a screen reader", () => {
  expect(read("ui/Grouped.tsx")).toContain("...(expanded !== undefined ? { expanded } : {}),");
});
