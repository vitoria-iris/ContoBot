import type { TaughtTask, TaughtTaskRun } from "@contobot/client";
import { useTaughtTaskActions } from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  Textarea,
} from "@contobot/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { TaughtTaskRunSummary } from "./TaughtTaskCard";
import {
  draftsToSavePayload,
  fieldToInputName,
  normalizeTaskSlug,
  type RecordedStepDraft,
} from "./taught-task-recorder";
import "./taught-tasks.css";

const STEP_LABEL_KEY = {
  open: "taughtTasks.stepOpen",
  fill: "taughtTasks.stepFill",
  select: "taughtTasks.stepSelect",
  check: "taughtTasks.stepCheck",
  uncheck: "taughtTasks.stepUncheck",
  click: "taughtTasks.stepClick",
  press: "taughtTasks.stepPress",
} as const satisfies Record<RecordedStepDraft["kind"], string>;

/**
 * Review and save recorded browser steps by field name, choosing fixed vs variable values
 * while keeping secrets out of storage and submit steps explicit.
 */
export function SaveTaughtTaskDialog({
  open,
  onOpenChange,
  agentId,
  initialSteps,
  channelId,
  threadId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  initialSteps: RecordedStepDraft[];
  channelId?: string | null;
  threadId?: string | null;
  onSaved?: (task: TaughtTask) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const actions = useTaughtTaskActions(org.id);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [steps, setSteps] = useState<RecordedStepDraft[]>(initialSteps);
  const [shareInChat, setShareInChat] = useState(Boolean(channelId));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSteps(initialSteps);
    setName("");
    setSlug("");
    setSlugEdited(false);
    setDescription("");
    setShareInChat(Boolean(channelId));
    setError(null);
  }, [open, initialSteps, channelId]);

  const onNameChange = (next: string) => {
    setName(next);
    if (!slugEdited) setSlug(normalizeTaskSlug(next));
  };

  const toggleVariable = (id: string, variable: boolean) => {
    setSteps((prev) =>
      prev.map((s) =>
        s.id === id && !s.secret
          ? { ...s, variable, inputName: variable ? s.inputName || fieldToInputName(s.field || "campo") : undefined }
          : s,
      ),
    );
  };

  const setStepInputName = (id: string, inputName: string) => {
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, inputName } : s)));
  };

  const setStepValue = (id: string, value: string) => {
    setSteps((prev) => prev.map((s) => (s.id === id && !s.secret ? { ...s, value } : s)));
  };

  const removeStep = (id: string) => {
    setSteps((prev) => prev.filter((s) => s.id !== id));
  };

  const save = async () => {
    setError(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("taughtTasks.errors.nameRequired"));
      return;
    }
    if (steps.length === 0) {
      setError(t("taughtTasks.errors.emptySteps"));
      return;
    }
    const payload = draftsToSavePayload(steps);
    if (payload.steps.length === 0) {
      setError(t("taughtTasks.errors.emptySteps"));
      return;
    }
    try {
      const created = await actions.create.mutateAsync({
        name: trimmedName,
        slug: slug.trim() || normalizeTaskSlug(trimmedName),
        description: description.trim() || undefined,
        agentId,
        steps: payload.steps,
        inputs: payload.inputs,
      });
      if (shareInChat && channelId) {
        await actions.postCard.mutateAsync({ slug: created.slug, channelId, threadId }).catch(() => undefined);
      }
      toast.show(t("taughtTasks.savedToast"));
      onSaved?.(created);
      onOpenChange(false);
    } catch (err) {
      setError(errorText(t, err));
    }
  };

  const hasSecret = steps.some((s) => s.secret);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("taughtTasks.saveTitle")} closeLabel={t("common.close")}>
      <DialogBody>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={t("taughtTasks.nameLabel")} id="tt-save-name">
          <Input
            id="tt-save-name"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder={t("taughtTasks.namePlaceholder")}
          />
        </Field>
        <Field label={t("taughtTasks.slugLabel")} id="tt-save-slug">
          <Input
            id="tt-save-slug"
            value={slug}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(normalizeTaskSlug(e.target.value));
            }}
            placeholder="emitir-nota-mensal"
          />
        </Field>
        <Field label={t("taughtTasks.descriptionLabel")} id="tt-save-desc">
          <Textarea
            id="tt-save-desc"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("taughtTasks.descriptionPlaceholder")}
          />
        </Field>
        {hasSecret && <Alert>{t("taughtTasks.secretNotice")}</Alert>}
        <Field label={t("taughtTasks.stepsLabel")}>
          <ol className="tt-steps">
            {steps.map((s, idx) => {
              const editableValue = s.kind === "fill" || s.kind === "select";
              return (
                <li key={s.id} className="tt-step">
                  <div className="tt-step__head">
                    <span className="tt-step__num">{idx + 1}</span>
                    <Chip>{t(STEP_LABEL_KEY[s.kind])}</Chip>
                    <span className="tt-step__field">{s.kind === "open" ? s.url : s.field || s.key}</span>
                    {s.secret && <Chip icon="lock">{t("taughtTasks.secretField")}</Chip>}
                    {s.submits && <Chip icon="send">{t("taughtTasks.submitBadge")}</Chip>}
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="trash"
                      aria-label={t("taughtTasks.removeStep")}
                      title={t("taughtTasks.removeStep")}
                      onClick={() => removeStep(s.id)}
                    />
                  </div>
                  {s.secret ? (
                    <div className="tt-step__body">
                      <span className="tt-step__masked">
                        <Icon name="lock" size={14} />
                        ••••••••
                      </span>
                      <Input
                        value={s.inputName ?? ""}
                        onChange={(e) => setStepInputName(s.id, e.target.value)}
                        placeholder={t("taughtTasks.inputNamePlaceholder")}
                        aria-label={t("taughtTasks.inputNamePlaceholder")}
                      />
                    </div>
                  ) : editableValue ? (
                    <div className="tt-step__body">
                      <Button
                        size="sm"
                        variant={s.variable ? "ghost" : "primary"}
                        onClick={() => toggleVariable(s.id, false)}
                      >
                        {t("taughtTasks.fixedValue")}
                      </Button>
                      <Button
                        size="sm"
                        variant={s.variable ? "primary" : "ghost"}
                        onClick={() => toggleVariable(s.id, true)}
                      >
                        {t("taughtTasks.changesEachTime")}
                      </Button>
                      {s.variable ? (
                        <Input
                          value={s.inputName ?? ""}
                          onChange={(e) => setStepInputName(s.id, e.target.value)}
                          placeholder={t("taughtTasks.inputNamePlaceholder")}
                          aria-label={t("taughtTasks.inputNamePlaceholder")}
                        />
                      ) : (
                        <Input
                          value={typeof s.value === "string" ? s.value : ""}
                          onChange={(e) => setStepValue(s.id, e.target.value)}
                          aria-label={s.field}
                        />
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </Field>
        {channelId && (
          <div className="tt-check-row">
            <Checkbox id="tt-share-chat" checked={shareInChat} onCheckedChange={(v) => setShareInChat(Boolean(v))} />
            <label htmlFor="tt-share-chat">{t("taughtTasks.shareInChat")}</label>
          </div>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" loading={actions.create.isPending} onClick={() => void save()}>
          {t("taughtTasks.saveButton")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * Dialog to run a taught task with new variable/secret values and zero model calls.
 */
export function RunTaughtTaskDialog({
  open,
  onOpenChange,
  task,
  channelId,
  threadId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: Pick<TaughtTask, "slug" | "name" | "description" | "inputs"> | null;
  channelId?: string | null;
  threadId?: string | null;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actions = useTaughtTaskActions(org.id);

  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [postToChat, setPostToChat] = useState(Boolean(channelId));
  const [result, setResult] = useState<TaughtTaskRun | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !task) {
      setSecrets({});
      return;
    }
    const initial: Record<string, string | boolean> = {};
    for (const inp of task.inputs) {
      if (inp.kind === "secret") continue;
      initial[inp.name] = inp.kind === "boolean" ? false : (inp.defaultValue ?? "");
    }
    setValues(initial);
    setSecrets({});
    setPostToChat(Boolean(channelId));
    setResult(null);
    setError(null);
  }, [open, task, channelId]);

  if (!task) return null;

  const execute = async () => {
    setError(null);
    try {
      const outcome = await actions.run.mutateAsync({
        slug: task.slug,
        input: {
          inputs: values,
          ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
          channelId: postToChat && channelId ? channelId : null,
          threadId: postToChat && threadId ? threadId : null,
        },
      });
      // Immediately clear secrets from client memory after dispatch.
      setSecrets({});
      setResult(outcome.run);
    } catch (err) {
      setError(errorText(t, err));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("taughtTasks.runTitle", { name: task.name })}
      closeLabel={t("common.close")}
    >
      <DialogBody>
        <div className="tt-card__chips">
          <Chip icon="bolt">{t("taughtTasks.noModelBadge")}</Chip>
          <span className="small muted">{t("taughtTasks.runNoModel")}</span>
        </div>
        {error && <Alert tone="danger">{error}</Alert>}
        {task.inputs.length === 0 ? (
          <p className="small muted">{t("taughtTasks.noInputsNeeded")}</p>
        ) : (
          task.inputs.map((inp) => {
            const id = `tt-run-${inp.name}`;
            if (inp.kind === "boolean") {
              return (
                <div key={inp.name} className="tt-check-row">
                  <Checkbox
                    id={id}
                    checked={Boolean(values[inp.name])}
                    onCheckedChange={(v) => setValues((prev) => ({ ...prev, [inp.name]: Boolean(v) }))}
                  />
                  <label htmlFor={id}>{inp.label}</label>
                </div>
              );
            }
            if (inp.kind === "secret") {
              return (
                <Field key={inp.name} label={inp.label} id={id}>
                  <Input
                    id={id}
                    type="password"
                    autoComplete="off"
                    value={secrets[inp.name] ?? ""}
                    onChange={(e) => setSecrets((prev) => ({ ...prev, [inp.name]: e.target.value }))}
                    placeholder="••••••••"
                  />
                </Field>
              );
            }
            return (
              <Field key={inp.name} label={inp.label} id={id}>
                <Input
                  id={id}
                  value={typeof values[inp.name] === "string" ? (values[inp.name] as string) : ""}
                  onChange={(e) => setValues((prev) => ({ ...prev, [inp.name]: e.target.value }))}
                />
              </Field>
            );
          })
        )}
        {channelId && (
          <div className="tt-check-row">
            <Checkbox id="tt-post-chat" checked={postToChat} onCheckedChange={(v) => setPostToChat(Boolean(v))} />
            <label htmlFor="tt-post-chat">{t("taughtTasks.postResultToChat")}</label>
          </div>
        )}
        {result && <TaughtTaskRunSummary run={result} />}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          {t("common.close")}
        </Button>
        <Button variant="primary" icon="play" loading={actions.run.isPending} onClick={() => void execute()}>
          {actions.run.isPending ? t("taughtTasks.running") : t("taughtTasks.run")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
