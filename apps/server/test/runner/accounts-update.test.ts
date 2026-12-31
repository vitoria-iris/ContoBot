import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MACHINE_PROTOCOL_VERSION } from "@contobot/adapters";
import { and, asc, eq, schema } from "@contobot/db";
import { createAgent, createOrganization, syncMachineAccounts } from "@contobot/engine";
import { type Fixture, setup } from "../../../../packages/engine/test/fixtures";
import { pairMachine } from "../../../../packages/engine/test/machine-fixtures";
import { AccountManager } from "../../runner/accounts";
import { removeDirs, tempDir } from "./helpers";

/**
 * AI accounts connected before a server's own computer kept whose each one is (ADR 0059 §2), through the update: the
 * runner's list goes to the server as it was, so every row and every agent stays, and nobody connects again.
 */

setDefaultTimeout(60_000);

let f: Fixture | undefined;
const dirs: string[] = [];
const managers: AccountManager[] = [];
afterEach(async () => {
  for (const m of managers.splice(0)) await m.close();
  await f?.close();
  f = undefined;
  removeDirs(dirs);
});

const posix = process.platform !== "win32";
const OLD = "0193eeee-0000-7000-8000-000000000001";
const LENT = "0193eeee-0000-7000-8000-000000000002";
const NEW = "0193eeee-0000-7000-8000-000000000003";

/** A made-up coding plan's account, as every version of the runner keeps one. */
function keepAccount(root: string, id: string, o: { org?: string; lentTo?: number } = {}) {
  const dir = path.join(root, "claude_code", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "provider.json"),
    JSON.stringify({ provider: "zai", key: `not-a-real-key-${id.slice(-4)}` }),
  );
  if (o.lentTo) writeFileSync(`${dir}.lent`, String(o.lentTo));
  else writeFileSync(`${dir}.shared`, "");
  if (o.org) writeFileSync(`${dir}.org`, o.org);
}

/** One organization's runner over the computer's folders. `before`: the runner of an older version, which knows no `.org`. */
function runner(root: string, org: string, before = false) {
  const m = new AccountManager({
    root,
    orgId: () => org,
    lending: { chown: async () => {} },
    ...(before ? {} : { accountsOrg: () => org }),
  });
  managers.push(m);
  return m;
}

/** An organization with its row for the server's computer and two agents, each thinking with one of its accounts. */
async function served(fx: Fixture, orgId: string) {
  const deps = { db: fx.db, pubsub: fx.pubsub };
  const { machineId } = await pairMachine(deps, fx.owner.id, orgId, {
    name: "server",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  const agents: string[] = [];
  for (const name of ["Lia", "Rui"]) {
    const input = { name, handle: name.toLowerCase() };
    agents.push((await createAgent(fx.db, fx.owner.id, orgId, input, { model: "claude-haiku-5-5" })).id);
  }
  const sync = async (m: AccountManager, hello = true) =>
    syncMachineAccounts(deps, orgId, machineId, await m.list(), { hello });
  const thinkWith = async (ids: string[]) => {
    for (const [i, id] of ids.entries()) {
      await fx.db
        .update(schema.agents)
        .set({ machineId, brain: "claude_code", brainAccountId: id })
        .where(eq(schema.agents.id, agents[i] ?? ""));
    }
  };
  const state = async () => ({
    accounts: await fx.db
      .select({
        id: schema.machineAccounts.id,
        status: schema.machineAccounts.status,
        owner: schema.machineAccounts.createdBy,
        shared: schema.machineAccounts.shared,
        missing: schema.machineAccounts.missingSince,
      })
      .from(schema.machineAccounts)
      .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.machineId, machineId)))
      .orderBy(asc(schema.machineAccounts.id)),
    agents: await fx.db
      .select({ brain: schema.agents.brain, account: schema.agents.brainAccountId })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.machineId, machineId)))
      .orderBy(asc(schema.agents.brainAccountId)),
  });
  return { sync, thinkWith, state };
}

