import { meQuery, useMe } from "@contobot/client/boot";
import { planKey } from "@contobot/client/lib/billing";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useServerLocale } from "@/i18n";
import { startWithPlan } from "@/lib/start-plan";
import { StartPage } from "@/pages/StartPage";

/**
 * Where a plan picked on the site leads (`/start?plan=`), whoever comes: signed out, the sign-up, which comes back
 * here; signed in, the plan is kept on the account, so the confirmation email, another device or a closed page don't
 * lose it, and the onboarding goes on from where it is. Someone who already has workspaces says which one it is for.
 */
export const Route = createFileRoute("/start")({
  validateSearch: (search: Record<string, unknown>): { plan?: string } => {
    const plan = planKey(search.plan);
    return plan ? { plan } : {};
  },
  beforeLoad: async ({ context, search, preload }) => {
    const me = await context.queryClient.fetchQuery({ ...meQuery(context.api), staleTime: 0 });
    if (!me) throw redirect({ to: "/signup", search });
    if (preload) return;
    const to = await startWithPlan(context, me, search.plan);
    if (to) throw redirect({ to });
  },
  component: function Start() {
    useServerLocale(useMe().data?.user);
    return <StartPage />;
  },
});
