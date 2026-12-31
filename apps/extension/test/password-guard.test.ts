import { beforeEach, expect, test } from "bun:test";
import { setupDom } from "../../../packages/ui/testing/dom";
import { installAnnotator } from "../src/annotate-script";
import { snapshotPage } from "../src/page-scripts";
import {
  boxesToCover,
  type FrameReport,
  framesSealed,
  hidePasswordInUrl,
  hidePasswordsInHtml,
  installPasswordGuard,
  type PasswordGuard,
} from "../src/password-guard";
import { tabInfo } from "../src/protocol";

/**
 * A password never leaves the page, shown or not (docs/adr/doug-0250-extension-for-accounting-and-the-store.md,
 * section 7). What needs a real browser (pictures, frames, requests) is in `apps/server/scripts/extension-chrome.ts`.
 */

const SECRET = "Fict1cia#2026";
const KEY = Symbol.for("contobot.passwords");
const guard = () => (window as unknown as Record<symbol, PasswordGuard | undefined>)[KEY] as PasswordGuard;
const forget = () => {
  delete (window as unknown as Record<symbol, unknown>)[KEY];
  document.body.innerHTML = "";
};
setupDom();
const tick = () => new Promise((r) => setTimeout(r, 5));
const start = (html: string) => {
  document.body.innerHTML = html;
  installPasswordGuard(window);
};
const read = () => snapshotPage(500).snapshot;
const field = (q = "#f") => document.querySelector(q) as HTMLInputElement;

beforeEach(() => {
  forget();
});

test("a password turned into plain text while the agent looks stays hidden", async () => {
  start(`<input id="f" type="password" aria-label="Acesso" value="${SECRET}">`);
  field().type = "text";
  await tick();
  expect(read()).toContain('textbox "Acesso" [protected');
  expect(read()).toContain("••••");
  expect(read()).not.toContain(SECRET);
});

test.each([
  ["autocomplete current-password", `<input id="f" autocomplete="current-password" value="${SECRET}">`],
  ["autocomplete new-password", `<input id="f" autocomplete="section-a new-password" value="${SECRET}">`],
  ["its label", `<label for="f">Senha do certificado</label><input id="f" value="${SECRET}">`],
  ["its name", `<input id="f" name="txtSenha" value="${SECRET}">`],
  ["its placeholder", `<input id="f" placeholder="Your password" value="${SECRET}">`],
  [
    "a button that hides it",
    `<div><input id="f" value="${SECRET}"><button aria-label="Ocultar senha">x</button></div><input value="outro">`,
  ],
  [
    "an eye beside it",
    `<div><input id="f" value="${SECRET}"><button><i class="fa fa-eye-slash"></i></button></div><input value="outro">`,
  ],
  ["a text area", `<textarea id="f" name="password">${SECRET}</textarea>`],
  ["an editable text", `<div contenteditable="true" aria-label="Senha">${SECRET}</div>`],
])("already shown when the agent came: known by %s", (_, html) => {
  start(html);
  expect(read()).not.toContain(SECRET);
  expect(read()).toContain("••••");
});

test("another field put in the password's place goes on as the password", async () => {
  start(`<div id="box"><input id="f" type="password"></div>`);
  field().value = SECRET;
  const other = document.createElement("input");
  other.type = "text";
  other.id = "g";
  field().replaceWith(other);
  await tick();
  other.value = "OutraDigitada9";
  expect(read()).not.toContain("OutraDigitada9");
});

test("a field that takes the same value, and the words that repeat it, are hidden too", async () => {
  start(`<input id="f" type="password"><p>x</p><section><input id="g"><input id="h"></section><p id="p"></p>`);
  field().value = SECRET;
  field("#g").value = SECRET;
  field("#p").textContent = `Você digitou ${SECRET}.`;
  expect(read()).not.toContain(SECRET);
  expect(read()).toContain("Você digitou ••••.");
});

