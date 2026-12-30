import type { PlanAccountUsage } from "@contobot/client";
import { brandOf } from "@contobot/client/lib/plan-usage";
import { type PlanLevel, planLevel, planState, planWindows } from "@contobot/ui/plan-state";
import { tightestAccount } from "./sheet-logic";

export interface PlanUsageSummary {
  markId: string;
  brand: string;
  outerPercent: number;
  innerPercent: number | null;
  level: PlanLevel;
}

function clampPercent(v: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

/**
 * The tightest signed-in AI plan account with active usage windows (`tightestAccount`, the sheet's too): its primary and
 * optional secondary window percentages. Returns `null` when no usage data is present.
 */
export function tightestPlanUsage(accounts: readonly PlanAccountUsage[], now = Date.now()): PlanUsageSummary | null {
  const account = tightestAccount(accounts, now);
  if (!account?.usage) return null;
  const windows = planWindows(account.usage, now);
  const first = windows[0];
  if (!first) return null;
  const outerPercent = clampPercent(first.used);
  const second = windows.length > 1 ? windows[1] : undefined;
  return {
    markId: account.provider ?? account.kind,
    brand: brandOf(account),
    outerPercent,
    innerPercent: second ? clampPercent(second.used) : null,
    level: planLevel(outerPercent, planState(account.usage, now).state === "limited"),
  };
}
