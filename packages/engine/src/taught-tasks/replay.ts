import type { ScreenElement, ScreenObservation, ScreenSurface } from "../screen";
import { normalizeWords } from "../screen/targets";
import {
  isSensitiveField,
  isSubmitLabel,
  MASKED_SECRET,
  scrubSecretsFromText,
  type TaughtTaskRunStatus,
  type TaughtTaskStep,
  type TaughtTaskStopReason,
  type TaughtTaskSummaryLine,
} from "./types";

/**
 * Deterministic, zero-model replay engine for taught browser tasks.
 *
 * Guarantees:
 * 1. Makes ZERO model calls, ZERO judge calls, and ZERO vision calls.
 * 2. Matches every target strictly by field/control name (accessible name / label), NEVER by screen coordinates.
 * 3. Stops immediately on a renamed/missing field (naming the field) or on the first step the page refuses,
 *    reporting why and whether anything was submitted (`submitted`).
 * 4. Separates filling from submitting: `fill`/`select`/`check`/`uncheck` NEVER submit a form on their own.
 * 5. Never exposes or records secret values in summary lines, errors, or return data.
 */

const TEXT_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "textarea"]);
const SELECT_ROLES = new Set(["combobox", "listbox"]);
const CHECK_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
const CLICK_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "tab",
  "option",
  "checkbox",
  "radio",
  "switch",
  "menuitemcheckbox",
  "menuitemradio",
  "treeitem",
]);

function roleFits(kind: TaughtTaskStep["kind"], role: string): boolean {
  const r = role.toLowerCase();
  if (kind === "fill") return TEXT_ROLES.has(r);
  if (kind === "select") return SELECT_ROLES.has(r);
  if (kind === "check" || kind === "uncheck") return CHECK_ROLES.has(r);
  if (kind === "click") return CLICK_ROLES.has(r);
  return true;
}

/** Deterministic exact field-name lookup on a snapshot. Never uses coordinates or a model. */
export function matchElementByFieldName(
  observation: ScreenObservation,
  fieldName: string,
  kind: TaughtTaskStep["kind"],
  roleHint?: string,
): ScreenElement | null {
  const wanted = normalizeWords(fieldName);
  if (!wanted) return null;

  const exactByRole = observation.elements.filter(
    (el) => roleFits(kind, el.role) && normalizeWords(el.name) === wanted,
  );
  if (exactByRole.length === 1) return exactByRole[0] ?? null;
  if (exactByRole.length > 1 && roleHint) {
    const hinted = exactByRole.filter((el) => el.role.toLowerCase() === roleHint.toLowerCase());
    if (hinted.length === 1) return hinted[0] ?? null;
  }
  if (exactByRole.length > 1) return exactByRole[0] ?? null;

  // Fallback only to an exact-name match across any interactive element if role metadata differed slightly
  // (e.g., a custom ARIA button or combobox), never a partial/positional match.
  const exactAny = observation.elements.filter((el) => normalizeWords(el.name) === wanted);
  if (exactAny.length === 1) return exactAny[0] ?? null;
  if (exactAny.length > 1 && roleHint) {
    const hinted = exactAny.filter((el) => el.role.toLowerCase() === roleHint.toLowerCase());
    if (hinted.length === 1) return hinted[0] ?? null;
  }
  return null;
}

