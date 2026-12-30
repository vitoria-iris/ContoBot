/**
 * Masks what looks like a credential in free text that leaves its place (the runner's diagnostics and
 * activity log, the operator API's review block): machine tokens, bearer headers, common API key shapes,
 * `password=`/`token=` values. The agent's own secrets are masked by their values (ADR 0027) before this.
 */
export function redactCommon(text: string): string {
  return text
    .replace(/\bagm_[A-Za-z0-9_-]{6,}/g, "agm_***")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***")
    .replace(/\b(sk-(?:ant-)?[A-Za-z0-9_-]{12,})/g, "sk-***")
    .replace(/\b(gh[pousr]_[A-Za-z0-9._-]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "gh_***")
    .replace(/\b(xox[abposr]-[A-Za-z0-9-]{10,})/g, "xox-***")
    .replace(/\b(AKIA[0-9A-Z]{16})\b/g, "AKIA***")
    .replace(/((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1***");
}

/** What comes before `token` in a page cursor's name (`next_page_token`, `$skiptoken`, `StartingToken`). */
const CURSOR =
  "page|next|prev(?:ious)?|continuation|cursor|sync|pagination|paging|skip|delta|resume|starting|scroll|after|before|offset";
/**
 * How a field's own name ends when its value is a credential: `redactCommon`'s words, and those that are prose
 * anywhere but in a field's name (`Authorization`, `Set-Cookie`). Never a plural, which is how a count is named
 * (`max_tokens`), nor a page cursor (`next_page_token`).
 */
const FIELD = `(?:${[
  "pass(?:word|wd|phrase)",
  "secret(?:[_-]?(?:access[_-]?)?key)?",
  // The cursor is looked for behind a `token` that is there, not at every place of the text.
  `token(?<!(?:${CURSOR})[_-]?token)`,
  "api[_-]?key",
  "private[_-]?key",
  "authorization",
  "cookie",
].join("|")})`;
const FIELD_NAME = new RegExp(`${FIELD}$`, "i");
/**
 * A credential's field as JSON writes it (`"password": "…"`), in a text that can't be opened as JSON: one with words
 * around it, or a result cut before its end (the value then goes as far as the text does).
 */
const FIELD_IN_TEXT = new RegExp(String.raw`("[^"\\]{0,60}${FIELD}"\s*:\s*)"(?:[^"\\]|\\[\s\S])*(?:"|$)`, "gi");

/** An option named for a secret, as one text of a list of arguments (`--password`, `-api-key`). */
const OPTION = /^--?[\w-]*(?:password|passwd|secret|token|api[_-]?key)[\w-]*$/i;
/** A number after an option named in the plural sets a count (`--max-tokens`, `4096`), and is no credential. */
const setsCount = (option: string, value: string) => /s$/i.test(option) && /^\d+$/.test(value);
/** A list of two texts: among others like it a name and its value, as headers are kept (`[["x-api-key", "…"], …]`). */
const isPair = (value: unknown): value is [string, string] =>
  Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "string");
/** The fields of a record that hold the name its `value` goes by (`{"name": "Authorization", "value": "…"}`). */
const NAMING = /^(?:name|key|header)$/i;
/** How many times a text that is itself JSON is opened, and the longest text opened: the time stays linear. */
const JSON_DEPTH = 4;
const JSON_CHARS = 1_000_000;

/** A text that is itself a JSON record or list, its credentials masked; undefined when it is not one, or holds none. */
function maskedJson(text: string, rule: (text: string) => string, depth: number): string | undefined {
  if (depth >= JSON_DEPTH || text.length > JSON_CHARS || !/^\s*[[{]/.test(text)) return undefined;
  try {
    const record: unknown = JSON.parse(text);
    const masked = JSON.stringify(maskSecretFields(record, rule, false, depth + 1));
    // Written back only when something was masked: writing it again drops its layout and rounds its long numbers.
    return masked === JSON.stringify(record) ? undefined : masked;
  } catch {
    return undefined;
  }
}

/**
 * A record with its credentials masked at any depth, before it is written as text. Under a field named for a
 * credential every text is masked: in text, a value with spaces is masked only up to its first space. A number,
 * `true`, `false` or `null` stays: it is a count or a switch. Masked too: the text after an option named for a
 * secret in a list (`["--password", "…"]`), the second of a pair in a list of pairs (`[["x-api-key", "…"]]`) and the
 * `value` of a record whose name is a credential's (`{"name": "Authorization", "value": "…"}`). Every other text goes
 * through `rule` as itself: written as JSON its line ends and quotes are backslashes, and a rule for text reads one
 * long word. A text that is itself JSON (a result kept as a string, a body inside a body) is opened, masked the same
 * way and written back.
 */
export function maskSecretFields(
  value: unknown,
  rule: (text: string) => string = (text) => text,
  named = false,
  depth = 0,
): unknown {
  const inner = (v: unknown, secret: boolean) => maskSecretFields(v, rule, named || secret, depth);
  if (typeof value === "string") {
    if (named) return value && "***";
    return maskedJson(value, rule, depth) ?? rule(value.replace(FIELD_IN_TEXT, '$1"***"'));
  }
  if (Array.isArray(value)) {
    // Alone, a list of two texts is two names (`"required": ["password", "email"]`).
    if (value.every(isPair)) {
      return value.map(([name, second]) => [inner(name, false), inner(second, FIELD_NAME.test(name))]);
    }
    return value.map((v, i) => {
      const before: unknown = value[i - 1];
      const optionValue =
        typeof v === "string" &&
        !v.startsWith("-") &&
        typeof before === "string" &&
        OPTION.test(before) &&
        !setsCount(before, v);
      return inner(v, optionValue);
    });
  }
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value);
  const namesOne = entries.some(([key, v]) => NAMING.test(key) && typeof v === "string" && FIELD_NAME.test(v));
  return Object.fromEntries(
    entries.map(([key, v]) => [key, inner(v, FIELD_NAME.test(key) || (namesOne && /^value$/i.test(key)))]),
  );
}

/** A field holding a service's own credential (`access_token`, a Page's `page_access_token`), never a page cursor. */
const TOKEN_FIELD = /(^|_)(access|refresh)_?token$/i;

/**
 * An answer without its credential fields, at any depth: Facebook lists a person's Pages with each Page's access
 * token, which would let an agent act around its approvals.
 */
export function withoutTokens(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTokens);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, v]) => (TOKEN_FIELD.test(key) ? [] : [[key, withoutTokens(v)]])),
  );
}

