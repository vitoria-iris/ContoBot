import { expect, test } from "bun:test";
import { errorLineOf, maskSecretFields } from "../src/redact";

test("a crash's error line, without its stack frames or the Node.js version it ends with", () => {
  const crash = [
    "node:internal/modules/cjs/loader:1228",
    "  throw err;",
    "  ^",
    "",
    "Error: Cannot find module '/x/cli.js'",
    "    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)",
    "    at /usr/lib/node_modules/x/cli.js:1:2",
    "    at file:///usr/lib/x.mjs:3:4",
    "",
    "Node.js v22.1.0",
  ].join("\n");
  expect(errorLineOf(crash)).toBe("Error: Cannot find module '/x/cli.js'");
  expect(errorLineOf("TypeError: boom    at f (/a/b.js:1:2)")).toBe("TypeError: boom");
  expect(errorLineOf("just one line\n")).toBe("just one line");
  expect(errorLineOf("")).toBe("");
});

test("output full of spaces is read in linear time", () => {
  const spaces = " ".repeat(200_000);
  const started = performance.now();
  expect(errorLineOf(`${spaces}x${spaces}`)).toBe("x");
  expect(errorLineOf(`Error: late${"\n ".repeat(50_000)}at`)).toBe("Error: late");
  expect(performance.now() - started).toBeLessThan(1000);
});

test("the line that names an error is the one a rule for whole words finds, and a long word is read once", () => {
  const whole = /(?:\w*Error|\bE[A-Z]{3,}|\berror)\b:/;
  const pieces = [
    "Error",
    "Error:",
    "TypeError:",
    "error",
    "error:",
    "ENOENT",
    "ENO:",
    "EN:",
    ":",
    " ",
    "\n",
    "\n",
    "a",
    "_",
    "é",
    "9",
    "E",
  ];
  // A fixed sequence, the same on every run.
  let seed = 3;
  const next = (max: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % max;
  };
  for (let n = 0; n < 40_000; n++) {
    let text = "";
    for (let k = next(10); k >= 0; k--) text += pieces[next(pieces.length)];
    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const want = lines.filter((l) => whole.test(l)).at(-1) ?? lines.at(-1) ?? "";
    if (errorLineOf(text) !== want) expect({ text, line: errorLineOf(text) }).toEqual({ text, line: want });
  }
  const word = "aGVsbG8gd29ybGQ".repeat(30_000);
  const started = performance.now();
  expect(errorLineOf(word)).toBe(word);
  // Read again from each of its letters, it took more than a minute.
  expect(performance.now() - started).toBeLessThan(4000);
});

test("a record's credentials are masked by the name of their field, at any depth", () => {
  expect(
    maskSecretFields({
      password: "two words",
      nested: [{ apiKey: "k", clientSecret: "s", note: "kept" }],
      headers: [
        ["x-api-key", "k"],
        ["accept", "json"],
      ],
      list: [{ name: "Authorization", value: "Token k" }],
      argv: ["curl", "--token", "k", "--max-tokens", "4096"],
      required: ["password", "email"],
    }),
  ).toEqual({
    password: "***",
    nested: [{ apiKey: "***", clientSecret: "***", note: "kept" }],
    headers: [
      ["x-api-key", "***"],
      ["accept", "json"],
    ],
    list: [{ name: "Authorization", value: "***" }],
    argv: ["curl", "--token", "***", "--max-tokens", "4096"],
    required: ["password", "email"],
  });
  // A count, a switch, an empty value and a page cursor are no credential.
  const plain = { max_tokens: 10, token: 7, password: "", secret: null, next_page_token: "p2" };
  expect(maskSecretFields(plain)).toEqual(plain);
});

test("a text that is JSON, whole or cut, has its credential fields masked, and any other text goes through the rule", () => {
  const upper = (text: string) => text.toUpperCase();
  expect(maskSecretFields('{"a": 1, "password": "x y"}')).toBe('{"a":1,"password":"***"}');
  // Nothing to mask: its layout stays.
  expect(maskSecretFields('{ "a": 1 }')).toBe('{ "a": 1 }');
  expect(maskSecretFields('Answer: {"password": "x \\" y", "a": 1}')).toBe('Answer: {"password": "***", "a": 1}');
  expect(maskSecretFields('{"a": 1, "refresh_token": "x y')).toBe('{"a": 1, "refresh_token": "***"');
  expect(maskSecretFields({ note: "hi" }, upper)).toEqual({ note: "HI" });
});

test("masking a long text takes a time that grows with its length alone", () => {
  const started = performance.now();
  maskSecretFields(`${'"password'.repeat(60_000)}${'"password": "\\'.repeat(20_000)}`);
  expect(performance.now() - started).toBeLessThan(2000);
});