/** Detects whether a matched snapshot element is disabled or read-only so we refuse cleanly before acting. */
function elementRefusalReason(el: ScreenElement, kind: TaughtTaskStep["kind"]): string | null {
  const attrs = el.line.toLowerCase();
  if (/[[,]\s*disabled\b|\bdisabled=true\b|\baria-disabled="?true"?/i.test(attrs)) {
    return `control "${el.name}" is disabled on this page`;
  }
  if (
    (kind === "fill" || kind === "select" || kind === "check" || kind === "uncheck") &&
    /[[,]\s*readonly\b|\breadonly=true\b|\baria-readonly="?true"?/i.test(attrs)
  ) {
    return `field "${el.name}" is read-only on this page`;
  }
  return null;
}

export interface ReplayTaughtTaskOptions {
  surface: ScreenSurface;
  steps: TaughtTaskStep[];
  /** Non-secret variable values keyed by `inputName`. */
  inputs?: Record<string, string | boolean>;
  /** Ephemeral secret values keyed by `inputName`. Never stored, logged, or returned. */
  secrets?: Record<string, string>;
  /** Optional URL guard (e.g. agent's allowed domains). Returns a refusal string when blocked. */
  checkUrl?: (url: string) => Promise<string | null> | string | null;
  signal?: AbortSignal;
}

export interface ReplayTaughtTaskResult {
  status: TaughtTaskRunStatus;
  submitted: boolean;
  stoppedReason: TaughtTaskStopReason | null;
  stoppedField: string | null;
  stoppedStepIndex: number | null;
  pageReason: string | null;
  summaryLines: TaughtTaskSummaryLine[];
  durationMs: number;
  lastUrl: string | null;
}

function resolveStepInput(
  step: TaughtTaskStep,
  inputs: Record<string, string | boolean>,
  secrets: Record<string, string>,
): { ok: true; value: string | boolean; secret: boolean } | { ok: false; missingField: string } {
  const isSecret = step.secret === true || isSensitiveField(step.field);
  if (isSecret) {
    const key = step.inputName;
    const val = key ? (secrets[key] ?? (typeof inputs[key] === "string" ? inputs[key] : undefined)) : undefined;
    if (typeof val !== "string" || val.length === 0) {
      return { ok: false, missingField: step.field || key || "secret" };
    }
    return { ok: true, value: val, secret: true };
  }
  if (step.inputName) {
    if (
      !Object.hasOwn(inputs, step.inputName) ||
      inputs[step.inputName] === undefined ||
      inputs[step.inputName] === ""
    ) {
      return { ok: false, missingField: step.field || step.inputName };
    }
    return { ok: true, value: inputs[step.inputName] as string | boolean, secret: false };
  }
  return {
    ok: true,
    value: step.value ?? (step.kind === "check" ? true : step.kind === "uncheck" ? false : ""),
    secret: false,
  };
}

/**
 * Replays a taught task step-by-step on `surface` with zero model calls.
 */
export async function replayTaughtTask(opts: ReplayTaughtTaskOptions): Promise<ReplayTaughtTaskResult> {
  const startedAt = Date.now();
  const inputs = opts.inputs ?? {};
  const secrets = opts.secrets ?? {};
  const secretValues: string[] = [];
  for (const v of Object.values(secrets)) {
    if (typeof v === "string" && v.length > 0) secretValues.push(v);
  }
  for (const step of opts.steps) {
    if ((step.secret || isSensitiveField(step.field)) && step.inputName) {
      const maybe = inputs[step.inputName];
      if (typeof maybe === "string" && maybe.length > 0) secretValues.push(maybe);
    }
  }

  const summaryLines: TaughtTaskSummaryLine[] = [];
  let submitted = false;
  let observation: ScreenObservation | null = null;
  let lastUrl: string | null = null;

  const stop = (
    stoppedReason: TaughtTaskStopReason,
    stoppedField: string | null,
    stoppedStepIndex: number,
    pageReason: string | null = null,
  ): ReplayTaughtTaskResult => ({
    status: "stopped",
    submitted,
    stoppedReason,
    stoppedField,
    stoppedStepIndex,
    pageReason: pageReason ? scrubSecretsFromText(pageReason, secretValues) : null,
    summaryLines,
    durationMs: Math.max(0, Date.now() - startedAt),
    lastUrl,
  });

  if (opts.steps.length === 0) {
    return stop("empty_steps", null, 0, "Task has no steps");
  }

  // Pre-validate all required variable and secret inputs BEFORE touching the page so nothing partial is sent.
  for (let i = 0; i < opts.steps.length; i++) {
    const step = opts.steps[i] as TaughtTaskStep;
    if (step.kind === "fill" || step.kind === "select" || step.kind === "check" || step.kind === "uncheck") {
      const resolved = resolveStepInput(step, inputs, secrets);
      if (!resolved.ok) {
        return stop("missing_input", resolved.missingField, i, `Missing required value for "${resolved.missingField}"`);
      }
    }
  }

  const ensureLook = async (): Promise<ScreenObservation | null> => {
    if (observation) return observation;
    observation = await opts.surface.observe();
    if (observation?.url) lastUrl = observation.url;
    return observation;
  };

  for (let i = 0; i < opts.steps.length; i++) {
    if (opts.signal?.aborted) {
      return stop("page_refused", null, i, "Execution cancelled");
    }
    const step = opts.steps[i] as TaughtTaskStep;

    if (step.kind === "open") {
      const url = step.url?.trim() ?? "";
      if (!url) return stop("page_refused", null, i, "Empty URL");
      const blocked = opts.checkUrl ? await opts.checkUrl(url) : null;
      if (blocked) return stop("domain_blocked", url, i, blocked);
      const res = await opts.surface.perform({ kind: "open", url }, { settle: true });
      if (!res.ok) {
        return stop("page_refused", url, i, res.error || "Page could not be opened");
      }
      observation = res.observation;
      lastUrl = observation?.url ?? url;
      summaryLines.push({ stepIndex: i, kind: "open", field: url, status: "done" });
      continue;
    }

    if (step.kind === "press" && !step.field) {
      const key = step.key?.trim() ?? "";
      if (!key) return stop("page_refused", null, i, "Empty key");
      const res = await opts.surface.perform({ kind: "press", key }, { settle: true });
      if (!res.ok) {
        return stop("page_refused", key, i, res.error || "Page refused key press");
      }
      observation = res.observation;
      if (observation?.url) lastUrl = observation.url;
      const isSub = step.submits === true || /^enter|return$/i.test(key);
      if (isSub) submitted = true;
      summaryLines.push({
        stepIndex: i,
        kind: "press",
        field: key,
        ...(isSub ? { submits: true } : {}),
        status: "done",
      });
      continue;
    }

    const fieldName = step.field?.trim() ?? "";
    const obs = await ensureLook();
    if (!obs) {
      return stop("browser_unavailable", fieldName || null, i, "Could not read the current page");
    }

    const match = matchElementByFieldName(obs, fieldName, step.kind, step.role);
    if (!match) {
      // Field renamed or removed: stop immediately, name the field, never click submit!
      summaryLines.push({
        stepIndex: i,
        kind: step.kind,
        field: fieldName,
        status: "stopped",
        reason: "field_renamed",
      });
      return stop("field_renamed", fieldName, i, `Field "${fieldName}" was not found on the page`);
    }

    const disabledReason = elementRefusalReason(match, step.kind);
    if (disabledReason) {
      summaryLines.push({
        stepIndex: i,
        kind: step.kind,
        field: fieldName,
        status: "stopped",
        reason: disabledReason,
      });
      return stop("page_refused", fieldName, i, disabledReason);
    }

    if (step.kind === "fill") {
      const resolved = resolveStepInput(step, inputs, secrets);
      if (!resolved.ok) {
        return stop("missing_input", resolved.missingField, i, `Missing value for "${resolved.missingField}"`);
      }
      const textValue = String(resolved.value);
      const res = await opts.surface.perform(
        { kind: "fill", at: { ref: match.ref }, text: textValue },
        { settle: true },
      );
      if (!res.ok) {
        const cleanError = scrubSecretsFromText(res.error || "Page refused input", secretValues);
        summaryLines.push({
          stepIndex: i,
          kind: "fill",
          field: fieldName,
          value: resolved.secret ? MASKED_SECRET : textValue,
          masked: resolved.secret,
          status: "stopped",
          reason: cleanError,
        });
        return stop("page_refused", fieldName, i, cleanError);
      }
      observation = res.observation;
      if (observation?.url) lastUrl = observation.url;
      summaryLines.push({
        stepIndex: i,
        kind: "fill",
        field: fieldName,
        value: resolved.secret ? MASKED_SECRET : textValue,
        masked: resolved.secret,
        status: "done",
      });
      continue;
    }

    if (step.kind === "select") {
      const resolved = resolveStepInput(step, inputs, secrets);
      if (!resolved.ok) {
        return stop("missing_input", resolved.missingField, i, `Missing value for "${resolved.missingField}"`);
      }
      const choice = String(resolved.value);
      const res = await opts.surface.perform(
        { kind: "select", at: { ref: match.ref }, value: choice },
        { settle: true },
      );
      if (!res.ok) {
        const cleanError = scrubSecretsFromText(res.error || "Page refused selection", secretValues);
        summaryLines.push({
          stepIndex: i,
          kind: "select",
          field: fieldName,
          value: choice,
          status: "stopped",
          reason: cleanError,
        });
        return stop("page_refused", fieldName, i, cleanError);
      }
      observation = res.observation;
      if (observation?.url) lastUrl = observation.url;
      summaryLines.push({ stepIndex: i, kind: "select", field: fieldName, value: choice, status: "done" });
      continue;
    }

    if (step.kind === "check" || step.kind === "uncheck") {
      const resolved = resolveStepInput(step, inputs, secrets);
      if (!resolved.ok) {
        return stop("missing_input", resolved.missingField, i, `Missing value for "${resolved.missingField}"`);
      }
      const wantChecked =
        typeof resolved.value === "boolean"
          ? resolved.value
          : !["false", "0", "no", "nao", "não", ""].includes(String(resolved.value).trim().toLowerCase());
      const actionKind = wantChecked ? "check" : "uncheck";
      const res = await opts.surface.perform({ kind: actionKind, at: { ref: match.ref } }, { settle: true });
      if (!res.ok) {
        const cleanError = scrubSecretsFromText(res.error || "Page refused toggle", secretValues);
        summaryLines.push({
          stepIndex: i,
          kind: actionKind,
          field: fieldName,
          status: "stopped",
          reason: cleanError,
        });
        return stop("page_refused", fieldName, i, cleanError);
      }
      observation = res.observation;
      if (observation?.url) lastUrl = observation.url;
      summaryLines.push({
        stepIndex: i,
        kind: actionKind,
        field: fieldName,
        value: wantChecked ? "Sim" : "Não",
        status: "done",
      });
      continue;
    }

    if (step.kind === "click") {
      const isSub = step.submits === true || (step.submits !== false && isSubmitLabel(fieldName));
      const res = await opts.surface.perform({ kind: "click", at: { ref: match.ref } }, { settle: true });
      if (!res.ok) {
        const cleanError = scrubSecretsFromText(res.error || "Page refused click", secretValues);
        summaryLines.push({
          stepIndex: i,
          kind: "click",
          field: fieldName,
          ...(isSub ? { submits: true } : {}),
          status: "stopped",
          reason: cleanError,
        });
        return stop("page_refused", fieldName, i, cleanError);
      }
      if (isSub) submitted = true;
      observation = res.observation;
      if (observation?.url) lastUrl = observation.url;
      summaryLines.push({
        stepIndex: i,
        kind: "click",
        field: fieldName,
        ...(isSub ? { submits: true } : {}),
        status: "done",
      });
      continue;
    }

    if (step.kind === "press" && step.field) {
      const key = step.key?.trim() ?? "";
      const focusRes = await opts.surface.perform({ kind: "click", at: { ref: match.ref } }, { settle: true });
      if (!focusRes.ok) {
        const cleanError = scrubSecretsFromText(focusRes.error || "Page refused focus", secretValues);
        return stop("page_refused", fieldName, i, cleanError);
      }
      const res = await opts.surface.perform({ kind: "press", key }, { settle: true });
      if (!res.ok) {
        const cleanError = scrubSecretsFromText(res.error || "Page refused key press", secretValues);
        return stop("page_refused", fieldName, i, cleanError);
      }
      const isSub = step.submits === true || /^enter|return$/i.test(key);
      if (isSub) submitted = true;
      observation = res.observation;
      if (observation?.url) lastUrl = observation.url;
      summaryLines.push({
        stepIndex: i,
        kind: "press",
        field: `${fieldName} (${key})`,
        ...(isSub ? { submits: true } : {}),
        status: "done",
      });
    }
  }

  return {
    status: "ok",
    submitted,
    stoppedReason: null,
    stoppedField: null,
    stoppedStepIndex: null,
    pageReason: null,
    summaryLines,
    durationMs: Math.max(0, Date.now() - startedAt),
    lastUrl,
  };
}
