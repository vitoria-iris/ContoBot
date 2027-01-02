import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { appDrawn, holdBootCover } from "../src/lib/boot-cover";

/** A page as index.html leaves it: `#root` empty and the boot screen beside it, already on screen. */
function page(opacity = "1") {
  document.body.innerHTML =
    '<div id="root"></div><div class="boot" aria-hidden="true"><div class="boot__ghost"></div></div>';
  const root = document.getElementById("root") as HTMLElement;
  const cover = document.querySelector(".boot") as HTMLElement;
  cover.style.opacity = opacity;
  const later: (() => void)[] = [];
  const env = {
    frame: (run: () => void) => run(),
    later: (run: () => void) => void later.push(run),
    still: () => false,
  };
  return { root, cover, later, env };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the boot screen over the app", () => {
  test("stays while the app shows nothing, or only the workspace's opening", async () => {
    const { root, cover, env } = page();
    holdBootCover(root, env);
    root.innerHTML = '<div class="sky-boot vd-boot"></div>';
    await settle();
    expect(cover.isConnected).toBe(true);
    expect(cover.style.opacity).toBe("1");
  });

  test("stays over the workspace's empty frame on the web; the desktop app's own cover thins into it", () => {
    const { root } = page();
    root.innerHTML = '<div class="shell shell-ghost"></div>';
    expect(appDrawn(root)).toBe(false);
    document.documentElement.setAttribute("data-desktop-boot", "");
    try {
      expect(appDrawn(root)).toBe(true);
    } finally {
      document.documentElement.removeAttribute("data-desktop-boot");
    }
  });

  test("waits for the workspace's panels to fill, but never for good", async () => {
    const shell = (main: string) =>
      `<div class="shell"><div class="shell__pages"><main class="shell__main">${main}</main></div></div>`;
    const filled = page();
    holdBootCover(filled.root, filled.env);
    filled.root.innerHTML = shell("");
    await settle();
    expect(filled.cover.style.opacity).toBe("1");
    filled.root.innerHTML = shell("<h1>Início</h1>");
    await settle();
    expect(filled.cover.style.opacity).toBe("0");

    const stuck = page();
    holdBootCover(stuck.root, stuck.env);
    stuck.root.innerHTML = shell("");
    await settle();
    expect(stuck.cover.style.opacity).toBe("1");
    for (const run of stuck.later.splice(0)) run();
    expect(stuck.cover.style.opacity).toBe("0");
  });

  test("index.html draws the app's frame only under the desktop app's cover", () => {
    const html = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
    expect(html).toContain("\n      .boot__ghost { display: none; }");
    const shown = [...html.matchAll(/^\s*(.*\.boot__ghost) \{[^}]*display: grid/gm)].map((m) => m[1]);
    expect(shown).toEqual(["html[data-desktop-boot] .boot__ghost"]);
  });

  test("fades into the app once it draws something of its own, then goes", async () => {
    const { root, cover, later, env } = page();
    holdBootCover(root, env);
    root.innerHTML = '<div class="shell"><aside class="sidebar"><a>Início</a></aside></div>';
    await settle();
    expect(cover.style.opacity).toBe("0");
    expect(cover.style.transition).toContain("opacity");
    expect(cover.style.pointerEvents).toBe("none");
    for (const run of later) run();
    expect(cover.isConnected).toBe(false);
  });

  test("one not on screen yet (a fast load) goes at once, without a fade", async () => {
    const { root, cover, env } = page("0");
    holdBootCover(root, env);
    root.innerHTML = "<main></main>";
    await settle();
    expect(cover.isConnected).toBe(false);
  });

  test("a boot that failed keeps its box: it says what happened", () => {
    const { root, cover, env } = page();
    cover.innerHTML = '<div class="boot__box" role="alert"></div>';
    holdBootCover(root, env)();
    expect(cover.isConnected).toBe(true);
  });

  test("what counts as drawn", () => {
    const root = document.createElement("div");
    expect(appDrawn(root)).toBe(false);
    root.innerHTML = '<div class="sky-boot"></div>';
    expect(appDrawn(root)).toBe(false);
    root.innerHTML = "<main></main>";
    expect(appDrawn(root)).toBe(true);
  });
});
