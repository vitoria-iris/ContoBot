import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { TaskDone } from "@contobot/adapters/machine-protocol";
import { hiddenIn } from "./paths";

// Never invoke a shell, external diff driver or text conversion. A failed probe leaves the task alone.
function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    windowsHide: true,
    timeout: 1500,
    maxBuffer: 16384,
    encoding: "utf8",
  });
  if (r.error || r.status !== 0) throw Error("No Git snapshot");
  return r.stdout;
}
function changed(cwd: string, base: string) {
  return [
    ...git(
      cwd,
      "diff",
      "--relative",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      "--",
      ".",
    ).split("\0"),
    ...git(cwd, "ls-files", "-z", "--others", "--exclude-standard", "--", ".").split("\0"),
  ].filter(
    (p) => p && p.length <= 200 && !hiddenIn(cwd, path.join(cwd, p)) && !p.includes("..") && /^[\w][\w./-]*$/.test(p),
  );
}
export function taskBaseline(cwd: string, base: string | undefined) {
  if (!base) return;
  try {
    return { base, dirty: changed(cwd, base) };
  } catch {
    return;
  }
}
export function taskChanges(cwd: string, start: ReturnType<typeof taskBaseline>) {
  if (!start) return;
  const changes: NonNullable<TaskDone["changes"]> = [];
  try {
    const root = realpathSync(cwd);
    for (const file of changed(cwd, start.base)
      .filter((p) => !start.dirty.includes(p))
      .slice(0, 8)) {
      try {
        const full = path.join(root, file);
        const tracked = git(cwd, "ls-tree", "--name-only", start.base, "--", file);
        const before = tracked ? git(cwd, "show", "--no-textconv", `${start.base}:./${file}`) : "";
        let after = "";
        try {
          const stat = lstatSync(full);
          if (!stat.isFile() || stat.size > 16384 || stat.nlink !== 1 || realpathSync(full) !== full) continue;
          after = readFileSync(full, "utf8");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") continue;
        }
        if (
          before !== after &&
          ![before, after].some((t) =>
            /\0|\uFFFD|PRIVATE KEY|(?:password|secret|api[_-]?key|token)["']?\s*[:=]/i.test(t),
          )
        )
          changes.push({ path: file, before, after });
      } catch {
        /* Skip unreadable files. */
      }
    }
  } catch {
    return;
  }
  return changes.length ? changes : undefined;
}
