/**
 * The system's highlight color (buttons, links, selection, focus, highlights), each person's own choice in each
 * workspace (`chatPrefs.accent`). `verde` is ContoBot's official one and the default: it changes nothing. An agent's
 * own color is never touched by this.
 *
 * The web paints these from `packages/ui/src/styles/accents.css` (a test holds the two equal) and the phone from
 * `apps/mobile/src/ui/accent.ts`. Mirrored ids in packages/engine/src/chat-prefs.ts.
 */
export const ACCENTS = ["verde", "azul", "roxo", "rosa", "laranja", "grafite"] as const;
export type Accent = (typeof ACCENTS)[number];
export const DEFAULT_ACCENT: Accent = "verde";

export interface AccentTones {
  /** The main action's fill, and the highlight as words or an edge. */
  primaria: string;
  /** One step stronger (darker in light, lighter in dark): words on the soft fill. */
  forte: string;
  /** The ink on `primaria`. */
  tinta: string;
  /** The soft fill: what is chosen, my own message. */
  suave: string;
}

/** Each passes 4.5:1 where it carries words (`packages/client/test/accent.test.ts`). */
export const ACCENT_TONES: Record<Accent, { light: AccentTones; dark: AccentTones }> = {
  verde: {
    light: { primaria: "#0e7c7b", forte: "#0b6e6d", tinta: "#ffffff", suave: "#e6f4f1" },
    dark: { primaria: "#33aca2", forte: "#7adbd1", tinta: "#0e1114", suave: "#143634" },
  },
  azul: {
    light: { primaria: "#1c5fbf", forte: "#174f9f", tinta: "#ffffff", suave: "#e7f0fc" },
    dark: { primaria: "#6aa9f4", forte: "#a9ccfa", tinta: "#0e1114", suave: "#172c49" },
  },
  roxo: {
    light: { primaria: "#6b3cc2", forte: "#58309f", tinta: "#ffffff", suave: "#f0eafb" },
    dark: { primaria: "#ab8bea", forte: "#cdb9f5", tinta: "#0e1114", suave: "#2c2249" },
  },
  rosa: {
    light: { primaria: "#b71f5a", forte: "#99194a", tinta: "#ffffff", suave: "#fcebf2" },
    dark: { primaria: "#f276a3", forte: "#f9adc8", tinta: "#0e1114", suave: "#451a2d" },
  },
  laranja: {
    light: { primaria: "#a84711", forte: "#8c3a0c", tinta: "#ffffff", suave: "#fceee4" },
    dark: { primaria: "#f08f52", forte: "#f7bd97", tinta: "#0e1114", suave: "#412515" },
  },
  grafite: {
    light: { primaria: "#3d4c5c", forte: "#2c3845", tinta: "#ffffff", suave: "#e9edf1" },
    dark: { primaria: "#a9b8c8", forte: "#d0dae4", tinta: "#0e1114", suave: "#2a3440" },
  },
};

/** A stored or cached value, or the default when this build doesn't know it. */
export const accentFrom = (value: unknown): Accent =>
  ACCENTS.includes(value as Accent) ? (value as Accent) : DEFAULT_ACCENT;

export const accentOf = (prefs: { accent?: Accent } | undefined): Accent => accentFrom(prefs?.accent);
