import { useTeamsConnectLinkPreview } from "@contobot/client";
import { Button, Card } from "@contobot/ui";
import { useTranslation } from "react-i18next";
import { LoadingLine } from "@/components/Loading";
import { TeamsMark } from "@/components/TeamsMark";
import { navigateAway } from "@/lib/navigate";
import "@/components/teams.css";

/**
 * Public admin handoff page (`/connect/teams/:token`) for connecting Microsoft 365 to ContoBot
 * (docs/adr/doug-0262-teams-bot-channel.md). Always displays the target workspace's name BEFORE
 * redirecting the Microsoft 365 admin to Microsoft's OAuth consent screen.
 */
export function TeamsConnectPage({ token }: { token: string }) {
  const { t } = useTranslation();
  const preview = useTeamsConnectLinkPreview(token);

  return (
    <main className="teams-handoff">
      <Card className="teams-handoff__card">
        <div className="teams-handoff__marks">
          <TeamsMark size={28} />
          <span className="small muted">ContoBot · Microsoft Teams</span>
        </div>

        {preview.isLoading ? (
          <>
            <LoadingLine width={240} />
            <p className="teams-handoff__copy">{t("teamsBot.handoffLoading")}</p>
          </>
        ) : preview.isError || !preview.data?.valid || !preview.data.authorizeUrl ? (
          <>
            <h1 className="teams-handoff__title">{t("teamsBot.handoffExpiredTitle")}</h1>
            <p className="teams-handoff__copy">{t("teamsBot.handoffExpiredDesc")}</p>
          </>
        ) : (
          <>
            <h1 className="teams-handoff__title">
              {t("teamsBot.handoffTitle", { workspace: preview.data.workspaceName })}
            </h1>
            <p className="teams-handoff__copy">
              {t("teamsBot.handoffDesc", { workspace: preview.data.workspaceName })}
            </p>
            <p className="teams-handoff__copy small">{t("teamsBot.handoffPermissions")}</p>
            <Button
              variant="primary"
              size="lg"
              className="teams-handoff__cta"
              onClick={() => {
                if (preview.data?.authorizeUrl) navigateAway(preview.data.authorizeUrl);
              }}
            >
              {t("teamsBot.handoffContinue")}
            </Button>
          </>
        )}
      </Card>
    </main>
  );
}
