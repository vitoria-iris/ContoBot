/**
 * The person's highlight color on the phone (`chatPrefs.accent`, packages/client/src/lib/accent.ts). The screens are
 * written in ContoBot's green, the default: `accented` swaps each tone of that green, in a color, a gradient or a whole
 * look, for the same tone of the chosen palette, keeping its alpha. With the default it hands back what it was given.
 * Call it while drawing, never at a module's top level, where the choice isn't known yet. An agent's own color never
 * goes through it. Pure, so it is unit-tested.
 */
import { ACCENT_TONES, type Accent, DEFAULT_ACCENT } from "@contobot/client/lib/accent";

let current: Accent = DEFAULT_ACCENT;

export const currentAccent = () => current;

/** Set by the theme before it redraws the app. */
export const setCurrentAccent = (accent: Accent) => {
  current = accent;
};

type Rgb = [number, number, number];

const rgbOf = (hex: string): Rgb => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];
const hexOf = (rgb: Rgb) => `#${rgb.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
const whiten = (hex: string, share: number) => hexOf(rgbOf(hex).map((n) => Math.round(n + (255 - n) * share)) as Rgb);

/** The green's tones as the screens write them, each with the tone that stands for it in another palette. */
function tonesOf(accent: Accent): string[] {
  const { light, dark } = ACCENT_TONES[accent];
  return [dark.primaria, light.primaria, light.forte, dark.forte, whiten(dark.forte, 0.35), dark.suave, light.suave];
}

const GREEN = [...tonesOf(DEFAULT_ACCENT)];
/** The pale step the green's gradients start from. */
GREEN[4] = "#aae7e0";

const tables = new Map<Accent, Map<string, Rgb>>();

function tableOf(accent: Accent): Map<string, Rgb> {
  let table = tables.get(accent);
  if (!table) {
    const tones = tonesOf(accent);
    table = new Map(GREEN.map((green, i) => [rgbOf(green).join(","), rgbOf(tones[i] as string)]));
    tables.set(accent, table);
  }
  return table;
}

/** `#rrggbb(aa)`, `rgb(a)(r, g, b…` and a bare `r, g, b`. */
const COLOR = /#([0-9a-f]{6})([0-9a-f]{2})?(?![0-9a-f])|(?<![\d.])(\d{1,3}), ?(\d{1,3}), ?(\d{1,3})(?![\d.])/gi;

function recolor(text: string, table: Map<string, Rgb>): string {
  return text.replace(COLOR, (match, hex, alpha, r, g, b) => {
    const to = table.get(hex ? rgbOf(`#${hex}`).join(",") : `${r},${g},${b}`);
    if (!to) return match;
    return hex ? `${hexOf(to)}${alpha ?? ""}` : to.join(", ");
  });
}

const done = new WeakMap<object, Map<Accent, unknown>>();

export function accented<T>(value: T, accent: Accent = current): T {
  if (accent === DEFAULT_ACCENT) return value;
  if (typeof value === "string") return recolor(value, tableOf(accent)) as T;
  if (value === null || typeof value !== "object") return value;
  const plain = Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype;
  if (!plain) return value;
  // A color as a shader or a canvas takes it: `[r, g, b]` or `[r, g, b, a]`, each 0 to 1.
  if (Array.isArray(value) && (value.length === 3 || value.length === 4) && value.every((n) => typeof n === "number")) {
    const to = tableOf(accent).get(
      value
        .slice(0, 3)
        .map((n: number) => Math.round(n * 255))
        .join(","),
    );
    return (to ? [...to.map((n) => n / 255), ...value.slice(3)] : value) as T;
  }
  const byAccent = done.get(value) ?? new Map<Accent, unknown>();
  done.set(value, byAccent);
  let out = byAccent.get(accent);
  if (out === undefined) {
    out = Array.isArray(value)
      ? value.map((item) => accented(item, accent))
      : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, accented(item, accent)]));
    byAccent.set(accent, out);
  }
  return out as T;
}
