import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@contobot/ui/testing/dom";

setupDom();

import type { UsageCapState } from "@contobot/client";
import { capForecastLine } from "@contobot/client/lib/usage-caps";
import { cleanup, waitFor } from "@testing-library/react";
import { createI18n } from "@/i18n";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen } from "./render";

afterEach(() => cleanup());

const DAY = 86_400_000;
const now = Date.now();
/** A month that began 10 days ago and ends in 10, whatever the day the test runs: 100 used a day. */
const monthly = (over: Partial<UsageCapState>): UsageCapState => ({
  id: "workspace:monthlyTokens",
  scope: "workspace",
  agentId: null,
  period: "month",
  periodKey: new Date(now).toISOString().slice(0, 7),
  unit: "tokens",
  used: 1000,
  limit: 1500,
  percent: 67,
  warn: false,
  reached: false,
  resetsAt: new Date(now + 10 * DAY).toISOString(),
  since: new Date(now - 10 * DAY).toISOString(),
  ...over,
});
const lines = () => [...document.querySelectorAll(".usage-caps__reset")].map((e) => e.textContent ?? "");
/** The page loads on demand: its card is waited for, never a fixed number of turns. */
const drawn = (count: number) => waitFor(() => expect(lines()).toHaveLength(count), { timeout: 10_000 });
const paces = () => lines().filter((l) => l.startsWith("No ritmo atual"));

test("Configurações › IA e uso: a monthly cap says the day it is reached, a daily one only when it resets", async () => {
  const api = createFakeApi(seedState());
  const read = api.orgs.usageCaps;
  const states = [
    monthly({ id: "workspace:dailyTokens", period: "day", resetsAt: new Date(now + DAY / 2).toISOString() }),
    monthly({}),
  ];
  api.orgs.usageCaps = async (orgId) => ({ ...(await read(orgId)), states });
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
  await drawn(3);
  const expected = capForecastLine(createI18n("pt-BR").t, "pt-BR", monthly({}));
  expect(expected).toMatch(/^No ritmo atual, chega ao teto em \d{1,2} \p{L}{3}$/u);
  expect(paces()).toEqual([expected ?? ""]);
});

test("an agent's page: its monthly cap lasts the month, one already reached says nothing more", async () => {
  const api = createFakeApi(seedState());
  const read = api.agents.usageCaps;
  const mine = { scope: "agent", agentId: ADA_ID } as const;
  const states = [
    monthly({ ...mine, id: `agent:${ADA_ID}:monthlyTokens`, limit: 9000 }),
    monthly({ ...mine, id: `agent:${ADA_ID}:monthlyUsd`, unit: "usd", limit: 1000, percent: 100, reached: true }),
  ];
  api.agents.usageCaps = async (orgId, agentId) => ({ ...(await read(orgId, agentId)), states });
  await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=usage`, { api });
  await drawn(3);
  expect(paces()).toEqual(["No ritmo atual, dá até o fim do mês"]);
  expect(screen().getAllByText("Teto atingido")).toHaveLength(1);
});
