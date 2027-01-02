/**
 * The names only this product signs with (docs/adr/doug-0259-marketplace-panel-items.md): the built-in catalog and what
 * an operator makes are "ContoBot", so no person, workspace or other server publishes as it, however it is typed.
 */

/** Who signs what an operator makes, and the built-in catalog. */
export const CONTOBOT_AUTHOR = "ContoBot";

const RESERVED = new Set(["contobot", "dougbot"]);

/** Letters of other alphabets, and digits, that read as one of the reserved names' letters. */
const LOOKS_LIKE: Record<string, string> = {
  "0": "o",
  ο: "o",
  о: "o",
  с: "c",
  ϲ: "c",
  т: "t",
  τ: "t",
  в: "b",
  ь: "b",
  β: "b",
  п: "n",
  ո: "n",
  ԁ: "d",
  υ: "u",
  ɡ: "g",
};

/** Whether a name reads as a reserved one: case, accents, spaces, marks and look-alike letters aside. */
export function isReservedAuthor(name: string): boolean {
  const plain = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/./gu, (ch) => LOOKS_LIKE[ch] ?? ch)
    .replace(/[^\p{L}\p{N}]/gu, "");
  return RESERVED.has(plain);
}
