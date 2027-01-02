import { serverText } from "@contobot/i18n";
import type { AppLocale } from "@contobot/i18n/locale";
import type { ChoiceNote } from "../choice-notes";
import type { AdaptiveCardAttachment } from "./types";

/** What the bot itself says in Teams (`teamsBot.card` of the app's strings). */
export const cardText = (locale: AppLocale, key: string, vars: Record<string, string> = {}) =>
  serverText(locale, `teamsBot.card.${key}`, vars);

export interface QuestionCardInput {
  locale: AppLocale;
  questionId: string;
  agentName: string;
  text: string;
  choices?: string[] | null;
  choiceNotes?: ChoiceNote[] | null;
  why?: string | null;
}

export interface ApprovalCardInput {
  locale: AppLocale;
  approvalId: string;
  agentName: string;
  title: string;
  detail: string;
  tool: string;
  why?: string | null;
}

/**
 * Builds an Adaptive Card v1.4 attachment for an agent question (`ask_user`).
 * Supports both choice buttons (`Action.Submit`) and open-ended text input, plus a Skip action.
 */
export function buildQuestionAdaptiveCard(input: QuestionCardInput): AdaptiveCardAttachment {
  const body: Record<string, unknown>[] = [
    {
      type: "TextBlock",
      text: input.agentName,
      weight: "Bolder",
      size: "Small",
      isSubtle: true,
    },
    {
      type: "TextBlock",
      text: input.text,
      weight: "Bolder",
      size: "Medium",
      wrap: true,
    },
  ];

  if (input.why?.trim()) {
    body.push({
      type: "TextBlock",
      text: input.why.trim(),
      isSubtle: true,
      wrap: true,
      spacing: "Small",
    });
  }

  const notesByChoice = new Map((input.choiceNotes ?? []).map((n) => [n.choice, n]));
  const choices = input.choices?.filter((c) => c.trim().length > 0) ?? [];

  if (choices.length > 0 && notesByChoice.size > 0) {
    const facts = choices
      .map((choice) => {
        const note = notesByChoice.get(choice);
        if (!note?.consequence && !note?.recommended) return null;
        return {
          title: note.recommended ? `${choice} ★` : choice,
          value: note.consequence ?? "",
        };
      })
      .filter((f): f is { title: string; value: string } => f !== null);
    if (facts.length > 0) {
      body.push({ type: "FactSet", facts, spacing: "Small" });
    }
  }

  const actions: Record<string, unknown>[] = [];
  if (choices.length > 0) {
    for (const choice of choices) {
      const recommended = notesByChoice.get(choice)?.recommended === true;
      actions.push({
        type: "Action.Submit",
        title: choice,
        ...(recommended ? { style: "positive" } : {}),
        data: {
          contobotAction: "question_answer",
          questionId: input.questionId,
          choice,
        },
      });
    }
  } else {
    body.push({
      type: "Input.Text",
      id: "answerText",
      placeholder: cardText(input.locale, "answerPlaceholder"),
      isMultiline: true,
    });
    actions.push({
      type: "Action.Submit",
      title: cardText(input.locale, "answer"),
      style: "positive",
      data: {
        contobotAction: "question_answer",
        questionId: input.questionId,
      },
    });
  }

  actions.push({
    type: "Action.Submit",
    title: cardText(input.locale, "skip"),
    data: {
      contobotAction: "question_dismiss",
      questionId: input.questionId,
    },
  });

  return {
    contentType: "application/vnd.microsoft.card.adaptive",
    content: {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
      type: "AdaptiveCard",
      version: "1.4",
      body,
      actions,
    },
  };
}

/**
 * Builds an Adaptive Card v1.4 attachment for an agent approval request.
 * Shows the requested action, details, reason (`why`), an optional note input, and Approve / Refuse buttons.
 */
export function buildApprovalAdaptiveCard(input: ApprovalCardInput): AdaptiveCardAttachment {
  const body: Record<string, unknown>[] = [
    {
      type: "TextBlock",
      text: `${input.agentName} · ${cardText(input.locale, "approvalNeeded")}`,
      weight: "Bolder",
      size: "Small",
      isSubtle: true,
    },
    {
      type: "TextBlock",
      text: input.title,
      weight: "Bolder",
      size: "Medium",
      wrap: true,
    },
  ];

  if (input.detail.trim()) {
    body.push({
      type: "TextBlock",
      text: input.detail.trim().slice(0, 600),
      wrap: true,
      spacing: "Small",
    });
  }

  if (input.why?.trim()) {
    body.push({
      type: "TextBlock",
      text: input.why.trim().slice(0, 400),
      isSubtle: true,
      wrap: true,
      spacing: "Small",
    });
  }

  body.push({
    type: "Input.Text",
    id: "reason",
    placeholder: cardText(input.locale, "reasonPlaceholder"),
    isMultiline: false,
  });

  return {
    contentType: "application/vnd.microsoft.card.adaptive",
    content: {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
      type: "AdaptiveCard",
      version: "1.4",
      body,
      actions: [
        {
          type: "Action.Submit",
          title: cardText(input.locale, "approve"),
          style: "positive",
          data: {
            contobotAction: "approval_decide",
            approvalId: input.approvalId,
            decision: "approve",
          },
        },
        {
          type: "Action.Submit",
          title: cardText(input.locale, "refuse"),
          style: "destructive",
          data: {
            contobotAction: "approval_decide",
            approvalId: input.approvalId,
            decision: "refuse",
          },
        },
      ],
    },
  };
}

/** Replaces interactive buttons once a question or approval is resolved in Teams or ContoBot. */
export function buildResolvedAdaptiveCard(input: {
  agentName: string;
  title: string;
  statusLine: string;
}): AdaptiveCardAttachment {
  return {
    contentType: "application/vnd.microsoft.card.adaptive",
    content: {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
      type: "AdaptiveCard",
      version: "1.4",
      body: [
        {
          type: "TextBlock",
          text: input.agentName,
          weight: "Bolder",
          size: "Small",
          isSubtle: true,
        },
        {
          type: "TextBlock",
          text: input.title,
          weight: "Bolder",
          size: "Medium",
          wrap: true,
        },
        {
          type: "TextBlock",
          text: input.statusLine,
          isSubtle: true,
          wrap: true,
          spacing: "Small",
        },
      ],
    },
  };
}
