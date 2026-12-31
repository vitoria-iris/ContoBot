/*
 * Passwords stay in the page (docs/adr/doug-0250-extension-for-accounting-and-the-store.md, section 7): which fields of
 * a page hold one or held one, also after "show password" turned the field into plain text or put another in its place,
 * and their values taken out of whatever leaves the page. It runs in the page, in the extension's own isolated world:
 * the page's scripts never see it, and the values it compares with never leave it.
 *
 * What can't be told apart is treated as a password. Nothing here can recognise a password typed in a field that never
 * looked like one, drawn as a picture, or changed (coded, cut in pieces) before the page shows or sends it.
 */

export interface PasswordGuard {
  /** Whether the field is, was or may be a password's. */
  isPassword(el: Element): boolean;
  /** Looks for them again; `deep` also reads every element's style (text the page draws as dots). */
  scan(deep?: boolean): void;
  /** The text with every known password out of it. */
  hide(text: string): string;
  /** The same for every text inside a plain value. */
  scrub<T>(value: T): T;
  /** The boxes on the screen that hold a password or show one. */
  boxes(): { x: number; y: number; width: number; height: number }[];
  /** Whether a password can be read on the screen here, dots aside. */
  shows(): boolean;
}

/** Where the guard is kept in the isolated world's window. */
export const PASSWORD_GUARD = "contobot.passwords";

