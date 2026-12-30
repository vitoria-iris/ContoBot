import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import appConfig, { LEGACY_REDIRECTS } from "../app.config";

const APP = join(import.meta.dir, "..", "app");

describe("legacy routes", () => {
  test("the removed paths go to Conversas, the agents' setup to the team or the agent", () => {
    expect(Object.fromEntries(LEGACY_REDIRECTS.map((r) => [r.source, r.destination]))).toEqual({
      "/home": "/",
      "/new-agent": "/agents",
      "/agent-edit": "/agents",
      "/agent-delete": "/agents",
      "/agent-more/[id]": "/agent/[id]",
      "/agent-setup/[id]": "/agent/[id]",
      // The five tabs' addresses, kept by widgets, notices and links already out.
      "/chats": "/",
      "/you": "/tools",
      "/settings": "/tools",
      "/settings-sheet": "/tools",
    });
  });

  test("each redirect lands on a screen the app has", () => {
    for (const r of LEGACY_REDIRECTS) {
      const name = r.destination === "/" ? "(home)" : r.destination.slice(1);
      const here = [join("(app)", "(tabs)", name, "index.tsx"), join("(app)", `${name}.tsx`)];
      expect({ to: r.destination, exists: here.some((f) => existsSync(join(APP, f))) }).toEqual({
        to: r.destination,
        exists: true,
      });
    }
  });

  test("Conversas is the app's `/`, the places keep their addresses, and no redirect shadows a real route", () => {
    expect(existsSync(join(APP, "(app)", "(tabs)", "(home)", "index.tsx"))).toBe(true);
    // The four in the bar, and the places that left it, pushed: every address opens as before.
    for (const tab of ["agents", "activity", "tools"])
      expect(existsSync(join(APP, "(app)", "(tabs)", tab, "index.tsx"))).toBe(true);
    for (const page of ["portal/index", "reviews", "all-tools", "me/index"])
      expect(existsSync(join(APP, "(app)", `${page}.tsx`))).toBe(true);
    for (const r of LEGACY_REDIRECTS) {
      const name = r.source.slice(1);
      expect(existsSync(join(APP, `${name}.tsx`))).toBe(false);
      expect(existsSync(join(APP, "(app)", `${name}.tsx`))).toBe(false);
      expect(existsSync(join(APP, "(app)", "(tabs)", name))).toBe(false);
    }
  });

  test("the expo-router plugin carries them", () => {
    // biome-ignore lint/suspicious/noExplicitAny: the config's own type is loose here.
    const config = appConfig({ config: {} } as any);
    const router = config.plugins?.find((p) => Array.isArray(p) && p[0] === "expo-router");
    expect(router).toEqual(["expo-router", { redirects: LEGACY_REDIRECTS }]);
  });
});
