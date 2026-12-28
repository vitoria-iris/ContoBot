import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { usePlanOffer } from "@/lib/plan-offer";
import "./picked-plan.css";

/**
 * The plan someone came to the sign-up with (`/signup?plan=`), and the others a tap away. Nothing shows when the billing
 * service's list can't be read or no longer has it: the onboarding offers a plan either way.
 */
export function PickedPlan({ plan }: { plan: string }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [choosing, setChoosing] = useState(false);
  const { plans } = usePlanOffer(i18n.language);
  const picked = plans.find((p) => p.key === plan);
  if (!picked) return null;
  const others = plans.filter((p) => p.key !== plan);
  return (
    <div className="picked-plan">
      <div className="picked-plan__now">
        <span className="picked-plan__text">
          <span>
            <Trans
              i18nKey={picked.price ? "auth.plan.line" : "auth.plan.name"}
              values={{ name: picked.name, price: picked.price }}
              components={{ b: <b /> }}
            />
          </span>
          <span className="muted">{t("auth.plan.later")}</span>
        </span>
        {others.length > 0 && (
          <button
            type="button"
            className="ac-link"
            aria-expanded={choosing}
            aria-label={t("auth.plan.change")}
            onClick={() => setChoosing((v) => !v)}
          >
            {t("auth.flow.change")}
          </button>
        )}
      </div>
      {choosing && (
        <ul className="picked-plan__others">
          {others.map((p) => (
            <li key={p.key}>
              <button
                type="button"
                className="ac-link"
                onClick={() => {
                  setChoosing(false);
                  void navigate({
                    to: "/signup",
                    search: (s: Record<string, unknown>) => ({ ...s, plan: p.key }) as never,
                  });
                }}
              >
                {p.price ? t("auth.plan.option", { name: p.name, price: p.price }) : p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
