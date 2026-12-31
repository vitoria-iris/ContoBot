import { afterEach, expect, test } from "bun:test";
import {
  createFakeZimMedia,
  createZimMediaOver,
  FAKE_MEDIA_MODELS,
  type FakeZimMedia,
  type ZimMedia,
} from "@contobot/adapters";
import { forgetMediaCatalog, WALLET_SERVICES } from "@contobot/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

// ContoBot Wallet's routes in the app (docs/adr/doug-0135-doug-wallet.md §9): the page any member reads, the switches of
// who may configure, the history of who manages billing, the top-up's way back, and the flags the apps read.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  forgetMediaCatalog();
  await current?.close();
});

async function start(zim: ZimMedia | null, env: Record<string, string> = {}, extra = {}) {
  t = await createTestServer({ zimMedia: zim, env: { ALLOW_SIGNUP: "true", ...env }, ...extra });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  return { owner, base: `/api/app/organizations/${orgId}`, orgId };
}

const authConfig = async (owner: ReturnType<typeof browser>) =>
  (await (await owner("/api/app/auth-config")).json()) as { zimMedia: boolean; wallet: string | null };

test("without a wallet: no flag, and the routes answer wallet.off", async () => {
  const { owner, base } = await start(null);
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: null });
  for (const path of ["/wallet", "/wallet/history"]) {
    const res = await owner(`${base}${path}`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("wallet.off");
  }
});

test("the page, the switch and the history, each with its permission", async () => {
  const media: FakeZimMedia = createFakeZimMedia();
  const { owner, base, orgId } = await start(media);
  media.credit(orgId, 300);
  expect(await authConfig(owner)).toMatchObject({ zimMedia: true, wallet: "direct" });

  const view = (await (await owner(`${base}/wallet`)).json()) as {
    mode: string;
    balance: number;
    canTopUp: boolean;
    editable: boolean;
    services: { id: string; served: boolean; on: boolean; paidBy: string }[];
  };
  expect(view).toMatchObject({ mode: "direct", balance: 300, canTopUp: true, editable: true });
  // Every service the wallet knows, in its order: a new one shows here with no count to update.
  expect(view.services.map((s) => s.id)).toEqual([...WALLET_SERVICES]);
  expect(view.services.find((s) => s.id === "media")).toMatchObject({ served: true, on: true, paidBy: "wallet" });

  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  expect((await member(`${base}/wallet`)).status).toBe(200);
  expect((await member(`${base}/wallet/services/media`, { method: "PUT", json: { on: false } })).status).toBe(403);
  expect((await member(`${base}/wallet/history`)).status).toBe(403);

  const bad = await owner(`${base}/wallet/services/claude`, { method: "PUT", json: { on: false } });
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("wallet.unknown_service");
  const off = await owner(`${base}/wallet/services/media`, { method: "PUT", json: { on: false } });
  expect(off.status).toBe(200);
  const switched = (await off.json()) as typeof view;
  expect(switched.services.find((s) => s.id === "media")).toMatchObject({ on: false, paidBy: "none" });

  const history = (await (await owner(`${base}/wallet/history`)).json()) as {
    balance: number;
    ledger: { kind: string; credits: number }[];
  };
  expect(history.balance).toBe(300);
  expect(history.ledger[0]).toMatchObject({ kind: "adjust", credits: 300 });

  media.failNext(502);
  const down = await owner(`${base}/wallet/history`);
  expect(down.status).toBe(502);
  // In English and by code: the apps word it (`errors.wallet.unavailable`).
  expect(await down.json()).toMatchObject({
    error: { code: "wallet.unavailable", message: "The wallet isn't answering. Try again shortly." },
  });
});

test("a top-up comes back to the page it was asked from, when it is this workspace's", async () => {
  const media = createFakeZimMedia();
  const { owner, base, orgId } = await start(media);
  const buy = async (returnTo?: string) =>
    (
      (await (
        await owner(`${base}/media/topups`, { json: { pack: "pack_10", ...(returnTo ? { returnTo } : {}) } })
      ).json()) as {
        checkoutUrl: string;
      }
    ).checkoutUrl;
  const back = (url: string) => decodeURIComponent(new URL(url).searchParams.get("back") ?? "");
  expect(back(await buy(`/org/${orgId}/wallet`))).toEndWith(`/org/${orgId}/wallet`);
  expect(back(await buy())).toEndWith(`/org/${orgId}/media`);
  expect(back(await buy("https://evil.example/x"))).toEndWith(`/org/${orgId}/media`);
  expect(back(await buy("/org/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/wallet"))).toEndWith(`/org/${orgId}/media`);
});

type TopUpFlags = { walletTopUps: boolean };
const canTopUpAt = async (owner: ReturnType<typeof browser>, path: string) =>
  ((await (await owner(path)).json()) as { canTopUp: boolean }).canTopUp;
const topUpCalls = (media: FakeZimMedia) => media.calls.filter((c) => c.startsWith("topup "));

