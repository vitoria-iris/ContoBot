import {
  MASCOT_DEFAULT_COLORS,
  MASCOT_SHAPES,
  type MascotShape,
  mascotEyes,
  mascotOf,
  RAINBOW_ARCS,
} from "@contobot/tokens/look";

/**
 * ContBot's felt mascot on the phone, the rules shared by the views (`Mascote`), the stickers and the Live Activity's
 * faces. Pure (no React Native): unit-tested.
 */

const HEX = /^#[0-9a-f]{6}$/i;

export interface MascotWho {
  id?: string | null | undefined;
  name?: string | null | undefined;
  handle?: string | null | undefined;
  builtin?: string | null | undefined;
  mascot?: MascotShape | undefined;
  mascotColor?: `#${string}` | undefined;
}

/** An agent's mascot, as the web's `Avatar` picks it: the saved look, else a form by handle or name. */
export function mascotFor(who: MascotWho): { shape: MascotShape; color: `#${string}` } {
  return mascotOf(
    {
      ...(who.mascot ? { mascot: who.mascot } : {}),
      ...(who.mascotColor ? { mascotColor: who.mascotColor } : {}),
    },
    who.handle || who.name || who.id || "",
    // Looks that stand for the product before any agent is read carry no `builtin`, only its name.
    who.builtin === "right_hand" || /^(doug|contobot)$/i.test(who.handle || who.name || ""),
  );
}

/** The WebP size tier to use for a mascot drawn at `size` pt (iPhone 14 Pro Max @3x: 64pt = 192px exact). */
export type MascotTier = 192 | 384;

export function mascotTier(size: number): MascotTier {
  return size <= 64 ? 192 : 384;
}

/** The validated shape, color, and whether the color differs from the form's default. */
export function mascotColor(
  forma: string,
  cor?: string | null,
): { shape: MascotShape; color: `#${string}`; custom: boolean } {
  const shape: MascotShape = (MASCOT_SHAPES as readonly string[]).includes(forma) ? (forma as MascotShape) : "nuvem";
  const base = MASCOT_DEFAULT_COLORS[shape];
  const color = cor && HEX.test(cor) ? (cor.toLowerCase() as `#${string}`) : base;
  return { shape, color, custom: color !== base };
}

function pictureEnd(size: number | undefined): string {
  if (size === undefined) return ".png";
  if (size <= 64) return "-192.webp";
  if (size <= 128) return "-384.webp";
  return ".png";
}

/**
 * The pictures (under `/mascotes`, also bundled locally by `mascot-assets.ts` for WebP tiers) that draw a mascot:
 * the finished render in the form's default color, else the felt pieces to tint and, over them, the eyes in the tone
 * that color asks for (`mascotEyes`). When `size` is omitted, returns the 1024 px `.png` paths.
 */
export function mascotArt(forma: string, cor?: string | null, size?: number) {
  const { shape, color, custom } = mascotColor(forma, cor);
  const dir = `/mascotes/${shape}/${shape}`;
  const end = pictureEnd(size);
  const miniEnd = size !== undefined ? "-192.webp" : ".png";
  if (!custom) return { plain: `${dir}${end}`, mini: `${dir}-mini${miniEnd}`, pieces: [], details: null };
  const pieces: { texture: string; color: string }[] =
    shape === "arco-iris"
      ? [
          ...RAINBOW_ARCS.map((c, i) => ({ texture: `${dir}-textura-${i + 1}${end}`, color: c as string })),
          { texture: `${dir}-textura-4${end}`, color },
        ]
      : [{ texture: `${dir}-textura${end}`, color }];
  return { plain: null, mini: null, pieces, details: `${dir}-olhos-${mascotEyes(color)}${end}` };
}

/** Every unique picture path for a given WebP size tier (for preloading). */
export function mascotAllPaths(tier: MascotTier): string[] {
  const end = `-${tier}.webp`;
  const paths: string[] = [];
  for (const shape of MASCOT_SHAPES) {
    const dir = `/mascotes/${shape}/${shape}`;
    paths.push(`${dir}${end}`);
    if (tier === 192) paths.push(`${dir}-mini-192.webp`);
    if (shape === "arco-iris") {
      for (let i = 1; i <= 4; i++) paths.push(`${dir}-textura-${i}${end}`);
    } else {
      paths.push(`${dir}-textura${end}`);
    }
    paths.push(`${dir}-olhos-pretos${end}`, `${dir}-olhos-brancos${end}`);
  }
  return paths;
}
