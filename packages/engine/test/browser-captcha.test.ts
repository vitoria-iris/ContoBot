import { afterEach, describe, expect, test } from "bun:test";
import { BROWSER_FAST_PROTOCOL, type MachineRequest } from "@contobot/adapters";
import { and, eq, schema } from "@contobot/db";
import {
  approveCaptchaSite,
  CAPTCHA_MAX_WRONG,
  CAPTCHA_PASSES_PER_DAY,
  captchaPause,
  captchaSite,
  captchaSiteKind,
  captchaSiteRule,
  createAgent,
  createBrowserHandoffToolSource,
  createBrowserToolSource,
  createFakeJudge,
  decideApproval,
  ForbiddenError,
  getCaptchaSettings,
  grantScopes,
  type Judge,
  type MachineCaller,
  mayAnswerCaptchas,
  NEW_AGENT_DEFAULTS,
  NotFoundError,
  readCaptchaScan,
  setCaptchaAgent,
  setCaptchaEnabled,
  type ToolContext,
  type ToolSource,
  updateAgent,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { runContext } from "./mail-fixtures";

/*
 * Captchas an agent may answer (docs/adr/doug-0252-agents-answer-captchas.md), against a made-up page: nothing here
 * opens a site. `captcha-page.test.ts` runs the page script in a real browser over a local, fictitious challenge.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const solves = (page: Page) => {
  page.solved = true;
};

const WHY = "The report needs the public list on this page and a captcha is in front of it.";
const PICTURE = Buffer.from("a picture").toString("base64");

/** The made-up page: what its captcha is now and what each press does to it. */
interface Page {
  url: string;
  state: "none" | "waiting" | "box" | "puzzle";
  solved: boolean;
  refused: boolean;
  title: string;
  text: string;
  password: boolean;
  code: boolean;
  card: boolean;
  email: boolean;
  /** After the button is let go, before the next look. */
  onPress?: (page: Page, at: { x: number; y: number }) => void | Promise<void>;
}
const BOX = { x: 100, y: 100, width: 300, height: 70 };
const PUZZLE = { x: 100, y: 100, width: 400, height: 400 };

const ordinary = () => createFakeJudge((kind) => (kind === "captcha_site" ? "ordinary" : undefined));

async function world(options: { judge?: Judge | null; page?: Partial<Page> } = {}) {
  const page: Page = {
    url: "https://www.lamps.example/catalog?token=abc123",
    state: "puzzle",
    solved: false,
    refused: false,
    title: "Lamps",
    text: "Our catalogue of lamps.",
    password: false,
    code: false,
    card: false,
    email: false,
    ...options.page,
  };
  const presses: { x: number; y: number }[] = [];
  const typed: string[] = [];
  let at = { x: 0, y: 0 };
  const act = async (command: string, args: string[]) => {
    const ok = (data: unknown = {}) => ({ success: true, data });
    if (command === "get") return ok({ url: page.url });
    if (command === "eval") {
      const script = Buffer.from(args[1] ?? "", "base64").toString("utf8");
      if (script.includes("elementFromPoint") || script.includes("activeElement"))
        return ok({ result: page.state === "none" ? "clear" : "captcha" });
      if (!script.includes("innerText")) return ok({ result: true });
      const box = page.state === "puzzle" ? PUZZLE : page.state === "box" ? BOX : null;
      const { onPress: _o, url: _u, ...rest } = page;
      return ok({ result: JSON.stringify({ ...rest, box, view: [1280, 800] }) });
    }
    if (command === "mouse" && args[0] === "move") at = { x: Number(args[1]), y: Number(args[2]) };
    if (command === "mouse" && args[0] === "up") {
      presses.push(at);
      await page.onPress?.(page, at);
    }
    if (command === "keyboard") typed.push(args[1] ?? "");
    if (command === "snapshot")
      return ok({
        snapshot: '- iframe "reCAPTCHA" [ref=e1]\n  - checkbox "I\'m not a robot" [ref=e2]\n- button "Search" [ref=e3]',
        origin: page.url,
        refs: {},
      });
    return ok();
  };
  const holder: { machineId?: string } = {};
  const hub: MachineCaller = {
    async status(id) {
      if (id !== holder.machineId) return null;
      return {
        id,
        orgId: f.org.id,
        name: "MacBook",
        online: true,
        execAllowed: true,
        os: "darwin",
        protocol: BROWSER_FAST_PROTOCOL,
        executors: { browser: { available: true, version: "0.39.1" } },
        paused: null,
        access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
      };
    },
    async call(_id, request) {
      const r = request as MachineRequest;
      if (r.op === "browser.act") return (await act(r.command, r.args)) as never;
      if (r.op === "browser.batch") {
        const answers = [];
        for (const c of r.commands) answers.push(await act(c.command, c.args));
        return { answers } as never;
      }
      if (r.op === "browser.capture")
        // Half the page's size: an answer's pixels are the picture's, never the page's.
        return {
          data: PICTURE,
          width: 640,
          height: 400,
          url: page.url,
          viewport: { width: 1280, height: 800 },
          marks: [],
        } as never;
      return {} as never;
    },
  };
  const machines = { hub };
  const handoff = createBrowserHandoffToolSource({ machines });
  const judge = options.judge === undefined ? ordinary() : options.judge;
  const browser = createBrowserToolSource({
    machines,
    askPerson: handoff.askPerson,
    captchaPollMs: 1,
    // A fast clock: the waits for a page that never changes end at once.
    now: (() => {
      let extra = 0;
      return () => {
        extra += 500;
        return Date.now() + extra;
      };
    })(),
    ...(judge ? { judge } : {}),
    publicUrl: "http://localhost:3000",
  });
  const sources: ToolSource[] = [browser, handoff];
  f = await setup({ toolSources: sources });
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "MacBook" });
  holder.machineId = paired.machineId;
  await f.db.update(schema.agents).set({ machineId: paired.machineId }).where(eq(schema.agents.id, f.agent.id));
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "browser:use" }]);
  return { page, presses, typed, judge };
}

