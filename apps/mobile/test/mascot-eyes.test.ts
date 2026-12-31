import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MASCOT_DEFAULT_COLORS, MASCOT_SHAPES, mascotEyes } from "@contobot/tokens/look";
import { mascotAllPaths, mascotArt, mascotColor, mascotTier } from "../src/agent/mascot";

const webPublic = path.join(import.meta.dir, "../../../apps/web/public");
const assetsSource = readFileSync(path.join(import.meta.dir, "../src/agent/mascot-assets.ts"), "utf8");
const mascotComponent = readFileSync(path.join(import.meta.dir, "../src/agent/Mascote.tsx"), "utf8");
const previewComponent = readFileSync(path.join(import.meta.dir, "../src/agent/MascotPreview.tsx"), "utf8");

test("on the phone too, the color picks every form's eyes", () => {
  for (const shape of MASCOT_SHAPES) {
    expect(mascotArt(shape, "#fff1a8").details).toBe(`/mascotes/${shape}/${shape}-olhos-pretos.png`);
    expect(mascotArt(shape, "#14213d").details).toBe(`/mascotes/${shape}/${shape}-olhos-brancos.png`);
  }
});

test("sized mascot art picks WebP tiers while preserving B-014 eye color rules", () => {
  expect(mascotTier(16)).toBe(192);
  expect(mascotTier(56)).toBe(192);
  expect(mascotTier(64)).toBe(192);
  expect(mascotTier(88)).toBe(384);
  expect(mascotTier(96)).toBe(384);

  for (const shape of MASCOT_SHAPES) {
    expect(mascotArt(shape, MASCOT_DEFAULT_COLORS[shape], 56).plain).toBe(`/mascotes/${shape}/${shape}-192.webp`);
    expect(mascotArt(shape, MASCOT_DEFAULT_COLORS[shape], 24).mini).toBe(`/mascotes/${shape}/${shape}-mini-192.webp`);
    expect(mascotArt(shape, MASCOT_DEFAULT_COLORS[shape], 96).plain).toBe(`/mascotes/${shape}/${shape}-384.webp`);
    expect(mascotArt(shape, "#fff1a8", 64).details).toBe(`/mascotes/${shape}/${shape}-olhos-pretos-192.webp`);
    expect(mascotArt(shape, "#14213d", 64).details).toBe(`/mascotes/${shape}/${shape}-olhos-brancos-192.webp`);
    expect(mascotArt(shape, "#14213d", 96).details).toBe(`/mascotes/${shape}/${shape}-olhos-brancos-384.webp`);
  }
});

test("mascotColor preserves each agent's color and validates invalid hex inputs", () => {
  expect(mascotColor("nuvem", "#14213D")).toEqual({ shape: "nuvem", color: "#14213d", custom: true });
  expect(mascotColor("torre", MASCOT_DEFAULT_COLORS.torre)).toEqual({
    shape: "torre",
    color: MASCOT_DEFAULT_COLORS.torre,
    custom: false,
  });
  expect(mascotColor("gota", "invalid")).toEqual({
    shape: "gota",
    color: MASCOT_DEFAULT_COLORS.gota,
    custom: false,
  });
  expect(mascotEyes("#14213d")).toBe("brancos");
  expect(mascotEyes("#fff1a8")).toBe("pretos");
});

test("every 192 and 384 WebP path exists on disk and is bundled in mascot-assets.ts", () => {
  for (const tier of [192, 384] as const) {
    for (const file of mascotAllPaths(tier)) {
      expect(existsSync(path.join(webPublic, file)), file).toBe(true);
      expect(assetsSource, file).toContain(`"${file}": require("../../../web/public${file}")`);
    }
  }
});

test("mobile Mascote uses bundled assets, instant cache props, and colored preview", () => {
  expect(mascotComponent).toContain('cachePolicy="memory-disk"');
  expect(mascotComponent).toContain("transition={0}");
  expect(mascotComponent).toContain('priority="high"');
  expect(mascotComponent).toContain("allowDownscaling={false}");
  expect(mascotComponent).toContain("recyclingKey=");
  expect(mascotComponent).toContain("<MascotPreview");
  expect(previewComponent).toContain("mascotEyes(color)");
  for (const shape of MASCOT_SHAPES) {
    if (shape === "arco-iris") expect(previewComponent).toContain(`shape === "arco-iris"`);
    else expect(previewComponent).toContain(`case "${shape}":`);
  }
});
