import type { Me, OrgSummary } from "@contobot/client";
import { keys, meQuery } from "@contobot/client/boot";
import { billingHoldOf } from "@contobot/client/lib/billing";
import { settingUp } from "@contobot/client/lib/guards";
import type { RouterContext } from "@/app/router-context";

/** A workspace of theirs a plan can be for: whoever manages its billing, once it is set up. */
export const plansFor = (me: Me): OrgSummary[] =>
  me.organizations.filter((o) => !settingUp(o) && (o.permissions ?? []).includes("manage_billing"));

/** Waits for a plan, its first or one again: the ones to subscribe, first in the list. */
export const waitsForPlan = (org: OrgSummary) => billingHoldOf(org.standing) !== null;

/**
 * Keeps the plan on the account and says where to go on: the onboarding, for whoever sets up a workspace or has none,
 * and nowhere (null) for whoever has to say which workspace it is for. The account answers first, so the plan isn't
 * lost when this page is closed the next second; a server that refuses it leaves the onboarding to offer the usual one.
 */
export async function startWithPlan(
  { api, queryClient }: Pick<RouterContext, "api" | "queryClient">,
  me: Me,
  plan: string | undefined,
): Promise<"/onboarding" | null> {
  if (plan && me.user.pickedPlan !== plan) {
    const kept = await api.account.setPlan(plan).then(
      () => true,
      () => false,
    );
    if (kept) queryClient.setQueryData<Me>(keys.me, { ...me, user: { ...me.user, pickedPlan: plan } });
  }
  const now = queryClient.getQueryData<Me | null>(meQuery(api).queryKey) ?? me;
  return now.organizations.some(settingUp) || plansFor(now).length === 0 ? "/onboarding" : null;
}
