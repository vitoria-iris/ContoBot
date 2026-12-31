import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schema } from "@contobot/db";
import {
  approveCaptchaSite,
  CAPTCHA_SCAN,
  captchaUnder,
  createFakeJudge,
  readCaptchaScan,
  setCaptchaAgent,
  setCaptchaEnabled,
  type ToolContext,
} from "../src";
import { createCaptchaTool } from "../src/browser/captcha-tool";
import type { BrowserLink } from "../src/browser/surface";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

/*
 * The captcha tool against a real browser (docs/adr/doug-0252-agents-answer-captchas.md), on a made-up challenge this
 * file serves itself on this machine: it never opens a site. Skipped where no Chrome runs.
 */

const chrome = [
  process.env.CHROME_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
  ...(() => {
    const dir = join(process.env.HOME ?? "", ".cache/ms-playwright");
    try {
      const found = [
        ...new Bun.Glob("chromium*-*/chrome-*/{chrome,chrome-headless-shell}").scanSync({ cwd: dir, onlyFiles: true }),
      ];
      return found
        .sort()
        .reverse()
        .map((p) => join(dir, p));
    } catch {
      return [];
    }
  })(),
].find((p) => p && Bun.file(p).size > 0 && Bun.spawnSync([p, "--version"]).exitCode === 0);

