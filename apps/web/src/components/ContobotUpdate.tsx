import { useAutoUpdate } from "@contobot/client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { APP_UPDATE_KEY, useAppUpdate, useContobotUpdate } from "@/lib/app-update";
import { inDesktopApp, thisMac } from "@/lib/desktop-env";
import { ServerUpdateButton, UpdateFootButton } from "./ServerUpdate";

/**
 * At the sidebar's foot: the desktop app's own update while its card (AppUpdateCard) is put away, bringing it back,
 * else the server's (ServerUpdate.tsx). Never two of them: they say the same words, and the app's update brings its
 * server along. An app older than the card has only the button: a press starts the update, and its dialog asks first.
 */
export function SidebarUpdateButton({ className, iconOnly = false }: { className?: string; iconOnly?: boolean }) {
  const { t } = useTranslation();
  const queries = useQueryClient();
  // The server's daily update, handed to the app so it updates itself at the same hour (doug-0174).
  const schedule = useAutoUpdate().data;
  const on = schedule?.on;
  const at = schedule?.at;
  useEffect(() => {
    if (on === undefined || at === undefined || !inDesktopApp()) return;
    void thisMac.contobotUpdate({ on, at }).catch(() => {});
  }, [on, at]);
  const answer = useContobotUpdate();
  const { card, show } = useAppUpdate();
  const version = answer?.update?.version;
  if (!version) return <ServerUpdateButton className={className} iconOnly={iconOnly} />;
  if (card?.shown) return null;
  return (
    <UpdateFootButton
      iconOnly={iconOnly}
      busy={answer.busy}
      canReopen={!!card}
      percent={typeof answer.progress === "number" ? answer.progress : null}
      hint={t("contobotUpdate.title", { version })}
      className={className}
      onClick={() => {
        if (card) return show();
        void thisMac
          .installContobotUpdate()
          .catch(() => {})
          .finally(() => void queries.invalidateQueries({ queryKey: APP_UPDATE_KEY }));
      }}
    />
  );
}
