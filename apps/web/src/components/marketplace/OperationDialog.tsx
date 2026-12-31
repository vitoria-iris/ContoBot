import type { MarketplaceOperationView } from "@contobot/client";
import { useInstallMarketplaceOperation, useMarketplaceServices } from "@contobot/client";
import { settingsFrozen } from "@contobot/client/lib/deletion";
import { handleExample } from "@contobot/client/lib/marketplace-view";
import { can } from "@contobot/client/lib/permissions";
import { marketplaceLabels } from "@contobot/i18n/marketplace";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FoldRow,
  GroupHeading,
  Input,
  List,
} from "@contobot/ui";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useChooseComputer } from "@/components/ChooseComputer";
import { ConnectFlow, type FlowState } from "@/components/ConnectFlow";
import { ConnectorIcon } from "@/components/connector-icon";
import { useOrg } from "@/components/org-context";
import { proposedRoutineWhen } from "@/lib/recurrence";
import { useToast } from "@/lib/toast";
import { operationFaces } from "./OperationCard";
import { useMarketplaceError, useMarketplaceWords } from "./words";

/**
 * Installing an operation (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-07): who comes and what
 * each does on its own, the project's name, and whether the routines start now.
 */
export function OperationDialog({
  operation,
  canInstall,
  onClose,
}: {
  operation: MarketplaceOperationView;
  canInstall: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const navigate = useNavigate();
  const install = useInstallMarketplaceOperation(org.id);
  const chooseComputer = useChooseComputer();
  const apps = useMarketplaceServices(org.id, operation.connectors);
  const l = marketplaceLabels(i18n.language);
  const [flow, setFlow] = useState<FlowState | null>(null);
  const routines = operation.members.flatMap((m) => m.routines);
  const id = useId();
  const [project, setProject] = useState("");
  const [startNow, setStartNow] = useState(false);
  const faces = operationFaces(operation);
  const lead = operation.members.find((m) => m.lead) ?? operation.members[0];
  const close = () => {
    if (!install.isPending) onClose();
  };
  const submit = async () => {
    const name = project.trim();
    if (!name) return;
    const on = await chooseComputer(org.id);
    if (!on) return;
    install.mutate(
      { itemId: operation.id, input: { project: name, startNow, locale: i18n.language, ...on } },
      {
        onSuccess: (res) => {
          const leadAgent = res.agents.find((a) => a.lead) ?? res.agents[0];
          toast.show(
            w.operation.installed(res.project, res.agents.length),
            "success",
            leadAgent
              ? {
                  label: w.operation.openLead,
                  run: () =>
                    void navigate({
                      to: "/org/$orgId/dm/agent/$agentId",
                      params: { orgId: org.id, agentId: leadAgent.id },
                    }),
                }
              : undefined,
            res.pausedRoutines > 0 ? w.operation.pausedSome(res.pausedRoutines) : undefined,
          );
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={w.operation.title(operation.name)}
      subtitle={l.check}
      leading={faces[0] && <AgentAvatar agent={faces[0]} size="md" name={faces[0].name} />}
      closeLabel={w.close}
      width={680}
      unsaved={Boolean(project.trim())}
    >
      <DialogBody className="mp-detail">
        <p className="mp-card__about">{operation.description}</p>
        <section aria-labelledby={`${id}-who`}>
          <GroupHeading id={`${id}-who`} title={l.who} level={3} count={operation.members.length} />
          <List aria-label={w.operation.who}>
            {operation.members.map((m, i) => (
              <FoldRow
                key={m.key}
                face={<AgentAvatar agent={faces[i] ?? { name: m.title }} size="sm" name={m.title} />}
                title={
                  <span className="mp-op__member">
                    <b>{m.title}</b>
                    {m.lead && <Chip tone="done">{w.operation.lead}</Chip>}
                  </span>
                }
              >
                <p className="mp-card__about">{m.summary}</p>
                {m.skills.length > 0 && (
                  <p className="mp-card__meta">
                    {w.bot.skills}: {m.skills.map((s) => s.name).join(", ")}
                  </p>
                )}
                {m.routines.map((r) => (
                  <p key={r.name} className="mp-card__meta">
                    {r.name} · {/* Installed routines run in the installer's zone, so the hour stands alone. */}
                    {proposedRoutineWhen(
                      t,
                      i18n.language,
                      { rule: r.rule, cron: r.cron, schedule: r.cron },
                      undefined,
                      false,
                    )}
                  </p>
                ))}
              </FoldRow>
            ))}
          </List>
          {lead && <p className="mp-card__meta">{w.operation.reportsTo}</p>}
        </section>
        {routines.length > 0 && (
          <section className="mp-facts">
            <GroupHeading title={l.included} count={routines.length} level={3} />
            <p>{routines.map((r) => r.name).join(", ")}</p>
            {!startNow && <p className="mp-card__meta">{w.operation.startLater}</p>}
          </section>
        )}
        {apps.length > 0 && (
          <section aria-labelledby={`${id}-apps`}>
            <GroupHeading id={`${id}-apps`} title={l.needs} level={3} />
            <ul className="mp-op__apps">
              {apps.map(({ app, connected, canAdd }) => (
                <li key={app.id} className="ac-iconline">
                  <ConnectorIcon def={app} label={app.label} />
                  <span>{app.label}</span>
                  {connected ? (
                    <Chip tone="done">{t("actionCard.connected")}</Chip>
                  ) : (
                    canInstall &&
                    canAdd &&
                    can(org, "manage_connectors") &&
                    !settingsFrozen(org, "connectors") && (
                      <Button
                        size="sm"
                        aria-label={`${t("actionCard.connect")} ${app.label}`}
                        onClick={() => setFlow({ step: 0, def: app })}
                      >
                        {t("actionCard.connect")}
                      </Button>
                    )
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {canInstall ? (
          <div className="mp-custom">
            <Field label={w.operation.project} example={w.operation.projectExample}>
              <Input
                value={project}
                maxLength={40}
                autoFocus
                onChange={(e) => setProject(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
              />
            </Field>
            {project.trim() && lead && (
              <p className="mp-card__meta">
                {w.operation.handles} <span className="mp-op__handle">@{handleExample(project, lead.key)}</span>.
              </p>
            )}
            <span className="mp-check">
              <Checkbox id={`${id}-start`} checked={startNow} onCheckedChange={setStartNow} />
              <label htmlFor={`${id}-start`}>{w.operation.startNow}</label>
            </span>
          </div>
        ) : (
          <Alert tone="neutral" icon="info">
            {w.operation.noInstall}
          </Alert>
        )}
        {install.isError && <Alert>{say(install.error)}</Alert>}
        {flow && <ConnectFlow flow={flow} onChange={setFlow} onClose={() => setFlow(null)} />}
      </DialogBody>
      <DialogFooter bar>
        <Button disabled={install.isPending} onClick={close}>
          {w.cancel}
        </Button>
        {canInstall && (
          <Button
            variant="primary"
            loading={install.isPending}
            disabled={!project.trim() || install.isPending}
            onClick={submit}
          >
            {w.operation.install}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
