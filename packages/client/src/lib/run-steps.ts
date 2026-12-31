import type { TFunction } from "i18next";
import type { RunStep } from "../api/types";
import type { LiveRun, LiveWork } from "../realtime/streams";
import { type ReplyWorkInput, replyHasWork } from "./reply-details";
import { catalogLabel, toolKey } from "./tool-labels";
import { partsOf } from "./tool-review";
import {
  type ToolItem,
  type ToolLine,
  toolItemsLive,
  toolItemsSaved,
  toolPhrase,
  workFromSteps,
  workMeta,
} from "./work";

/*
 * What an agent does, inside the conversation (docs/adr/doug-0255-steps-in-the-conversation.md): each finished call as
 * one short line in everyday words ("Leu um arquivo no GitHub"), repeats in a row as one line that counts them. The
 * tool's own name stays in the step's detail. Pure: the web and the phone draw the same lines.
 */

/** How many finished steps show under the agent's name while it works; the rest open from "Ver os 15 passos". */
export const STEPS_SHOWN = 3;

/** What a call of an app did, in the words of `chat.did.<key>`. */
export type DidKey =
  | "readFile"
  | "readPage"
  | "readMessages"
  | "readPr"
  | "readIssue"
  | "looked"
  | "searched"
  | "createdPr"
  | "createdIssue"
  | "createdPage"
  | "created"
  | "changed"
  | "deleted"
  | "sentMessage"
  | "sentEmail"
  | "commented"
  | "used";

const READS = new Set("get list read describe query check fetch view show count preview download lookup".split(" "));
const FINDS = new Set(["search", "find"]);
const CREATES = new Set(["create", "add", "insert", "duplicate", "copy", "upload"]);
const CHANGES = new Set("update set edit patch rename assign apply move write archive restore close open".split(" "));
const DELETES = new Set(["delete", "remove", "destroy", "drop", "purge"]);
const SENDS = new Set(["send", "post", "reply"]);
/** Beside a verb that reads, these say it did more than read (`get_or_create_page`, `mark_thread_read`). */
const WRITES = new Set(
  [...CREATES, ...CHANGES, ...DELETES, ...SENDS, "mark"].filter((w) => w !== "open" && w !== "close"),
);

/** What it was done to, by the words of the tool's name, the most telling first. */
const THINGS: [thing: "pr" | "comment" | "email" | "message" | "issue" | "file" | "page", words: string[]][] = [
  ["pr", ["pull", "pr", "prs"]],
  ["comment", ["comment", "comments"]],
  ["email", ["email", "emails", "mail"]],
  ["message", ["message", "messages", "thread", "threads", "dm"]],
  ["issue", ["issue", "issues", "ticket", "tickets"]],
  ["file", ["file", "files", "contents"]],
  ["page", ["page", "pages", "doc", "docs", "document", "documents"]],
];

/**
 * What a tool did, from its own name; "used" for one that says nothing we know, which is true of any call. A name is
 * never stretched: with no verb we read, it is "used", also when it names a file or a page.
 */
export function didKey(tool: string): DidKey {
  const { key } = toolKey(tool);
  const { verb, words } = partsOf(key);
  // Names that put the verb's noun last: `pull_request_read`, `issue_write`.
  const thing = THINGS.find(([, names]) => words.some((w) => names.includes(w)))?.[0];
  if (!verb) return "used";
  if ((READS.has(verb) || FINDS.has(verb)) && words.some((w) => WRITES.has(w))) return "used";
  if (FINDS.has(verb)) return "searched";
  if (READS.has(verb)) {
    // A list of files or pages wasn't read one by one.
    if (verb === "list" || verb === "count") return "looked";
    if (thing === "pr") return "readPr";
    if (thing === "issue") return "readIssue";
    if (thing === "message" || thing === "email") return "readMessages";
    if (thing === "file") return "readFile";
    if (thing === "page") return "readPage";
    return "looked";
  }
  if (DELETES.has(verb)) return "deleted";
  if (thing === "comment" && (CREATES.has(verb) || SENDS.has(verb))) return "commented";
  if (SENDS.has(verb)) return thing === "email" ? "sentEmail" : thing === "message" ? "sentMessage" : "used";
  if (CREATES.has(verb)) {
    if (thing === "pr") return "createdPr";
    if (thing === "issue") return "createdIssue";
    if (thing === "page") return "createdPage";
    return "created";
  }
  return CHANGES.has(verb) ? "changed" : "used";
}

