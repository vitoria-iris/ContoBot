import { useMe } from "@contobot/client";
import { Button, Logo } from "@contobot/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { BillingLinkButton } from "@/components/BillingLinkButton";
import { BootSplash } from "@/components/DougScreens";
import { usePlanOffer } from "@/lib/plan-offer";
import { plansFor, waitsForPlan } from "@/lib/start-plan";
import { FirstRunHead, FirstRunStep } from "./onboarding/FirstRun";
import "./onboarding.css";

/**
 * A plan picked on the site by someone who already has workspaces (`/start?plan=`): which one it is for. Those waiting
 * for a plan come first and go straight to paying for the one picked; one that works already opens its own plan and
 * billing, so nobody pays twice for it. Another workspace starts in the onboarding, which offers the plan picked.
 */
export function StartPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const me = useMe().data;
  const { offer, loading } = usePlanOffer(i18n.language, me?.user.pickedPlan);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const ready = Boolean(me) && !loading;
  useEffect(() => {
    if (ready) titleRef.current?.focus();
  }, [ready]);
  if (!me || loading) return <BootSplash />;
  const mine = plansFor(me).toSorted((a, b) => Number(waitsForPlan(b)) - Number(waitsForPlan(a)));
  // One workspace waiting for its first plan at a time: another is made once that one is settled (ADR 0079).
  const canMake = me.user.canCreateWorkspace !== false && !mine.some(waitsForPlan);
  return (
    <div className="frun">
      <header className="frun__top" data-tauri-drag-region="deep">
        <Logo size={22} />
      </header>
      <FirstRunHead screen="start" big={false} />
      <main className="frun__main" data-dir="fwd">
        <FirstRunStep
          title={offer ? t("onboarding.start.title", { name: offer.name }) : t("onboarding.start.titleAny")}
          titleRef={titleRef}
        >
          <ul className="frun__pick">
            {mine.map((org) => (
              <li key={org.id}>
                <span className="frun__pick-text">
                  <b>{org.name}</b>
                  <span className="muted">
                    {t(waitsForPlan(org) ? "onboarding.start.waiting" : "onboarding.start.active")}
                  </span>
                </span>
                {waitsForPlan(org) ? (
                  <BillingLinkButton orgId={org.id} from="hold" plan={offer?.key} variant="primary">
                    {t("onboarding.start.subscribe")}
                  </BillingLinkButton>
                ) : (
                  <BillingLinkButton orgId={org.id} from="settings">
                    {t("onboarding.start.see")}
                  </BillingLinkButton>
                )}
              </li>
            ))}
          </ul>
          <div className="frun__actions">
            {canMake && (
              <Button block onClick={() => void navigate({ to: "/onboarding" })}>
                {t("onboarding.start.another")}
              </Button>
            )}
            <Button asChild variant="ghost" block>
              <Link to="/">{t("onboarding.start.notNow")}</Link>
            </Button>
          </div>
        </FirstRunStep>
      </main>
    </div>
  );
}