const tools = () => {
  if (!f.tools) throw new Error("no tools");
  return f.tools;
};
const names = async (ctx: ToolContext) => (await tools().list(ctx)).map((t) => t.name);
const captcha = (ctx: ToolContext, input: Record<string, unknown> = {}) =>
  tools().invoke(ctx, {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: "browser_captcha",
    input: { site: "lamps.example", handover: "Resolva o captcha para eu continuar.", why: WHY, ...input },
  });
const output = async (ctx: ToolContext, input: Record<string, unknown> = {}) => {
  const r = await captcha(ctx, input);
  if (r.type !== "result") throw new Error(`expected a result, got ${r.type}`);
  return r.output;
};
const turnOn = async () => {
  await setCaptchaEnabled(f.db, f.owner.id, f.org.id, true);
  await setCaptchaAgent(f.db, f.owner.id, f.org.id, f.agent.id, true);
};
const approveSite = (site = "lamps.example", agentId = f.agent.id) =>
  approveCaptchaSite(f.db, { orgId: f.org.id, agentId }, site, f.owner.id);
const handoffs = () => f.db.select().from(schema.browserHandoffs).where(eq(schema.browserHandoffs.orgId, f.org.id));
const attempts = () => f.db.select().from(schema.captchaAttempts).where(eq(schema.captchaAttempts.orgId, f.org.id));
/** An answer inside the puzzle, in the picture's pixels (half the page's). */
const ANSWER = { points: [{ x: 100, y: 100 }] };