// Not set and `on` are the same server as before (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-30).
for (const env of [{}, { WALLET_TOPUPS: "on" }] as Record<string, string>[])
  test(`top-ups stay open with WALLET_TOPUPS ${env.WALLET_TOPUPS ?? "not set"}`, async () => {
    const media = createFakeZimMedia();
    const { owner, base, orgId } = await start(media, env);
    expect((await authConfig(owner)) as unknown as TopUpFlags).toMatchObject({ walletTopUps: true });
    expect(await canTopUpAt(owner, `${base}/wallet`)).toBe(true);
    expect(await canTopUpAt(owner, `${base}/media`)).toBe(true);
    expect((await owner(`${base}/media/topups`, { json: { pack: "pack_10" } })).status).toBe(200);
    expect(topUpCalls(media)).toEqual([`topup ${orgId}`]);
    // Out of credits: the refusal is the one it always was.
    const refused = await owner(`${base}/media/generations`, {
      json: { model: FAKE_MEDIA_MODELS[0]?.id, prompt: "x", clientId: "click-0001" },
    });
    expect(refused.status).toBe(402);
    expect(((await refused.json()) as { error: { params?: unknown } }).error.params).toBeUndefined();
  });

test("WALLET_TOPUPS=off: no new top-up reaches the payment service; balance, use, history and a top-up under way stay", async () => {
  const media = createFakeZimMedia();
  const { owner, base, orgId } = await start(media, { WALLET_TOPUPS: "off" });
  media.credit(orgId, 300);
  // Started before the switch, still waiting for the payment.
  const { topup } = await media.topup(orgId, {
    pack: "pack_10",
    returnUrl: "https://contobot.test/",
    payer: { email: "owner@example.com", name: "Owner" },
    requestedBy: { type: "user", id: "u1", name: "Owner" },
  });
  const before = topUpCalls(media).length;

  expect((await authConfig(owner)) as unknown as TopUpFlags).toMatchObject({ walletTopUps: false, wallet: "direct" });
  expect(await canTopUpAt(owner, `${base}/wallet`)).toBe(false);
  expect(await canTopUpAt(owner, `${base}/media`)).toBe(false);
  const res = await owner(`${base}/media/topups`, { json: { pack: "pack_10" } });
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("media.topups_closed");
  expect(topUpCalls(media).length).toBe(before);
  // Who may not buy is still told that first.
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  expect((await member(`${base}/media/topups`, { json: { pack: "pack_10" } })).status).toBe(403);

  // The credits still pay.
  const made = await owner(`${base}/media/generations`, {
    json: { model: FAKE_MEDIA_MODELS[0]?.id, prompt: "x", clientId: "click-0001" },
  });
  expect(made.status).toBe(200);
  const spent = media.balanceOf(orgId);
  expect(spent).toBeLessThan(300);
  // The top-up under way is still checked and still enters.
  media.approveTopup(orgId, topup.id);
  const checked = (await (await owner(`${base}/media/topups/${topup.id}`)).json()) as {
    topup: { status: string };
    balance: number;
  };
  expect(checked.topup.status).toBe("approved");
  expect(checked.balance).toBe(spent + topup.credits);
  const past = (await (await owner(`${base}/wallet/history`)).json()) as { balance: number; topups: { id: string }[] };
  expect(past.balance).toBe(checked.balance);
  expect(past.topups.map((p) => p.id)).toEqual([topup.id]);

  // Out of credits, the refusal says no credits can be added.
  media.credit(orgId, -media.balanceOf(orgId));
  const refused = await owner(`${base}/media/generations`, {
    json: { model: FAKE_MEDIA_MODELS[0]?.id, prompt: "x", clientId: "click-0002" },
  });
  expect(refused.status).toBe(402);
  expect(await refused.json()).toMatchObject({ error: { code: "media.no_credits", params: { topUps: "closed" } } });
});

test("on a relay server the Mídia flag follows whether the relay answers", async () => {
  const fake = createFakeZimMedia();
  let up = false;
  const relayed = createZimMediaOver(fake.transport(), { mode: "relay", available: () => up });
  const { owner } = await start(relayed);
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: "relay" });
  up = true;
  expect(await authConfig(owner)).toMatchObject({ zimMedia: true, wallet: "relay" });
});

test("a server that never reached its relay has no wallet to show; one that did keeps it while the relay is away", async () => {
  const fake = createFakeZimMedia();
  let known = false;
  const relayed = createZimMediaOver(fake.transport(), { mode: "relay", available: () => false, known: () => known });
  const { owner } = await start(relayed);
  // A new installation while ContoBot's relay is off: no wallet anywhere in the apps, no Mídia.
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: null });
  // It registered once: the wallet's page is there, and says so itself when the relay doesn't answer.
  known = true;
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: "relay" });
});

test("the wallet relay is mounted only with WALLET_RELAY_SERVE on a direct server", async () => {
  const media = createFakeZimMedia();
  const wallet = { ZIM_MEDIA_URL: "https://wallet.test", ZIM_MEDIA_SECRET: "s".repeat(32) };
  await start(media, wallet, { walletRelayTransport: media.transport() });
  const register = () =>
    t.app.request("/api/wallet-relay/v1/instances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicUrl: "https://self.example", version: "1" }),
    });
  expect((await register()).status).toBe(404);
  await t.close();
  t = undefined as unknown as TestServer;

  await start(media, { ...wallet, WALLET_RELAY_SERVE: "true" }, { walletRelayTransport: media.transport() });
  const res = await register();
  expect(res.status).toBe(201);
  const { id, secret } = (await res.json()) as { id: string; secret: string };
  const services = await t.app.request("/api/wallet-relay/v1/services", {
    headers: { authorization: `Bearer ${id}.${secret}` },
  });
  expect(((await services.json()) as { services: { id: string }[] }).services.map((s) => s.id)).toEqual([
    "media",
    "fixed-ip",
  ]);
});