/** Self-contained: it is sent to the page as its source. Installing it twice changes nothing. */
export function installPasswordGuard(win: Window): true {
  const KEY = Symbol.for("contobot.passwords");
  const w = win as unknown as Record<symbol, PasswordGuard | undefined>;
  if (w[KEY]) return true;
  const doc = win.document;
  const DOTS = "••••";
  /** A shorter one would take ordinary words and numbers out of the page; its field is hidden all the same. */
  const LEAST = 4;
  const TYPED = new Set(["text", "password", "search", "tel", "number", "url"]);
  const FIELDS = 'input,textarea,[contenteditable=""],[contenteditable=true],[role=textbox]';
  const TOGGLE = 'button,a,[role=button],[role=switch],input[type=checkbox],label,i,svg,span[onclick],[class*="eye" i]';

  /** Every field that is or was a password's, and the last thing each one held. */
  const known = new Set<Element>();
  const last = new Map<Element, string>();
  const watched = new WeakSet<Node>();

  const wordsSayPassword = (text: string) =>
    // "desenha" and "resenha" are other words; "reSenha" is the password again.
    /Senha|SENHA/.test(text) ||
    /(?<!de|re)senha|passw(or)?d|passphrase|passcode|(^|[^a-z])(pwd|psw|pass|mdp)([^a-z]|$)|txtpass|userpass|contrase|(^|[^a-z])clave([^a-z]|$)|mot de passe|passwort|kennwort|wachtwoord|has[lł]o|парол|[sş]ifre|parola|kata sandi|パスワード|暗証|비밀번호|암호|密[码碼]|口令/i.test(
      text,
    );
  const textOf = (el: Element | null | undefined) => el?.textContent ?? "";
  const attr = (el: Element, name: string) => el.getAttribute(name) ?? "";
  const shadowOf = (el: Element): ShadowRoot | null => {
    if (el.shadowRoot) return el.shadowRoot;
    // A closed one opens only to an extension's own script, and only on what may have one.
    if (!el.localName.includes("-")) return null;
    const dom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?: (e: Element) => ShadowRoot | null } } })
      .chrome?.dom;
    try {
      return dom?.openOrClosedShadowRoot?.(el) ?? null;
    } catch {
      return null;
    }
  };
  const editable = (el: Element) =>
    el.localName !== "input" &&
    el.localName !== "textarea" &&
    (["", "true", "plaintext-only"].includes(el.getAttribute("contenteditable") ?? "no") ||
      el.getAttribute("role") === "textbox");
  const typeOf = (el: Element) => (el.localName === "input" ? (el as HTMLInputElement).type.toLowerCase() : "");
  const textField = (el: Element) =>
    (el.localName === "input" && TYPED.has(typeOf(el))) || el.localName === "textarea" || editable(el);
  const heldBy = (el: Element): string =>
    el.localName === "input" || el.localName === "textarea"
      ? ((el as HTMLInputElement).value ?? "")
      : ((el as HTMLElement).innerText ?? textOf(el)).trim();
  const dotted = (el: Element) => {
    const st = win.getComputedStyle(el) as unknown as { webkitTextSecurity?: string } | null;
    const s = st?.webkitTextSecurity;
    return Boolean(s) && s !== "none";
  };
  const rendered = (el: Element) => {
    const r = el.getBoundingClientRect();
    return el.isConnected && r.width > 0 && r.height > 0;
  };
  const remember = (el: Element) => {
    known.add(el);
    const v = heldBy(el);
    if (v) last.set(el, v);
  };
  const values = () => {
    const out = new Set<string>();
    for (const el of known) {
      const v = heldBy(el);
      if (v) last.set(el, v);
      const kept = last.get(el)?.trim();
      if (kept && kept.length >= LEAST) out.add(kept);
    }
    return [...out].sort((a, b) => b.length - a.length);
  };
  const up = (el: Element): Element | null => el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? null;
  const fieldsIn = (el: Element) =>
    [...(el.matches(FIELDS) ? [el] : []), ...el.querySelectorAll(FIELDS)].filter((f) => textField(f));

  /** A button beside the field, and beside no other, that shows or hides what is in it. */
  const hasToggle = (el: Element) => {
    for (let e = up(el), n = 0; e && n < 3; e = up(e), n++) {
      if (fieldsIn(e).some((f) => f !== el && !known.has(f))) return false;
      for (const b of e.querySelectorAll(TOGGLE)) {
        if (b === el || b.contains(el)) continue;
        const says = [
          ...["aria-label", "title", "id", "class", "name", "data-testid", "data-icon", "href"].map((a) => attr(b, a)),
          textOf(b).slice(0, 80),
        ].join(" ");
        if (
          wordsSayPassword(says) ||
          /(^|[^a-z])(eye|olho|visibility)([^a-z]|$)|(show|hide|toggle)-?_?pass/i.test(says)
        )
          return true;
      }
    }
    return false;
  };
  /** Next to a password field that went out of sight, alone in the same place. */
  const standsIn = (el: Element) => {
    for (const k of known) {
      if (k === el || !k.isConnected || rendered(k)) continue;
      for (let e = up(k), n = 0; e && n < 3; e = up(e), n++) {
        if (!e.contains(el)) continue;
        if (fieldsIn(e).every((f) => f === el || known.has(f))) return true;
        break;
      }
    }
    return false;
  };
  const isPassword = (el: Element): boolean => {
    if (known.has(el)) return true;
    if (typeOf(el) === "password" || /(current|new)-password/i.test(attr(el, "autocomplete"))) return true;
    if (!el.matches(FIELDS) || (el.localName === "input" && !TYPED.has(typeOf(el)))) return false;
    if (!textField(el)) return false;
    if (dotted(el)) return true;
    const root = el.getRootNode() as Document | ShadowRoot;
    const by = attr(el, "aria-labelledby").split(/\s+/).filter(Boolean);
    const id = attr(el, "id");
    const label = [
      ...[...((el as HTMLInputElement).labels ?? [])].map(textOf),
      id ? textOf([...root.querySelectorAll("label")].find((l) => l.getAttribute("for") === id)) : "",
      textOf(el.closest("label")),
      ...by.map((x) => textOf([...root.querySelectorAll("[id]")].find((e) => e.id === x))),
    ];
    const says = [
      ...["id", "name", "class", "placeholder", "aria-label", "title", "data-testid", "autocomplete"].map((a) =>
        attr(el, a),
      ),
      ...label.map((l) => l.slice(0, 200)),
    ];
    if (says.some(wordsSayPassword)) return true;
    const v = heldBy(el).trim();
    if (v.length >= LEAST && values().includes(v)) return true;
    return hasToggle(el) || standsIn(el);
  };

  const roots = (): (Document | ShadowRoot)[] => {
    const out: (Document | ShadowRoot)[] = [doc];
    for (let i = 0; i < out.length; i++)
      for (const el of (out[i] as Document).querySelectorAll("*")) {
        const s = shadowOf(el);
        if (s) out.push(s);
      }
    return out;
  };
  const watch = (root: Document | ShadowRoot) => {
    if (watched.has(root)) return;
    watched.add(root);
    new MutationObserver((changes) => {
      for (const c of changes) {
        const el = c.target as Element;
        if (c.type === "attributes") {
          if (c.oldValue?.toLowerCase() === "password" || typeOf(el) === "password") remember(el);
          continue;
        }
        for (const n of c.addedNodes) {
          if (n.nodeType !== 1) continue;
          for (const f of fieldsIn(n as Element)) if (typeOf(f) === "password") remember(f);
        }
      }
      // One field put in another's place: the new one goes on as the old one.
      for (const c of changes) {
        for (const n of c.removedNodes) {
          if (n.nodeType !== 1) continue;
          const gone = fieldsIn(n as Element);
          if (gone.length !== 1 || !gone[0] || !(known.has(gone[0]) || typeOf(gone[0]) === "password")) continue;
          remember(gone[0]);
          for (const d of changes) {
            if (d.target !== c.target) continue;
            for (const a of d.addedNodes) {
              if (a.nodeType !== 1) continue;
              const come = fieldsIn(a as Element);
              if (come.length === 1 && come[0]) remember(come[0]);
            }
          }
        }
      }
    }).observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["type"],
      attributeOldValue: true,
    });
    root.addEventListener(
      "input",
      (e) => {
        const el = e.composedPath()[0] as Element | undefined;
        if (el?.nodeType === 1 && isPassword(el)) remember(el);
      },
      true,
    );
  };
  const scan = (deep = false) => {
    for (const root of roots()) {
      watch(root);
      for (const el of root.querySelectorAll(FIELDS)) if (isPassword(el)) remember(el);
      if (!deep) continue;
      for (const el of root.querySelectorAll("*"))
        if (!known.has(el) && el.childElementCount === 0 && textOf(el).trim() && dotted(el)) remember(el);
    }
    // A page that makes fields without end: the oldest gone ones are let go.
    for (const el of known) {
      if (known.size <= 500) break;
      if (el.isConnected) continue;
      known.delete(el);
      last.delete(el);
    }
  };

  /** The ways a page writes a text: as it is, in an address, in a form, in JSON and in HTML. */
  const forms = (v: string) => {
    const url = encodeURIComponent(v);
    const json = JSON.stringify(v).slice(1, -1);
    const html = v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const form = new URLSearchParams({ v }).toString().slice(2);
    return [...new Set([v, v.replace(/\s+/g, " "), url, form, json, html])].sort((a, b) => b.length - a.length);
  };
  const hide = (text: string): string => {
    let out = text;
    for (const v of values())
      for (const f of forms(v)) {
        if (!out.includes(f)) continue;
        // A short one is taken out as a word, never from inside another.
        const safe = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const edge = (c: string | undefined, s: string) => (f.length < 8 && c && /[\p{L}\p{N}]/u.test(c) ? s : "");
        out = out.replace(
          new RegExp(`${edge(f[0], "(?<![\\p{L}\\p{N}])")}${safe}${edge(f.at(-1), "(?![\\p{L}\\p{N}])")}`, "gu"),
          DOTS,
        );
      }
    // An address that names one: `?senha=…`, also from a page that is gone.
    return out.replace(/([?&#;][^=&#\s"]{0,60}=)([^&#\s"]+)/g, (whole, head: string) =>
      wordsSayPassword(head.slice(1)) ? `${head}${DOTS}` : whole,
    );
  };
  const scrub = <T>(value: T): T => {
    if (typeof value === "string") return hide(value) as T;
    if (Array.isArray(value)) return value.map((v) => scrub(v)) as T;
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)])) as T;
    return value;
  };

  /** The page's own words that show a password outside its field. */
  const shownWords = () => {
    const all = values();
    const out: DOMRect[] = [];
    if (all.length === 0) return out;
    for (const root of roots()) {
      const walker = doc.createTreeWalker(root, 4);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? "";
        if (!all.some((v) => text.includes(v))) continue;
        const range = doc.createRange();
        range.selectNodeContents(n);
        out.push(...range.getClientRects());
      }
    }
    return out;
  };
  /** Frames of this page's own site that show one, covered whole; the others answer for themselves. */
  const frames = () => {
    const out: Element[] = [];
    for (const root of roots())
      for (const f of root.querySelectorAll("iframe,frame")) {
        try {
          const inner = (f as HTMLIFrameElement).contentWindow;
          if (!inner || !(f as HTMLIFrameElement).contentDocument) continue;
          installPasswordGuard(inner);
          if ((inner as unknown as Record<symbol, PasswordGuard | undefined>)[KEY]?.shows()) out.push(f);
        } catch {
          // Another site's.
        }
      }
    return out;
  };
  const filled = () => [...known].filter((el) => rendered(el) && heldBy(el));

  w[KEY] = {
    isPassword,
    scan,
    hide,
    scrub,
    boxes() {
      scan(true);
      return [...[...filled(), ...frames()].map((el) => el.getBoundingClientRect()), ...shownWords()]
        .filter((r) => r.width > 0 && r.height > 0)
        .map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height }));
    },
    shows() {
      scan(true);
      return (
        filled().some((el) => typeOf(el) !== "password" && !dotted(el)) ||
        shownWords().length > 0 ||
        frames().length > 0
      );
    },
  };
  scan();
  return true;
}

