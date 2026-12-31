import { Image as ExpoImage } from "expo-image";
import { type ImageRequireSource, Image as RNImage } from "react-native";
import { mascotAllPaths } from "./mascot";

/**
 * Bundled WebP mascot assets pointing directly to `apps/web/public/mascotes/` (single source of truth, zero duplicate
 * binaries in git). Total size across all 12 forms is ~424 KB for 192 px and ~616 KB for 384 px (~1.04 MB total vs
 * 20 MB for the 1024 px PNGs). Keeping them in the app bundle eliminates HTTP latency, disk misses on cold start, and
 * white/gray loading flashes on every return to the home screen.
 */
const ASSETS: Record<string, ImageRequireSource> = {
  // arco-iris
  "/mascotes/arco-iris/arco-iris-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-192.webp"),
  "/mascotes/arco-iris/arco-iris-384.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-384.webp"),
  "/mascotes/arco-iris/arco-iris-mini-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-mini-192.webp"),
  "/mascotes/arco-iris/arco-iris-textura-1-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-1-192.webp"),
  "/mascotes/arco-iris/arco-iris-textura-1-384.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-1-384.webp"),
  "/mascotes/arco-iris/arco-iris-textura-2-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-2-192.webp"),
  "/mascotes/arco-iris/arco-iris-textura-2-384.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-2-384.webp"),
  "/mascotes/arco-iris/arco-iris-textura-3-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-3-192.webp"),
  "/mascotes/arco-iris/arco-iris-textura-3-384.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-3-384.webp"),
  "/mascotes/arco-iris/arco-iris-textura-4-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-4-192.webp"),
  "/mascotes/arco-iris/arco-iris-textura-4-384.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-textura-4-384.webp"),
  "/mascotes/arco-iris/arco-iris-olhos-pretos-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-olhos-pretos-192.webp"),
  "/mascotes/arco-iris/arco-iris-olhos-pretos-384.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-olhos-pretos-384.webp"),
  "/mascotes/arco-iris/arco-iris-olhos-brancos-192.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-olhos-brancos-192.webp"),
  "/mascotes/arco-iris/arco-iris-olhos-brancos-384.webp": require("../../../web/public/mascotes/arco-iris/arco-iris-olhos-brancos-384.webp"),
  // cadeado
  "/mascotes/cadeado/cadeado-192.webp": require("../../../web/public/mascotes/cadeado/cadeado-192.webp"),
  "/mascotes/cadeado/cadeado-384.webp": require("../../../web/public/mascotes/cadeado/cadeado-384.webp"),
  "/mascotes/cadeado/cadeado-mini-192.webp": require("../../../web/public/mascotes/cadeado/cadeado-mini-192.webp"),
  "/mascotes/cadeado/cadeado-textura-192.webp": require("../../../web/public/mascotes/cadeado/cadeado-textura-192.webp"),
  "/mascotes/cadeado/cadeado-textura-384.webp": require("../../../web/public/mascotes/cadeado/cadeado-textura-384.webp"),
  "/mascotes/cadeado/cadeado-olhos-pretos-192.webp": require("../../../web/public/mascotes/cadeado/cadeado-olhos-pretos-192.webp"),
  "/mascotes/cadeado/cadeado-olhos-pretos-384.webp": require("../../../web/public/mascotes/cadeado/cadeado-olhos-pretos-384.webp"),
  "/mascotes/cadeado/cadeado-olhos-brancos-192.webp": require("../../../web/public/mascotes/cadeado/cadeado-olhos-brancos-192.webp"),
  "/mascotes/cadeado/cadeado-olhos-brancos-384.webp": require("../../../web/public/mascotes/cadeado/cadeado-olhos-brancos-384.webp"),
  // circulo
  "/mascotes/circulo/circulo-192.webp": require("../../../web/public/mascotes/circulo/circulo-192.webp"),
  "/mascotes/circulo/circulo-384.webp": require("../../../web/public/mascotes/circulo/circulo-384.webp"),
  "/mascotes/circulo/circulo-mini-192.webp": require("../../../web/public/mascotes/circulo/circulo-mini-192.webp"),
  "/mascotes/circulo/circulo-textura-192.webp": require("../../../web/public/mascotes/circulo/circulo-textura-192.webp"),
  "/mascotes/circulo/circulo-textura-384.webp": require("../../../web/public/mascotes/circulo/circulo-textura-384.webp"),
  "/mascotes/circulo/circulo-olhos-pretos-192.webp": require("../../../web/public/mascotes/circulo/circulo-olhos-pretos-192.webp"),
  "/mascotes/circulo/circulo-olhos-pretos-384.webp": require("../../../web/public/mascotes/circulo/circulo-olhos-pretos-384.webp"),
  "/mascotes/circulo/circulo-olhos-brancos-192.webp": require("../../../web/public/mascotes/circulo/circulo-olhos-brancos-192.webp"),
  "/mascotes/circulo/circulo-olhos-brancos-384.webp": require("../../../web/public/mascotes/circulo/circulo-olhos-brancos-384.webp"),
  // estrela
  "/mascotes/estrela/estrela-192.webp": require("../../../web/public/mascotes/estrela/estrela-192.webp"),
  "/mascotes/estrela/estrela-384.webp": require("../../../web/public/mascotes/estrela/estrela-384.webp"),
  "/mascotes/estrela/estrela-mini-192.webp": require("../../../web/public/mascotes/estrela/estrela-mini-192.webp"),
  "/mascotes/estrela/estrela-textura-192.webp": require("../../../web/public/mascotes/estrela/estrela-textura-192.webp"),
  "/mascotes/estrela/estrela-textura-384.webp": require("../../../web/public/mascotes/estrela/estrela-textura-384.webp"),
  "/mascotes/estrela/estrela-olhos-pretos-192.webp": require("../../../web/public/mascotes/estrela/estrela-olhos-pretos-192.webp"),
  "/mascotes/estrela/estrela-olhos-pretos-384.webp": require("../../../web/public/mascotes/estrela/estrela-olhos-pretos-384.webp"),
  "/mascotes/estrela/estrela-olhos-brancos-192.webp": require("../../../web/public/mascotes/estrela/estrela-olhos-brancos-192.webp"),
  "/mascotes/estrela/estrela-olhos-brancos-384.webp": require("../../../web/public/mascotes/estrela/estrela-olhos-brancos-384.webp"),
  // gota
  "/mascotes/gota/gota-192.webp": require("../../../web/public/mascotes/gota/gota-192.webp"),
  "/mascotes/gota/gota-384.webp": require("../../../web/public/mascotes/gota/gota-384.webp"),
  "/mascotes/gota/gota-mini-192.webp": require("../../../web/public/mascotes/gota/gota-mini-192.webp"),
  "/mascotes/gota/gota-textura-192.webp": require("../../../web/public/mascotes/gota/gota-textura-192.webp"),
  "/mascotes/gota/gota-textura-384.webp": require("../../../web/public/mascotes/gota/gota-textura-384.webp"),
  "/mascotes/gota/gota-olhos-pretos-192.webp": require("../../../web/public/mascotes/gota/gota-olhos-pretos-192.webp"),
  "/mascotes/gota/gota-olhos-pretos-384.webp": require("../../../web/public/mascotes/gota/gota-olhos-pretos-384.webp"),
  "/mascotes/gota/gota-olhos-brancos-192.webp": require("../../../web/public/mascotes/gota/gota-olhos-brancos-192.webp"),
  "/mascotes/gota/gota-olhos-brancos-384.webp": require("../../../web/public/mascotes/gota/gota-olhos-brancos-384.webp"),
  // hexagono
  "/mascotes/hexagono/hexagono-192.webp": require("../../../web/public/mascotes/hexagono/hexagono-192.webp"),
  "/mascotes/hexagono/hexagono-384.webp": require("../../../web/public/mascotes/hexagono/hexagono-384.webp"),
  "/mascotes/hexagono/hexagono-mini-192.webp": require("../../../web/public/mascotes/hexagono/hexagono-mini-192.webp"),
  "/mascotes/hexagono/hexagono-textura-192.webp": require("../../../web/public/mascotes/hexagono/hexagono-textura-192.webp"),
  "/mascotes/hexagono/hexagono-textura-384.webp": require("../../../web/public/mascotes/hexagono/hexagono-textura-384.webp"),
  "/mascotes/hexagono/hexagono-olhos-pretos-192.webp": require("../../../web/public/mascotes/hexagono/hexagono-olhos-pretos-192.webp"),
  "/mascotes/hexagono/hexagono-olhos-pretos-384.webp": require("../../../web/public/mascotes/hexagono/hexagono-olhos-pretos-384.webp"),
  "/mascotes/hexagono/hexagono-olhos-brancos-192.webp": require("../../../web/public/mascotes/hexagono/hexagono-olhos-brancos-192.webp"),
  "/mascotes/hexagono/hexagono-olhos-brancos-384.webp": require("../../../web/public/mascotes/hexagono/hexagono-olhos-brancos-384.webp"),
  // losango
  "/mascotes/losango/losango-192.webp": require("../../../web/public/mascotes/losango/losango-192.webp"),
  "/mascotes/losango/losango-384.webp": require("../../../web/public/mascotes/losango/losango-384.webp"),
  "/mascotes/losango/losango-mini-192.webp": require("../../../web/public/mascotes/losango/losango-mini-192.webp"),
  "/mascotes/losango/losango-textura-192.webp": require("../../../web/public/mascotes/losango/losango-textura-192.webp"),
  "/mascotes/losango/losango-textura-384.webp": require("../../../web/public/mascotes/losango/losango-textura-384.webp"),
  "/mascotes/losango/losango-olhos-pretos-192.webp": require("../../../web/public/mascotes/losango/losango-olhos-pretos-192.webp"),
  "/mascotes/losango/losango-olhos-pretos-384.webp": require("../../../web/public/mascotes/losango/losango-olhos-pretos-384.webp"),
  "/mascotes/losango/losango-olhos-brancos-192.webp": require("../../../web/public/mascotes/losango/losango-olhos-brancos-192.webp"),
  "/mascotes/losango/losango-olhos-brancos-384.webp": require("../../../web/public/mascotes/losango/losango-olhos-brancos-384.webp"),
  // nuvem
  "/mascotes/nuvem/nuvem-192.webp": require("../../../web/public/mascotes/nuvem/nuvem-192.webp"),
  "/mascotes/nuvem/nuvem-384.webp": require("../../../web/public/mascotes/nuvem/nuvem-384.webp"),
  "/mascotes/nuvem/nuvem-mini-192.webp": require("../../../web/public/mascotes/nuvem/nuvem-mini-192.webp"),
  "/mascotes/nuvem/nuvem-textura-192.webp": require("../../../web/public/mascotes/nuvem/nuvem-textura-192.webp"),
  "/mascotes/nuvem/nuvem-textura-384.webp": require("../../../web/public/mascotes/nuvem/nuvem-textura-384.webp"),
  "/mascotes/nuvem/nuvem-olhos-pretos-192.webp": require("../../../web/public/mascotes/nuvem/nuvem-olhos-pretos-192.webp"),
  "/mascotes/nuvem/nuvem-olhos-pretos-384.webp": require("../../../web/public/mascotes/nuvem/nuvem-olhos-pretos-384.webp"),
  "/mascotes/nuvem/nuvem-olhos-brancos-192.webp": require("../../../web/public/mascotes/nuvem/nuvem-olhos-brancos-192.webp"),
  "/mascotes/nuvem/nuvem-olhos-brancos-384.webp": require("../../../web/public/mascotes/nuvem/nuvem-olhos-brancos-384.webp"),
  // pentagono
  "/mascotes/pentagono/pentagono-192.webp": require("../../../web/public/mascotes/pentagono/pentagono-192.webp"),
  "/mascotes/pentagono/pentagono-384.webp": require("../../../web/public/mascotes/pentagono/pentagono-384.webp"),
  "/mascotes/pentagono/pentagono-mini-192.webp": require("../../../web/public/mascotes/pentagono/pentagono-mini-192.webp"),
  "/mascotes/pentagono/pentagono-textura-192.webp": require("../../../web/public/mascotes/pentagono/pentagono-textura-192.webp"),
  "/mascotes/pentagono/pentagono-textura-384.webp": require("../../../web/public/mascotes/pentagono/pentagono-textura-384.webp"),
  "/mascotes/pentagono/pentagono-olhos-pretos-192.webp": require("../../../web/public/mascotes/pentagono/pentagono-olhos-pretos-192.webp"),
  "/mascotes/pentagono/pentagono-olhos-pretos-384.webp": require("../../../web/public/mascotes/pentagono/pentagono-olhos-pretos-384.webp"),
  "/mascotes/pentagono/pentagono-olhos-brancos-192.webp": require("../../../web/public/mascotes/pentagono/pentagono-olhos-brancos-192.webp"),
  "/mascotes/pentagono/pentagono-olhos-brancos-384.webp": require("../../../web/public/mascotes/pentagono/pentagono-olhos-brancos-384.webp"),
  // quadrado
  "/mascotes/quadrado/quadrado-192.webp": require("../../../web/public/mascotes/quadrado/quadrado-192.webp"),
  "/mascotes/quadrado/quadrado-384.webp": require("../../../web/public/mascotes/quadrado/quadrado-384.webp"),
  "/mascotes/quadrado/quadrado-mini-192.webp": require("../../../web/public/mascotes/quadrado/quadrado-mini-192.webp"),
  "/mascotes/quadrado/quadrado-textura-192.webp": require("../../../web/public/mascotes/quadrado/quadrado-textura-192.webp"),
  "/mascotes/quadrado/quadrado-textura-384.webp": require("../../../web/public/mascotes/quadrado/quadrado-textura-384.webp"),
  "/mascotes/quadrado/quadrado-olhos-pretos-192.webp": require("../../../web/public/mascotes/quadrado/quadrado-olhos-pretos-192.webp"),
  "/mascotes/quadrado/quadrado-olhos-pretos-384.webp": require("../../../web/public/mascotes/quadrado/quadrado-olhos-pretos-384.webp"),
  "/mascotes/quadrado/quadrado-olhos-brancos-192.webp": require("../../../web/public/mascotes/quadrado/quadrado-olhos-brancos-192.webp"),
  "/mascotes/quadrado/quadrado-olhos-brancos-384.webp": require("../../../web/public/mascotes/quadrado/quadrado-olhos-brancos-384.webp"),
  // torre
  "/mascotes/torre/torre-192.webp": require("../../../web/public/mascotes/torre/torre-192.webp"),
  "/mascotes/torre/torre-384.webp": require("../../../web/public/mascotes/torre/torre-384.webp"),
  "/mascotes/torre/torre-mini-192.webp": require("../../../web/public/mascotes/torre/torre-mini-192.webp"),
  "/mascotes/torre/torre-textura-192.webp": require("../../../web/public/mascotes/torre/torre-textura-192.webp"),
  "/mascotes/torre/torre-textura-384.webp": require("../../../web/public/mascotes/torre/torre-textura-384.webp"),
  "/mascotes/torre/torre-olhos-pretos-192.webp": require("../../../web/public/mascotes/torre/torre-olhos-pretos-192.webp"),
  "/mascotes/torre/torre-olhos-pretos-384.webp": require("../../../web/public/mascotes/torre/torre-olhos-pretos-384.webp"),
  "/mascotes/torre/torre-olhos-brancos-192.webp": require("../../../web/public/mascotes/torre/torre-olhos-brancos-192.webp"),
  "/mascotes/torre/torre-olhos-brancos-384.webp": require("../../../web/public/mascotes/torre/torre-olhos-brancos-384.webp"),
  // triangulo
  "/mascotes/triangulo/triangulo-192.webp": require("../../../web/public/mascotes/triangulo/triangulo-192.webp"),
  "/mascotes/triangulo/triangulo-384.webp": require("../../../web/public/mascotes/triangulo/triangulo-384.webp"),
  "/mascotes/triangulo/triangulo-mini-192.webp": require("../../../web/public/mascotes/triangulo/triangulo-mini-192.webp"),
  "/mascotes/triangulo/triangulo-textura-192.webp": require("../../../web/public/mascotes/triangulo/triangulo-textura-192.webp"),
  "/mascotes/triangulo/triangulo-textura-384.webp": require("../../../web/public/mascotes/triangulo/triangulo-textura-384.webp"),
  "/mascotes/triangulo/triangulo-olhos-pretos-192.webp": require("../../../web/public/mascotes/triangulo/triangulo-olhos-pretos-192.webp"),
  "/mascotes/triangulo/triangulo-olhos-pretos-384.webp": require("../../../web/public/mascotes/triangulo/triangulo-olhos-pretos-384.webp"),
  "/mascotes/triangulo/triangulo-olhos-brancos-192.webp": require("../../../web/public/mascotes/triangulo/triangulo-olhos-brancos-192.webp"),
  "/mascotes/triangulo/triangulo-olhos-brancos-384.webp": require("../../../web/public/mascotes/triangulo/triangulo-olhos-brancos-384.webp"),
};

