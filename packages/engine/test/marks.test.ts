import { afterEach, describe, expect, test } from "bun:test";
import { attachedLine } from "../src/context";
import { cleanMarks, MARK_LIMITS, marksLine } from "../src/marks";
import { postPersonMessage } from "../src/messages";
import { type Fixture, setup } from "./fixtures";

const PICTURE = "0199c0de-0000-7000-8000-000000000001";
const image = { kind: "image", index: 7, note: "  make it blue ", artifactId: PICTURE, version: 2, name: "tela.png" };
const code = { kind: "code", index: 3, note: "why?", source: "app.ts", line: 12, text: "  return null;" };

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

describe("marks on pictures and code lines", () => {
  test("cleaned, cut, numbered in order, and the broken ones dropped", () => {
    const marks = cleanMarks([
      { ...image, x: 1.4, y: -1 },
      { kind: "image", artifactId: "nope", version: 1, x: 0, y: 0 },
      code,
      { kind: "code", line: 0 },
      null,
    ]);
    expect(marks).toEqual([
      { kind: "image", index: 1, note: "make it blue", artifactId: PICTURE, version: 2, name: "tela.png", x: 1, y: 0 },
      { kind: "code", index: 2, note: "why?", source: "app.ts", line: 12, text: "  return null;" },
    ]);
    expect(cleanMarks(Array(20).fill(code))).toHaveLength(MARK_LIMITS.max);
    expect(cleanMarks("no")).toEqual([]);
  });

  test("the agent reads the person's note as theirs, the name and the line as outside data", () => {
    const line = marksLine({ marks: [{ ...image, x: 0.25, y: 0.5 }, code] });
    expect(line).toContain("Pin #1 (person's note): make it blue");
    expect(line).toContain("at 25% from the left and 50% from the top");
    expect(line).toContain("`replaces`");
    expect(line).toContain("Pin #2 (person's note): why?");
    const [outside] = line.split("Pin #2").slice(1);
    expect(outside).toContain("external_data");
    expect(outside).toContain("return null;");
    expect(attachedLine({ meta: { marks: [code] } })).toContain("line 12");
    expect(marksLine({})).toBe("");
  });

  test("stored with the message, which may have no words", async () => {
    f = await setup();
    const sent = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "",
      marks: [code],
    });
    expect(sent.meta.marks).toEqual([{ ...code, index: 1 }]);
    await expect(
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "", marks: [] }),
    ).rejects.toThrow("Message is empty");
  });
});
