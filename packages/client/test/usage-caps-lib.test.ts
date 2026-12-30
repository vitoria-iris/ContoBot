import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { AppNotification, UsageCapState } from "../src/api/types";
import {
  capForecast,
  capForecastLine,
  capFormFromLimits,
  capLevelOf,
  capPeriodLabel,
  capProgressLine,
  capsShowMoney,
  capTotalsSummary,
  parseCapForm,
  sameCapForm,
  usageCapNoticeLine,
} from "../src/lib/usage-caps";

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}:${JSON.stringify(opts)}` : key) as unknown as TFunction;

describe("usage-caps client helpers", () => {
  test("dollars show only to who sees money, where work uses the API or a dollar cap is already set", () => {
    expect(capsShowMoney(true, true, {}, [])).toBe(true);
    expect(capsShowMoney(true, false, { dailyTokens: 10 }, [{ unit: "tokens" }])).toBe(false);
    expect(capsShowMoney(true, false, { monthlyUsd: 5 }, [])).toBe(true);
    expect(capsShowMoney(true, false, undefined, [{ unit: "usd" }])).toBe(true);
    expect(capsShowMoney(false, true, { monthlyUsd: 5 }, [{ unit: "usd" }])).toBe(false);
  });

  test("parses cap form values, enforces integer tokens, and hides/preserves money without view_usage", () => {
    const form = capFormFromLimits({ dailyUsd: 10.5, dailyTokens: 25000 });
    expect(form).toEqual({ dailyUsd: "10.5", monthlyUsd: "", dailyTokens: "25000", monthlyTokens: "" });
    expect(sameCapForm(form, { ...form })).toBe(true);

    expect(parseCapForm({ ...form, dailyTokens: "12.5" }, true)).toEqual({
      valid: false,
      limits: { dailyUsd: 10.5 },
      invalidFields: { dailyTokens: true },
    });

    expect(
      parseCapForm({ dailyUsd: "99", monthlyUsd: "", dailyTokens: "50000", monthlyTokens: "0" }, false, {
        dailyUsd: 10.5,
      }),
    ).toEqual({
      valid: true,
      limits: { dailyUsd: 10.5, dailyTokens: 50000 },
      invalidFields: {},
    });
  });

  test("formats meters, levels, totals, and notice lines without leaking money to members", () => {
    const usdState: UsageCapState = {
      id: "workspace:dailyUsd",
      scope: "workspace",
      agentId: null,
      period: "day",
      periodKey: "2026-12-04",
      unit: "usd",
      used: 8.5,
      limit: 10,
      percent: 85,
      warn: true,
      reached: false,
      resetsAt: "2026-12-05T00:00:00.000Z",
    };
    expect(capLevelOf(usdState)).toBe("almost");
    expect(capLevelOf({ warn: true, reached: true })).toBe("limited");
    expect(capLevelOf({ warn: false, reached: false })).toBe("ok");

    expect(capPeriodLabel(t, "day", "usd")).toBe("usageCaps.periodDailyUsd");
    expect(capProgressLine(t, "en", usdState, true)).toBe("$8.50 / $10.00 · 85%");
    expect(capProgressLine(t, "en", usdState, false)).toBe("85%");

    const summaryWithMoney = capTotalsSummary(
      t,
      "en",
      { today: { usd: 4, tokens: 1200 }, month: { usd: 18, tokens: 34000 } },
      true,
    );
    expect(summaryWithMoney.today).toContain("$4.00");
    const summaryNoMoney = capTotalsSummary(t, "en", { today: { tokens: 1200 }, month: { tokens: 34000 } }, false);
    expect(summaryNoMoney.today).not.toContain("$");

    const notice = {
      latest: {
        reason: "workspace_day_usd",
        limitUsd: 10,
        expiresAt: "2026-12-05T00:00:00.000Z",
      },
    } as Pick<AppNotification, "latest">;
    expect(usageCapNoticeLine(t, "en", notice)).toContain("$10.00");
    expect(usageCapNoticeLine(t, "en", notice)).toContain("usageCaps.periodDailyUsd");
    expect(usageCapNoticeLine(t, "en", notice)).toContain("usageCaps.notice.resets");
  });
});

describe("a monthly cap's forecast at the current pace", () => {
  const month = (over: Partial<UsageCapState> = {}): UsageCapState => ({
    id: "workspace:monthlyTokens",
    scope: "workspace",
    agentId: null,
    period: "month",
    periodKey: "2027-01",
    unit: "tokens",
    used: 700,
    limit: 1500,
    percent: 47,
    warn: false,
    reached: false,
    resetsAt: "2027-02-01T00:00:00.000Z",
    since: "2027-01-01T00:00:00.000Z",
    ...over,
  });
  const at = (iso: string) => new Date(iso);
  const DAY_8 = at("2027-01-08T00:00:00Z");

  test("says the day it is reached, or that it lasts", () => {
    // 700 in 7 days: 100 a day, 800 left.
    expect(capForecast(month(), DAY_8)).toEqual({ kind: "reaches", at: "2027-01-16T00:00:00.000Z" });
    expect(capForecast(month({ limit: 5000 }), DAY_8)).toEqual({ kind: "lasts" });
    expect(capForecast(month({ unit: "usd", used: 7, limit: 15 }), DAY_8)).toEqual({
      kind: "reaches",
      at: "2027-01-16T00:00:00.000Z",
    });
    expect(capForecastLine(t, "en", month(), DAY_8)).toBe('usageCaps.paceReaches:{"date":"Jan 16"}');
    expect(capForecastLine(t, "en", month({ limit: 5000 }), DAY_8)).toBe("usageCaps.paceLasts");
  });

  test("nothing before 7 days of use, counted from the month's first use", () => {
    expect(capForecast(month(), at("2027-01-07T23:59:59Z"))).toBeNull();
    const late = month({ since: "2027-01-15T00:00:00.000Z" });
    expect(capForecast(late, at("2027-01-20T00:00:00Z"))).toBeNull();
    // 700 since the 15th is 100 a day, not 700 over the month's 21 days.
    expect(capForecast(late, at("2027-01-22T00:00:00Z"))).toEqual({ kind: "reaches", at: "2027-01-30T00:00:00.000Z" });
  });

  test("nothing for a daily cap, no use, a cap reached, or a server that doesn't say since when", () => {
    expect(capForecast(month({ period: "day" }), DAY_8)).toBeNull();
    expect(capForecast(month({ used: 0, since: undefined }), DAY_8)).toBeNull();
    expect(capForecast(month({ used: 0 }), DAY_8)).toBeNull();
    expect(capForecast(month({ used: 1500, reached: true }), DAY_8)).toBeNull();
    expect(capForecast(month({ since: undefined }), DAY_8)).toBeNull();
    expect(capForecastLine(t, "en", month({ reached: true }), DAY_8)).toBeNull();
  });

  test("the month's turn: a stale month says nothing, reaching it as the month ends is lasting", () => {
    expect(capForecast(month(), at("2027-02-01T00:00:00Z"))).toBeNull();
    // 100 a day from the 8th: 2400 more takes exactly to 1 February.
    expect(capForecast(month({ limit: 3100 }), DAY_8)).toEqual({ kind: "lasts" });
    expect(capForecast(month({ limit: 3099 }), DAY_8)?.kind).toBe("reaches");
  });

  test("months of 28, 29, 30 and 31 days each end on their own day", () => {
    for (const [year, m, days] of [
      [2027, 2, 28],
      [2028, 2, 29],
      [2027, 4, 30],
      [2027, 1, 31],
    ] as const) {
      const start = Date.UTC(year, m - 1, 1);
      const state = (limit: number) =>
        month({
          limit,
          since: new Date(start).toISOString(),
          resetsAt: new Date(Date.UTC(year, m, 1)).toISOString(),
        });
      const now = new Date(start + 7 * 86_400_000);
      expect(capForecast(state(days * 100), now)).toEqual({ kind: "lasts" });
      expect(capForecastLine(t, "en", state(days * 100 - 50), now)).toContain(` ${days}"`);
    }
  });

  test("the day is UTC's, as the cap counts, wherever the device is", () => {
    const zone = process.env.TZ;
    try {
      for (const tz of ["America/Sao_Paulo", "Asia/Tokyo", "UTC"]) {
        process.env.TZ = tz;
        // Reached 16 January 02:24 UTC, still the 15th in São Paulo; then 16 January 21:36 UTC, already the 17th in Tokyo.
        expect(capForecastLine(t, "en", month({ limit: 1510 }), DAY_8)).toContain("Jan 16");
        expect(capForecastLine(t, "en", month({ limit: 1590 }), DAY_8)).toContain("Jan 16");
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
