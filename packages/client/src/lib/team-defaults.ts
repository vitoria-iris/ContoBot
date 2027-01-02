import type { TFunction } from "i18next";
import type { Agent, CommandApproval, Model, OrgSettings } from "../api/types";
import { autonomyName } from "./agent-setup";

export const TEAM = ":team";
export const autonomyLevels: CommandApproval[] = ["always", "low_risk_auto", "never"];
export function exceptions(
  agents: readonly Pick<Agent, "name" | "followsTeamModel" | "followsTeamAutonomy" | "monthlyBudgetUsd">[],
  field: "model" | "autonomy" | "budget",
) {
  return agents
    .filter((a) =>
      field === "model"
        ? a.followsTeamModel === false
        : field === "autonomy"
          ? a.followsTeamAutonomy === false
          : a.monthlyBudgetUsd != null,
    )
    .map((a) => a.name);
}
export function teamSummary(t: TFunction, agents: readonly Agent[], field: Parameters<typeof exceptions>[1]) {
  const names = exceptions(agents, field);
  return names.length ? t("settings.teamExcept", { names: names.join(", ") }) : t("settings.teamAll");
}
export function teamChoices(t: TFunction, models: readonly Model[], settings?: OrgSettings, agent?: Agent) {
  const model = settings?.teamModel ?? "auto";
  const autonomy = settings?.teamAutonomy ?? "low_risk_auto";
  const modelOptions = [
    { value: "auto", label: t("brain.auto.label") },
    ...models.filter((m) => m.available !== false && m.id !== "auto").map((m) => ({ value: m.id, label: m.label })),
  ];
  const autonomyOptions = autonomyLevels.map((value) => ({ value, label: autonomyName(t, value) }));
  const follow = (label: string) => ({ value: TEAM, label: `${t("settings.teamFollow")} · ${label}` });
  const plan = agent?.brain && agent.brain.kind !== "model" ? agent.brain : null;
  const selected = agent?.model ?? model;
  if (!modelOptions.some((o) => o.value === selected))
    modelOptions.push({ value: selected, label: models.find((m) => m.id === selected)?.label ?? selected });
  return [
    {
      field: "model" as const,
      label: t("newAgent.model"),
      value: plan ? ":plan" : agent?.followsTeamModel ? TEAM : selected,
      options: agent
        ? [
            follow(modelOptions.find((o) => o.value === model)?.label ?? model),
            ...(plan ? [{ value: ":plan", label: plan.model ?? plan.account ?? t("brain.auto.label") }] : modelOptions),
          ]
        : modelOptions,
    },
    {
      field: "autonomy" as const,
      label: t("missions.commandApproval.label"),
      value: agent?.followsTeamAutonomy ? TEAM : (agent?.missionAutonomy ?? autonomy),
      options: agent ? [follow(autonomyName(t, autonomy)), ...autonomyOptions] : autonomyOptions,
    },
  ];
}
export function agentChoice(field: "model" | "autonomy", value: string) {
  return field === "model"
    ? value === TEAM
      ? { followTeamModel: true }
      : { model: value }
    : { missionAutonomy: autonomyLevels.find((v) => v === value) ?? null };
}
export function workspaceChoice(field: "model" | "autonomy", value: string) {
  return field === "model" ? { teamModel: value } : { teamAutonomy: autonomyLevels.find((v) => v === value) };
}
