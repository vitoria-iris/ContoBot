import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { opensAtLogin } from "../electron/main/autostart";
import { SCHEME } from "../electron/main/deep-link";
import { APP_ID } from "../electron/main/paths";

const DESKTOP = resolve(import.meta.dir, "..");
const settings = Bun.YAML.parse(readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8")) as {
  appId: string;
  productName: string;
  nsis: { guid?: string; include: string; perMachine: boolean };
};
const script = readFileSync(join(DESKTOP, settings.nsis.include), "utf8");
const macro = (name: string): string =>
  script.slice(script.search(new RegExp(`^!macro ${name}\\b`, "m"))).split("!macroend")[0] ?? "";

/** The name electron-builder gives an app that sets no `nsis.guid`: a version 5 UUID of its appId, under its own namespace. */
function guidOf(appId: string): string {
  const namespace = Buffer.from("50e065bc313411e69bab38c9862bdaf3", "hex");
  const hash = createHash("sha1").update(namespace).update(appId).digest().subarray(0, 16);
  hash.writeUInt8((hash.readUInt8(6) & 0x0f) | 0x50, 6);
  hash.writeUInt8((hash.readUInt8(8) & 0x3f) | 0x80, 8);
  return hash.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

describe("the Windows installer updates the ContBot v1.0.0 installed", () => {
  test("it keeps the name Windows knows that app by, and never changes it", () => {
    // Read inside the published v1.0.0 installer. With another one Windows keeps both apps, side by side.
    expect(settings.nsis.guid).toBe("de68a6e1-74a7-5e90-a65e-a73e431ece1d");
    expect(settings.nsis.guid).toBe(guidOf("app.contbot.desktop"));
    expect(settings.nsis.perMachine).toBe(false);
    // The app itself keeps today's name and identifier, which the Mac's update asks for.
    expect(settings).toMatchObject({ appId: APP_ID, productName: "ContoBot" });
    expect(APP_ID).toBe("app.contobot.desktop");
  });

  test("the old app is closed, its links open the new one and its login item passes on with the person's choice", () => {
    expect(macro("customCheckAppRunning")).toContain('taskkill /IM "ContBot.exe"');
    for (const scheme of ["contbot", SCHEME]) {
      expect(macro("customInstall")).toContain(`!insertmacro dougbotSchemeOn "${scheme}"`);
      expect(macro("customUnInstall")).toContain(`!insertmacro dougbotSchemeOff "${scheme}"`);
    }
    expect(macro("customInstall")).toContain("!insertmacro contbotLoginItem");
    const login = macro("contbotLoginItem");
    // Task Manager's choice is there before the entry it holds off.
    expect(login.indexOf("SHSetValueW")).toBeGreaterThan(0);
    expect(login.indexOf("SHSetValueW")).toBeLessThan(login.indexOf("WriteRegStr"));
  });

  test("an item turned off in Task Manager is off, so no start of the app turns it on again", () => {
    expect(opensAtLogin({ openAtLogin: true, executableWillLaunchAtLogin: false }, "win32")).toBe(false);
    expect(opensAtLogin({ openAtLogin: true, executableWillLaunchAtLogin: true }, "win32")).toBe(true);
    expect(opensAtLogin({ openAtLogin: false, executableWillLaunchAtLogin: true }, "win32")).toBe(false);
    expect(opensAtLogin({ openAtLogin: true }, "darwin")).toBe(true);
  });
});
