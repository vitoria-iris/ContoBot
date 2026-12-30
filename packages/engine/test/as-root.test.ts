import { afterEach, expect, test } from "bun:test";
import { listDevices, type MachineHub } from "../src";
import { type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
});

test("a Linux computer whose runner is root says so on its device, and one in system mode doesn't", async () => {
  f = await setup({ machines: true });
  const paired = await pairMachine(f, f.owner.id, f.org.id, { name: "VPS", ...RUNNER, os: "linux" });
  const asRoot = async (id = paired.machineId) =>
    (await listDevices(f.db, f.org.id, f.owner.id)).devices.find((d) => d.id === id)?.asRoot;
  const no = { available: false, reason: "never as root", code: "not_as_root" as const };
  await fakeRunner(f.machineHub as MachineHub).hello(paired.token, { os: "linux", desktop: no, terminal: no });
  await Bun.sleep(5);
  expect(await asRoot()).toBe(true);
  await fakeRunner(f.machineHub as MachineHub).hello(paired.token, { os: "linux", terminal: { available: true } });
  await Bun.sleep(5);
  expect(await asRoot()).toBe(false);

  const whole = await pairMachine(f, f.owner.id, f.org.id, { name: "Debian", ...RUNNER, os: "linux" });
  await fakeRunner(f.machineHub as MachineHub).hello(whole.token, { os: "linux", desktop: no, mode: "system" });
  await Bun.sleep(5);
  expect(await asRoot(whole.machineId)).toBe(false);
});