describe("who may", () => {
  test("off for everyone, and only an owner or administrator changes it or reads it", async () => {
    await world();
    const ctx = await runContext(f);
    expect(await getCaptchaSettings(f.db, f.owner.id, f.org.id)).toMatchObject({ enabled: false, history: [] });
    expect((await getCaptchaSettings(f.db, f.owner.id, f.org.id)).agents.every((a) => !a.allowed)).toBe(true);
    expect(await names(ctx)).not.toContain("browser_captcha");

    const member = await addMember(f.db, f.org.id, "member");
    for (const act of [
      () => getCaptchaSettings(f.db, member.id, f.org.id),
      () => setCaptchaEnabled(f.db, member.id, f.org.id, true),
      () => setCaptchaAgent(f.db, member.id, f.org.id, f.agent.id, true),
    ])
      await expect(act()).rejects.toBeInstanceOf(ForbiddenError);
    expect((await getCaptchaSettings(f.db, f.owner.id, f.org.id)).enabled).toBe(false);

    const admin = await addMember(f.db, f.org.id, "admin");
    expect((await setCaptchaEnabled(f.db, admin.id, f.org.id, true)).enabled).toBe(true);
    await expect(setCaptchaAgent(f.db, admin.id, f.org.id, crypto.randomUUID(), true)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  test("on, no agent has it until a person chooses it: not at Never ask, nor a new or copied one", async () => {
    await world();
    await setCaptchaEnabled(f.db, f.owner.id, f.org.id, true);
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never", neverAskReason: "A test." });
    const ctx = await runContext(f);
    expect(await names(ctx)).not.toContain("browser_captcha");

    await setCaptchaAgent(f.db, f.owner.id, f.org.id, f.agent.id, true);
    expect(await names(ctx)).toContain("browser_captcha");
    const copy = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Dev copy", handle: "dev-copy", approvalsLevel: "never", neverAskReason: "A test." },
      NEW_AGENT_DEFAULTS,
    );
    const fresh = await createAgent(f.db, f.owner.id, f.org.id, { name: "Nova", handle: "nova" }, NEW_AGENT_DEFAULTS);
    for (const id of [copy.id, fresh.id])
      expect(await mayAnswerCaptchas(f.db, { orgId: f.org.id, agentId: id })).toBe(false);
    const { agents } = await getCaptchaSettings(f.db, f.owner.id, f.org.id);
    expect(agents.filter((a) => a.allowed).map((a) => a.id)).toEqual([f.agent.id]);
  });

  test("an agent nobody chose that calls it anyway presses nothing and a person is called", async () => {
    const w = await world();
    await setCaptchaEnabled(f.db, f.owner.id, f.org.id, true);
    const out = await output(await runContext(f));
    expect(out.content).toContain("off for you now");
    expect(w.presses).toEqual([]);
    expect(await attempts()).toEqual([]);
    expect(await handoffs()).toHaveLength(1);
  });

  test("an ordinary click, tick, key or point never lands on a captcha, chosen or not", async () => {
    const w = await world();
    await turnOn();
    await approveSite();
    const ctx = await runContext(f);
    const run = async (name: string, input: Record<string, unknown>) => {
      const r = await tools().invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
      return r.type === "result" ? r.output : null;
    };
    await run("browser_read", {});
    for (const [name, input] of [
      ["browser_click", { target: "e2" }],
      ["browser_check", { target: "e2", checked: true }],
      ["browser_press", { key: "Space" }],
    ] as const) {
      const out = await run(name, input);
      expect(out?.isError).toBe(true);
      expect(out?.content).toContain("captcha");
    }
    expect((await run("browser_click", { target: "e3" }))?.isError).toBeUndefined();
    expect(w.presses).toEqual([]);
  });
});

describe("a site's first captcha", () => {
  for (const level of ["always", "risky", "never"] as const)
    test(`asks a person at "${level}", for that agent and that site alone`, async () => {
      const w = await world({ page: { onPress: solves } });
      await turnOn();
      await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: level, neverAskReason: "A test." });
      const ctx = await runContext(f);
      const asked = await captcha(ctx);
      if (asked.type !== "approval") throw new Error(`expected a card, got ${asked.type}`);
      expect(asked.approval.title).toBe("Answer captchas on lamps.example");
      expect(w.presses).toEqual([]);
      await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asked.approval.id, {
        decision: "approve",
      });
      const [row] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, asked.approval.id));
      if (!row) throw new Error("no approval");
      expect((await tools().executeApproved(ctx, row)).content).toContain("captcha is left to answer");
      const sites = await f.db.select().from(schema.captchaSites);
      expect(sites.map((s) => [s.agentId, s.site, s.approvedByUserId])).toEqual([
        [f.agent.id, "lamps.example", f.owner.id],
      ]);
      // The site no longer asks; another one does.
      expect((await output(ctx, ANSWER)).content).toContain("passed");
      w.page.solved = false;
      w.page.url = "https://birds.example/list";
      expect((await captcha(ctx, { site: "birds.example" })).type).toBe("approval");
    });

  test("turned off between the question and the yes: nothing is pressed, a person is called", async () => {
    const w = await world();
    await turnOn();
    const ctx = await runContext(f);
    const asked = await captcha(ctx);
    if (asked.type !== "approval") throw new Error("expected a card");
    await setCaptchaEnabled(f.db, f.owner.id, f.org.id, false);
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asked.approval.id, {
      decision: "approve",
    });
    const [row] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, asked.approval.id));
    if (!row) throw new Error("no approval");
    expect((await tools().executeApproved(ctx, row)).content).toContain("off for you now");
    expect(await f.db.select().from(schema.captchaSites)).toEqual([]);
    expect(w.presses).toEqual([]);
    expect(await handoffs()).toHaveLength(1);
  });

  test("the card names the page's own site: another name is a person's", async () => {
    await world();
    await turnOn();
    const out = await output(await runContext(f), { site: "harmless.example" });
    expect(out.content).toContain("not on the site you named");
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
  });
});

