import { useAiAccounts, usePlanUsage } from "@contobot/client";
import { groupUsageAccounts } from "@contobot/client/lib/plan-usage";
import { useMemo } from "react";
import { useOrgId } from "../shared/hooks";
import { type PlanUsageSummary, tightestPlanUsage } from "./plan-near";

/** The AI plan closest to its limit, for "IA e plano" in Mais and the line over Pendências; null with no plan read. */
export function useTightestPlan(): PlanUsageSummary | null {
  const orgId = useOrgId();
  const usage = usePlanUsage(orgId).data;
  const mine = useAiAccounts(orgId).data;
  return useMemo(
    () => (usage?.accounts.length ? tightestPlanUsage(groupUsageAccounts(usage.accounts, mine)) : null),
    [usage, mine],
  );
}
