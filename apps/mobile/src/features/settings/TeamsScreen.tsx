import { useAgents, useAuthConfig, useTeams, useTeamsActions } from "@contobot/client";
import { settingsFrozen } from "@contobot/client/lib/deletion";
import { errorText } from "@contobot/client/lib/errors";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, SkeletonList, useToast } from "@/ui";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { errorHaptic, Loaded, successHaptic } from "../shared/parts";
import { confirmAction, Gap, SettingsPage } from "./parts";

/**
 * Add-on screen for Microsoft Teams per-agent bots (docs/adr/doug-0262-teams-bot-channel.md).
 * Reached from Ferramentas / Add-ons or an agent's settings when `TEAMS_APP_ID` / `TEAMS_APP_SECRET` are set.
 */
export function TeamsScreen() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const authConfig = useAuthConfig().data;
  const available = authConfig?.teams === true;
  const teams = useTeams(orgId, available);
  const agents = useAgents(orgId);
  const actions = useTeamsActions(orgId);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const title = "Microsoft Teams";

  if (!available) {
    return (
      <SettingsPage title={title}>
        <GroupedFooter>{t("teamsBot.errors.off")}</GroupedFooter>
      </SettingsPage>
    );
  }

  if (!teams.data) {
    return (
      <SettingsPage title={title}>
        {teams.isError ? <LoadFailed onRetry={() => void teams.refetch()} /> : <SkeletonList rows={3} />}
      </SettingsPage>
    );
  }

  const data = teams.data;
  const conn = data.connection;
  const connected = data.connected;
  const canManage = data.canManage;
  const botsByAgent = new Map(data.bots.map((b) => [b.agentId, b]));
  const activeAgents = agents.data ?? [];

  const failed = (err: unknown) => {
    errorHaptic();
    toast({ title: errorText(t, err), icon: "x" });
  };

  const handleConnect = () => {
    actions.connectUrl.mutate(undefined, {
      onSuccess: ({ url }) => {
        void Linking.openURL(url);
      },
      onError: failed,
    });
  };

  const handleCopyAdminLink = () => {
    actions.createConnectLink.mutate(undefined, {
      onSuccess: async ({ url }) => {
        await Clipboard.setStringAsync(url);
        successHaptic();
        toast({ title: t("teamsBot.adminLinkCopied"), icon: "check" });
      },
      onError: failed,
    });
  };

  const handleDisconnect = () => {
    confirmAction({
      title: t("teamsBot.disconnectTitle"),
      text: t("teamsBot.disconnectText"),
      action: t("teamsBot.disconnect"),
      cancel: t("common.cancel"),
      destructive: true,
      onConfirm: () =>
        actions.disconnect.mutate(undefined, {
          onSuccess: () => {
            successHaptic();
            toast({ title: t("teamsBot.disconnectedToast"), icon: "check" });
          },
          onError: failed,
        }),
    });
  };

  const handleToggleAgent = (agentId: string, agentName: string, nextOn: boolean) => {
    setBusyAgentId(agentId);
    if (nextOn) {
      actions.enableBot.mutate(agentId, {
        onSuccess: () => {
          setBusyAgentId(null);
          successHaptic();
          toast({ title: t("teamsBot.botEnabledToast", { name: agentName }), icon: "check" });
        },
        onError: (err) => {
          setBusyAgentId(null);
          failed(err);
        },
      });
    } else {
      actions.disableBot.mutate(agentId, {
        onSuccess: (res) => {
          setBusyAgentId(null);
          successHaptic();
          toast({
            title: res.pendingCleanup
              ? t("teamsBot.botPendingCleanupToast", { name: agentName })
              : t("teamsBot.botDisabledToast", { name: agentName }),
            icon: "check",
          });
        },
        onError: (err) => {
          setBusyAgentId(null);
          failed(err);
        },
      });
    }
  };

  return (
    <SettingsPage title={title} frozen={settingsFrozen(org, "connectors")}>
      <Loaded>
        <GroupedFooter>{t("teamsBot.subtitle")}</GroupedFooter>
        <GroupedHeader>Microsoft 365</GroupedHeader>
        <GroupedList>
          {conn ? (
            <GroupedRow
              icon="check"
              label={conn.tenantName}
              sub={conn.tenantDomain ?? undefined}
              value={
                conn.status === "connected"
                  ? t("teamsBot.statusConnected")
                  : conn.status === "needs_reconnect"
                    ? t("teamsBot.statusNeedsReconnect")
                    : t("teamsBot.statusDisconnected")
              }
            />
          ) : null}
          {canManage && (!connected || conn?.status === "needs_reconnect") ? (
            <>
              <GroupedRow
                icon="link"
                label={t("teamsBot.connectM365")}
                chevron
                disabled={actions.connectUrl.isPending}
                onPress={handleConnect}
              />
              <GroupedRow
                icon="copy"
                label={t("teamsBot.copyAdminLink")}
                disabled={actions.createConnectLink.isPending}
                onPress={handleCopyAdminLink}
              />
            </>
          ) : null}
          {canManage && conn ? (
            <GroupedRow
              icon="x"
              label={t("teamsBot.disconnect")}
              danger
              disabled={actions.disconnect.isPending}
              onPress={handleDisconnect}
            />
          ) : null}
        </GroupedList>
        {!conn ? <GroupedFooter>{t("teamsBot.adminLinkHint")}</GroupedFooter> : null}

        {connected ? (
          <>
            <Gap />
            <GroupedHeader>{t("teamsBot.agentsHeading")}</GroupedHeader>
            {activeAgents.length === 0 ? (
              <GroupedFooter>{t("teamsBot.agentsEmpty")}</GroupedFooter>
            ) : (
              <GroupedList>
                {activeAgents.map((agent) => {
                  const bot = botsByAgent.get(agent.id);
                  const on = bot?.status === "active" || bot?.status === "provisioning";
                  const busy = busyAgentId === agent.id || bot?.status === "provisioning" || bot?.status === "removing";
                  return (
                    <GroupedRow
                      key={agent.id}
                      leading={<AgentFace agentId={agent.id} size={28} />}
                      label={agent.name}
                      sub={agent.role ?? undefined}
                      toggle={canManage ? on : undefined}
                      value={!canManage ? t(on ? "teamsBot.statusActive" : "teamsBot.statusOff") : undefined}
                      disabled={busy}
                      onPress={canManage ? () => handleToggleAgent(agent.id, agent.name, !on) : undefined}
                    />
                  );
                })}
              </GroupedList>
            )}
          </>
        ) : null}
      </Loaded>
    </SettingsPage>
  );
}