export interface FrameReport {
  /** Another site's page inside the tab's. */
  outside: boolean;
  /** Frames in it that it can't look into. */
  closed: number;
  shows: boolean;
  /** The top page's boxes. */
  boxes: { x: number; y: number; width: number; height: number }[];
}

/** What each frame of the tab says of itself before a picture is taken (after `installPasswordGuard`). */
export function reportFrame(): FrameReport | null {
  const guard = (window as unknown as Record<symbol, PasswordGuard | undefined>)[Symbol.for("contobot.passwords")];
  if (!guard) return null;
  let outside = false;
  try {
    outside = window !== window.top && !window.parent.document;
  } catch {
    outside = true;
  }
  const closed = [...document.querySelectorAll("iframe,frame")].filter((f) => {
    try {
      return !(f as HTMLIFrameElement).contentDocument;
    } catch {
      return true;
    }
  }).length;
  return { outside, closed, shows: guard.shows(), boxes: window === window.top ? guard.boxes() : [] };
}

/** The boxes to cover in a picture of the top page; `sealed` adds every frame of another site. */
export function boxesToCover(sealed: boolean): { x: number; y: number; width: number; height: number }[] {
  const guard = (window as unknown as Record<symbol, PasswordGuard | undefined>)[Symbol.for("contobot.passwords")];
  if (!guard) throw new Error("the page's passwords couldn't be looked for");
  const out = guard.boxes();
  if (sealed)
    for (const f of document.querySelectorAll("iframe,frame")) {
      let open = false;
      try {
        open = Boolean((f as HTMLIFrameElement).contentDocument);
      } catch {
        // Another site's.
      }
      const r = f.getBoundingClientRect();
      if (!open && r.width > 0 && r.height > 0) out.push({ x: r.left, y: r.top, width: r.width, height: r.height });
    }
  return out;
}