/** A finished call in everyday words: "Leu um arquivo no GitHub", "Abriu a skill relatório", "Usou uma ferramenta". */
export function didPhrase(t: TFunction, l: Pick<ToolLine, "kind" | "app" | "tool" | "state">, locale?: string): string {
  if (l.state !== "done") return toolPhrase(t, l, locale, true);
  if (l.kind === "consulting") {
    const action = t(`chat.did.${didKey(l.tool)}`);
    return l.app ? t("chat.did.in", { action, app: l.app, interpolation: { escapeValue: false } }) : action;
  }
  // One of ours with no words of its own: its name is code, never shown here.
  if (l.kind === "usingTool" && !catalogLabel(t, l.tool)) return t("chat.did.used");
  return toolPhrase(t, l, locale, true);
}

/** One line of the block: what was done, how many times in a row, and how it ended. */
export interface RunStepLine {
  key: string;
  text: string;
  count: number;
  state: "done" | "fail" | "stop";
}

/**
 * The finished calls as lines, repeats in a row folded by what the person reads. A call still running is the block's
 * first line (what it does now), never one of these.
 */
export function runStepLines(t: TFunction, items: readonly ToolItem[], locale?: string): RunStepLine[] {
  const lines: RunStepLine[] = [];
  for (const item of items) {
    if (item.kind !== "call" || item.line.state === "run") continue;
    const { state } = item.line;
    const text = didPhrase(t, item.line, locale);
    const last = lines.at(-1);
    if (last && last.text === text && last.state === state) last.count += item.line.count;
    else lines.push({ key: item.key, text, count: item.line.count, state });
  }
  return lines;
}

/** How many steps the lines stand for ("Ver os 15 passos"). */
export const stepsCounted = (lines: readonly RunStepLine[]) => lines.reduce((n, l) => n + l.count, 0);

/**
 * A run's finished steps for its block, each tool on its own before they fold by their words. A computer brain's own
 * call tells no end: it is done once something came after it, or the run is over.
 */
export function liveStepLines(
  t: TFunction,
  run: Pick<LiveRun, "work">,
  stopped = false,
  locale?: string,
): RunStepLine[] {
  const work = run.work ?? [];
  const calls = work.map(
    (w, i): LiveWork =>
      w.kind === "own"
        ? {
            kind: "call",
            id: w.id,
            tool: w.tool,
            connector: null,
            detail: null,
            code: null,
            output: [],
            running: !stopped && i === work.length - 1,
          }
        : w,
  );
  return runStepLines(t, toolItemsLive(calls, stopped, true), locale);
}

/** Whether a finished reply leaves the "Como foi feito" card: work worth telling, a computer brain's own included. */
export const leavesHowCard = (input: ReplyWorkInput) => replyHasWork(input) || (workMeta(input.meta)?.own ?? 0) > 0;

/** Keep the saved work's ordering and grouping. Never infer a missing duration from the next call. */
export function savedStages(t: TFunction, steps: RunStep[], locale: string) {
  const calls = new Map(
    steps.filter((s) => s.kind === "tool_call").map((s) => [s.data.toolUseId ?? String(s.seq), s.createdAt]),
  );
  const ends = new Map(steps.filter((s) => s.kind === "tool_result").map((s) => [s.data.toolUseId, s.createdAt]));
  const clock = (date: string | undefined) =>
    date && Number.isFinite(Date.parse(date))
      ? new Date(date).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      : null;
  const rows = toolItemsSaved(workFromSteps(steps, undefined, true)).flatMap((item) => {
    if (item.kind !== "call") return [];
    const l = item.line;
    return [
      {
        key: item.key,
        text: didPhrase(t, l, locale),
        state: l.state,
        count: l.count,
        ms: l.ms !== null && Number.isFinite(l.ms) ? l.ms : null,
        start: clock(calls.get(item.key)),
        end: clock(ends.get(item.key)),
      },
    ];
  });

  const grouped: typeof rows = [];
  for (const row of rows) {
    const last = grouped.at(-1);
    if (last && last.state === row.state && last.text === row.text && row.state === "done") {
      last.count += row.count;
      last.end = row.end;
      last.ms = last.ms !== null && row.ms !== null ? last.ms + row.ms : null;
    } else grouped.push(row);
  }
  return grouped;
}
