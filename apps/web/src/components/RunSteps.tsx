import type { LiveRun } from "@contobot/client";
import { useRun } from "@contobot/client";
import { agentGrammar } from "@contobot/client/lib/grammar";
import { retryWords } from "@contobot/client/lib/provider-retry";
import { replyCardDone } from "@contobot/client/lib/reply-details";
import { planPosition } from "@contobot/client/lib/run-plan";
import {
  liveStepLines,
  type RunStepLine,
  STEPS_SHOWN,
  savedStages,
  stepsCounted,
} from "@contobot/client/lib/run-steps";
import { formatDuration } from "@contobot/client/lib/work";
import { type AgentColor, agentGradient, Button, Icon, useNow } from "@contobot/ui";
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { runStepWords } from "@/chat/run-step";
import { AgentAvatar, AgentSpinner } from "./AgentAvatar";
import { useOrg } from "./org-context";
import { SidePanel } from "./SidePanel";
import { isStoppable, useStopRun } from "./StopRun";
import { SavedTools } from "./ToolCalls";
import "./run-steps.css";

/**
 * What an agent is doing, inside the conversation under its name (docs/adr/doug-0256-steps-in-the-conversation.md):
 * what it does now and for how long, with "Direcionar" and "Parar"; the last sentence it wrote itself; its latest
 * finished steps in everyday words, and the rest one click away. Nothing here is announced as it changes: a screen
 * reader reads it when it goes there. `writing`: its reply is being written over it, so only the first line stays.
 * `details`: what "Ver os 15 passos" opens instead of the plain lines (a person who asked for the technical view).
 */
