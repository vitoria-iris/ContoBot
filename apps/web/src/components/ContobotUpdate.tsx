import { useAutoUpdate } from "@contobot/client";
import { latestLabel } from "@contobot/client/lib/server-outdated";
import { Button } from "@contobot/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { APP_UPDATE_KEY, useAppUpdate, useContobotUpdate } from "@/lib/app-update";
import { inDesktopApp, thisMac } from "@/lib/desktop-env";
import { markSidebarUpdateNote } from "@/lib/sidebar-update-note";
import { AppUpdateCard } from "./AppUpdateCard";
import { useOrgIfAny } from "./org-context";
import {
  HowToUpdate,
  hideServerNotice,
  isServerNoticeHidden,
  serverNoticeKey,
  useOutdatedHidden,
} from "./ServerOutdated";
import { ServerUpdateButton, ServerUpdateDialog, UpdateFootButton, useServerUpdateFlow } from "./ServerUpdate";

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
  const serverNote = useServerNoteShown();
  const version = answer?.update?.version;
  if (!version) {
    // The open sidebar already holds the note: the button stands in only on the rail, or after "Esconder".
    if (serverNote && !iconOnly) return null;
    return <ServerUpdateButton className={className} iconOnly={iconOnly} />;
  }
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

/**
 * The open sidebar's update note: a newer desktop app, or a newer server, said where the person already looks. The
 * icon rail and a closed drawer have no room for it, so a toast stays there (`AppUpdateCardHost`). One note at a time.
 */
export function SidebarUpdateNote({ inView }: { inView: boolean }) {
  const { card } = useAppUpdate();
  const app = Boolean(card?.shown);
  const server = useServerNote();
  const shown = inView && (app || server.shown);
  useLayoutEffect(() => {
    markSidebarUpdateNote(shown);
    return () => markSidebarUpdateNote(false);
  }, [shown]);
  if (!inView) return null;
  if (app) return <AppUpdateCard place="side" />;
  if (server.shown) return <ServerUpdateNote />;
  return null;
}

function useServerNote() {
  useOutdatedHidden();
  const org = useOrgIfAny();
  const notice = org?.me.updateAvailable ?? null;
  const flow = useServerUpdateFlow();
  const oneClick =
    flow.canOneClick ||
    flow.busy ||
    flow.phase === "done" ||
    (flow.phase === "failed" && Boolean(flow.update?.updater));
  const key = serverNoticeKey(notice, flow.update?.latest ?? null);
  const hidden = isServerNoticeHidden(key) && !flow.busy && flow.phase !== "done";
  const shown = Boolean((notice || oneClick) && !hidden);
  return { shown, notice, flow, oneClick, key };
}

function ServerUpdateNote() {
  const { t, i18n } = useTranslation();
  const { notice, flow, oneClick, key } = useServerNote();
  const [open, setOpen] = useState(false);
  const { update, phase, busy } = flow;
  const version = notice ? latestLabel(notice, i18n.language) : (update?.latest?.slice(0, 7) ?? "");
  const title =
    phase === "done"
      ? t("serverUpdate.done")
      : phase === "failed"
        ? t("serverUpdate.failed")
        : busy
          ? phase === "reconnecting"
            ? t("channel.serverReconnecting")
            : phase === "requested"
              ? t("serverUpdate.requested")
              : t("serverUpdate.updating")
          : t("serverOutdated.title", { version });
  const hide = () => {
    if (phase === "done") flow.dismissCompleted();
    hideServerNotice(key);
  };
  return (
    <section
      className="ac-appup ac-appup--side"
      data-stage={busy ? "updating" : phase === "failed" ? "failed" : "offer"}
      role="status"
      aria-labelledby="ac-server-up-title"
    >
      <div className="ac-appup__body">
        <div className="ac-appup__head">
          <b className="ac-appup__title" id="ac-server-up-title">
            {title}
          </b>
          {!busy && phase !== "done" && phase !== "failed" && (
            <span className="ac-appup__line">{t("serverOutdated.sub")}</span>
          )}
        </div>
        <div className="ac-acts">
          {phase === "done" ? (
            <Button size="sm" variant="primary" onClick={flow.reload}>
              {t("common.reload")}
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
              {phase === "failed" ? t("common.retry") : oneClick ? t("serverUpdate.label") : t("serverOutdated.howTo")}
            </Button>
          )}
          {!busy && (
            <Button size="sm" onClick={hide}>
              {t("serverOutdated.hide")}
            </Button>
          )}
        </div>
      </div>
      {open &&
        (oneClick && update ? (
          <ServerUpdateDialog
            open={open}
            onClose={() => setOpen(false)}
            update={update}
            notice={notice}
            reload={flow.reload}
          />
        ) : notice ? (
          <HowToUpdate notice={notice} serverUpdate={update} onClose={() => setOpen(false)} />
        ) : null)}
    </section>
  );
}

/** Whether the open sidebar is already saying the server has a newer version, so the foot's button can wait. */
export function useServerNoteShown(): boolean {
  return useServerNote().shown;
}
