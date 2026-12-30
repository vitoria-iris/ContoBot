import { keys, useApi } from "@contobot/client";
import { mayAsk } from "@contobot/client/lib/audience";
import { lowerFirst } from "@contobot/client/lib/format";
import { agentGrammar } from "@contobot/client/lib/grammar";
import { rightHandOf } from "@contobot/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import type { Href } from "expo-router";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useOrg } from "@/providers/org";
import { useToast } from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { useOpenDm } from "../new/useOpenDm";
import { useDirectory, useErrorToast, useOrgId } from "../shared/hooks";
import { genderOf } from "../shared/logic";
import { showActionSheet } from "../shared/PickerSheet";

/**
 * "Pedir ao ContoBot": opens the right hand's DM with `text` prefilled in the composer. If the workspace has no right
 * hand, navigates natively to `fallbackHref ?? "/agent-new"`.
 */
export function useAskRightHand() {
  const dir = useDirectory();
  const openDm = useOpenDm();
  const doug = rightHandOf(dir.agents);
  return useCallback(
    (text?: string, fallbackHref?: Href) => {
      if (doug) void openDm({ agentId: doug.id }, { compose: true, ...(text ? { text } : {}) });
      else router.push((fallbackHref ?? "/agent-new") as never);
    },
    [doug, openDm],
  );
}

/** The agent's settings screen ("Ajustes"). */
export const openAgentSettings = (agentId: string) => router.push(`/agent-settings/${agentId}` as never);

/** The agent's permissions screen ("Permissões"). */
export const openAgentPermissions = (agentId: string) =>
  router.push({ pathname: "/agent-permissions/[id]", params: { id: agentId } });

/** The agent's skills screen ("Habilidades"). */
export const openAgentSkills = (agentId: string) =>
  router.push({ pathname: "/agent-skills/[id]", params: { id: agentId } });

/** Shared Archive / Delete Forever confirmation flow for agent sheets and profiles. */
export function useRemoveAgent(agentId: string, name: string, onRemoved: () => void = goBack) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const toast = useToast();
  const failed = useErrorToast();
  const [removing, setRemoving] = useState(false);

  const chooseRemove = useCallback(() => {
    if (removing) return;
    const g = agentGrammar(name);
    const purge = () => {
      setRemoving(true);
      void api.agents
        .purge(orgId, agentId)
        .then(() => {
          void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
          toast({ title: t("agentPage.delete.done", g), icon: "check" });
          onRemoved();
        })
        .catch(failed)
        .finally(() => setRemoving(false));
    };
    showActionSheet(t("agentPage.settings.danger"), [
      {
        label: t("agentPage.archive.action", g),
        onPress: () => router.push({ pathname: "/agent-archive/[id]", params: { id: agentId } }),
      },
      {
        label: t("agentPage.delete.action", g),
        destructive: true,
        onPress: () =>
          Alert.alert(
            t("agentPage.delete.title", g),
            `${t("agentPage.delete.goes")}\n\n${t("agentPage.delete.stays")}`,
            [
              { text: t("common.cancel"), style: "cancel" },
              {
                text: t("agentPage.delete.button"),
                style: "destructive",
                onPress: purge,
              },
            ],
          ),
      },
    ]);
  }, [agentId, api, failed, name, onRemoved, orgId, qc, removing, t, toast]);

  return { removing, chooseRemove };
}

/**
 * "Aumentar orçamento" where an agent stopped at its budget: the right hand's conversation with the ask already
 * written ("Aumenta o orçamento da ROSA"), else the agent's native settings screen.
 */
export function useRaiseBudget() {
  const { t } = useTranslation();
  const dir = useDirectory();
  const ask = useAskRightHand();
  return useCallback(
    (agentId: string) => {
      const name = dir.agentById.get(agentId)?.name ?? "";
      ask(t(`mobile.agentLite.raiseBudget${genderOf(name)}`, { name }), `/agent-settings/${agentId}` as Href);
    },
    [ask, dir.agentById, t],
  );
}

/**
 * "Criar agente" on the phone, two ways: "Pedir ao …" first, the right hand's conversation with the ask written ("Quero
 * um agente novo para…", `what` filled in when given), where it proposes one to approve; then "Preencher eu mesmo", the
 * native form. With no right hand, or one this person can't talk to, the form opens at once.
 */
export function useCreateAgent() {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const { org } = useOrg();
  const ask = useAskRightHand();
  const doug = rightHandOf(dir.agents);
  const name = doug && mayAsk(org, doug) ? doug.name : null;
  return useCallback(
    (what?: string, site: { channel?: string } = {}) => {
      const fill = () =>
        router.push(site.channel ? { pathname: "/agent-new", params: { channel: site.channel } } : "/agent-new");
      if (!name) return fill();
      const askFor = () =>
        ask(
          what?.trim()
            ? t("mobile.agentLite.createWhat", { what: lowerFirst(what.trim(), i18n.language) })
            : t("mobile.agentLite.create"),
        );
      const shown = showActionSheet(t("shell.createAgent"), [
        { label: t("issues.askButton", agentGrammar(name)), icon: "chat", onPress: askFor },
        { label: t("newAgent.fillMyself"), icon: "pen", onPress: fill },
      ]);
      // No sheet to choose in: the way that was the only one before.
      if (!shown) askFor();
    },
    [ask, name, t, i18n.language],
  );
}
