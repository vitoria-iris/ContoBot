/**
 * A backup of the server here: nothing starts the server while its data is copied, a Stop pressed meanwhile holds, and
 * a copy cut short by quitting leaves nothing. The server and `tar` are scripts of the test's own.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as ls from "../../electron/main/local-server";
import { configurePaths } from "../../electron/main/paths";
import * as f from "../../electron/main/server-folder";

const windows = process.platform === "win32";
const PATH = process.env.PATH ?? "";
let root = "";
let dir: f.Folder;
const at = (...parts: string[]) => join(root, ...parts);
const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean) : []);
const starts = () => lines(at("starts")).length;
/** A start made while `tar` was at work. */
const overlaps = () => lines(at("overlaps")).length;
const backups = () => readdirSync(dir.backups()).sort();

async function until(what: string, holds: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`never: ${what} (${ls.notes().join(" | ")})`);
    await Bun.sleep(20);
  }
}

function script(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
}

beforeEach(async () => {
  if (windows) return;
  root = mkdtempSync(join(tmpdir(), "contobot-backup-"));
  const resources = at("resources");
  mkdirSync(join(resources, "server"), { recursive: true });
  mkdirSync(join(resources, "web"), { recursive: true });
  writeFileSync(join(resources, "server", "native.js"), "server");
  writeFileSync(join(resources, "web", "index.html"), "web");
  // The server: it says it started, and runs until it is stopped.
  script(
    join(resources, "bin", "agentes-runner"),
    `echo start >> "${at("starts")}"
[ -e "${at("copying")}" ] && echo overlap >> "${at("overlaps")}"
trap 'exit 0' TERM
while :; do sleep 0.05; done`,
  );
  // tar: it begins the file, and ends it once \`go\` is there (\`fail\`: with a reason instead).
  script(
    at("path", "tar"),
    `echo part > "$2"
: > "${at("copying")}"
while [ ! -e "${at("go")}" ]; do sleep 0.02; done
rm -f "${at("copying")}"
if [ -e "${at("fail")}" ]; then echo "tar: no space left" >&2; exit 2; fi
echo whole > "$2"`,
  );
  process.env.PATH = `${at("path")}:${PATH}`;
  configurePaths({ home: root, platform: "linux", env: { XDG_CONFIG_HOME: at("config") }, resources });
  dir = new f.Folder(at("contobot"));
  await f.prepare(dir, true, async () => 4394);
  mkdirSync(dir.db(), { recursive: true });
  mkdirSync(dir.backups(), { recursive: true });
});
afterEach(async () => {
  if (windows) return;
  writeFileSync(at("go"), "");
  await ls.shutdown();
  ls.resetLocalServer();
  configurePaths(null);
  process.env.PATH = PATH;
  rmSync(root, { recursive: true, force: true });
});

const copying = () => existsSync(at("copying"));
const go = () => writeFileSync(at("go"), "");
async function running(): Promise<void> {
  const before = starts();
  ls.startFromWindow();
  await until("a start", () => starts() > before);
}