/**
 * A crash's stack frame (`at fn (/x/y.js:1:2)`, `at /x/y.js:1:2`) or the Node.js version line it ends with. No
 * leading `\s*`: before a word boundary it backtracks over every run of spaces (quadratic on output full of them),
 * and what it would take is trimmed with the line anyway.
 */
const STACK_FRAME = /\bat (?:async |new )?(?:[^\s()]+ \([^)]*\)|\/\S+|file:\/\/\S+|node:\S+)|\bNode\.js v[\d.]+/g;
/**
 * A line that names what went wrong (`Error: …`, `TypeError: …`, `ENOSPC: …`, `error: …`). No `\w*` before `Error`: it
 * finds the same lines, and rescans a long word from each of its letters (a line of base64 or minified code).
 */
const ERROR_LINE = /(?:Error|\bE[A-Z]{3,}|\berror)\b:/;

/**
 * The line of a command-line tool's output that says what went wrong: its last line naming an error, else its last
 * line, without the stack frames and the Node.js version a crash ends with. Empty when it said nothing else.
 */
export function errorLineOf(output: string): string {
  const lines = output
    .replace(STACK_FRAME, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.filter((l) => ERROR_LINE.test(l)).at(-1) ?? lines.at(-1) ?? "";
}

/** Whether a program's words say its disk is full, or its user's disk quota is (`ENOSPC: no space left on device`). */
export const saysDiskFull = (said: string) =>
  /\b(?:ENOSPC|EDQUOT)\b|no space left on device|disk quota exceeded/i.test(said);

/** `text` in at most `max` characters: when longer, cut after its last whole word, with "…". */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "");
  const space = head.lastIndexOf(" ");
  return `${(space > 0 ? head.slice(0, space) : head).trimEnd()}…`;
}
