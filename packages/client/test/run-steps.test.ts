import { describe, expect, test } from "bun:test";
import { resources } from "@contobot/i18n";
import i18next, { type TFunction } from "i18next";
import type { ActiveRun } from "../src/api/types";
import { didKey, leavesHowCard, liveStepLines, savedStages, stepsCounted } from "../src/lib/run-steps";
import { applyChannelEvent, emptyStreams, type LiveWork, reconcileRuns } from "../src/realtime/streams";

const i18n = i18next.createInstance();
await i18n.init({ resources, lng: "pt-BR", fallbackLng: "en", interpolation: { escapeValue: false } });
const t = i18n.t as TFunction;

let n = 0;
const call = (tool: string, over: Partial<Extract<LiveWork, { kind: "call" }>> = {}): LiveWork => ({
  kind: "call",
  id: `c${++n}`,
  tool,
  connector: "GitHub",
  service: "github",
  detail: null,
  code: null,
  output: [],
  running: false,
  ...over,
});

describe("a finished call in everyday words", () => {
  test("what a tool did comes from its own name", () => {
    expect(didKey("get_file_contents")).toBe("readFile");
    expect(didKey("GITHUB_GET_FILE_CONTENTS")).toBe("readFile");
    expect(didKey("pull_request_read")).toBe("readPr");
    expect(didKey("list_issues")).toBe("looked");
    expect(didKey("search_code")).toBe("searched");
    expect(didKey("create_pull_request")).toBe("createdPr");
    expect(didKey("add_issue_comment")).toBe("commented");
    expect(didKey("slack_send_message")).toBe("sentMessage");
    expect(didKey("delete_file")).toBe("deleted");
  });

  test("a name that says nothing we know, or more than reading, is only a tool used: never stretched", () => {
    expect(didKey("frobnicate")).toBe("used");
    expect(didKey("merge_pull_request")).toBe("used");
    expect(didKey("get_or_create_page")).toBe("used");
    expect(didKey("mark_thread_read")).toBe("used");
  });
});

describe("the steps in the conversation", () => {
  test("repeats in a row count, other tools of the app stay apart, and no tool's own name shows", () => {
    const lines = liveStepLines(t, {
      work: [
        call("list_commits"),
        call("get_file_contents"),
        call("get_file_contents"),
        call("pull_request_read"),
        call("frobnicate_xyz"),
        call("search_code", { running: true }),
      ],
    });
    expect(lines.map((l) => [l.text, l.count])).toEqual([
      ["Consultou informações no GitHub", 1],
      ["Leu um arquivo no GitHub", 2],
      ["Leu um pull request no GitHub", 1],
      ["Usou uma ferramenta no GitHub", 1],
    ]);
    // The one running is what it does now, not a step done.
    expect(stepsCounted(lines)).toBe(5);
  });

  test("a call that failed is its own line, never counted with the ones that worked", () => {
    const lines = liveStepLines(t, {
      work: [call("get_file_contents"), call("get_file_contents", { failed: true }), call("get_file_contents")],
    });
    expect(lines.map((l) => l.state)).toEqual(["done", "fail", "done"]);
    expect(lines[1]?.text).not.toContain("get_file_contents");
  });

  test("a tool of the workspace with no words of its own never shows its name", () => {
    const [line] = liveStepLines(t, { work: [call("zzz_do_thing", { connector: null, service: null })] });
    expect(line?.text).toBe("Usou uma ferramenta");
  });
});

describe("the agent's own sentence", () => {
  type Ev = Parameters<typeof applyChannelEvent>[1];
  const base = { channelId: "c1", threadId: "m1", runId: "r1", agentId: "ada" };
  const tool = (over: object) => ({ type: "agent.tool", ...base, tool: "read_file", ...over }) as Ev;

  test("stays until it writes another; a line worded for it is never taken for its own", () => {
    let s = applyChannelEvent(emptyStreams, { type: "agent.run", ...base, status: "running" } as Ev);
    s = applyChannelEvent(s, tool({ toolUseId: "a", said: "Vou ler o contrato", own: true }));
    s = applyChannelEvent(s, tool({ toolUseId: "b" }));
    expect(s.runs.r1?.words).toBe("Vou ler o contrato");
    s = applyChannelEvent(s, tool({ toolUseId: "c", said: "Conferindo os números" }));
    expect(s.runs.r1?.words).toBe("Vou ler o contrato");
  });

  test("comes back after a reload", () => {
    const active = { ...base, status: "running", said: "Vou ler o contrato" } as ActiveRun;
    expect(reconcileRuns(emptyStreams, "c1", [active]).runs.r1?.words).toBe("Vou ler o contrato");
  });
});

describe("a computer brain's own calls", () => {
  type Ev = Parameters<typeof applyChannelEvent>[1];
  const base = { channelId: "c1", threadId: "m1", runId: "r1", agentId: "ada" };
  const step = (over: object) => ({ type: "agent.step", ...base, ...over }) as Ev;

  test("each is a step, done once something came after it; new words for the same call are not another", () => {
    let s = applyChannelEvent(emptyStreams, { type: "agent.run", ...base, status: "running" } as Ev);
    s = applyChannelEvent(s, step({ tool: "Bash" }));
    expect(liveStepLines(t, s.runs.r1 ?? {})).toEqual([]);
    s = applyChannelEvent(s, step({ tool: "Bash", said: "Rodando os testes", line: true }));
    expect(liveStepLines(t, s.runs.r1 ?? {})).toEqual([]);
    s = applyChannelEvent(s, step({ tool: "Read" }));
    expect(liveStepLines(t, s.runs.r1 ?? {}).map((l) => l.text)).toEqual(["Rodou um comando"]);
    expect(liveStepLines(t, s.runs.r1 ?? {}, true)).toHaveLength(2);
  });

  test("they alone leave the card under the reply; no step at all leaves none", () => {
    expect(leavesHowCard({ meta: { work: { steps: 0, own: 3, durationMs: 5000, calls: [] } } })).toBe(true);
    expect(leavesHowCard({ meta: { work: { steps: 0, durationMs: 5000, calls: [] } } })).toBe(false);
    expect(leavesHowCard({ meta: {} })).toBe(false);
  });
});

test("the summary separates actions in one app and keeps the last actual end of a repeated step", () => {
  const steps = ["search_code", "get_file_contents", "get_file_contents", "pull_request_read"].flatMap((name, i) =>
    [false, true].map((done) => ({
      seq: 2 * i + Number(done),
      kind: done ? "tool_result" : "tool_call",
      createdAt: new Date(1000 * (2 * i + Number(done))).toISOString(),
      data: { toolUseId: String(i), name, connector: "GitHub", service: "github" },
    })),
  );
  const rows = savedStages(t, steps.slice(0, -1), "pt-BR");
  expect(rows.map((s) => [s.count, s.ms])).toEqual([
    [1, 1000],
    [2, 2000],
    [1, null],
  ]);
  expect(rows[1]?.end).toBe(
    new Date(5000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
  );
  expect(rows[2]?.end).toBeNull();
});
