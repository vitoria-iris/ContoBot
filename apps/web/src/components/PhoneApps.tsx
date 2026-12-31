import { instanceQuery } from "@contobot/client";
import { phoneAppsOf } from "@contobot/client/lib/phone-stores";
import { appPairsWith, serverHost } from "@contobot/client/lib/server";
import { useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";

/** The phone apps this server offers (`phoneAppsOf`), and its own address. */
export function usePhoneApps() {
  const { data: instance, isPending } = useQuery(instanceQuery(useApi()));
  return {
    ...phoneAppsOf(instance),
    // Until the server says which it offers, no app is shown to be taken back a moment later.
    ready: !isPending,
    host: serverHost(instance?.url ?? window.location.origin),
    // The phone apps open https servers only, never this computer's own address.
    pairs: appPairsWith(instance?.url ?? window.location.origin),
    cloud: instance?.cloud === true,
  };
}

/**
 * ContoBot in the phone's browser, with its notifications (Web Push, ADR 0071): the address to open (`host`, none on the
 * phone itself), the shortcut an iPhone asks for before a site may notify, and the switch, by the names it has there.
 */
export function PhoneBrowserSteps({ host, iphone, className }: { host?: string; iphone: boolean; className?: string }) {
  const { t } = useTranslation();
  return (
    <ol className={`machine-pair__steps${className ? ` ${className}` : ""}`}>
      {host && (
        <li>
          <span>
            <Trans i18nKey="appsDownload.browserOpen" values={{ host }} components={[<b key="host" />]} />
          </span>
        </li>
      )}
      {iphone && <li>{t("appsDownload.browserIphone")}</li>}
      <li>
        <span>
          {t("appsDownload.browserNotices", {
            settings: t("shell.settings"),
            notifications: t("places.settings.notifications"),
            browser: t("noticePrefs.browser"),
          })}
        </span>
      </li>
    </ol>
  );
}