const html = (title: string, body: string) =>
  new Response(`<!doctype html><title>${title}</title><body style="margin:0;font:16px sans-serif">${body}</body>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

/** A made-up challenge: a box to tick, then "press the lime square and confirm". */
const CHALLENGE = `<h1>Lamps</h1><p>Our catalogue.</p>
<div class="demo-captcha" id="w" style="position:absolute;left:80px;top:140px;width:320px;height:70px;border:1px solid #999">
  <span id="tick" role="checkbox" aria-checked="false" style="position:absolute;left:16px;top:20px;width:28px;height:28px;border:2px solid #555"></span>
  <span style="position:absolute;left:60px;top:24px">Made-up check</span></div>
<script>
const w = document.getElementById("w"), tick = document.getElementById("tick");
window.log = [];
tick.addEventListener("click", (e) => {
  window.log.push(["tick", e.isTrusted]);
  w.style.height = "360px"; tick.remove();
  const c = document.createElement("canvas"); c.width = 300; c.height = 200; c.style = "position:absolute;left:10px;top:60px";
  const x = c.getContext("2d"); x.fillStyle = "#c33"; x.fillRect(20, 60, 60, 60); x.fillStyle = "#8d3"; x.fillRect(200, 60, 60, 60);
  const b = document.createElement("button"); b.textContent = "Confirm"; b.style = "position:absolute;left:10px;top:290px;width:120px;height:40px";
  let right = false;
  c.addEventListener("click", (e) => { right = e.offsetX > 200 && e.offsetX < 260; });
  b.addEventListener("click", () => { window.log.push(["answer", right]); if (right) w.remove(); right = false; });
  w.append(c, b);
});
</script>`;

const PAGES: Record<string, () => Response> = {
  "/catalog": () => html("Lamps", CHALLENGE),
  "/plain": () => html("Lamps", "<h1>Lamps</h1><p>How a captcha works.</p><button>Search</button>"),
  "/frames": () =>
    html(
      "Lamps",
      `<iframe title="reCAPTCHA" src="/inner" style="position:absolute;left:40px;top:40px;width:304px;height:78px;border:0"></iframe>
       <button style="position:absolute;left:40px;top:300px;width:100px;height:40px">Search</button>`,
    ),
  "/open-frame": () =>
    html(
      "Lamps",
      `<iframe title="hCaptcha challenge" src="/inner" style="position:absolute;left:40px;top:40px;width:400px;height:500px;border:0"></iframe>`,
    ),
  "/hidden": () =>
    html("Lamps", `<iframe title="reCAPTCHA" src="/inner" style="visibility:hidden;width:304px;height:78px"></iframe>`),
  "/refused": () => html("Lamps", "<h1>Access denied</h1><p>You have been blocked.</p>"),
  "/password": () =>
    html("Lamps", `<div class="h-captcha" style="width:300px;height:70px">x</div><input type="password">`),
  "/inner": () => html("Inner", "a made-up frame"),
};

describe.skipIf(!chrome)("a real page", () => {
  let server: ReturnType<typeof Bun.serve>;
  let proc: ReturnType<typeof Bun.spawn>;
  let socket: WebSocket;
  let session = "";
  let dir = "";
  let n = 0;
  const waiting = new Map<number, (v: { result?: Record<string, unknown>; error?: unknown }) => void>();
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++n;
      waiting.set(id, (v) => (v.error ? reject(new Error(JSON.stringify(v.error))) : resolve(v.result ?? {})));
      socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
    });
  const run = async (expression: string) =>
    ((await send("Runtime.evaluate", { expression, returnByValue: true })).result as { value?: unknown }).value;
  const open = async (path: string) => {
    await send("Page.navigate", { url: `http://localhost:${server.port}${path}` });
    for (let i = 0; i < 100; i++) {
      if (await run(`location.pathname === ${JSON.stringify(path)} && document.readyState === "complete"`)) return;
      await Bun.sleep(20);
    }
    throw new Error("the page didn't open");
  };
  const scan = async () => {
    const read = readCaptchaScan({ result: await run(CAPTCHA_SCAN) });
    if (!read) throw new Error("no scan");
    return read;
  };

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      hostname: "localhost",
      fetch: (r) => PAGES[new URL(r.url).pathname]?.() ?? new Response("", { status: 404 }),
    });
    dir = mkdtempSync(join(tmpdir(), "captcha-page-"));
    proc = Bun.spawn(
      [
        chrome ?? "",
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--remote-debugging-port=0",
        `--user-data-dir=${dir}`,
        // Nothing but this machine: no other host resolves.
        "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost",
        "--window-size=1280,800",
        "about:blank",
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    const file = Bun.file(join(dir, "DevToolsActivePort"));
    for (let i = 0; i < 300 && !(await file.exists()); i++) await Bun.sleep(50);
    const [port, path] = (await file.text()).trim().split("\n");
    socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    socket.onmessage = (m) => {
      const v = JSON.parse(String(m.data)) as { id?: number };
      if (v.id) waiting.get(v.id)?.(v as never);
    };
    await new Promise((r) => {
      socket.onopen = r;
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    session = String((await send("Target.attachToTarget", { targetId, flatten: true })).sessionId);
    await send("Page.enable");
  }, 30_000);
  afterAll(async () => {
    socket?.close();
    proc?.kill();
    await proc?.exited;
    server?.stop(true);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  let f: Fixture | undefined;
  afterEach(async () => {
    await f?.close();
    f = undefined;
  });

  test("what shows is told apart: nothing, a box, a puzzle, a refusal, a password beside it", async () => {
    await open("/plain");
    expect(await scan()).toMatchObject({ state: "none", solved: false, refused: false });
    await open("/hidden");
    expect((await scan()).state).toBe("none");
    await open("/frames");
    expect(await scan()).toMatchObject({ state: "box", box: { x: 40, y: 40, width: 304, height: 78 } });
    expect(await run(captchaUnder({ x: 60, y: 60 }))).toBe("captcha");
    expect(await run(captchaUnder({ x: 60, y: 310 }))).toBe("clear");
    await open("/open-frame");
    expect((await scan()).state).toBe("puzzle");
    await open("/refused");
    expect((await scan()).refused).toBe(true);
    await open("/password");
    expect(await scan()).toMatchObject({ state: "waiting", password: true });
  });

  /** The tool over this browser, for an agent chosen and a site approved. */
  async function tool() {
    const fixture = await setup();
    f = fixture;
    await setCaptchaEnabled(fixture.db, fixture.owner.id, fixture.org.id, true);
    await setCaptchaAgent(fixture.db, fixture.owner.id, fixture.org.id, fixture.agent.id, true);
    await approveCaptchaSite(
      fixture.db,
      { orgId: fixture.org.id, agentId: fixture.agent.id },
      "localhost",
      fixture.owner.id,
    );
    let at = { x: 0, y: 0 };
    const asked: string[] = [];
    const link = {
      act: async ({ command, args }: { command: string; args: string[] }) => {
        if (command === "get") return { ok: true, data: { url: await run("location.href") } };
        if (command === "eval")
          return { ok: true, data: { result: await run(Buffer.from(args[1] ?? "", "base64").toString()) } };
        if (command === "wait") await Bun.sleep(Number(args[0]));
        if (command === "mouse") {
          const [verb, x, y] = args;
          if (verb === "move") at = { x: Number(x), y: Number(y) };
          const type = { move: "mouseMoved", down: "mousePressed", up: "mouseReleased" }[verb ?? ""];
          await send("Input.dispatchMouseEvent", {
            type,
            ...at,
            button: verb === "move" ? "none" : "left",
            clickCount: verb === "move" ? 0 : 1,
          });
        }
        return { ok: true, data: {} };
      },
      capture: async () => {
        const { data } = await send("Page.captureScreenshot", { format: "jpeg" });
        const [width, height] = (await run("[innerWidth, innerHeight]")) as [number, number];
        return { data: String(data), width, height, viewport: { width, height } };
      },
    } as unknown as BrowserLink;
    const { execute } = createCaptchaTool({
      judge: createFakeJudge(() => "ordinary"),
      now: Date.now,
      ownLink: async () => ({ ok: true, link }),
      askPerson: async (_ctx: ToolContext, instructions: string) => {
        asked.push(instructions);
        return { content: "Asked." };
      },
      imageOf: (shot) => [{ mediaType: "image/jpeg", data: shot.data }],
      addressOf: (data) => (data as { url: string }).url,
      forget: async () => {},
      pollMs: 20,
    });
    const ctx = await runContext(fixture);
    const call = (input: Record<string, unknown> = {}) =>
      execute({ site: "localhost", handover: "Resolva o captcha.", ...input }, ctx);
    return { call, asked, db: fixture.db };
  }

  test("ticks the made-up box, shows its puzzle and passes with the right answer", async () => {
    const { call, asked, db } = await tool();
    await open("/catalog");
    const shown = await call();
    expect(shown.images?.[0]?.data.length).toBeGreaterThan(1000);
    // The lime square, then Confirm: the puzzle's corner is at (81, 141) on the page.
    const done = await call({
      points: [
        { x: 320, y: 290 },
        { x: 150, y: 450 },
      ],
    });
    expect(await run("JSON.stringify(window.log)")).toBe('[["tick",true],["answer",true]]');
    expect(done.content).toContain("The captcha passed");
    expect(asked).toEqual([]);
    expect(await db.select().from(schema.captchaAttempts)).toMatchObject([{ site: "localhost", result: "passed" }]);
  }, 30_000);

  test("three wrong answers on it call a person, with nothing pressed after", async () => {
    const { call, asked } = await tool();
    await open("/catalog");
    await call();
    const wrong = {
      points: [
        { x: 140, y: 290 },
        { x: 150, y: 450 },
      ],
    };
    // Each waits its whole time for the site to take it: together they take that long three times.
    await call(wrong);
    await call(wrong);
    expect(asked).toEqual([]);
    expect((await call(wrong)).content).toContain("didn't take 3 answers");
    expect(asked).toEqual(["Resolva o captcha."]);
    await call(wrong);
    expect(await run("window.log.filter((l) => l[0] === 'answer').length")).toBe(3);
  }, 60_000);

  test("on a page with a password nothing is pressed and a person is called", async () => {
    const { call, asked } = await tool();
    await open("/password");
    expect((await call()).content).toContain("sign-in page");
    expect(asked).toHaveLength(1);
  }, 30_000);
});
