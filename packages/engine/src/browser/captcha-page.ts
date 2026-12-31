import type { ScreenObservation } from "../screen";

/*
 * How a captcha is seen on a page (docs/adr/doug-0252-agents-answer-captchas.md): one read-only script, run by the
 * agent's own browser, and the same words over a page's text. What the script answers was written by the page: numbers
 * are checked and words are cut before anything uses them.
 */

/** Frames and elements that are a captcha, by address, title, id or class. */
const FRAME =
  "recaptcha|hcaptcha|challenges\\\\.cloudflare\\\\.com|arkoselabs|funcaptcha|captcha-delivery|geetest|captcha";
const ELEMENTS =
  '.g-recaptcha,.h-captcha,.cf-turnstile,#challenge-stage,#challenge-form,[data-captcha],[id*="captcha" i],[class*="captcha" i],img[src*="captcha" i],canvas[aria-label*="captcha" i]';

export interface CaptchaBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptchaScan {
  /** `none`: no captcha shows. `waiting`: the site checks by itself. `box`: one to tick. `puzzle`: one to answer. */
  state: "none" | "waiting" | "box" | "puzzle";
  /** Where it is, in the page's own pixels, all inside what shows. The puzzle's when there is one. */
  box: CaptchaBox | null;
  /** The site says the check passed (its answer field is filled, or its box ticked). */
  solved: boolean;
  /** The page says, in a few words and little else, that it turns the visitor away. */
  refused: boolean;
  title: string;
  text: string;
  password: boolean;
  code: boolean;
  card: boolean;
  email: boolean;
}

/** Shared by the scripts below: `frames()`, `widgets()` (outermost elements), `shown(e)`. */
const HELPERS = `
  const FRAME = new RegExp("${FRAME}", "i");
  const rect = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
  const shown = (e) => { const r = rect(e); if (r.width < 12 || r.height < 12) return false; if (r.x + r.width <= 0 || r.y + r.height <= 0 || r.x >= innerWidth || r.y >= innerHeight) return false; return e.checkVisibility ? e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true; };
  const frames = () => [...document.querySelectorAll("iframe")].filter((f) => FRAME.test((f.src || "") + " " + (f.title || "") + " " + (f.name || "")));
  const widgets = () => { const all = [...document.querySelectorAll(${JSON.stringify(ELEMENTS)})].filter((e) => !/^(BODY|HTML|SCRIPT|STYLE|LINK|INPUT|TEXTAREA|FORM)$/.test(e.tagName)); return all.filter((e) => !all.some((o) => o !== e && o.contains(e))); };
`;

