import { expect, test } from "bun:test";
import { listingVersionOf, listingWordsOf } from "../src/lib/marketplace-edit";
import type { MarketplaceBotView, MarketplaceSkillView } from "../src/marketplace/types";

/** Correcting a listing's own words (docs/adr/doug-0259-marketplace-panel-items.md), the same on the web and the phone. */

const common = {
  name: "Jardineiro",
  summary: "Cuida",
  description: "Cuida",
  category: "sales",
  tags: ["verde", "casa"],
};
const bot = { ...common, role: "Cuida" } as unknown as MarketplaceBotView;
const skill = { ...common } as unknown as MarketplaceSkillView;

test("untouched, only the name it shows goes: the author's words and what follows its source stay", () => {
  for (const item of [bot, skill]) expect(listingVersionOf(item, listingWordsOf(item))).toEqual({ name: "Jardineiro" });
});

test("what changed goes, and a text emptied goes empty", () => {
  const words = { ...listingWordsOf(skill), name: " Jardim ", summary: " Novo ", description: " ", tags: "verde" };
  expect(listingVersionOf(skill, { ...words, category: "design" })).toEqual({
    name: "Jardim",
    summary: "Novo",
    description: "",
    category: "design",
    tags: ["verde"],
  });
  expect(listingVersionOf(skill, { ...listingWordsOf(skill), tags: "" })).toEqual({ name: "Jardineiro", tags: [] });
});

test("a bot's description that only copied its summary opens blank, a skill's shows", () => {
  expect(listingWordsOf(bot).description).toBe("");
  expect(listingWordsOf(skill).description).toBe("Cuida");
  expect(listingWordsOf({ ...bot, description: "Outra" }).description).toBe("Outra");
});

test("a text longer than the form takes isn't a change by itself", () => {
  const long = { ...skill, summary: "a".repeat(700), description: "b".repeat(700) };
  expect(listingWordsOf(long).summary).toHaveLength(300);
  expect(listingVersionOf(long, listingWordsOf(long))).toEqual({ name: "Jardineiro" });
});
