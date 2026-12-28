import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { OrgSummary } from "@contobot/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import {
  createFakeApi,
  createFakeApiWithComputer,
  type FakeState,
  GENERAL_ID,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

/*
 * A plan picked on the site (`/signup?plan=`, `/start?plan=`), from there to the page that charges it: over the
 * sign-up, kept on the account, offered by the onboarding, and asked which workspace it is for of whoever has some.
 */

const PLANS = {
  recommended: "escritorio",
  coupons: true,
  plans: [
    { key: "essencial", name: "Essencial", price: "R$ 197", includes: ["Até 3 pessoas", "10 GB de arquivos"] },
    { key: "escritorio", name: "Escritório", price: "R$ 397", includes: ["Até 10 pessoas"] },
  ],
};
const BILLING = { billingUrl: "https://billing.example.com" };
const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async () => Response.json(PLANS)) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  globalThis.fetch = realFetch;
});

const click = async (name: string | RegExp, rounds = 8) => {
  await act(async () => fireEvent.click(screen().getByRole("button", { name })));
  await settle(rounds);
};
const plansSaved = (state: FakeState) =>
  state.calls.filter((c) => c.method === "account.setPlan").map((c) => c.args[0]);
const org = (id: string, name: string, extra: Partial<OrgSummary> = {}): OrgSummary => ({
  id,
  name,
  role: "owner",
  permissions: ["manage_billing"],
  ...extra,
});
const HELD = { standing: { state: "hold" as const, reason: "payment" } };
/** A workspace whose onboarding got as far as the plan: described, its team made, no AI yet. */
const atThePlan = () => {
  const state = withRightHand(
    signedIn([org(ORG_ID, "Ateliê", { ...HELD, onboarding: { step: "plan", generalChannelId: GENERAL_ID } })]),
  );
  state.context = "Loja online.";
  Object.defineProperty(state, "aiStatus", {
    configurable: true,
    get: () => ({ any: false, agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const })) }),
  });
  return state;
};
/** Signed in, with these workspaces. */
const signedIn = (organizations: OrgSummary[]) => {
  const state = seedState({ agents: [], authConfig: BILLING });
  if (state.me) state.me.organizations = organizations;
  return state;
};
const pickedPlan = () => document.querySelector(".picked-plan__now")?.textContent ?? null;

describe("over the sign-up", () => {
  const signUp = (address: string) =>
    renderApp(address, {
      api: createFakeApi(seedState({ me: null, authConfig: BILLING })),
      auth: createFakeAuth().auth,
    });

  test("the plan and its price, and another one a tap away, in the address", async () => {
    const { router } = await signUp("/signup?plan=essencial");
    await settle(8);
    expect(pickedPlan()).toContain("Plano Essencial, R$ 197 por mês");
    await click("Trocar de plano");
    await click("Escritório, R$ 397 por mês");
    expect(router.state.location.search).toMatchObject({ plan: "escritorio" });
    expect(pickedPlan()).toContain("Plano Escritório");
  });

  test("a plan nobody sells, or no plan: the sign-up as it always was", async () => {
    for (const address of ["/signup?plan=antigo", "/signup?plan=Um%20Plano", "/signup"]) {
      await signUp(address);
      await settle(8);
      expect({ address, plan: pickedPlan() }).toEqual({ address, plan: null });
      cleanup();
    }
  });

  test("signed out on /start: the sign-up, with the plan", async () => {
    const { router } = await signUp("/start?plan=essencial");
    await settle(8);
    expect(router.state.location.pathname).toBe("/signup");
    expect(router.state.location.search).toMatchObject({ plan: "essencial" });
  });
});