/** Whether another site's frame shows a password, or one of them didn't answer. */
export function framesSealed(reports: (FrameReport | null | undefined)[]): boolean {
  const said = reports.filter((r): r is FrameReport => Boolean(r));
  if (said.length === 0 || said.length < reports.length) return true;
  const closed = said.reduce((n, r) => n + r.closed, 0);
  const outside = said.filter((r) => r.outside);
  return closed > outside.length || outside.some((r) => r.shows);
}

/** Runs in the page: a value without the passwords its own guard knows, those of closed parts of the page too. */
export function scrubHere<T>(value: T): T | null {
  const guard = (window as unknown as Record<symbol, PasswordGuard | undefined>)[Symbol.for("contobot.passwords")];
  if (!guard) return null;
  guard.scan(true);
  return guard.scrub(value);
}

/** A page's source with what its password fields come filled with taken out, also inside a frame's `srcdoc`. */
export function hidePasswordsInHtml(html: string): string {
  return html.replace(/(<|&lt;)input\b[\s\S]*?(?:>|&gt;)/gi, (tag) =>
    /type\W{0,8}password|(current|new)-password|senha|passw(or)?d|\bpwd\b|contrase|kennwort|wachtwoord|parola/i.test(
      tag,
    )
      ? tag.replace(/(\bvalue\s*=\s*)("[^"]*"|'[^']*'|&quot;[\s\S]*?&quot;|&#0?39;[\s\S]*?&#0?39;|[^\s>]+)/gi, "$1••••")
      : tag,
  );
}

/** A password in an address, by its name (`?senha=…`). */
export function hidePasswordInUrl(url: string): string {
  return url.replace(/([?&#;][^=&#\s]{0,60}=)([^&#\s]+)/g, (whole, head: string) =>
    /senha|pass|pwd|contrase|kennwort|wachtwoord|parola/i.test(head) ? `${head}••••` : whole,
  );
}
