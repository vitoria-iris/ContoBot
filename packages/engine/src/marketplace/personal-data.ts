/**
 * What in a mini-app's page reads as somebody's data (docs/adr/doug-0263-marketplace-mini-apps.md §4). A page an agent
 * wrote from a client's file holds what was in it, sometimes only in its code, where nobody looking at it sees it. This
 * only warns: who sends it and who reviews it decide. A made-up number looks the same as a real one.
 */

export const DATA_ALERT_KINDS = ["cpf", "cnpj", "email", "phone"] as const;
export type DataAlertKind = (typeof DATA_ALERT_KINDS)[number];

export interface DataAlert {
  kind: DataAlertKind;
  /** How many different ones. */
  count: number;
  /** The first ones, as they are in the page. */
  examples: string[];
}

const EXAMPLES = 5;

const digitsOf = (text: string) => text.replace(/\D/g, "");

/** The two check digits of a CPF, so a run of 11 digits that is something else isn't called one. */
function isCpf(raw: string): boolean {
  const d = digitsOf(raw);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const digit = (n: number) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Number(d[i]) * (n + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  return digit(9) === Number(d[9]) && digit(10) === Number(d[10]);
}

/** A CNPJ's check digits, for the ones with letters too: each character counts as its code less 48. */
function isCnpj(raw: string): boolean {
  const c = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1+$/.test(c)) return false;
  const digit = (n: number) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += (c.charCodeAt(i) - 48) * (((n - 1 - i) % 8) + 2);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return digit(12) === Number(c[12]) && digit(13) === Number(c[13]);
}

/** Written with its marks it is one to whoever reads it, valid or not; bare digits only when they check. */
const FINDERS: { kind: DataAlertKind; find: RegExp; is?: (text: string) => boolean }[] = [
  { kind: "cnpj", find: /(?<![\w.])[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2}(?!\w)/gi },
  { kind: "cnpj", find: /(?<![\w.-])[0-9A-Z]{12}\d{2}(?![\w-])/gi, is: isCnpj },
  { kind: "cpf", find: /(?<![\w.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\w)/g },
  { kind: "cpf", find: /(?<![\w.-])\d{9}-?\d{2}(?![\w-])/g, is: isCpf },
  { kind: "email", find: /(?<![\w.+-])[\w.+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})*\.[a-z]{2,24}(?![\w-])/gi },
  {
    kind: "phone",
    find: /(?<![\w.,-])(?:\+?55[ .-]?)?(?:\(0?\d{2}\)[ .-]?|\d{2}[ .-])(?:9[ .]?\d{4}|[2-5]\d{3})[ .-]?\d{4}(?![\w,-]|\.\d)/g,
  },
  { kind: "phone", find: /(?<![\w.-])\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d{2,5}){2,4}(?![\w-])/g },
  { kind: "phone", find: /(?<![\w.-])(?:55)?[1-9]\d9\d{8}(?![\w-])/g },
];

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  commat: "@",
  period: ".",
  sol: "/",
  hyphen: "-",
  plus: "+",
  lpar: "(",
  rpar: ")",
};

/** HTML's escapes read back, as a browser shows them. */
export const decodeEntities = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));?/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[String(name).toLowerCase()] ?? all;
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** Tags inside a word or a number, which a reader never sees as a break. */
const INLINE = new Set(["b", "i", "u", "em", "strong", "span", "small", "mark", "a", "wbr", "font", "code"]);
/** What holds no words of the page. */
const CODE = new Set(["script", "style", "template"]);

/**
 * What a page says without its code, each block of it (a paragraph, a cell) apart: its words as someone reads them. Read once from start to end, never by a pattern
 * that looks back: the page comes from anywhere, and a crafted one must cost no more than another.
 */
export function blocksOfPage(html: string): string[] {
  const lower = html.toLowerCase();
  const blocks: string[] = [];
  let out: string[] = [];
  const end = () => {
    const text = decodeEntities(out.join(""));
    if (text.trim()) blocks.push(text);
    out = [];
  };
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) break;
    out.push(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      const close = html.indexOf("-->", open + 4);
      end();
      at = close < 0 ? html.length : close + 3;
      continue;
    }
    const close = html.indexOf(">", open + 1);
    if (close < 0) {
      at = open;
      break;
    }
    const name = /^<\/?([a-z][a-z0-9]{0,20})/.exec(lower.slice(open, open + 24))?.[1] ?? "";
    at = close + 1;
    if (CODE.has(name) && lower[open + 1] !== "/") {
      const over = lower.indexOf(`</${name}`, at);
      at = over < 0 ? html.length : over;
    }
    if (!INLINE.has(name)) end();
  }
  out.push(html.slice(at));
  end();
  return blocks;
}

export const wordsOfPage = (html: string) => blocksOfPage(html).join(" ");

/** What a reviewer is warned of: the page, and the words its card says. */
export const appAlerts = (app: { name: string; summary: string; description: string; payload: { html: string } }) =>
  personalDataIn([app.payload.html, app.name, app.summary, app.description].join("\n"));

/** The kinds of personal data a page seems to hold, in its words or in its code. */
export function personalDataIn(html: string): DataAlert[] {
  // The code as it is, its escapes read back, and the words with no tag in the middle of a number.
  const texts = [...new Set([html, decodeEntities(html), wordsOfPage(html)])];
  const found = new Map<DataAlertKind, Map<string, string>>(DATA_ALERT_KINDS.map((k) => [k, new Map()]));
  for (const text of texts) {
    for (const { kind, find, is } of FINDERS) {
      for (const [raw] of text.matchAll(find)) {
        if (is && !is(raw)) continue;
        const same = raw.toLowerCase().replace(kind === "email" ? /\s/g : /[^0-9a-z]/g, "");
        const others = kind === "phone" ? [found.get("cpf"), found.get("cnpj")] : [];
        if (others.some((m) => m?.has(same))) continue;
        const list = found.get(kind);
        if (list && !list.has(same)) list.set(same, raw.trim());
      }
    }
  }
  return DATA_ALERT_KINDS.flatMap((kind) => {
    const list = [...(found.get(kind)?.values() ?? [])];
    return list.length > 0 ? [{ kind, count: list.length, examples: list.slice(0, EXAMPLES) }] : [];
  });
}
