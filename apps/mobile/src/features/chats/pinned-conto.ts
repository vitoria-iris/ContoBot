import { accented } from "@/ui/accent";
import type { GlassRim } from "../../ui/glass-look";
import type { Scheme } from "../../ui/palette";

/**
 * Pure sizing, copy, visibility, and translucent Vidro Lima surface helpers for the pinned ContoBot card at the top of
 * Conversas.
 */

export const PINNED_CONTO_AVATAR = 36;
export const PINNED_CONTO_MIN_HEIGHT = 58;
export const PINNED_CONTO_RADIUS = 19;

export interface PinnedContoWords {
  tag: string;
  quietFallback: string;
  pinnedCue: string;
}

const WORDS: Record<"pt" | "en", PinnedContoWords> = {
  pt: {
    tag: "Braço direito",
    quietFallback: "Pronto para ajudar no seu workspace",
    pinnedCue: "Fixado no topo",
  },
  en: {
    tag: "Right hand",
    quietFallback: "Ready to help in your workspace",
    pinnedCue: "Pinned on top",
  },
};

export function pinnedContoWords(lang: string | undefined): PinnedContoWords {
  return lang?.toLowerCase().startsWith("pt") ? WORDS.pt : WORDS.en;
}

/**
 * When ContoBot stands first over the list: always on Todas; on Não lidas only with something unread; never under a chip
 * that shows one kind, folder or category, where only its own conversations belong.
 */
export function shouldShowPinnedConto(input: {
  hasPinnedRow: boolean;
  pinnedUnread: number;
  unreadOnly: boolean;
  narrowed: boolean;
}): boolean {
  if (!input.hasPinnedRow || input.narrowed) return false;
  return !input.unreadOnly || input.pinnedUnread > 0;
}

export interface PinnedContoSurface {
  tint: string;
  opaque: string;
  rim: GlassRim;
  tagBg: string;
  tagBorder: string;
  badgeBg: string;
  badgeInk: string;
}

const SURFACES: Record<Scheme, PinnedContoSurface> = {
  dark: {
    tint: "rgba(51, 172, 162, 0.11)",
    opaque: "#141615",
    rim: {
      borderTopColor: "rgba(51, 172, 162, 0.28)",
      borderLeftColor: "rgba(51, 172, 162, 0.22)",
      borderRightColor: "rgba(51, 172, 162, 0.16)",
      borderBottomColor: "rgba(51, 172, 162, 0.12)",
    },
    tagBg: "rgba(51, 172, 162, 0.14)",
    tagBorder: "rgba(51, 172, 162, 0.28)",
    badgeBg: "#33ACA2",
    badgeInk: "#0A0A0A",
  },
  light: {
    tint: "rgba(51, 172, 162, 0.14)",
    opaque: "#FFFFFF",
    rim: {
      borderTopColor: "rgba(14, 124, 123, 0.22)",
      borderLeftColor: "rgba(14, 124, 123, 0.18)",
      borderRightColor: "rgba(14, 124, 123, 0.20)",
      borderBottomColor: "rgba(14, 124, 123, 0.26)",
    },
    tagBg: "rgba(51, 172, 162, 0.16)",
    tagBorder: "rgba(14, 124, 123, 0.22)",
    badgeBg: "#7ADBD1",
    badgeInk: "#143634",
  },
};

export function pinnedContoSurface(scheme: Scheme): PinnedContoSurface {
  return accented(SURFACES)[scheme];
}