/** What `readCaptchaScan` reads. Read-only. */
export const CAPTCHA_SCAN = `(() => {
  ${HELPERS}
  const has = (q) => Boolean(document.querySelector(q));
  const seen = frames().filter(shown);
  const own = widgets().filter(shown);
  // A challenge opens in a big frame of its own over the page; the box to tick is a small one.
  const big = (e) => { const r = rect(e); return r.width >= 240 && r.height >= 200; };
  const pictures = own.filter((w) => w.matches("img,canvas") || [...w.querySelectorAll("img,canvas,svg[role=img],[role=slider],input[type=range]")].some(shown));
  const puzzle = seen.find(big) || pictures[0];
  const ticks = own.flatMap((w) => [...w.querySelectorAll("input[type=checkbox],[role=checkbox]")].filter(shown));
  const box = seen.find((f) => !big(f)) || ticks[0];
  const answers = [...document.querySelectorAll("textarea,input")].filter((f) => /(captcha|turnstile)[-_]?(response|token)/i.test(f.name || f.id || ""));
  const solved = answers.some((f) => (f.value || "").length > 20) || ticks.some((t) => t.checked === true || t.getAttribute("aria-checked") === "true");
  const words = ((document.body && document.body.innerText) || "").replace(/\\s+/g, " ").trim();
  const waiting = has('script[src*="/cdn-cgi/challenge-platform/"]') && words.length < 1500 || own.some((w) => w.getAttribute("aria-busy") === "true");
  const refused = words.length < 1500 && /access denied|acesso negado|acceso denegado|you have been blocked|voc\\u00ea foi bloquead|error 10(06|07|08|09|10|12|15|20)\\b|403 forbidden|too many requests|try again later|tente novamente mais tarde|unusual traffic|tr\\u00e1fego incomum|automated queries/i.test(words);
  const at = puzzle || box || null;
  return JSON.stringify({
    state: puzzle ? "puzzle" : box ? "box" : waiting ? "waiting" : own.length || seen.length ? "waiting" : "none",
    box: at ? rect(at) : null,
    solved, refused,
    title: (document.title || "").slice(0, 200),
    text: words.slice(0, 1200),
    password: has("input[type=password]"),
    code: has('[autocomplete*="one-time-code"]'),
    card: has('[autocomplete*="cc-"],[name*="cardnumber" i],[name*="card-number" i],[name*="cvv" i],[name*="cvc" i],iframe[src*="js.stripe.com"],iframe[src*="adyen"],iframe[src*="mercadopago"],iframe[src*="paypal"]'),
    email: has("input[type=email],[autocomplete=email]"),
    view: [innerWidth, innerHeight],
  });
})()`;

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The script's answer, checked. Null when it isn't one: a page that can't be read is a person's. */
export function readCaptchaScan(data: unknown): CaptchaScan | null {
  const said = typeof data === "string" ? data : record(data)?.result;
  let v: Record<string, unknown> | null = null;
  try {
    v = record(typeof said === "string" ? JSON.parse(said) : said);
  } catch {
    return null;
  }
  if (!v) return null;
  const state = v.state;
  if (state !== "none" && state !== "waiting" && state !== "box" && state !== "puzzle") return null;
  const flags = ["solved", "refused", "password", "code", "card", "email"] as const;
  if (flags.some((f) => typeof v[f] !== "boolean")) return null;
  const view = Array.isArray(v.view) ? v.view : [];
  const [width, height] = view as number[];
  if (typeof width !== "number" || typeof height !== "number" || !(width > 0) || !(height > 0)) return null;
  const b = record(v.box);
  let box: CaptchaBox | null = null;
  if (b) {
    const n = [b.x, b.y, b.width, b.height];
    if (!n.every((x): x is number => typeof x === "number" && Number.isFinite(x))) return null;
    const [x, y, w, h] = n as [number, number, number, number];
    const left = Math.max(0, x);
    const top = Math.max(0, y);
    box = { x: left, y: top, width: Math.min(width, x + w) - left, height: Math.min(height, y + h) - top };
    if (box.width <= 0 || box.height <= 0) return null;
  }
  if ((state === "box" || state === "puzzle") && !box) return null;
  return {
    state,
    box,
    solved: v.solved === true,
    refused: v.refused === true,
    title: typeof v.title === "string" ? v.title.slice(0, 200) : "",
    text: typeof v.text === "string" ? v.text.slice(0, 1200) : "",
    password: v.password === true,
    code: v.code === true,
    card: v.card === true,
    email: v.email === true,
  };
}

/** Whether what a press would land on (a point), or what holds the keyboard, is a captcha: `"captcha"` or `"clear"`. */
export const captchaUnder = (at: { x: number; y: number } | "focus") => `(() => {
  ${HELPERS}
  const e = ${at === "focus" ? "document.activeElement" : `document.elementFromPoint(${Math.round(at.x)}, ${Math.round(at.y)})`};
  return e && [...frames(), ...widgets()].some((w) => w === e || w.contains(e)) ? "captcha" : "clear";
})()`;

const PLACE = /captcha|turnstile|cloudflare security challenge|security challenge|desafio de seguran[çc]a/i;
const ROBOT =
  /\b(i'?m not a robot|i am human|verify (that )?you are (a )?human|n[ãa]o sou um rob[ôo]|confirme que (voc[êe] )?[ée] humano|no soy un robot|je ne suis pas un robot|ich bin kein roboter|non sono un robot)\b/i;
const ANSWERS = new Set(["textbox", "searchbox", "spinbutton"]);

/** Whether the page's text shows a captcha at all. */
export const showsCaptcha = (o: ScreenObservation | null) =>
  Boolean(
    o?.lines.some((l) => /^\s*-\s*iframe\b/i.test(l) && PLACE.test(l)) || o?.elements.some((e) => isCaptchaPart(e)),
  );

/** Whether an element of a page's text is part of a captcha: inside one, its box, or the field for its answer. */
export function isCaptchaPart(e: { role: string; name: string; context: string[] }): boolean {
  if (e.context.some((c) => PLACE.test(c))) return true;
  if (ROBOT.test(e.name)) return e.role !== "link";
  return ANSWERS.has(e.role) && /captcha/i.test(e.name);
}

/** The same in the person's own browser, where a captcha is always theirs. */
export const CAPTCHA_IS_THEIRS =
  "that is a captcha: in the person's own browser it is always theirs. Hand them the tab with person_browser_hand_over";

/** What an agent reads when an ordinary browser action would land on a captcha. */
export const CAPTCHA_NOT_HERE =
  "that is a captcha: an ordinary click, tick, key or text never goes into one. Use browser_captcha if you have it; otherwise hand that step to the person now with browser_ask_person";
