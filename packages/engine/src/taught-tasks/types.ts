import type { schema } from "@contobot/db";
import { ValidationError } from "../errors";

export type TaughtTaskStep = (typeof schema.taughtTasks.$inferSelect)["steps"][number];
export type TaughtTaskInput = (typeof schema.taughtTasks.$inferSelect)["inputs"][number];
export type TaughtTaskSummaryLine = (typeof schema.taughtTaskRuns.$inferSelect)["summaryLines"][number];

export type TaughtTaskRunStatus = "ok" | "stopped" | "failed";
export type TaughtTaskStopReason =
  | "field_renamed"
  | "page_refused"
  | "missing_input"
  | "domain_blocked"
  | "browser_unavailable"
  | "empty_steps";

export const MASKED_SECRET = "••••••••";
export const MAX_TAUGHT_TASK_STEPS = 80;
export const MAX_TAUGHT_TASK_NAME = 120;
export const MAX_TAUGHT_TASK_SLUG = 64;
export const MAX_TAUGHT_TASK_DESC = 500;

export interface TaughtTaskView {
  id: string;
  orgId: string;
  slug: string;
  name: string;
  description: string;
  agentId: string;
  startUrl: string | null;
  steps: TaughtTaskStep[];
  inputs: TaughtTaskInput[];
  createdByUserId: string | null;
  useCount: number;
  lastRunAt: string | null;
  lastRunStatus: TaughtTaskRunStatus | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaughtTaskRunView {
  id: string;
  taskId: string;
  slug: string;
  name: string;
  agentId: string;
  triggeredBy: "person" | "agent" | "routine" | "api";
  channelId: string | null;
  messageId: string | null;
  status: TaughtTaskRunStatus;
  submitted: boolean;
  stoppedReason: TaughtTaskStopReason | null;
  stoppedField: string | null;
  stoppedStepIndex: number | null;
  pageReason: string | null;
  summaryLines: TaughtTaskSummaryLine[];
  durationMs: number;
  createdAt: string;
}

/** Sensitive field labels/names (PT/EN): passwords, cards, CVV, PINs, tokens, secrets. */
const SENSITIVE_FIELD_RE =
  /(pass(word|wd)?|senha|secret|segredo|token|api[_ -]?key|chave\s*(privada|secreta|de\s*api)?|cvv|cvc|cid|card\s*(number|num|no)?|n[uú]mero\s*do\s*cart[aã]o|cart[aã]o(\s*de\s*cr[eé]dito|\s*de\s*d[eé]bito)?|credit\s*card|debit\s*card|security\s*code|c[oó]digo\s*de\s*seguran[cç]a|pin\b|one[- ]?time[- ]?code|otp\b|2fa\b|mfa\b)/i;

/** Common form submission labels (PT/EN). */
const SUBMIT_LABEL_RE =
  /\b(submit|enviar|send|salvar|save|confirmar|confirm|pagar|pay|publicar|publish|concluir|finalizar|finish|place\s+order|complete\s+order|criar\s+conta|create\s+account|entrar|sign\s+in|log\s+in)\b/i;

/** Normalize text to a kebab-case slug (a-z, 0-9, hyphens). */
export function normalizeTaughtTaskSlug(raw: string): string {
  const base = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TAUGHT_TASK_SLUG);
  return base;
}

/** Derive a stable input parameter key from a field label. */
export function inputKeyFromField(field: string, used: Set<string>): string {
  const base =
    field
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "campo";
  let key = base;
  let n = 2;
  while (used.has(key)) {
    key = `${base}_${n++}`;
  }
  used.add(key);
  return key;
}

/** True when a field label, type or hint indicates a password, payment card or secret. */
export function isSensitiveField(
  field: string | undefined,
  opts?: { inputType?: string; autocomplete?: string },
): boolean {
  const type = (opts?.inputType ?? "").toLowerCase();
  if (type === "password" || type === "hidden") return true;
  const ac = (opts?.autocomplete ?? "").toLowerCase();
  if (ac.includes("password") || ac.includes("cc-") || ac.includes("one-time-code")) return true;
  if (!field) return false;
  return SENSITIVE_FIELD_RE.test(field);
}