describe.skipIf(windows)("a backup of the server here", () => {
  test("a Start pressed while the data is copied waits for the copy, then starts once", async () => {
    const made = ls.backupFromWindow();
    await until("the copy", copying);
    ls.startFromWindow();
    ls.startByHand();
    expect(ls.status(false).phase).toBe("starting");
    await Bun.sleep(300);
    expect(starts()).toBe(0);
    go();
    expect(existsSync(await made)).toBe(true);
    await until("the start", () => starts() > 0);
    await Bun.sleep(300);
    expect([starts(), overlaps()]).toEqual([1, 0]);
  });

  test("a server that was running starts again after the copy, once, even with Start pressed meanwhile", async () => {
    await running();
    const made = ls.backupFromWindow();
    await until("the copy", copying);
    ls.startByHand();
    await Bun.sleep(200);
    expect(starts()).toBe(1);
    go();
    await made;
    await until("the start after it", () => starts() === 2);
    await Bun.sleep(300);
    expect([starts(), overlaps()]).toEqual([2, 0]);
  });

  test("a Stop pressed during the backup holds, and a Start after it counts again", async () => {
    await running();
    const made = ls.backupFromWindow();
    await until("the copy", copying);
    await ls.stopFromWindow(false, null);
    go();
    await made;
    await Bun.sleep(300);
    expect(starts()).toBe(1);
    expect(ls.status(false)).toMatchObject({ phase: "stopped", held: true });
    await running();
    expect(starts()).toBe(2);
  });

  test("a Start waiting for the copy is ended by a Stop", async () => {
    const made = ls.backupFromWindow();
    await until("the copy", copying);
    ls.startFromWindow();
    await ls.stopFromWindow(false, null);
    go();
    await made;
    await Bun.sleep(300);
    expect([starts(), ls.status(false).phase]).toEqual([0, "stopped"]);
  });

  test("a Start pressed again after that Stop isn't lost to it", async () => {
    const made = ls.backupFromWindow();
    await until("the copy", copying);
    ls.startFromWindow();
    await ls.stopFromWindow(false, null);
    ls.startFromWindow();
    go();
    await made;
    await until("the start", () => starts() > 0);
    await Bun.sleep(200);
    expect([starts(), overlaps()]).toEqual([1, 0]);
  });

  test("the end of a stop for a time waits for the copy too", async () => {
    mkdirSync(at("config"), { recursive: true });
    const made = ls.backupFromWindow();
    await until("the copy", copying);
    ls.startFromWindow();
    await ls.stopFromWindow(false, null);
    // A hold already over when the app reads it: it starts, as the timer's end does.
    const file = [...new Bun.Glob("**/local-server.json").scanSync(at("config"))][0] ?? "";
    writeFileSync(at("config", file), JSON.stringify({ run: true, owner: true, hold: { until: 1 } }));
    ls.load();
    await Bun.sleep(200);
    expect(starts()).toBe(0);
    go();
    await made;
    await until("the start", () => starts() === 1);
    expect(overlaps()).toBe(0);
  });

  test("quitting ends the copy, leaves no unfinished file and starts nothing", async () => {
    await running();
    const made = ls.backupFromWindow().catch((why) => why);
    await until("the copy", copying);
    expect(backups().some((n) => n.endsWith(".tar.gz.tmp"))).toBe(true);
    const asked = Date.now();
    await ls.shutdown();
    expect(Date.now() - asked).toBeLessThan(4000);
    expect(backups()).toEqual([]);
    await made;
    ls.startByHand();
    await Bun.sleep(200);
    expect(starts()).toBe(1);
    expect(ls.status(false).backups.problem).toBeNull();
  });

  test("only the backups' own unfinished files go, before a backup and when the app opens", async () => {
    const kept = [
      "agentes-2026-12-20-030000.tar.gz",
      "contobot-2026-12-21-030000.tar.gz",
      "contobot-2026-12-21-030000.tar.gz.tmp.txt",
      "contobot-copy.tar.gz.tmp",
      "my-contobot-2026-12-21-030000.tar.gz.tmp",
      "upgrade-0.1.0-1.sql",
    ];
    for (const name of kept) writeFileSync(join(dir.backups(), name), "kept");
    // A folder of that name isn't one either.
    mkdirSync(join(dir.backups(), "contobot-2026-12-19-030000.tar.gz.tmp"));
    const all = [...kept, "contobot-2026-12-19-030000.tar.gz.tmp"].sort();
    const cut = join(dir.backups(), "contobot-2026-12-22-030000.tar.gz.tmp");
    writeFileSync(cut, "cut");
    ls.load();
    await until("the leftover to go", () => !existsSync(cut));
    expect(backups()).toEqual(all);
    writeFileSync(cut, "cut");
    const made = ls.backupFromWindow();
    await until("the copy", copying);
    expect(existsSync(cut)).toBe(false);
    for (const name of kept.filter((n) => n.endsWith(".tmp"))) expect(existsSync(join(dir.backups(), name))).toBe(true);
    go();
    await made;
  });

  test("a copy that fails leaves nothing, says why in the diagnostics, and the server starts again", async () => {
    await running();
    writeFileSync(at("fail"), "");
    go();
    await expect(ls.backupFromWindow()).rejects.toBe("the copy didn't finish");
    expect(backups()).toEqual([]);
    expect(ls.status(false).backups.problem).toBe("backup");
    expect(ls.notes()).toContain("tar: no space left");
    await until("the start after it", () => starts() === 2);
  });
});