export function RunSteps({
  run,
  name,
  writing = false,
  onSteer,
  details,
}: {
  run: LiveRun;
  name: string;
  writing?: boolean;
  /** "Direcionar": the box, ready to write to this agent. Absent where nothing can be written. */
  onSteer?: (() => void) | undefined;
  details?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { canStop, stop } = useStopRun();
  const now = useNow(1000);
  const lines = liveStepLines(t, run, false, i18n.language);
  const since = run.workingSince ?? run.startedAt;
  const doing = run.retry ? retryWords(t, run.retry, now) : runStepWords(t, run, i18n.language, now);
  // How far it is in its own plan, when its computer brain keeps one ("3 de 4", `agent.plan`).
  const position = planPosition(run.plan);
  const stoppable = isStoppable(run) && canStop(run);
  return (
    <section className="run-steps" aria-live="off" aria-label={t("chat.work.block", agentGrammar(name))}>
      <div className="run-steps__now ac-actline">
        <span className="run-steps__doing ac-iconline">
          <AgentSpinner agentId={run.agentId} size={14} />
          <span>
            {run.stopping ? t("run.stopping") : doing.charAt(0).toLocaleUpperCase(i18n.language) + doing.slice(1)}
            {position && !run.stopping && ` · ${t("places.run.planAt", position)}`}
            {since !== undefined && (
              <span className="run-steps__time"> {formatDuration(t, Math.max(0, now - since))}</span>
            )}
          </span>
        </span>
        {!run.stopping && (stoppable || (onSteer && !run.provisional)) && (
          <span className="run-steps__acts">
            {onSteer && !run.provisional && (
              <Button size="sm" variant="ghost" onClick={onSteer}>
                {t("work.progress.steer")}
              </Button>
            )}
            {stoppable && (
              <Button size="sm" variant="ghost" onClick={() => stop(run)}>
                {t("work.stop")}
              </Button>
            )}
          </span>
        )}
      </div>
      {!writing && run.thought && <ThoughtBlock text={run.thought} />}
      {!writing && run.words && <p className="run-steps__said">{run.words}</p>}
      <StepList lines={lines} shown={writing ? 0 : STEPS_SHOWN} details={details} />
    </section>
  );
}

/** Ephemeral live reasoning block (Tucano-style): open and scrolling while the agent thinks, collapsible. */
function ThoughtBlock({ text }: { text: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const id = useId();
  const bodyRef = useRef<HTMLPreElement | null>(null);
  const textLength = text.length;
  useEffect(() => {
    if (open && textLength > 0 && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [open, textLength]);
  return (
    <div className={`run-steps__thought${open ? " is-open" : ""}`} aria-live="off">
      <button
        type="button"
        className="run-steps__thought-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{t("places.run.thinking")}</span>
        <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
      </button>
      {open && (
        <pre className="run-steps__thought-text" id={id} ref={bodyRef}>
          {text}
          <span className="run-steps__thought-caret" aria-hidden="true" />
        </pre>
      )}
    </div>
  );
}

/** A run that ended badly: its steps as far as they got, closed. Nothing without one. */
export function EndedSteps({ run, details }: { run: LiveRun; details?: ReactNode }) {
  const { t, i18n } = useTranslation();
  return <StepList lines={liveStepLines(t, run, true, i18n.language)} shown={0} details={details} />;
}

function StepList({ lines, shown, details }: { lines: RunStepLine[]; shown: number; details?: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (lines.length === 0) return null;
  const more = lines.length > shown || Boolean(details);
  const visible = open ? lines : shown > 0 ? lines.slice(-shown) : [];
  return (
    <div className="run-steps__list" id={id}>
      {open && details
        ? details
        : visible.length > 0 && (
            <ul>
              {visible.map((l) => (
                <li key={l.key} className={`run-steps__step run-steps__step--${l.state} ac-iconline`}>
                  <Icon name={l.state === "done" ? "check" : l.state === "fail" ? "alert" : "pause"} size={14} />
                  <span>
                    {l.text}
                    {l.count > 1 && (
                      <span className="run-steps__times"> {t("chat.work.times", { count: l.count })}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
      {more && (
        <button
          type="button"
          className="run-steps__more"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? t("chat.steps.fewer") : t("chat.steps.all", { count: stepsCounted(lines) })}
        </button>
      )}
    </div>
  );
}

/**
 * Under a finished reply that took work, for good: who did it, a bar in its colour and how long it took. A reply with
 * no steps behind it has none (`replyHasWork`).
 */
export function HowCard({
  runId,
  meta,
  agentId,
  name,
  color,
  durationMs,
}: {
  runId: string;
  meta: Record<string, unknown> | undefined;
  agentId: string;
  name: string;
  color: AgentColor;
  durationMs: number | null;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="how-card"
        style={{ "--how-color": color.startsWith("#") ? color : agentGradient(color)[1] } as CSSProperties}
      >
        <span className="how-card__face" aria-hidden="true">
          <AgentAvatar agentId={agentId} name={name} size="xs" state="idle" />
        </span>
        <span className="how-card__title">{t("chat.steps.how")}</span>
        <span className="how-card__bar" aria-hidden="true" />
        {durationMs !== null && <span className="how-card__time">{formatDuration(t, durationMs)}</span>}
      </button>
      {open && (
        <WorkSummary
          runId={runId}
          meta={meta}
          name={name}
          color={color}
          durationMs={durationMs}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function WorkSummary({
  runId,
  meta,
  name,
  color,
  durationMs,
  close,
}: {
  runId: string;
  meta: Record<string, unknown> | undefined;
  name: string;
  color: AgentColor;
  durationMs: number | null;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const run = useRun(org.id, runId);
  const [active, setActive] = useState<string | null>(null);
  const stages = run.data ? savedStages(t, run.data.steps, i18n.language) : [];
  return (
    <SidePanel label={t("chat.steps.how")} onClose={close}>
      <div className="work-summary">
        <header>
          <h2>{t("chat.steps.how")}</h2>
          <Button variant="ghost" onClick={close}>
            {t("common.close")}
          </Button>
        </header>
        <strong>
          {name} · {replyCardDone(t, durationMs)}
        </strong>
        {run.isError ? (
          <p>{t("chat.work.failed")}</p>
        ) : run.isPending ? (
          <p>{t("common.loading")}</p>
        ) : (
          <>
            <div className="work-summary__rail" aria-hidden="true">
              {stages.map((s) => (
                <span key={s.key} data-active={active === s.key} style={{ flexGrow: s.ms ?? 0 }} />
              ))}
            </div>
            {stages.map((s) => (
              <button
                type="button"
                key={s.key}
                data-active={active === s.key}
                onFocus={() => setActive(s.key)}
                onMouseEnter={() => setActive(s.key)}
                onClick={() => setActive(s.key)}
              >
                <span>
                  {s.state === "fail" && <Icon name="alert" size={14} />} {s.text}{" "}
                  {s.ms !== null && formatDuration(t, s.ms)}
                </span>
                <small>
                  {[s.start, s.end].filter(Boolean).join(" – ")}{" "}
                  {active === s.key && t("work.card.stepsAll", { count: s.count })}
                </small>
              </button>
            ))}
            <SavedTools runId={runId} meta={meta} agentName={name} color={color} inDetails />
          </>
        )}
      </div>
    </SidePanel>
  );
}
