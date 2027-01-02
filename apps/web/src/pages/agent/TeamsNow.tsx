import type { Agent } from "@contobot/client";
import { useAuthConfig, useTeams, useTeamsActions } from "@contobot/client";
import { managesAgent } from "@contobot/client/lib/audience";
import { errorText } from "@contobot/client/lib/errors";
import { Button, Chip, Dialog, DialogBody, DialogFooter, Icon, Switch } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { TeamsMark } from "@/components/TeamsMark";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";
import { Cell } from "./Work";
import "@/components/teams.css";

function useAgentTeamsState(agent: Pick<Agent, "id" | "name" | "canManage">) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const authConfig = useAuthConfig().data;
  const manages = managesAgent(agent);
  const available = authConfig?.teams === true;
  const teams = useTeams(org.id, available && manages);
  const actions = useTeamsActions(org.id);
  const toast = useToast();

  const connected = teams.data?.connected === true;
  const bot = teams.data?.bots.find((b) => b.agentId === agent.id) ?? null;
  const isOn = bot?.status === "active";
  const isPending =
    actions.enableBot.isPending ||
    actions.disableBot.isPending ||
    bot?.status === "provisioning" ||
    bot?.status === "removing";

  const valueText = !connected
    ? t("teamsBot.statusDisconnected")
    : bot?.status === "active"
      ? t("teamsBot.statusActive")
      : bot?.status === "provisioning"
        ? t("teamsBot.statusProvisioning")
        : bot?.status === "removing"
          ? t("teamsBot.statusRemoving")
          : t("teamsBot.statusOff");

  const handleToggle = (nextOn: boolean) => {
    if (nextOn) {
      actions.enableBot.mutate(agent.id, {
        onSuccess: () => toast.show(t("teamsBot.botEnabledToast", { name: agent.name }), "success"),
        onError: (err) => toast.show(errorText(t, err), "error"),
      });
    } else {
      actions.disableBot.mutate(agent.id, {
        onSuccess: (res) =>
          toast.show(
            res.pendingCleanup
              ? t("teamsBot.botPendingCleanupToast", { name: agent.name })
              : t("teamsBot.botDisabledToast", { name: agent.name }),
            "success",
          ),
        onError: (err) => toast.show(errorText(t, err), "error"),
      });
    }
  };

  const handleSync = () => {
    actions.syncBot.mutate(agent.id, {
      onSuccess: () => toast.show(t("teamsBot.syncedToast"), "success"),
      onError: (err) => toast.show(errorText(t, err), "error"),
    });
  };

  return {
    org,
    visible: available && manages,
    connected,
    bot,
    isOn,
    isPending,
    valueText,
    syncPending: actions.syncBot.isPending,
    handleToggle,
    handleSync,
  };
}

function AgentTeamsDialog({
  open,
  onOpenChange,
  state,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: ReturnType<typeof useAgentTeamsState>;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("teamsBot.agentDialogTitle")}
      description={t("teamsBot.agentDialogDesc")}
      closeLabel={t("common.close")}
      width={480}
    >
      <DialogBody>
        {!state.connected ? (
          <div className="teams-agent-dialog__actions">
            <p className="small muted">{t("teamsBot.notConnectedHint")}</p>
            <Link to="/org/$orgId/settings/$section" params={{ orgId: state.org.id, section: "connectors" }}>
              <Button size="sm" variant="primary" onClick={() => onOpenChange(false)}>
                {t("teamsBot.openSettings")}
              </Button>
            </Link>
          </div>
        ) : (
          <>
            <div className="teams-agent-dialog__row">
              <div>
                <div className="teams-sec__agent-name">{t("teamsBot.agentToggleLabel")}</div>
                <Chip tone={state.isOn ? "done" : state.isPending ? "waiting" : "neutral"}>{state.valueText}</Chip>
              </div>
              <Switch
                checked={state.isOn || state.bot?.status === "provisioning"}
                disabled={state.isPending}
                aria-label={t("teamsBot.agentToggleLabel")}
                onCheckedChange={state.handleToggle}
              />
            </div>
            {state.isOn && (
              <div className="teams-agent-dialog__actions">
                <Button size="sm" variant="ghost" loading={state.syncPending} onClick={state.handleSync}>
                  {t("teamsBot.syncProfile")}
                </Button>
              </div>
            )}
          </>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={() => onOpenChange(false)}>{t("common.close")}</Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * Agent fact-sheet row for Microsoft Teams bot toggle (docs/adr/doug-0262-teams-bot-channel.md).
 * Renders nothing on servers without `TEAMS_APP_ID` / `TEAMS_APP_SECRET` or for viewers who do not manage the agent.
 */
export function TeamsNow() {
  const { t } = useTranslation();
  const { agent } = useAgentEdit();
  const state = useAgentTeamsState(agent);
  const [open, setOpen] = useState(false);

  if (!state.visible) return null;

  return (
    <>
      <Cell
        row
        icon={<TeamsMark size={16} />}
        label="Microsoft Teams"
        value={state.valueText}
        muted={!state.isOn}
        open={open}
        openLabel={t("teamsBot.agentDialogTitle")}
        onOpen={() => setOpen(true)}
      />
      <AgentTeamsDialog open={open} onOpenChange={setOpen} state={state} />
    </>
  );
}

/** Unified agent profile (`LabProfile`) row for Microsoft Teams bot toggle. */
export function AgentTeamsLabRow({ agent }: { agent: Agent }) {
  const state = useAgentTeamsState(agent);
  const [open, setOpen] = useState(false);

  if (!state.visible) return null;

  return (
    <>
      <li>
        <button type="button" className="lab-prof__row" onClick={() => setOpen(true)}>
          <TeamsMark size={18} />
          <span className="lab-prof__label">Microsoft Teams</span>
          <span className="lab-prof__value">{state.valueText}</span>
          <Icon name="chevronRight" size={16} className="lab-prof__chevron" />
        </button>
      </li>
      <AgentTeamsDialog open={open} onOpenChange={setOpen} state={state} />
    </>
  );
}