/** Returns the bundled static asset for a mascot WebP path, or undefined if none matches. */
export function mascotAsset(path: string): ImageRequireSource | undefined {
  return ASSETS[path];
}

/** Tracks asset keys that have finished loading in memory during this session so remounts paint on frame 0. */
const readyKeys = new Set<string>();

export const isMascotReady = (key: string): boolean => readyKeys.has(key);
export const markMascotReady = (key: string): void => {
  readyKeys.add(key);
};
export const resetMascotReady = (): void => {
  readyKeys.clear();
};

let prefetchPromise: Promise<void> | null = null;

/**
 * Warms all 12 forms' 192 px WebP assets into expo-image's memory-disk cache. Safe to call on launch and whenever the
 * app returns to the foreground (in case iOS evicted bitmaps under memory pressure).
 */
export function prefetchMascots(force = false): Promise<void> {
  if (prefetchPromise && !force) return prefetchPromise;
  const uris: string[] = [];
  for (const path of mascotAllPaths(192)) {
    const mod = ASSETS[path];
    if (mod === undefined) continue;
    const resolved = RNImage.resolveAssetSource?.(mod);
    if (resolved?.uri) uris.push(resolved.uri);
  }
  if (uris.length === 0) return Promise.resolve();
  prefetchPromise = ExpoImage.prefetch(uris, { cachePolicy: "memory-disk" })
    .then(() => {
      for (const path of mascotAllPaths(192)) readyKeys.add(path);
    })
    .catch(() => {
      prefetchPromise = null;
    });
  return prefetchPromise;
}
