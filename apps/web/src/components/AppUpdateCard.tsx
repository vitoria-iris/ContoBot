import { Button, DougSide } from "@contobot/ui";
import { useTranslation } from "react-i18next";
import { type AppUpdateChoicesStore, type AppUpdateProblem, appUpdateChoices, useAppUpdate } from "@/lib/app-update";
import { UpdateNotes } from "./UpdateNotes";

const PROBLEM = {
  download: "common.appUpdateFailed",
  build: "common.appUpdateFailedBuild",
  backup: "common.appUpdateFailedBackup",
  applications: "common.appUpdateFailedApplications",
  other: "common.appUpdateFailedOther",
} as const satisfies Record<AppUpdateProblem, string>;

/**
 * The desktop app's new version, at the foot of the open sidebar (`lib/app-update.ts`): the version, a line, what it
 * brings, and "Atualizar agora", which the app does behind it while the note says how far it is. "Depois" puts it away
 * for a day. With an agent at work on this computer it asks first, "Depois" being the main button, and a finished
 * update waits for the agents before the app restarts. On the icon rail there is no room for the note, so it stays a
 * toast at the corner, as before.
 */
export function AppUpdateCard({
  store = appUpdateChoices,
  place = "side",
}: {
  store?: AppUpdateChoicesStore;
  place?: "side" | "toast";
}) {
  const { t } = useTranslation();
  const { card, install, later, restart, hide } = useAppUpdate(store);
  if (!card?.shown) return null;
  const { stage } = card;
  const percent = stage.kind === "updating" ? stage.percent : null;
  const line =
    stage.kind === "failed"
      ? t(PROBLEM[stage.problem])
      : stage.kind === "agents"
        ? t(stage.working === "yes" ? "common.appUpdateAgents" : "common.appUpdateAgentsMaybe")
        : stage.kind === "waiting"
          ? t("common.appUpdateWaiting")
          : stage.kind === "ready"
            ? t("common.appUpdateReadyBody")
            : t("common.appUpdateBody");
  const title =
    stage.kind === "ready"
      ? t("common.appUpdateReadyTitle", { version: card.version })
      : t("common.appUpdateTitle", { version: card.version });
  const progress = percent === null ? t("common.appUpdatePreparing") : t("common.appUpdateProgress", { percent });
  return (
    <section
      className={place === "toast" ? "ac-toast ac-appup" : "ac-appup ac-appup--side"}
      data-stage={stage.kind}
      role="status"
      aria-labelledby="ac-appup-title"
      aria-busy={stage.kind === "updating" || undefined}
    >
      {place === "toast" && (
        <span className="ac-appup__doug" aria-hidden="true">
          <DougSide />
        </span>
      )}
      <div className="ac-appup__body">
        <div className="ac-appup__head">
          <b className="ac-appup__title" id="ac-appup-title">
            {title}
          </b>
          <span className="ac-appup__line">{line}</span>
        </div>
        {(stage.kind === "offer" || stage.kind === "ready") && card.notes.length > 0 && (
          <UpdateNotes key={card.version} notes={card.notes} />
        )}
        {stage.kind === "updating" && (
          <div className="ac-appup__progress">
            <div
              className="ac-appup__meter"
              role="progressbar"
              aria-label={progress}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent ?? undefined}
              data-known={percent ?? undefined}
            >
              <span className="ac-appup__fill" style={percent === null ? undefined : { inlineSize: `${percent}%` }} />
            </div>
            <small className="ac-appup__step">{progress}</small>
          </div>
        )}
        <div className="ac-acts">
          {(stage.kind === "offer" || stage.kind === "ready" || stage.kind === "failed") && (
            <>
              <Button size="sm" variant="primary" onClick={() => void install()}>
                {stage.kind === "failed"
                  ? t("common.retry")
                  : stage.kind === "ready"
                    ? t("common.appUpdateReadyRestart")
                    : t("common.appUpdateNow")}
              </Button>
              <Button size="sm" onClick={() => void later()}>
                {t("common.updateLater")}
              </Button>
            </>
          )}
          {stage.kind === "agents" && (
            <>
              <Button size="sm" variant="primary" onClick={() => void later()}>
                {t("common.updateLater")}
              </Button>
              <Button size="sm" onClick={() => void install(true)}>
                {t("common.appUpdateAnyway")}
              </Button>
            </>
          )}
          {stage.kind === "waiting" && (
            <Button size="sm" onClick={() => void restart()}>
              {t("common.appUpdateRestart")}
            </Button>
          )}
          {(stage.kind === "updating" || stage.kind === "waiting") && (
            <Button size="sm" onClick={hide}>
              {t("common.appUpdateHide")}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