for (const count of [1, 2]) {
  test.if(posix)(
    `accounts from before the update stay connected with their agents, ${count} organization(s) on the computer`,
    async () => {
      f = await setup();
      const fx = f;
      const root = path.join(tempDir("accounts-update-"), "accounts");
      dirs.push(path.dirname(root));
      keepAccount(root, OLD);
      keepAccount(root, LENT, { lentTo: 21001 });
      const ids = [fx.org.id];
      if (count === 2) {
        const other = await createOrganization(fx.db, fx.owner.id, { name: "Outra" });
        ids.push(other.organization.id);
      }
      const orgs = [];
      for (const id of ids) orgs.push({ id, ...(await served(fx, id)) });
      // Before: both accounts are in every organization, and agents of each think with them.
      for (const o of orgs) {
        const old = runner(root, o.id, true);
        expect(await o.sync(old)).toEqual([]);
        await o.thinkWith([OLD, LENT]);
      }
      const before = await Promise.all(orgs.map((o) => o.state()));
      for (const b of before) {
        expect(b.accounts.map((a) => [a.id, a.status, a.missing])).toEqual([
          [OLD, "active", null],
          [LENT, "active", null],
        ]);
        expect(b.agents.map((a) => a.account)).toEqual([OLD, LENT]);
      }
      const files = readdirSync(path.join(root, "claude_code")).sort();
      // The runner updated, its hello and then its own word: the same list, nothing to remove, the same rows and agents.
      for (const o of orgs) {
        const updated = runner(root, o.id);
        expect(await updated.list()).toEqual(await runner(root, o.id, true).list());
        expect(await o.sync(updated)).toEqual([]);
        expect(await o.sync(updated, false)).toEqual([]);
        expect(await updated.grant("claude_code", OLD)).toMatchObject({ kind: "key" });
        expect(await updated.lendTo("claude_code", LENT, 21001)).toBe(true);
      }
      expect(await Promise.all(orgs.map((o) => o.state()))).toEqual(before);
      expect(readdirSync(path.join(root, "claude_code")).sort()).toEqual(files);
    },
  );
}

test.if(posix)(
  "an account connected after the update is one organization's row only, beside the ones from before",
  async () => {
    f = await setup();
    const fx = f;
    const root = path.join(tempDir("accounts-update-"), "accounts");
    dirs.push(path.dirname(root));
    const other = (await createOrganization(fx.db, fx.owner.id, { name: "Outra" })).organization.id;
    keepAccount(root, OLD);
    keepAccount(root, NEW, { org: fx.org.id });
    const mine = await served(fx, fx.org.id);
    const theirs = await served(fx, other);
    await mine.sync(runner(root, fx.org.id), false);
    await theirs.sync(runner(root, other), false);
    expect((await mine.state()).accounts.map((a) => a.id)).toEqual([OLD, NEW]);
    expect((await theirs.state()).accounts.map((a) => a.id)).toEqual([OLD]);
  },
);

test.if(posix)(
  "organizations update one at a time: an account another's older runner had listed leaves it on its own update",
  async () => {
    f = await setup();
    const fx = f;
    const root = path.join(tempDir("accounts-update-"), "accounts");
    dirs.push(path.dirname(root));
    const other = (await createOrganization(fx.db, fx.owner.id, { name: "Outra" })).organization.id;
    keepAccount(root, NEW, { org: fx.org.id });
    const mine = await served(fx, fx.org.id);
    const theirs = await served(fx, other);
    await mine.sync(runner(root, fx.org.id), false);
    await theirs.sync(runner(root, other, true), false);
    expect((await theirs.state()).accounts.map((a) => a.id)).toEqual([NEW]);
    // Its own runner updates: the row goes there, the account stays whole in the organization it was connected in.
    expect(await theirs.sync(runner(root, other), false)).toEqual([]);
    expect((await theirs.state()).accounts).toEqual([]);
    expect((await mine.state()).accounts.map((a) => a.id)).toEqual([NEW]);
    expect(existsSync(path.join(root, "claude_code", NEW))).toBe(true);
    expect(readFileSync(path.join(root, "claude_code", `${NEW}.org`), "utf8")).toBe(fx.org.id);
  },
);

test.if(posix)("a computer connected to one workspace keeps what it lists and marks nothing", async () => {
  const root = path.join(tempDir("accounts-own-"), "accounts");
  dirs.push(path.dirname(root));
  keepAccount(root, OLD);
  // A person's own computer (no system mode), and a system-mode one with the computer to itself.
  for (const lending of [undefined, { chown: async () => {} }]) {
    const m = new AccountManager({ root, orgId: () => "org", ...(lending ? { lending } : {}) });
    managers.push(m);
    expect((await m.list()).map((a) => a.id)).toEqual([OLD]);
    expect(await m.begin("claude_code", NEW, false, undefined, "zai")).toMatchObject({ publicKey: expect.any(String) });
    expect(existsSync(path.join(root, "claude_code", `${NEW}.org`))).toBe(false);
    await m.cancel(NEW);
  }
});
