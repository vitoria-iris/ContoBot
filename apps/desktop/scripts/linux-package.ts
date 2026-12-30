/**
 * What a Linux installer says it is, read from the finished file: the name in the applications menu, the folder it
 * installs in, and the version in the package, the launcher and the app itself. v1.0.0 went out as "ContBot" because
 * nobody opened the file after building it.
 */
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface LinuxPackage {
  /** `Name=` of the launcher: what the applications menu shows. */
  menuName: string | null;
  /** `StartupWMClass=`: what ties the open window to the launcher. */
  windowClass: string | null;
  /** The program the launcher starts. */
  exec: string | null;
  /** Every place that says a version, by where it is. */
  versions: Record<string, string | null>;
}

const field = (text: string, key: string, separator: string): string | null => {
  const line = text.split("\n").find((l) => l.startsWith(`${key}${separator}`));
  return line ? line.slice(key.length + separator.length).trim() : null;
};

/** Debian writes a version's `-` as `~` (electron-builder's `getSanitizedVersion`). */
export const debVersion = (version: string): string => version.replaceAll("-", "~");

/** The version in the packed app's own package.json, what `app.getVersion()` answers. */
export function asarVersion(path: string): string | null {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(16);
    readSync(fd, head, 0, 16, 0);
    const json = Buffer.alloc(head.readUInt32LE(12));
    readSync(fd, json, 0, json.length, 16);
    const entry = (
      JSON.parse(json.toString("utf8")) as { files: Record<string, { offset?: string; size?: number } | undefined> }
    ).files["package.json"];
    if (!entry?.offset || !entry.size) return null;
    const text = Buffer.alloc(entry.size);
    readSync(fd, text, 0, entry.size, 8 + head.readUInt32LE(4) + Number(entry.offset));
    const { version } = JSON.parse(text.toString("utf8")) as { version?: unknown };
    return typeof version === "string" ? version : null;
  } finally {
    closeSync(fd);
  }
}

const launcherOf = (text: string) => ({
  menuName: field(text, "Name", "="),
  windowClass: field(text, "StartupWMClass", "="),
  exec: field(text, "Exec", "="),
});

const run = (cmd: string[], cwd?: string): string => {
  const out = Bun.spawnSync(cmd, { cwd, stderr: "pipe" });
  if (out.exitCode !== 0) throw new Error(`${cmd[0]}: ${out.stderr.toString().trim()}`);
  return out.stdout.toString();
};

function unpacked<T>(read: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "contobot-package-"));
  try {
    return read(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const found = (dir: string, name: string): string => {
  const [path] = [...new Bun.Glob(`**/${name}`).scanSync({ cwd: dir, absolute: true })];
  if (!path) throw new Error(`no ${name} in the package`);
  return path;
};

export function readDeb(deb: string): LinuxPackage {
  return unpacked((dir) => {
    run(["dpkg-deb", "-x", deb, dir]);
    return {
      ...launcherOf(readFileSync(found(join(dir, "usr/share/applications"), "*.desktop"), "utf8")),
      versions: {
        package: run(["dpkg-deb", "-f", deb, "Version"]).trim().replaceAll("~", "-"),
        app: asarVersion(found(join(dir, "opt"), "resources/app.asar")),
      },
    };
  });
}

export function readAppImage(appImage: string): LinuxPackage {
  return unpacked((dir) => {
    for (const part of ["*.desktop", "resources/app.asar"]) run([appImage, "--appimage-extract", part], dir);
    const files = join(dir, "squashfs-root");
    const launcher = readFileSync(found(files, "*.desktop"), "utf8");
    return {
      ...launcherOf(launcher),
      versions: {
        launcher: field(launcher, "X-AppImage-Version", "="),
        app: asarVersion(join(files, "resources/app.asar")),
      },
    };
  });
}

/** What in the installer isn't the app's name or version, one line each; empty when it says what it is. */
export function packageProblems(
  pkg: LinuxPackage,
  expected: { name: string; version: string; desktopName: string },
): string[] {
  const problems: string[] = [];
  if (pkg.menuName !== expected.name) problems.push(`the menu says "${pkg.menuName}", not "${expected.name}"`);
  const windowClass = expected.desktopName.replace(/\.desktop$/, "");
  if (pkg.windowClass !== windowClass)
    problems.push(`the launcher waits for the window "${pkg.windowClass}", not "${windowClass}"`);
  const folder = /^\/opt\/([^/]+)\//.exec(pkg.exec ?? "")?.[1];
  if (folder && folder !== expected.name) problems.push(`it installs in /opt/${folder}`);
  for (const [where, version] of Object.entries(pkg.versions))
    if (version !== expected.version) problems.push(`the ${where} says ${version}, not ${expected.version}`);
  return problems;
}