/** Luhn check for 13-19 digit sequences so unlabelled credit card numbers never get stored. */
export function looksLikeCardNumber(value: string): boolean {
  const trimmed = value.trim();
  if (!/^[\d\s-]{13,25}$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** True when a button label suggests form submission. */
export function isSubmitLabel(label: string | undefined): boolean {
  return Boolean(label && SUBMIT_LABEL_RE.test(label));
}

/**
 * Strips every secret or card value from steps and inputs before storage.
 * Guarantees:
 * - Every field/click step targets by field name (never coordinates).
 * - Sensitive fields never store a value and are forced to `secret: true` with a secret input parameter.
 * - Filling steps (`fill`, `select`, `check`, `uncheck`) never carry `submits: true`.
 */
export function sanitizeTaughtTaskDefinition(
  rawSteps: TaughtTaskStep[],
  rawInputs?: TaughtTaskInput[],
): { steps: TaughtTaskStep[]; inputs: TaughtTaskInput[] } {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new ValidationError("At least one step is required to save a taught task", "taught_task.empty_steps");
  }
  if (rawSteps.length > MAX_TAUGHT_TASK_STEPS) {
    throw new ValidationError(`At most ${MAX_TAUGHT_TASK_STEPS} steps are allowed`, "taught_task.too_many_steps");
  }

  const inputByName = new Map<string, TaughtTaskInput>();
  for (const inp of rawInputs ?? []) {
    const name = inp.name?.trim();
    if (!name) continue;
    const isSecret = inp.kind === "secret" || isSensitiveField(inp.label || name);
    inputByName.set(name, {
      name,
      label: (inp.label || name).trim().slice(0, 120),
      kind: isSecret ? "secret" : inp.kind,
      required: inp.required !== false,
      ...(!isSecret && typeof inp.defaultValue === "string" && !looksLikeCardNumber(inp.defaultValue)
        ? { defaultValue: inp.defaultValue.slice(0, 500) }
        : {}),
    });
  }

  const usedKeys = new Set<string>(inputByName.keys());
  const cleanSteps: TaughtTaskStep[] = [];

  for (const raw of rawSteps) {
    if (!raw || typeof raw !== "object") continue;
    const kind = raw.kind;
    if (kind === "open") {
      const url = typeof raw.url === "string" ? raw.url.trim().slice(0, 2048) : "";
      if (!url) continue;
      cleanSteps.push({ kind: "open", url });
      continue;
    }

    if (kind === "press") {
      const key = typeof raw.key === "string" ? raw.key.trim().slice(0, 64) : "";
      if (!key) continue;
      const field = typeof raw.field === "string" && raw.field.trim() ? raw.field.trim().slice(0, 200) : undefined;
      cleanSteps.push({
        kind: "press",
        key,
        ...(field ? { field } : {}),
        ...(raw.submits === true ? { submits: true } : {}),
      });
      continue;
    }

    const field = typeof raw.field === "string" ? raw.field.trim().slice(0, 200) : "";
    if (!field) continue;
    const role = typeof raw.role === "string" && raw.role.trim() ? raw.role.trim().slice(0, 64) : undefined;

    if (kind === "click") {
      cleanSteps.push({
        kind: "click",
        field,
        ...(role ? { role } : {}),
        ...(typeof raw.submits === "boolean" ? { submits: raw.submits } : {}),
      });
      continue;
    }

    if (kind === "fill") {
      const strVal = typeof raw.value === "string" ? raw.value : undefined;
      const secret =
        raw.secret === true ||
        isSensitiveField(field) ||
        (strVal !== undefined && looksLikeCardNumber(strVal)) ||
        (raw.inputName ? inputByName.get(raw.inputName)?.kind === "secret" : false);

      if (secret) {
        const inputName = raw.inputName?.trim() || inputKeyFromField(field, usedKeys);
        inputByName.set(inputName, {
          name: inputName,
          label: field,
          kind: "secret",
          required: true,
        });
        // Secret values are NEVER stored on the step or input definition.
        cleanSteps.push({
          kind: "fill",
          field,
          ...(role ? { role } : {}),
          inputName,
          secret: true,
        });
        continue;
      }

      if (raw.inputName?.trim()) {
        const inputName = raw.inputName.trim();
        if (!inputByName.has(inputName)) {
          inputByName.set(inputName, {
            name: inputName,
            label: field,
            kind: "text",
            required: true,
          });
        }
        cleanSteps.push({
          kind: "fill",
          field,
          ...(role ? { role } : {}),
          inputName,
        });
      } else {
        cleanSteps.push({
          kind: "fill",
          field,
          ...(role ? { role } : {}),
          value: (strVal ?? "").slice(0, 4000),
        });
      }
      continue;
    }

    if (kind === "select") {
      if (raw.inputName?.trim()) {
        const inputName = raw.inputName.trim();
        if (!inputByName.has(inputName)) {
          inputByName.set(inputName, {
            name: inputName,
            label: field,
            kind: "select",
            required: true,
          });
        }
        cleanSteps.push({ kind: "select", field, ...(role ? { role } : {}), inputName });
      } else {
        cleanSteps.push({
          kind: "select",
          field,
          ...(role ? { role } : {}),
          value: typeof raw.value === "string" ? raw.value.slice(0, 500) : "",
        });
      }
      continue;
    }

    if (kind === "check" || kind === "uncheck") {
      if (raw.inputName?.trim()) {
        const inputName = raw.inputName.trim();
        if (!inputByName.has(inputName)) {
          inputByName.set(inputName, {
            name: inputName,
            label: field,
            kind: "boolean",
            required: false,
          });
        }
        cleanSteps.push({ kind, field, ...(role ? { role } : {}), inputName });
      } else {
        cleanSteps.push({
          kind,
          field,
          ...(role ? { role } : {}),
          value: kind === "check",
        });
      }
    }
  }

  if (cleanSteps.length === 0) {
    throw new ValidationError("At least one valid step is required", "taught_task.empty_steps");
  }

  // Only keep inputs that are actually referenced by at least one step.
  const referenced = new Set(cleanSteps.map((s) => s.inputName).filter((x): x is string => Boolean(x)));
  const cleanInputs = [...inputByName.values()].filter((inp) => referenced.has(inp.name));
  return { steps: cleanSteps, inputs: cleanInputs };
}

/** Replaces any secret values inside arbitrary text so errors or logs never leak them. */
export function scrubSecretsFromText(text: string, secrets: Iterable<string>): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 3) continue;
    if (out.includes(s)) out = out.split(s).join(MASKED_SECRET);
  }
  return out;
}

