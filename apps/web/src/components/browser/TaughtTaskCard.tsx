import type { TaughtTask, TaughtTaskCardMeta, TaughtTaskRun, TaughtTaskRunMeta } from "@contobot/client";
import { useTaughtTaskActions, useTaughtTasks } from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import { Alert, Button, Chip, Icon, List } from "@contobot/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { RunTaughtTaskDialog } from "./TaughtTaskDialogs";
import "./taught-tasks.css";

type RunSummaryData = Pick<
  TaughtTaskRun | TaughtTaskRunMeta,
  "name" | "slug" | "status" | "submitted" | "stoppedReason" | "stoppedField" | "pageReason" | "summaryLines"
>;

/** Line-by-line form summary with secrets masked and explicit submission/stop diagnostics. */
export function TaughtTaskRunSummary({ run }: { run: RunSummaryData }) {
  const { t } = useTranslation();

  const stopMessage =
    run.status === "ok"
      ? null
      : run.stoppedReason === "field_renamed" && run.stoppedField
        ? t("taughtTasks.stoppedFieldRenamed", { field: run.stoppedField })
        : run.stoppedReason === "missing_input" && run.stoppedField
          ? t("taughtTasks.stoppedMissingInput", { field: run.stoppedField })
          : run.stoppedReason === "domain_blocked"
            ? t("taughtTasks.stoppedDomainBlocked")
            : run.stoppedReason === "browser_unavailable"
              ? t("taughtTasks.stoppedBrowserUnavailable")
              : t("taughtTasks.stoppedPageRefused");

  const sentStatus = run.submitted ? t("taughtTasks.submittedBeforeStop") : t("taughtTasks.nothingSubmittedBeforeStop");

  return (
    <>
      {stopMessage && (
        <Alert tone="danger">
          <strong>{stopMessage}</strong>
          {run.pageReason && run.stoppedReason === "page_refused" ? ` (${run.pageReason})` : ""}
          {" · "}
          {sentStatus}
        </Alert>
      )}
      {run.summaryLines.length > 0 && (
        <ul className="tt-lines" aria-label={run.name}>
          {run.summaryLines.map((line) => (
            <li
              key={`${line.stepIndex}-${line.field}`}
              className={line.status === "stopped" ? "tt-line tt-line--stopped" : "tt-line"}
            >
              <span className="tt-line__key">{line.field}</span>
              <span className={line.masked ? "tt-line__val tt-line__val--masked" : "tt-line__val"}>
                {line.masked && <Icon name="lock" size={14} />}
                {line.masked
                  ? "••••••••"
                  : line.kind === "open"
                    ? t("taughtTasks.stepOpen")
                    : line.kind === "click"
                      ? line.submits
                        ? t("taughtTasks.submitBadge")
                        : t("taughtTasks.stepClick")
                      : (line.value ?? "")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Chat card for a completed or stopped taught task run (`meta.taughtTaskRun`). */
export function TaughtTaskRunCard({
  run,
  channelId,
  threadId,
}: {
  run: TaughtTaskRunMeta;
  channelId?: string | null;
  threadId?: string | null;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const tasks = useTaughtTasks(org.id);
  const [rerunning, setRerunning] = useState(false);

  const matchingTask = tasks.data?.find((item) => item.id === run.taskId || item.slug === run.slug) ?? null;

  return (
    <section className="tt-card" aria-label={run.name}>
      <div className="tt-card__head">
        <span className="tt-card__title">
          <Icon name={run.status === "ok" ? "check" : "alert"} size={16} />
          <span>{run.name}</span>
        </span>
        <span className="tt-card__chips">
          <Chip icon="bolt">{t("taughtTasks.noModelBadge")}</Chip>
          <Chip>{run.submitted ? t("taughtTasks.submittedYes") : t("taughtTasks.submittedNo")}</Chip>
        </span>
      </div>
      <TaughtTaskRunSummary run={run} />
      {matchingTask && (
        <div className="tt-card__foot">
          <span className="small muted">{run.slug}</span>
          <Button size="sm" icon="replay" onClick={() => setRerunning(true)}>
            {t("taughtTasks.runAgain")}
          </Button>
        </div>
      )}
      <RunTaughtTaskDialog
        open={rerunning}
        onOpenChange={setRerunning}
        task={matchingTask}
        channelId={channelId}
        threadId={threadId}
      />
    </section>
  );
}

/** Interactive chat card for a shared taught task (`meta.taughtTaskCard`), with a Run button. */
export function TaughtTaskChatCard({
  card,
  channelId,
  threadId,
}: {
  card: TaughtTaskCardMeta;
  channelId?: string | null;
  threadId?: string | null;
}) {
  const { t } = useTranslation();
  const [running, setRunning] = useState(false);

  return (
    <section className="tt-card" aria-label={card.name}>
      <div className="tt-card__head">
        <span className="tt-card__title">
          <Icon name="globe" size={16} />
          <span>{card.name}</span>
        </span>
        <span className="tt-card__chips">
          <Chip icon="bolt">{t("taughtTasks.noModelBadge")}</Chip>
          <Chip>{t("taughtTasks.stepsCount", { count: card.stepCount })}</Chip>
        </span>
      </div>
      {card.description && <p className="tt-card__desc">{card.description}</p>}
      {card.inputs.length > 0 && (
        <div className="tt-card__chips">
          {card.inputs.map((inp) => (
            <Chip key={inp.name} icon={inp.kind === "secret" ? "lock" : "edit"}>
              {inp.label}
            </Chip>
          ))}
        </div>
      )}
      <div className="tt-card__foot">
        <span className="small muted">{card.slug}</span>
        <Button size="sm" variant="primary" icon="play" onClick={() => setRunning(true)}>
          {t("taughtTasks.run")}
        </Button>
      </div>
      <RunTaughtTaskDialog
        open={running}
        onOpenChange={setRunning}
        task={card}
        channelId={channelId}
        threadId={threadId}
      />
    </section>
  );
}

/**
 * Taught tasks list rendered inside the Skills screen, with a Run button on every row.
 */
export function TaughtTasksSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const query = useTaughtTasks(org.id);
  const actions = useTaughtTaskActions(org.id);
  const [runningTask, setRunningTask] = useState<TaughtTask | null>(null);

  const tasks = query.data ?? [];
  if (tasks.length === 0) return null;

  const remove = (task: TaughtTask) => {
    actions.remove.mutate(task.id, {
      onSuccess: () => toast.show(t("taughtTasks.deletedToast")),
      onError: (err) => toast.show(errorText(t, err), "error"),
    });
  };

  return (
    <section className="tt-skills" aria-label={t("taughtTasks.title")}>
      <div className="tt-skills__head">
        <div>
          <h3 className="tt-skills__title">{t("taughtTasks.title")}</h3>
          <p className="tt-skills__sub">{t("taughtTasks.subtitle")}</p>
        </div>
      </div>
      <List aria-label={t("taughtTasks.title")}>
        {tasks.map((task) => (
          <div key={task.id} className="ac-list__row tt-row">
            <div className="tt-row__main">
              <div className="tt-row__title">
                <span>{task.name}</span>
                <span className="tt-row__slug">{task.slug}</span>
                <Chip icon="bolt">{t("taughtTasks.noModelBadge")}</Chip>
                {task.lastRunStatus && (
                  <Chip icon={task.lastRunStatus === "ok" ? "check" : "alert"}>
                    {task.lastRunStatus === "ok"
                      ? t("taughtTasks.statusOk")
                      : task.lastRunStatus === "stopped"
                        ? t("taughtTasks.statusStopped")
                        : t("taughtTasks.statusFailed")}
                  </Chip>
                )}
              </div>
              <div className="tt-row__meta">
                <span>{t("taughtTasks.stepsCount", { count: task.steps.length })}</span>
                {task.inputs.length > 0 && <span>· {t("taughtTasks.inputsCount", { count: task.inputs.length })}</span>}
              </div>
            </div>
            <div className="tt-row__acts">
              <Button size="sm" variant="primary" icon="play" onClick={() => setRunningTask(task)}>
                {t("taughtTasks.run")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="trash"
                aria-label={t("skills.remove")}
                title={t("skills.remove")}
                onClick={() => remove(task)}
              />
            </div>
          </div>
        ))}
      </List>
      <RunTaughtTaskDialog
        open={Boolean(runningTask)}
        onOpenChange={(open) => {
          if (!open) setRunningTask(null);
        }}
        task={runningTask}
      />
    </section>
  );
}
