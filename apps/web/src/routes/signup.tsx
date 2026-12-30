import { meQuery } from "@contobot/client/boot";
import { planKey } from "@contobot/client/lib/billing";
import { bugInviteAccess, earlyAccessToken, safeRedirect } from "@contobot/client/lib/guards";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthPage } from "@/pages/AuthPage";

/**
 * The same flow as /login (the e-mail decides), worded for someone new. An early-access email links here with its
 * address and its token (`?email=&access=`), which opens sign-up for that address (ADR 0078). A plan picked on the
 * site comes as `?plan=`, shown over the steps and kept by `/start` once there is an account.
 */
export const Route = createFileRoute("/signup")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { redirect?: string; email?: string; access?: string; plan?: string } => ({
    redirect: safeRedirect(search.redirect),
    email: typeof search.email === "string" ? search.email : undefined,
    access: earlyAccessToken(search.access),
    ...(planKey(search.plan) ? { plan: planKey(search.plan) } : {}),
  }),
  beforeLoad: async ({ context, search }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.api));
    if (me) throw redirect({ href: search.redirect ?? (search.plan ? `/start?plan=${search.plan}` : "/") });
  },
  component: function Signup() {
    const search = Route.useSearch();
    return (
      <AuthPage
        start="up"
        redirect={search.redirect ?? (search.plan ? `/start?plan=${search.plan}` : undefined)}
        plan={search.redirect ? undefined : search.plan}
        email={search.email}
        access={search.access ?? bugInviteAccess(search.redirect)}
      />
    );
  },
});