describe("answering", () => {
  test("ticks the box once, shows the puzzle, presses the page's own pixels and passes", async () => {
    const w = await world({
      page: {
        state: "box",
        onPress: (p) => {
          if (p.state === "box") p.state = "puzzle";
          else p.solved = true;
        },
      },
    });
    await turnOn();
    await approveSite();
    const ctx = await runContext(f);
    const shown = await output(ctx);
    expect(shown.images).toEqual([{ mediaType: "image/jpeg", data: PICTURE }]);
    expect(shown.content).toContain("from (50, 50) to (250, 250)");
    expect(w.presses).toEqual([{ x: 130, y: 135 }]);
    const done = await output(ctx, { points: [{ x: 60, y: 70 }], text: "lamp" });
    expect(done.content).toContain("The captcha passed");
    expect(w.presses.at(-1)).toEqual({ x: 120, y: 140 });
    expect(w.typed).toEqual(["lamp"]);
    expect(await attempts()).toMatchObject([{ result: "passed", tries: 1, ticked: true }]);
    expect(await handoffs()).toEqual([]);
  });

  test("an answer outside the captcha presses nothing and isn't counted", async () => {
    const w = await world();
    await turnOn();
    await approveSite();
    const ctx = await runContext(f);
    await output(ctx);
    expect((await output(ctx, { points: [{ x: 600, y: 390 }] })).content).toContain("outside the captcha");
    expect(w.presses).toEqual([]);
    expect(await attempts()).toMatchObject([{ tries: 0, result: "open" }]);
  });

  test("three wrong answers and it stops: a person is called, and it isn't tried again", async () => {
    const w = await world();
    await turnOn();
    await approveSite();
    const ctx = await runContext(f);
    await output(ctx);
    for (let i = 1; i < CAPTCHA_MAX_WRONG; i++)
      expect((await output(ctx, ANSWER)).content).toContain("didn't take that answer");
    expect(await handoffs()).toEqual([]);
    expect((await output(ctx, ANSWER)).content).toContain("the site didn't take 3 answers");
    expect(await handoffs()).toHaveLength(1);
    expect(await attempts()).toMatchObject([{ result: "person", tries: 3 }]);
    const pressed = w.presses.length;
    // While the person has the browser nothing runs in it; after them, the next one there is still a person's.
    expect((await output(ctx, ANSWER)).content).toContain("End your turn");
    await f.db.update(schema.browserHandoffs).set({ status: "done", resolvedAt: new Date(), pageReadAt: new Date() });
    expect((await output(ctx, ANSWER)).content).toContain("a person was already called");
    expect(w.presses).toHaveLength(pressed);
  });

  for (const [name, page, input] of [
    ["the page says so", { refused: true }, {}],
    ["the picture says so", {}, { site_refuses: true }],
  ] as const)
    test(`a site that refuses isn't insisted on (${name}), by no agent of the workspace for a day`, async () => {
      const w = await world({ page });
      await turnOn();
      await approveSite();
      const ctx = await runContext(f);
      expect((await output(ctx, input)).content).toContain("turned you away");
      expect(await attempts()).toMatchObject([{ result: "refused" }]);
      w.page.refused = false;
      const other = await createAgent(f.db, f.owner.id, f.org.id, { name: "Bia", handle: "bia" }, NEW_AGENT_DEFAULTS);
      const pause = await captchaPause(f.db, { orgId: f.org.id, agentId: other.id }, "lamps.example", new Date());
      expect(pause).toBe("refused");
      await f.db.update(schema.browserHandoffs).set({ status: "done", resolvedAt: new Date(), pageReadAt: new Date() });
      expect((await output(ctx)).content).toContain("turned an agent away");
      expect(w.presses).toEqual([]);
    });

  test("a few a day on one site, then a person", async () => {
    const w = await world({ page: { state: "box", onPress: solves } });
    await turnOn();
    await approveSite();
    const ctx = await runContext(f);
    for (let i = 0; i < CAPTCHA_PASSES_PER_DAY; i++) {
      w.page.solved = false;
      expect((await output(ctx)).content).toContain("passed");
    }
    w.page.solved = false;
    expect((await output(ctx)).content).toContain("as many captchas");
    expect(w.presses).toHaveLength(CAPTCHA_PASSES_PER_DAY);
  });

  for (const [name, off] of [
    ["the workspace", () => setCaptchaEnabled(f.db, f.owner.id, f.org.id, false)],
    ["the agent", () => setCaptchaAgent(f.db, f.owner.id, f.org.id, f.agent.id, false)],
  ] as const)
    test(`turned off for ${name} half way through an answer: the next press never happens`, async () => {
      const w = await world({
        page: {
          onPress: async () => {
            await off();
          },
        },
      });
      await turnOn();
      await approveSite();
      const ctx = await runContext(f);
      await output(ctx);
      const out = await output(ctx, {
        points: [
          { x: 60, y: 60 },
          { x: 80, y: 80 },
          { x: 90, y: 90 },
        ],
      });
      expect(out.content).toContain("off for you now");
      expect(w.presses).toHaveLength(1);
      expect(await attempts()).toMatchObject([{ result: "stopped" }]);
      expect(await handoffs()).toHaveLength(1);
      expect(await names(ctx)).not.toContain("browser_captcha");
    });

  test("the history has the agent, the site, when and how it ended: no picture, answer or address", async () => {
    await world({ page: { onPress: solves } });
    await turnOn();
    await approveSite();
    const ctx = await runContext(f);
    await output(ctx);
    await output(ctx, ANSWER);
    const { history } = await getCaptchaSettings(f.db, f.owner.id, f.org.id);
    expect(history).toEqual([
      {
        id: expect.any(String),
        agentId: f.agent.id,
        agentName: f.agent.name,
        site: "lamps.example",
        result: "passed",
        at: expect.any(String),
      },
    ]);
    const kept = JSON.stringify([await attempts(), await f.db.select().from(schema.captchaSites)]);
    for (const secret of ["catalog", "abc123", PICTURE, "https://"]) expect(kept).not.toContain(secret);
    const audit = await f.db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id)));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["organization.captcha", "agent.captcha"]));
  });
});