/**
 * Formats a human-readable line-by-line summary of a taught task run for chat/tool output.
 * Secrets are ALWAYS shown as `••••••••` and never appear in plaintext.
 */
export function formatTaughtTaskRunText(input: {
  name: string;
  status: TaughtTaskRunStatus;
  submitted: boolean;
  stoppedReason: TaughtTaskStopReason | null;
  stoppedField: string | null;
  pageReason: string | null;
  summaryLines: TaughtTaskSummaryLine[];
}): string {
  const lines: string[] = [];
  if (input.status === "ok") {
    lines.push(
      input.submitted
        ? `Tarefa "${input.name}" concluída e enviada (sem IA).`
        : `Tarefa "${input.name}" preenchida (sem IA, nada foi enviado).`,
    );
  } else {
    const sentNote = input.submitted ? "Atenção: algo já tinha sido enviado antes deste passo." : "Nada foi enviado.";
    if (input.stoppedReason === "field_renamed" && input.stoppedField) {
      lines.push(
        `Tarefa "${input.name}" parou: o campo "${input.stoppedField}" não foi encontrado (foi renomeado ou removido da página). ${sentNote}`,
      );
    } else if (input.stoppedReason === "page_refused") {
      const target = input.stoppedField ? ` no campo "${input.stoppedField}"` : "";
      const why = input.pageReason ? ` (${input.pageReason})` : "";
      lines.push(`Tarefa "${input.name}" parou porque a página não permitiu o passo${target}${why}. ${sentNote}`);
    } else if (input.stoppedReason === "missing_input" && input.stoppedField) {
      lines.push(`Tarefa "${input.name}" parou: faltou informar o valor de "${input.stoppedField}". ${sentNote}`);
    } else if (input.stoppedReason === "domain_blocked") {
      lines.push(`Tarefa "${input.name}" parou: este site não está liberado para o navegador do agente. ${sentNote}`);
    } else {
      const why = input.pageReason ? `: ${input.pageReason}` : "";
      lines.push(`Tarefa "${input.name}" não pôde continuar${why}. ${sentNote}`);
    }
  }

  for (const row of input.summaryLines) {
    if (row.kind === "open") {
      lines.push(`- Abrir: ${row.field}`);
    } else if (row.kind === "fill" || row.kind === "select") {
      const shown = row.masked ? MASKED_SECRET : (row.value ?? "");
      lines.push(`- ${row.field}: ${shown}`);
    } else if (row.kind === "check" || row.kind === "uncheck") {
      lines.push(`- ${row.field}: ${row.value ?? (row.kind === "check" ? "Sim" : "Não")}`);
    } else if (row.kind === "click") {
      lines.push(row.submits ? `- Enviar: ${row.field}` : `- Clicar: ${row.field}`);
    } else if (row.kind === "press") {
      lines.push(`- Tecla: ${row.field}`);
    }
  }

  return lines.join("\n");
}