describe("signed in, /start keeps the plan and goes on", () => {
  test("with no workspace: the onboarding; from the sign-up's address too, for whoever has an account", async () => {
    for (const address of ["/start?plan=essencial", "/signup?plan=essencial"]) {
      const state = signedIn([]);
      const { router } = await renderApp(address, { api: createFakeApiWithComputer(state) });
      await settle(10);
      expect({ address, saved: plansSaved(state) }).toEqual({ address, saved: ["essencial"] });
      expect(router.state.location.pathname).toBe("/onboarding");
      cleanup();
    }
  });

  test("one still being set up: back to where it stopped, the plan picked now", async () => {
    const state = atThePlan();
    if (state.me) state.me.user.pickedPlan = "escritorio";
    const { router } = await renderApp("/start?plan=essencial", { api: createFakeApiWithComputer(state) });
    await settle(14);
    expect(plansSaved(state)).toEqual(["essencial"]);
    expect(router.state.location.pathname).toBe("/onboarding");
    expect(document.querySelector(".frun__main")?.textContent).toContain("Plano Essencial");
  });

  test("the server refuses to keep it: the onboarding opens all the same", async () => {
    const state = signedIn([]);
    const api = createFakeApiWithComputer(state);
    api.account.setPlan = async () => {
      throw new Error("down");
    };
    const { router } = await renderApp("/start?plan=essencial", { api });
    await settle(10);
    expect(router.state.location.pathname).toBe("/onboarding");
  });

  test("with workspaces: which one it is for, the waiting one first, and only it is charged for the plan", async () => {
    const state = signedIn([org("org-on", "Pilares"), org("org-wait", "Filial", HELD)]);
    const { router } = await renderApp("/start?plan=essencial", { api: createFakeApi(state) });
    await settle(10);
    expect(router.state.location.pathname).toBe("/start");
    expect(document.querySelector(".frun__title")?.textContent).toBe("O plano Essencial é para qual workspace?");
    expect([...document.querySelectorAll(".frun__pick b")].map((n) => n.textContent)).toEqual(["Filial", "Pilares"]);
    // One waiting for its first plan at a time: no other is made meanwhile.
    expect(screen().queryByRole("button", { name: "Criar outro workspace" })).toBeNull();
    await click("Assinar");
    const links = state.calls.filter((c) => c.method === "orgs.billingLink").map((c) => c.args);
    expect(links).toHaveLength(1);
    expect(JSON.stringify(links[0])).toContain("org-wait");
    expect(JSON.stringify(links[0])).toContain("essencial");
  });

  test("every workspace working: another one starts in the onboarding", async () => {
    const state = signedIn([org("org-on", "Pilares")]);
    const { router } = await renderApp("/start?plan=essencial", { api: createFakeApiWithComputer(state) });
    await settle(10);
    expect(screen().queryByRole("button", { name: "Assinar" })).toBeNull();
    await click("Criar outro workspace");
    expect(router.state.location.pathname).toBe("/onboarding");
  });

  test("someone who manages no billing starts a workspace of their own", async () => {
    const state = signedIn([org("org-on", "Pilares", { role: "member", permissions: [] })]);
    const { router } = await renderApp("/start?plan=essencial", { api: createFakeApiWithComputer(state) });
    await settle(10);
    expect(router.state.location.pathname).toBe("/onboarding");
  });
});

describe("the address confirmed before the first workspace", () => {
  const waiting = () => {
    const state = signedIn([]);
    if (state.me)
      state.me.user = { ...state.me.user, emailVerified: false, confirmEmailFirst: true, pickedPlan: "essencial" };
    return state;
  };

  test("only that shows, with the plan kept; confirmed, the first screen", async () => {
    const state = waiting();
    const { services } = await renderApp("/onboarding", { api: createFakeApiWithComputer(state) });
    await settle(10);
    const main = () => document.querySelector(".frun__main")?.textContent ?? "";
    expect(document.querySelector(".frun__title")?.textContent).toBe("Confirme o seu e-mail");
    expect(main()).toContain(state.me?.user.email ?? "?");
    expect(main()).toContain("Essencial");
    expect(screen().queryByRole("button", { name: /Pessoal/ })).toBeNull();
    if (state.me) state.me.user = { ...state.me.user, emailVerified: true, confirmEmailFirst: false };
    await act(async () => void (await services.queryClient.invalidateQueries()));
    await settle(8);
    expect(screen().getByRole("button", { name: /Pessoal/ })).toBeTruthy();
  });

  test("another address: signed out, the sign-up with the same plan", async () => {
    const state = waiting();
    const { auth } = createFakeAuth();
    const signOut = auth.signOut;
    auth.signOut = async () => {
      await signOut();
      state.me = null;
    };
    const { router } = await renderApp("/onboarding", { api: createFakeApiWithComputer(state), auth });
    await settle(10);
    await click("Usar outro e-mail", 12);
    expect(router.state.location.pathname).toBe("/signup");
    expect(router.state.location.search).toMatchObject({ plan: "essencial" });
  });
});

