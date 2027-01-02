import { useAgents, useAuthConfig, useTeams, useTeamsActions } from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import {
  Alert,
  Button,
  Card,
  CardHeader,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  GroupHeading,
  List,
  Switch,
} from "@contobot/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { TeamsMark } from "@/components/TeamsMark";
import { navigateAway } from "@/lib/navigate";
import { useToast } from "@/lib/toast";
import "./teams.css";

/**
 * Settings › Conectores card for Microsoft Teams per-agent bots (docs/adr/doug-0258-teams-bot-channel.md).
 * Renders nothing when the server does not have `TEAMS_APP_ID` / `TEAMS_APP_SECRET` configured.
 */
export function TeamsSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const authConfig = useAuthConfig().data;
  const enabled = authConfig?.teams === true;
  const teams = useTeams(org.id, enabled);
  const agents = useAgents(org.id);
  const actions = useTeamsActions(org.id);
  const toast = useToast();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);

  if (!enabled) return null;

  const data = teams.data;
  const canManage = data?.canManage ?? false;
  const conn = data?.connection ?? null;
  const connected = data?.connected === true;
  const botsByAgent = new Map((data?.bots ?? []).map((b) => [b.agentId, b]));
  const activeAgents = agents.data ?? [];

  const handleConnect = () => {
    actions.connectUrl.mutate(undefined, {
      onSuccess: ({ url }) => navigateAway(url),
      onError: (err) => toast.show(errorText(t, err), "error"),
    });
  };

  const handleCopyAdminLink = () => {
    actions.createConnectLink.mutate(undefined, {
      onSuccess: async ({ url }) => {
        try {
          await navigator.clipboard.writeText(url);
          toast.show(t("teamsBot.adminLinkCopied"), "success");
        } catch {
          toast.show(url, "info");
        }
      },
      onError: (err) => toast.show(errorText(t, err), "error"),
    });
  };

  const handleDisconnect = () => {
    actions.disconnect.mutate(undefined, {
      onSuccess: () => {
        setConfirmDisconnect(false);
        toast.show(t("teamsBot.disconnectedToast"), "success");
      },
      onError: (err) => toast.show(errorText(t, err), "error"),
    });
  };

  const handleToggleAgent = (agentId: string, agentName: string, nextOn: boolean) => {
    setBusyAgentId(agentId);
    if (nextOn) {
      actions.enableBot.mutate(agentId, {
        onSuccess: () => {
          setBusyAgentId(null);
          toast.show(t("teamsBot.botEnabledToast", { name: agentName }), "success");
        },
        onError: (err) => {
          setBusyAgentId(null);
          toast.show(errorText(t, err), "error");
        },
      });
    } else {
      actions.disableBot.mutate(agentId, {
        onSuccess: (res) => {
          setBusyAgentId(null);
          toast.show(
            res.pendingCleanup
              ? t("teamsBot.botPendingCleanupToast", { name: agentName })
              : t("teamsBot.botDisabledToast", { name: agentName }),
            "success",
          );
        },
        onError: (err) => {
          setBusyAgentId(null);
          toast.show(errorText(t, err), "error");
        },
      });
    }
  };

  const statusTone =
    conn?.status === "connected" ? "done" : conn?.status === "needs_reconnect" ? "waiting" : ("neutral" as const);
  const statusLabel =
    conn?.status === "connected"
      ? t("teamsBot.statusConnected")
      : conn?.status === "needs_reconnect"
        ? t("teamsBot.statusNeedsReconnect")
        : t("teamsBot.statusDisconnected");

  return (
    <Card aria-labelledby="sec-teams-bot">
      <CardHeader
        id="sec-teams-bot"
        title={
          <span className="teams-sec__meta">
            <TeamsMark size={20} />
            <span>Microsoft Teams</span>
          </span>
        }
        subtitle={t("teamsBot.subtitle")}
        action={conn ? <Chip tone={statusTone}>{statusLabel}</Chip> : undefined}
      />

      {teams.isLoading ? (
        <LoadingLine width={220} />
      ) : (
        <>
          <div className="teams-sec__head">
            <div className="teams-sec__meta">
              {conn ? (
                <span className="small">
                  {t("teamsBot.connectedTo", {
                    tenant: conn.tenantDomain ? `${conn.tenantName} (${conn.tenantDomain})` : conn.tenantName,
                  })}
                </span>
              ) : (
                <span className="small muted">{t("teamsBot.adminLinkHint")}</span>
              )}
            </div>

            {canManage && (
              <div className="teams-sec__actions">
                {(!connected || conn?.status === "needs_reconnect") && (
                  <>
                    <Button size="sm" variant="primary" loading={actions.connectUrl.isPending} onClick={handleConnect}>
                      {t("teamsBot.connectM365")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="link"
                      loading={actions.createConnectLink.isPending}
                      onClick={handleCopyAdminLink}
                    >
                      {t("teamsBot.copyAdminLink")}
                    </Button>
                  </>
                )}
                {conn && (
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(true)}>
                    {t("teamsBot.disconnect")}
                  </Button>
                )}
              </div>
            )}
          </div>

          {conn?.lastError && <Alert tone="danger">{conn.lastError}</Alert>}

          {connected && (
            <div className="teams-sec__agents">
              <GroupHeading title={t("teamsBot.agentsHeading")} />
              {activeAgents.length === 0 ? (
                <p className="small muted">{t("teamsBot.agentsEmpty")}</p>
              ) : (
                <List aria-label={t("teamsBot.agentsHeading")}>
                  {activeAgents.map((agent) => {
                    const bot = botsByAgent.get(agent.id);
                    const isOn = bot?.status === "active";
                    const isPending =
                      busyAgentId === agent.id || bot?.status === "provisioning" || bot?.status === "removing";
                    const chipLabel =
                      bot?.status === "active"
                        ? t("teamsBot.statusActive")
                        : bot?.status === "provisioning"
                          ? t("teamsBot.statusProvisioning")
                          : bot?.status === "removing"
                            ? t("teamsBot.statusRemoving")
                            : t("teamsBot.statusOff");
                    return (
                      <div key={agent.id} className="teams-sec__agent-row">
                        <div className="teams-sec__agent-id">
                          <AgentAvatar agent={agent} name={agent.name} size="sm" />
                          <div className="teams-sec__agent-words">
                            <span className="teams-sec__agent-name">{agent.name}</span>
                            {agent.role && <span className="small muted">{agent.role}</span>}
                          </div>
                        </div>
                        <div className="teams-sec__agent-controls">
                          <Chip tone={isOn ? "done" : isPending ? "waiting" : "neutral"}>{chipLabel}</Chip>
                          {canManage && (
                            <Switch
                              checked={isOn || bot?.status === "provisioning"}
                              disabled={isPending}
                              aria-label={`${agent.name} Microsoft Teams`}
                              onCheckedChange={(checked) => handleToggleAgent(agent.id, agent.name, checked)}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </List>
              )}
            </div>
          )}
        </>
      )}

      <Dialog
        open={confirmDisconnect}
        onOpenChange={setConfirmDisconnect}
        title={t("teamsBot.disconnectTitle")}
        closeLabel={t("common.close")}
        width={440}
      >
        <DialogBody>
          <p>{t("teamsBot.disconnectText")}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setConfirmDisconnect(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" loading={actions.disconnect.isPending} onClick={handleDisconnect}>
            {t("teamsBot.disconnect")}
          </Button>
        </DialogFooter>
      </Dialog>
    </Card>
  );
}
