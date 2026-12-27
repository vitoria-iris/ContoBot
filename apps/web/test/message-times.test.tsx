import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import { Message, MessageLookContext, type MessageProps, MessageText } from "@contobot/ui";
import { cleanup, render } from "@testing-library/react";

afterEach(() => cleanup());

const TIME = "23:11";
const row = (props: Partial<MessageProps>) =>
  render(
    <MessageLookContext.Provider value={{ style: "bubbles", tone: "light", mine: "#0a7", names: true, faces: true }}>
      <Message avatar={null} author="Ada" time={<time>{TIME}</time>} {...props}>
        {props.bare ? <img alt="" /> : <MessageText>Oi</MessageText>}
      </Message>
    </MessageLookContext.Provider>,
  ).container.querySelector<HTMLElement>(".ac-msg") as HTMLElement;

/** The times a person sees: not the hidden header's, not the gutter's (it shows on hover). */
const seen = (el: HTMLElement) =>
  [...el.querySelectorAll(".ac-msg__stamp time, .ac-msg__date time, .ac-msg__own-foot")].map((t) => t.textContent);

/** Every way a row is drawn: who sent it, and its place in a run. */
const KINDS: [string, Partial<MessageProps>][] = [
  ["a person's", {}],
  ["an agent's", { agent: true }],
  ["a grouped agent's", { agent: true, grouped: true, run: "mid" }],
  ["a grouped person's", { grouped: true, run: "end" }],
  ["mine", { own: true }],
  ['mine under "Você"', { own: true, ownHead: <b>Você</b>, run: "start" }],
  ["mine, grouped", { own: true, ownHead: <b>Você</b>, grouped: true, run: "mid" }],
];

describe("every message says its time (bubbles)", () => {
  test.each(KINDS)("%s words: at the end of its bubble, once", (_name, props) => {
    const el = row(props);
    expect(seen(el)).toEqual([TIME]);
    expect(el.querySelector(".ac-msg__text > .ac-msg__stamp time")?.textContent).toBe(TIME);
  });

  test.each(KINDS)("%s card, picture or voice note: under it, once", (_name, props) => {
    expect(seen(row({ ...props, bare: true }))).toEqual([TIME]);
  });

  test("a run at work isn't dated, nor a row whose card says the time itself", () => {
    expect(seen(row({ bare: true, undated: true }))).toEqual([]);
    cleanup();
    expect(seen(row({ bare: true, cardHead: true }))).toEqual([]);
  });

  test("no sheet hides the time in a bubble, at any width or shape", () => {
    const sheets = [
      "../src/chat/looks.css",
      "../src/lab.css",
      "../src/responsive.css",
      "../../../packages/ui/src/styles/vidro.css",
      "../../../packages/ui/src/styles/contobot.css",
      "../../../packages/ui/src/styles/components.css",
    ];
    for (const sheet of sheets) {
      const css = readFileSync(join(import.meta.dir, sheet), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const [, selector = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/ac-msg__(stamp|date)/.test(selector)) continue;
        expect({
          sheet,
          selector: selector.trim(),
          hides: /display:\s*none|opacity:\s*0\b|visibility:\s*hidden/.test(body),
        }).toEqual({ sheet, selector: selector.trim(), hides: false });
      }
    }
  });
});