describe("the plan step", () => {
  const atPlan = async (picked: string | null) => {
    const state = atThePlan();
    if (state.me) state.me.user.pickedPlan = picked;
    await renderApp("/onboarding", { api: createFakeApiWithComputer(state) });
    await settle(14);
    return { state, main: document.querySelector(".frun__main")?.textContent ?? "" };
  };
  const links = (state: FakeState) =>
    state.calls.filter((c) => c.method === "orgs.billingLink").map((c) => JSON.stringify(c.args));

  test("the one picked, what it includes, and its own page to pay", async () => {
    const { state, main } = await atPlan("essencial");
    expect(main).toContain("Plano Essencial");
    expect(main).toContain("R$ 197");
    expect(main).toContain("10 GB de arquivos");
    await click("Assinar e ligar o time");
    expect(links(state)).toEqual([expect.stringMatching(/onboarding.*essencial|essencial.*onboarding/)]);
  });

  test("none picked: the recommended one; a coupon goes to its own page, with the plan", async () => {
    const { state, main } = await atPlan(null);
    expect(main).toContain("Plano Escritório");
    await click("Tenho um cupom");
    expect(links(state)).toEqual([expect.stringMatching(/coupon.*escritorio|escritorio.*coupon/)]);
  });
});

describe("where the plan brings the computer (Cloud)", () => {
  type Setup = Awaited<ReturnType<ReturnType<typeof createFakeApi>["machines"]["computerSetup"]>>;
  const setup = (state: Setup["state"], more: Partial<Setup> = {}) =>
    ({
      mode: "external",
      state,
      step: null,
      stage: null,
      reason: null,
      since: null,
      requestedAt: null,
      expectedReadyAt: null,
      secondsLeft: null,
      secondsWaited: null,
      specs: null,
      notifyByEmail: false,
      machineId: null,
      ...more,
    }) as Setup;
  const title = () => document.querySelector(".frun__title")?.textContent;
  const main = () => document.querySelector(".frun__main")?.textContent ?? "";

  test("paid, the computer first and the AI once it is there; the hold's own answer still kept is a wait too", async () => {
    const state = atThePlan();
    const mine = state.me?.organizations[0];
    if (mine) delete mine.standing;
    const api = createFakeApi(state);
    let now = setup(null);
    api.machines.computerSetup = async () => now;
    const { services } = await renderApp("/onboarding", { api });
    await settle(14);
    expect(title()).toBe("Preparando o computador da Ateliê");
    now = setup("preparing", { step: "installing" });
    await act(async () => void (await services.queryClient.invalidateQueries()));
    await settle(8);
    expect(main()).toContain("Passo 3 de 4");
    expect(main()).toContain("Em seguida, você conecta a sua IA.");
    expect(screen().queryByRole("button", { name: /Claude/ })).toBeNull();
    expect(screen().getByRole("button", { name: "Conectar depois" })).toBeTruthy();
    now = setup("ready", { machineId: "m1" });
    await act(async () => void (await services.queryClient.invalidateQueries()));
    await settle(8);
    expect(title()).toBe("Conecte seu plano.");
    expect(screen().getByRole("button", { name: /Claude/ })).toBeTruthy();
  });

  test("where people connect their own, the AI at once", async () => {
    const state = atThePlan();
    const mine = state.me?.organizations[0];
    if (mine) delete mine.standing;
    await renderApp("/onboarding", { api: createFakeApiWithComputer(state) });
    await settle(14);
    expect(title()).toBe("Conecte seu plano.");
  });

  test("a team picked before paying asks for no computer", async () => {
    const state = atThePlan();
    const mine = state.me?.organizations[0];
    if (mine?.onboarding) mine.onboarding = { ...mine.onboarding, step: "workspace" };
    state.teamTemplates = [
      {
        id: "accounting",
        name: "Escritório contábil",
        sub: "",
        description: "",
        team: { lead: "", agents: [], newChannels: [], skills: [], weekly: null, approvals: "", invite: [] },
      },
    ];
    const api = createFakeApi(state);
    api.machines.computerSetup = async () => setup(null);
    await renderApp("/onboarding", { api });
    await settle(14);
    await click(/Escritório contábil/, 14);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(state.calls.some((c) => /[tT]emplate/.test(c.method) && c.method.startsWith("orgs.") === false)).toBe(true);
  });

  test("an accounting firm is the first thing a company can be", async () => {
    const state = signedIn([]);
    await renderApp("/onboarding", { api: createFakeApiWithComputer(state) });
    await settle(8);
    await click(/Profissional/);
    expect(document.querySelector(".frun__chips .tp-chip")?.textContent).toBe("Escritório contábil");
  });
});
