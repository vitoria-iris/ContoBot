import type { MascotShape } from "@contobot/tokens/look";
import { Image } from "expo-image";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { serverUrl } from "@/lib/server";
import { MascotPreview } from "./MascotPreview";
import { mascotArt, mascotColor, mascotTier } from "./mascot";
import { isMascotReady, markMascotReady, mascotAsset } from "./mascot-assets";

/** Below this, the form's own small picture (`{forma}-mini-192.webp`) when its color is the default. */
const MINI_BELOW = 32;

function sourceFor(path: string, server: string) {
  return mascotAsset(path) ?? { uri: `${server}${path}` };
}

/**
 * ContoBot's felt mascot on the phone, the web's `Mascote` (packages/ui) drawn with native views. Uses bundled
 * 192/384 px WebP assets (`mascot-assets.ts`, single source in `apps/web/public/mascotes`) so mascots appear without
 * network waits on launch or on every return to the home screen. While an uncached layer decodes, a lightweight
 * colored silhouette (`MascotPreview`) holds the exact shape and color, and the untinted light-gray `multiply` felt
 * texture stays hidden until its tinted base layer is ready — preventing the white/gray shapeless flash.
 * In the form's default color it is the finished render; in any other color each felt piece is its texture tinted to
 * the color, the texture again over it in `multiply` for the felt's light and fibers, brightened by 1.15 as on the web,
 * and the eyes on top (`mascotEyes`, black or white by the color's contrast).
 */
export function Mascote({ forma, cor, size }: { forma: MascotShape; cor?: string | null; size: number }) {
  const tier = mascotTier(size);
  const { shape, color } = mascotColor(forma, cor);
  const art = mascotArt(forma, cor, tier === 192 ? 64 : 96);
  const server = serverUrl();
  const box = { width: size, height: size };

  if (art.plain) {
    const path = size < MINI_BELOW ? art.mini : art.plain;
    return <PlainMascote shape={shape} color={color} size={size} path={path} server={server} />;
  }

  return (
    <TintedMascote
      shape={shape}
      color={color}
      size={size}
      box={box}
      pieces={art.pieces}
      details={art.details ?? ""}
      server={server}
    />
  );
}

function PlainMascote({
  shape,
  color,
  size,
  path,
  server,
}: {
  shape: MascotShape;
  color: string;
  size: number;
  path: string;
  server: string;
}) {
  const [ready, setReady] = useState(() => isMascotReady(path));
  useEffect(() => {
    setReady(isMascotReady(path));
  }, [path]);
  const onLoad = useCallback(() => {
    markMascotReady(path);
    setReady(true);
  }, [path]);

  return (
    <View style={{ width: size, height: size }} accessible={false}>
      {ready ? null : (
        <View style={StyleSheet.absoluteFill}>
          <MascotPreview shape={shape} color={color} size={size} />
        </View>
      )}
      <Image
        source={sourceFor(path, server)}
        recyclingKey={path}
        transition={0}
        priority="high"
        allowDownscaling={false}
        style={[StyleSheet.absoluteFill, !ready && styles.hidden]}
        contentFit="contain"
        cachePolicy="memory-disk"
        onLoad={onLoad}
        accessible={false}
      />
    </View>
  );
}

function TintedMascote({
  shape,
  color,
  size,
  box,
  pieces,
  details,
  server,
}: {
  shape: MascotShape;
  color: string;
  size: number;
  box: { width: number; height: number };
  pieces: { texture: string; color: string }[];
  details: string;
  server: string;
}) {
  const compositeKey = `${shape}:${color}:${pieces.map((p) => p.texture).join(",")}:${details}`;
  const isWarm = () =>
    isMascotReady(compositeKey) || (pieces.every((p) => isMascotReady(p.texture)) && isMascotReady(details));
  const [loaded, setLoaded] = useState<Record<string, boolean>>({});
  const allPiecesReady = pieces.every((p) => Boolean(loaded[p.texture]) || isMascotReady(p.texture));
  const detailsReady = Boolean(loaded[details]) || isMascotReady(details);
  const ready = isWarm() || (allPiecesReady && detailsReady);

  useEffect(() => {
    if (allPiecesReady && detailsReady) markMascotReady(compositeKey);
  }, [allPiecesReady, detailsReady, compositeKey]);

  const markLayer = useCallback((layerKey: string) => {
    markMascotReady(layerKey);
    setLoaded((prev) => (prev[layerKey] ? prev : { ...prev, [layerKey]: true }));
  }, []);

  // Keep the untinted light-gray felt texture hidden until its tinted base layer is loaded: without it, the texture
  // (~RGB 217) brightened by 1.15 renders as a nearly white, shapeless blob (~#fafafa).
  return (
    <View style={[box, styles.stage]} accessible={false}>
      {ready ? null : (
        <View style={StyleSheet.absoluteFill}>
          <MascotPreview shape={shape} color={color} size={size} />
        </View>
      )}
      {pieces.map((p) => {
        const pieceReady = ready || Boolean(loaded[p.texture]) || isMascotReady(p.texture);
        return (
          <View key={p.texture} style={[StyleSheet.absoluteFill, styles.piece, !pieceReady && styles.hidden]}>
            <Image
              source={sourceFor(p.texture, server)}
              recyclingKey={`${p.texture}:${p.color}`}
              tintColor={p.color}
              transition={0}
              priority="high"
              allowDownscaling={false}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
              cachePolicy="memory-disk"
              onLoad={() => markLayer(p.texture)}
            />
            <Image
              source={sourceFor(p.texture, server)}
              recyclingKey={p.texture}
              transition={0}
              priority="high"
              allowDownscaling={false}
              style={[StyleSheet.absoluteFill, styles.felt, !pieceReady && styles.hidden]}
              contentFit="contain"
              cachePolicy="memory-disk"
            />
          </View>
        );
      })}
      <Image
        source={sourceFor(details, server)}
        recyclingKey={details}
        transition={0}
        priority="high"
        allowDownscaling={false}
        style={[StyleSheet.absoluteFill, !ready && styles.hidden]}
        contentFit="contain"
        cachePolicy="memory-disk"
        onLoad={() => markLayer(details)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  stage: { isolation: "isolate" },
  piece: { isolation: "isolate", filter: [{ brightness: 1.15 }] },
  felt: { mixBlendMode: "multiply" },
  hidden: { opacity: 0 },
});
