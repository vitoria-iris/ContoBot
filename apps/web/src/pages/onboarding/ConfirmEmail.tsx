import { Button, Icon } from "@contobot/ui";
import type { Ref } from "react";
import { Trans, useTranslation } from "react-i18next";
import { FirstRunStep } from "./FirstRun";

/**
 * The address confirmed before the first workspace, where new workspaces are billed: whoever pays gets the receipts and
 * the notices there. The link opens on any device; the page behind this one goes on by itself once it was opened.
 */
export function ConfirmEmail({
  email,
  plan,
  sending,
  sent,
  onSend,
  onOther,
  titleRef,
}: {
  email: string;
  /** The plan picked on the way in, by its name: it waits on the account. */
  plan: string | null;
  sending: boolean;
  /** A new link just went out: the button rests, so nobody asks for ten. */
  sent: boolean;
  onSend: () => void;
  onOther: () => void;
  titleRef: Ref<HTMLHeadingElement>;
}) {
  const { t } = useTranslation();
  return (
    <FirstRunStep title={t("onboarding.confirmation.title")} titleRef={titleRef}>
      <p className="frun__lead" role="status">
        <Trans i18nKey="onboarding.confirmation.lead" values={{ email }} components={{ b: <b /> }} />
      </p>
      <div className="frun__actions">
        <Button block size="lg" onClick={onSend} loading={sending} disabled={sent}>
          {t("auth.sendNewLink")}
        </Button>
      </div>
      <div className="frun__pair">
        <span className="muted">{t("onboarding.confirmation.spam")}</span>
        <button type="button" className="ac-link" onClick={onOther}>
          {t("onboarding.confirmation.other")}
        </button>
      </div>
      <p className="frun__note ac-iconline">
        <Icon name="check" size={14} />
        <span>{plan ? t("onboarding.confirmation.plan", { name: plan }) : t("onboarding.confirmation.resume")}</span>
      </p>
    </FirstRunStep>
  );
}
