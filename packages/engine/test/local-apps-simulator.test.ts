import { expect, test } from "bun:test";
import { join } from "node:path";
import { LOCAL_APP_MANUAL } from "../src";

/**
 * The first mini-app of the internal test, a fee simulator with made-up prices: the page an agent sends through
 * `show_block` (docs/adr/doug-0133-mini-apps.md). Its sums are checked against ones made by hand.
 */
const html = await Bun.file(join(import.meta.dir, "pages/simulador-honorarios.html")).text();

interface Client {
  fat: number;
  func: number;
}
interface Proposal {
  servicos: string[];
  desconto: number;
}
const sums = /\/\* conta \*\/(.*)\/\* tela \*\//s.exec(html)?.[1] ?? "";
const calcular = new Function(`${sums};return calcular`)() as (
  client: Client,
  proposal: Proposal,
) => { base: number; extras: number; mes: number; ano: number };

test("the simulator's sums match the ones made by hand", () => {
  const ALL = ["folha", "bpo", "consultoria", "notas"];
  const cases: [Client, Proposal, number, number][] = [
    // 650 + 3 x 45 = 785. With BPO: 785 + 900 = 1685, less 10% = 1516.50.
    [{ fat: 40_000, func: 3 }, { servicos: ["folha"], desconto: 0 }, 785, 9420],
    [{ fat: 40_000, func: 3 }, { servicos: ["folha", "bpo"], desconto: 10 }, 1516.5, 18_198],
    // 350 at the top of the first range. 350 + 400 + 180 = 930, less 5% = 883.50.
    [{ fat: 10_000, func: 0 }, { servicos: [], desconto: 0 }, 350, 4200],
    [{ fat: 10_000, func: 0 }, { servicos: ["consultoria", "notas"], desconto: 5 }, 883.5, 10_602],
    // 2000 + 25 x 45 + 400 = 3525. Everything: 2000 + 1125 + 900 + 400 + 180 = 4605, less 15% = 3914.25.
    [{ fat: 200_000, func: 25 }, { servicos: ["folha", "consultoria"], desconto: 0 }, 3525, 42_300],
    [{ fat: 200_000, func: 25 }, { servicos: ALL, desconto: 15 }, 3914.25, 46_971],
    // One cent over a range takes the next.
    [{ fat: 10_000.01, func: 0 }, { servicos: [], desconto: 0 }, 650, 7800],
    [{ fat: 150_000, func: 0 }, { servicos: [], desconto: 100 }, 0, 0],
  ];
  for (const [client, proposal, mes, ano] of cases) expect(calcular(client, proposal)).toMatchObject({ mes, ano });
});

test("the simulator keeps to what the agent's manual teaches", () => {
  expect(LOCAL_APP_MANUAL).toContain("window.contobot");
  expect(html).toContain("if(app)");
  expect(html).not.toMatch(/https?:|<html|<body|connectors|localStorage|agentes\./);
  expect(html).toContain("Estimativa");
  expect(new TextEncoder().encode(html).byteLength).toBeLessThan(200_000);
});