const scan = (over: Record<string, unknown> = {}) => {
  const read = readCaptchaScan({
    result: JSON.stringify({
      state: "box",
      box: BOX,
      solved: false,
      refused: false,
      title: "Lamps",
      text: "Our lamps",
      password: false,
      code: false,
      card: false,
      email: false,
      view: [1280, 800],
      ...over,
    }),
  });
  if (!read) throw new Error("not a scan");
  return read;
};

describe("sites that are a person's", () => {
  const cases: [string, Record<string, unknown>, string | null][] = [
    ["https://www.receita.fazenda.gov.br/consulta", {}, "government"],
    ["https://city.gov.uk/", {}, "government"],
    ["https://www.service-public.gouv.fr/", {}, "government"],
    ["https://tribunal.jus.br/", {}, "government"],
    ["https://www.bancoexemplo.com.br/", {}, "bank"],
    ["https://exemplo.b.br/", {}, "bank"],
    ["https://lamps.example/login", {}, "sign_in"],
    ["https://accounts.lamps.example/oauth/x", {}, "sign_in"],
    ["https://lamps.example/x", { password: true }, "sign_in"],
    ["https://lamps.example/x", { code: true }, "sign_in"],
    ["https://lamps.example/checkout", {}, "payment"],
    ["https://lamps.example/x", { card: true }, "payment"],
    ["https://lamps.example/cadastro", { password: true }, "sign_up"],
    ["https://lamps.example/signup", {}, "sign_up"],
    ["http://203.0.113.7/", {}, "unknown"],
    ["https://lamps.example/catalog", {}, null],
  ];
  for (const [url, over, kind] of cases)
    test(`${url} ${JSON.stringify(over)}: ${kind ?? "left to the judge"}`, () => {
      expect(captchaSiteRule(url, scan(over))).toBe(kind as never);
    });

  test("what the rules let through needs a sure yes: no judge, a doubt, an error or another kind is a person's", async () => {
    const who = { orgId: "o", agentId: "a", runId: "r" };
    const url = "https://lamps.example/catalog?user=ana";
    const kind = (judge?: Judge) => captchaSiteKind(judge, who, url, scan());
    const judge = ordinary();
    expect(await kind(judge)).toBe("ordinary");
    // The judge gets the site's name, never the whole address.
    expect(JSON.stringify(judge.calls)).not.toContain("user=ana");
    expect(await kind()).toBe("unknown");
    expect(await kind(createFakeJudge(() => "bank"))).toBe("bank");
    expect(await kind(createFakeJudge(() => ({ choice: "ordinary", probabilities: { ordinary: 0.6 } })))).toBe(
      "unknown",
    );
    const broken = { ...createFakeJudge(), ask: () => Promise.reject(new Error("down")) } as Judge;
    expect(await kind(broken)).toBe("unknown");
  });

  for (const [name, options] of [
    ["a public body", { page: { url: "https://lamps.gov.br/x" } }],
    ["a bank", { page: { url: "https://bancolamps.example/x" } }],
    ["a sign-in", { page: { password: true } }],
    ["a payment", { page: { card: true } }],
    ["a new account", { page: { url: "https://lamps.example/signup" } }],
    ["no judge to tell", { judge: null }],
  ] as const)
    test(`${name}: nobody is asked to approve it, nothing is pressed, a person is called`, async () => {
      const w = await world(options as Parameters<typeof world>[0]);
      await turnOn();
      const site = captchaSite(w.page.url) ?? "";
      await approveSite(site);
      const out = await output(await runContext(f), { site });
      expect(out.content).toContain("This captcha is a person's");
      expect(w.presses).toEqual([]);
      expect(await attempts()).toEqual([]);
      expect(await f.db.select().from(schema.approvals)).toEqual([]);
      expect(await handoffs()).toHaveLength(1);
    });

  test("a page that goes on to a sign-in after the box is a person's", async () => {
    await world({
      page: {
        state: "box",
        onPress: (p) => {
          p.url = "https://lamps.example/login";
        },
      },
    });
    await turnOn();
    await approveSite();
    expect((await output(await runContext(f))).content).toContain("a page that is a person's");
    expect(await handoffs()).toHaveLength(1);
  });
});