test("a password the page wiped after sending is still known", () => {
  start(`<input id="f" type="password"><p id="p"></p>`);
  field().value = SECRET;
  field().dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  field().value = "";
  field("#p").textContent = SECRET;
  expect(read()).not.toContain(SECRET);
});

test("ordinary fields are read as before", () => {
  start(
    `<label>Descrição <input value="Honorários"></label><label>Valor <input name="valor" value="100,00"></label>
     <label>Chave de acesso <input name="chave" value="3526"></label><label>Resenha <input value="boa"></label>
     <label>Passageiro <input name="passageiro" value="Ana"></label><input type="password" value="1">`,
  );
  for (const v of ["Honorários", "100,00", "3526", "boa", "Ana"]) expect(read()).toContain(`: ${v}`);
});

test("addresses, forms and JSON lose it in every writing", () => {
  start(`<input id="f" type="password">`);
  field().value = 'a&b "c" ç1';
  const g = guard();
  const v = field().value;
  for (const text of [
    JSON.stringify({ x: v }),
    `x=${encodeURIComponent(v)}`,
    new URLSearchParams({ x: v }).toString(),
    `------b\r\nname="x"\r\n\r\n${v}\r\n`,
  ])
    expect(g.scrub({ a: [text] }).a[0]).toMatch(/••••/);
  expect(g.hide("https://exemplo.test/?senha=abc&p=2")).toBe("https://exemplo.test/?senha=••••&p=2");
  expect(hidePasswordInUrl("https://exemplo.test/?u=a&password=abc#x")).toBe(
    "https://exemplo.test/?u=a&password=••••#x",
  );
  expect(tabInfo({ url: "https://exemplo.test/?senha=abc", title: "t" })?.url).not.toContain("abc");
});

test("a marked point never carries it", () => {
  start(`<input id="f" type="password"><p id="p" title="${SECRET}">Senha: ${SECRET}</p>`);
  field().value = SECRET;
  const sent: unknown[] = [];
  const g = globalThis as unknown as Record<string, unknown>;
  const before = g.chrome;
  const at = document.elementFromPoint;
  g.chrome = {
    runtime: {
      sendMessage: async (m: unknown) => void sent.push(m),
      onMessage: { addListener() {}, removeListener() {} },
    },
  };
  document.elementFromPoint = () => field("#p");
  try {
    installAnnotator({ maxPins: 3, labels: {} as never });
    document.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    window.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const out = JSON.stringify(sent);
    expect(out).toContain("pin-added");
    expect(out).not.toContain(SECRET);
  } finally {
    (window as unknown as { __contobotAnnotator?: { destroy(): void } }).__contobotAnnotator?.destroy();
    document.elementFromPoint = at;
    g.chrome = before;
  }
});

test("a page's source loses what its password fields come filled with", () => {
  const field = `<input type='password' value='${SECRET}'>`;
  const inFrame = `srcdoc="&lt;input type=&quot;password&quot; value=&quot;${SECRET}&quot;&gt;"`;
  const out = hidePasswordsInHtml(`<input name="ok" value="fica">${field}<iframe ${inFrame}></iframe>`);
  expect(out).toContain("fica");
  expect(out).not.toContain(SECRET);
});

test("nothing is read or pictured without the guard", () => {
  expect(() => snapshotPage(10)).toThrow();
  expect(() => boxesToCover(false)).toThrow();
});

test("a frame of another site is covered when it shows one or doesn't answer", () => {
  const top: FrameReport = { outside: false, closed: 1, shows: false, boxes: [] };
  const frame: FrameReport = { outside: true, closed: 0, shows: false, boxes: [] };
  expect(framesSealed([top, frame])).toBe(false);
  expect(framesSealed([top, { ...frame, shows: true }])).toBe(true);
  expect(framesSealed([top])).toBe(true);
  expect(framesSealed([])).toBe(true);
});
