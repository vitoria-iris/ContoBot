import type { TaughtTaskInput, TaughtTaskStep } from "@contobot/client";
import type { PageAnnotation } from "@contobot/client/lib/page-ref";

export interface RecordedStepDraft {
  id: string;
  kind: TaughtTaskStep["kind"];
  url?: string;
  field?: string;
  role?: string;
  value?: string | boolean;
  variable: boolean;
  inputName?: string;
  secret?: true;
  key?: string;
  submits?: boolean;
}

export interface ActiveRecordedField {
  stepId: string;
  field: string;
  role?: string;
  kind: "fill" | "select";
  secret: boolean;
}

const SENSITIVE_FIELD_RE =
  /(pass(word|wd)?|senha|secret|segredo|token|api[_ -]?key|chave\s*(privada|secreta|de\s*api)?|cvv|cvc|cid|card\s*(number|num|no)?|n[uú]mero\s*do\s*cart[aã]o|cart[aã]o(\s*de\s*cr[eé]dito|\s*de\s*d[eé]bito)?|credit\s*card|debit\s*card|security\s*code|c[oó]digo\s*de\s*seguran[cç]a|pin\b|one[- ]?time[- ]?code|otp\b|2fa\b|mfa\b)/i;

const SUBMIT_LABEL_RE =
  /\b(submit|enviar|send|salvar|save|confirmar|confirm|pagar|pay|publicar|publish|concluir|finalizar|finish|place\s+order|complete\s+order|criar\s+conta|create\s+account|entrar|sign\s+in|log\s+in)\b/i;

