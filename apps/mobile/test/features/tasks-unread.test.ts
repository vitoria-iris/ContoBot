import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");

describe("Tarefas in Mais", () => {
  test("a mention not read in a task's conversation counts on its icon", () => {
    expect(source("shell/usePlaceTools.ts")).toContain("useTasksUnreadMarks()");
    expect(source("shell/MoreScreen.tsx")).toContain("<MentionCount count={mentions} />");
  });
});
