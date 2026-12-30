import { useSetChatPrefs } from "@contobot/client";
import { ACCENTS, type Accent } from "@contobot/client/lib/accent";
import { useTranslation } from "react-i18next";
import { PrefRow } from "@/components/NoticePrefs";
import { useToast } from "@/lib/toast";
import "./accent-picker.css";

/** Configurações › Sua conta: the highlight color of the whole interface, one dot per ready palette. */
export function AccentRow({ orgId, chosen }: { orgId: string; chosen: Accent }) {
  const { t } = useTranslation();
  const set = useSetChatPrefs(orgId);
  const toast = useToast();
  return (
    <PrefRow
      id="account-accent"
      icon="sparkle"
      label={t("accent.title")}
      status={t(`accent.${chosen}`)}
      actions={
        <fieldset className="accent-picker">
          <legend className="ac-visually-hidden">{t("accent.title")}</legend>
          {ACCENTS.map((accent) => (
            <label key={accent} className="accent-picker__option" title={t(`accent.${accent}`)}>
              <input
                type="radio"
                className="ac-visually-hidden"
                name="accent"
                value={accent}
                checked={chosen === accent}
                aria-label={t(`accent.${accent}`)}
                onChange={() =>
                  set.mutate({ accent }, { onError: () => toast.show(t("settings.account.activityFailed")) })
                }
              />
              <span className="accent-picker__dot ac-accent-swatch" data-swatch={accent} aria-hidden="true" />
            </label>
          ))}
        </fieldset>
      }
    />
  );
}