export function normalizeTaskSlug(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function fieldToInputName(field: string): string {
  return (
    field
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "campo"
  );
}

export function isSensitiveClientField(field?: string, inputType?: string, sensitiveFlag?: boolean): boolean {
  if (sensitiveFlag) return true;
  const type = (inputType ?? "").toLowerCase();
  if (type === "password" || type === "hidden") return true;
  return Boolean(field && SENSITIVE_FIELD_RE.test(field));
}

export function looksLikeCardClient(value: string): boolean {
  const trimmed = value.trim();
  if (!/^[\d\s-]{13,25}$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

let seq = 0;
const nextId = () => `step-${Date.now()}-${++seq}`;

export function recordOpenStep(steps: RecordedStepDraft[], url: string): RecordedStepDraft[] {
  const clean = url.trim();
  if (!clean) return steps;
  const last = steps.at(-1);
  if (last?.kind === "open" && last.url === clean) return steps;
  return [...steps, { id: nextId(), kind: "open", url: clean, variable: false }];
}

type InspectedElement = Omit<PageAnnotation, "index" | "note">;

/**
 * Translates an inspected DOM element clicked by the person into a field-name-based step
 * (never coordinates) and returns the active editable field if it accepts typing.
 */
export function recordElementInteraction(
  steps: RecordedStepDraft[],
  el: InspectedElement,
): { steps: RecordedStepDraft[]; activeField: ActiveRecordedField | null } {
  const tag = (el.tag || "").toLowerCase();
  const inputType = (el.inputType || "").toLowerCase();
  const role = (el.role || "").toLowerCase();
  const label = (el.fieldName || el.accessibleName || el.text || el.id || "").trim();
  if (!label) return { steps, activeField: null };

  // Checkboxes, radios and switches
  if (
    (tag === "input" && (inputType === "checkbox" || inputType === "radio")) ||
    role === "checkbox" ||
    role === "radio" ||
    role === "switch"
  ) {
    // Clicking toggles the observed state.
    const nextChecked = el.checked === undefined ? true : !el.checked;
    return {
      steps: [
        ...steps,
        {
          id: nextId(),
          kind: nextChecked ? "check" : "uncheck",
          field: label,
          role: role || (inputType === "radio" ? "radio" : "checkbox"),
          value: nextChecked,
          variable: false,
        },
      ],
      activeField: null,
    };
  }

  // Buttons, links, submit inputs, tabs
  const isButton =
    tag === "button" ||
    tag === "a" ||
    (tag === "input" && (inputType === "submit" || inputType === "button" || inputType === "reset")) ||
    role === "button" ||
    role === "link" ||
    role === "tab" ||
    role === "menuitem";
  if (isButton) {
    const submits = el.isSubmit === true || SUBMIT_LABEL_RE.test(label);
    return {
      steps: [
        ...steps,
        {
          id: nextId(),
          kind: "click",
          field: label,
          role: role || (tag === "a" ? "link" : "button"),
          variable: false,
          ...(submits ? { submits: true } : {}),
        },
      ],
      activeField: null,
    };
  }

  // Selects / comboboxes
  if (tag === "select" || role === "combobox" || role === "listbox") {
    const id = nextId();
    return {
      steps: [
        ...steps,
        {
          id,
          kind: "select",
          field: label,
          role: role || "combobox",
          value: "",
          variable: false,
        },
      ],
      activeField: { stepId: id, field: label, role: role || "combobox", kind: "select", secret: false },
    };
  }

  // Text inputs and textareas
  if (tag === "input" || tag === "textarea" || role === "textbox" || role === "searchbox" || role === "spinbutton") {
    const secret = isSensitiveClientField(label, inputType, el.sensitive);
    const last = steps.at(-1);
    if (last && last.kind === "fill" && last.field === label) {
      return {
        steps,
        activeField: {
          stepId: last.id,
          field: label,
          role: role || "textbox",
          kind: "fill",
          secret: Boolean(last.secret || secret),
        },
      };
    }
    const id = nextId();
    const draft: RecordedStepDraft = secret
      ? {
          id,
          kind: "fill",
          field: label,
          role: role || "textbox",
          variable: true,
          inputName: fieldToInputName(label),
          secret: true,
        }
      : {
          id,
          kind: "fill",
          field: label,
          role: role || "textbox",
          value: "",
          variable: false,
        };
    return {
      steps: [...steps, draft],
      activeField: { stepId: id, field: label, role: role || "textbox", kind: "fill", secret },
    };
  }

  // Fallback for clickable custom controls with an accessible name
  return {
    steps: [
      ...steps,
      {
        id: nextId(),
        kind: "click",
        field: label,
        ...(role ? { role } : {}),
        variable: false,
        ...(el.isSubmit || SUBMIT_LABEL_RE.test(label) ? { submits: true } : {}),
      },
    ],
    activeField: null,
  };
}

/**
 * Records a key press while an editable field is focused.
 * Secret fields NEVER accumulate keystrokes into state.
 * Enter is recorded as an explicit submit press step, strictly separate from filling.
 */
export function recordKeyOnActiveField(
  steps: RecordedStepDraft[],
  activeField: ActiveRecordedField | null,
  key: string,
): RecordedStepDraft[] {
  if (!activeField) return steps;
  if (key === "Enter") {
    return [
      ...steps,
      {
        id: nextId(),
        kind: "press",
        key: "Enter",
        field: activeField.field,
        variable: false,
        submits: true,
      },
    ];
  }
  if (activeField.secret) {
    // Never capture or hold secret keystrokes in client memory.
    return steps;
  }
  if (key === "Backspace") {
    return steps.map((s) => {
      if (s.id !== activeField.stepId || s.secret || typeof s.value !== "string") return s;
      return { ...s, value: s.value.slice(0, -1) };
    });
  }
  if (key.length !== 1) return steps;
  return steps.map((s) => {
    if (s.id !== activeField.stepId || s.secret) return s;
    const nextVal = `${typeof s.value === "string" ? s.value : ""}${key}`;
    if (looksLikeCardClient(nextVal)) {
      // Wipe immediately if a credit card number is typed into an unlabelled field.
      return {
        id: s.id,
        kind: "fill",
        field: s.field,
        role: s.role,
        variable: true,
        inputName: s.inputName || fieldToInputName(s.field || "cartao"),
        secret: true,
      };
    }
    return { ...s, value: nextVal };
  });
}

/** Records pasted text into the active field, never retaining secrets or card numbers. */
export function recordPasteOnActiveField(
  steps: RecordedStepDraft[],
  activeField: ActiveRecordedField | null,
  text: string,
): RecordedStepDraft[] {
  if (!activeField || !text) return steps;
  if (activeField.secret) return steps;
  return steps.map((s) => {
    if (s.id !== activeField.stepId || s.secret) return s;
    const nextVal = `${typeof s.value === "string" ? s.value : ""}${text}`;
    if (looksLikeCardClient(nextVal)) {
      return {
        id: s.id,
        kind: "fill",
        field: s.field,
        role: s.role,
        variable: true,
        inputName: s.inputName || fieldToInputName(s.field || "cartao"),
        secret: true,
      };
    }
    return { ...s, value: nextVal };
  });
}

/** Converts UI draft steps into a sanitized payload for `POST /taught-tasks`. */
export function draftsToSavePayload(drafts: RecordedStepDraft[]): {
  steps: TaughtTaskStep[];
  inputs: TaughtTaskInput[];
} {
  const usedNames = new Set<string>();
  const inputs: TaughtTaskInput[] = [];
  const steps: TaughtTaskStep[] = [];

  for (const d of drafts) {
    if (d.kind === "open") {
      if (d.url?.trim()) steps.push({ kind: "open", url: d.url.trim() });
      continue;
    }
    if (d.kind === "press") {
      if (d.key) {
        steps.push({
          kind: "press",
          key: d.key,
          ...(d.field ? { field: d.field } : {}),
          ...(d.submits ? { submits: true } : {}),
        });
      }
      continue;
    }
    const field = d.field?.trim();
    if (!field) continue;

    if (d.kind === "click") {
      steps.push({
        kind: "click",
        field,
        ...(d.role ? { role: d.role } : {}),
        ...(d.submits ? { submits: true } : {}),
      });
      continue;
    }

    const isSecret =
      d.secret === true ||
      isSensitiveClientField(field) ||
      (typeof d.value === "string" && looksLikeCardClient(d.value));

    if (isSecret) {
      let key = d.inputName?.trim() || fieldToInputName(field);
      let n = 2;
      while (usedNames.has(key)) key = `${fieldToInputName(field)}_${n++}`;
      usedNames.add(key);
      inputs.push({ name: key, label: field, kind: "secret", required: true });
      steps.push({
        kind: "fill",
        field,
        ...(d.role ? { role: d.role } : {}),
        inputName: key,
        secret: true,
      });
      continue;
    }

    if (d.variable) {
      let key = d.inputName?.trim() || fieldToInputName(field);
      let n = 2;
      while (usedNames.has(key)) key = `${fieldToInputName(field)}_${n++}`;
      usedNames.add(key);
      const kind: TaughtTaskInput["kind"] =
        d.kind === "select" ? "select" : d.kind === "check" || d.kind === "uncheck" ? "boolean" : "text";
      inputs.push({
        name: key,
        label: field,
        kind,
        required: kind !== "boolean",
        ...(typeof d.value === "string" && d.value.trim() ? { defaultValue: d.value.trim() } : {}),
      });
      steps.push({
        kind: d.kind,
        field,
        ...(d.role ? { role: d.role } : {}),
        inputName: key,
      });
      continue;
    }

    steps.push({
      kind: d.kind,
      field,
      ...(d.role ? { role: d.role } : {}),
      value: d.value ?? (d.kind === "check" ? true : d.kind === "uncheck" ? false : ""),
    });
  }

  return { steps, inputs };
}
