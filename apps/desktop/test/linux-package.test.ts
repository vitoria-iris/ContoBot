import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BRAND_NAME } from "@contobot/i18n/brand";
import { entryText, PACKAGE_ENTRY } from "../electron/main/protocol-client";
import pkg from "../package.json";
import { asarVersion, debVersion, type LinuxPackage, packageProblems, readDeb } from "../scripts/linux-package";
import { buildCount, numberedConfig } from "../scripts/local-build";

const DESKTOP = resolve(import.meta.dir, "..");
const settings = Bun.YAML.parse(readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8")) as {
  productName: string;
  linux: { executableName: string; syncDesktopName: boolean };
  deb: { packageName: string };
  protocols: { name: string }[];
};

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "contobot-linux-package-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An archive as Electron packs it, with only a package.json inside. */
function asar(path: string, version: string): void {
  const body = JSON.stringify({ name: "@contobot/desktop", version });
  const json = JSON.stringify({ files: { "package.json": { size: body.length, offset: "0" } } });
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  writeFileSync(path, Buffer.concat([head, Buffer.from(json.padEnd(padded, "\0")), Buffer.from(body)]));
}

const launcher = (name: string, windowClass = name === "ContoBot" ? "contobot" : name) =>
  `[Desktop Entry]\nName=${name}\nExec=/opt/${name}/contobot %U\nStartupWMClass=${windowClass}\n`;

/** A `.deb` with the three things that say a name or a version. */
function deb(name: string, packageVersion: string, appVersion: string): string {
  const root = join(dir, "root");
  for (const part of ["DEBIAN", "usr/share/applications", `opt/${name}/resources`])
    mkdirSync(join(root, part), { recursive: true });
  writeFileSync(
    join(root, "DEBIAN/control"),
    `Package: contbot\nVersion: ${debVersion(packageVersion)}\nArchitecture: amd64\nMaintainer: a <a@example.com>\nDescription: x\n`,
  );
  writeFileSync(join(root, "usr/share/applications/contobot.desktop"), launcher(name));
  asar(join(root, `opt/${name}/resources/app.asar`), appVersion);
  const file = join(dir, "x.deb");
  const built = Bun.spawnSync(["dpkg-deb", "--root-owner-group", "-b", root, file], { stderr: "pipe" });
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  return file;
}

describe("what a Linux installer says it is", () => {
  const version = "0.8.26-contobot.14538";
  const good: LinuxPackage = {
    menuName: "ContoBot",
    windowClass: "contobot",
    exec: "/opt/ContoBot/contobot %U",
    versions: { package: version, app: version },
  };

  test("v1.0.0's name and a version of its own are refused", () => {
    const expected = { name: BRAND_NAME, version, desktopName: pkg.desktopName };
    expect(packageProblems(good, expected)).toEqual([]);
    expect(
      packageProblems(
        { ...good, menuName: "ContBot", windowClass: "ContBot", exec: "/opt/ContBot/contobot %U" },
        expected,
      ),
    ).toHaveLength(3);
    // What `electron-builder` run by hand writes: the base alone, the same for every build.
    expect(packageProblems({ ...good, versions: { package: "0.8.26", app: version } }, expected)).toEqual([
      `the package says 0.8.26, not ${version}`,
    ]);
    expect(packageProblems({ ...good, versions: { app: null } }, expected)).toHaveLength(1);
  });

  test("the app's version is read from its archive", () => {
    asar(join(dir, "app.asar"), version);
    expect(asarVersion(join(dir, "app.asar"))).toBe(version);
  });

  test.skipIf(!Bun.which("dpkg-deb"))("a finished .deb is read whole", () => {
    expect(
      packageProblems(readDeb(deb("ContoBot", version, version)), {
        name: BRAND_NAME,
        version,
        desktopName: pkg.desktopName,
      }),
    ).toEqual([]);
    rmSync(join(dir, "root"), { recursive: true });
    expect(
      packageProblems(readDeb(deb("ContBot", "0.8.26", version)), {
        name: BRAND_NAME,
        version,
        desktopName: pkg.desktopName,
      }),
    ).toHaveLength(4);
  });
});

describe("the names and the number an installer is built with", () => {
  test("every name a person reads is the product's", () => {
    expect(settings.productName).toBe(BRAND_NAME);
    expect(settings.protocols.map((p) => p.name)).toEqual([BRAND_NAME]);
    expect(entryText(["/a"])).toContain(`\nName=${BRAND_NAME}\n`);
    // The window, the two launchers and the package's file go by one name, or the dock shows another app.
    expect(settings.linux.syncDesktopName).toBe(true);
    expect(pkg.desktopName).toBe(`${settings.linux.executableName}.desktop`);
    expect(entryText(["/a"])).toContain(`\nStartupWMClass=${settings.linux.executableName}\n`);
    expect(entryText(["/a"])).toContain(`\nIcon=${settings.linux.executableName}\n`);
  });

  test("the .deb updates the one v1.0.0 installed, and the app knows its launcher", () => {
    expect(settings.deb.packageName).toBe("contbot");
    expect(PACKAGE_ENTRY).toBe(`/usr/share/applications/${settings.linux.executableName}.desktop`);
  });

  test("a build carries package.json's version and its own number", () => {
    const build = buildCount(["--build", "14538"], DESKTOP, "");
    expect(numberedConfig(settings, pkg.version, build).extraMetadata.version).toBe(`${pkg.version}-contobot.14538`);
    expect(() => buildCount(["--build", "x"], DESKTOP, "")).toThrow();
  });

  test("the app says the version of the download page", () => {
    expect(pkg.version).toBe("1.0.0");
  });

  test.skipIf(!Bun.which("dpkg"))("apt takes it as newer than every 0.8.26 and than an earlier build of itself", () => {
    const newer = (a: string, b: string) => Bun.spawnSync(["dpkg", "--compare-versions", a, "gt", b]).exitCode === 0;
    const next = debVersion(numberedConfig({}, pkg.version, 14_538).extraMetadata.version);
    // The release v1.0.0's own package, a later one of the same base, one built by hand, and the build before.
    for (const old of ["0.8.26~contbot.13901", "0.8.26~contobot.99999", "0.8.26", "1.0.0~contobot.14537"])
      expect({ old, newer: newer(next, old) }).toEqual({ old, newer: true });
    expect(newer("0.8.26~contobot.99999", next)).toBe(false);
  });
});
