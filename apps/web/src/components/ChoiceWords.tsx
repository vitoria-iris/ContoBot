import type { ChoiceRow } from "@contobot/client/lib/agent-questions";
import { Chip } from "@contobot/ui";
import { useTranslation } from "react-i18next";
import "./choice-words.css";

/** A choice's own words, with the agent's quiet "Recomendada" after them: a word, never a color alone. */
export function ChoiceWords({ row, className }: { row: ChoiceRow; className?: string }) {
  const { t } = useTranslation();
  if (!row.recommended) return <span className={className}>{row.label}</span>;
  return (
    <span className={className}>
      <span className="choice-label">{row.label}</span> <Chip className="choice-mark">{t("question.recommended")}</Chip>
    </span>
  );
}

/** What a choice leads to, under its words; nothing for a choice alone. */
export function ChoiceConsequence({ row }: { row: ChoiceRow }) {
  return row.consequence ? <span className="choice-note">{row.consequence}</span> : null;
}

/** A choice read back from its button, as the dock above the composer offers it again (`AskDock`). */
export function choiceOnButton(button: HTMLElement, words: Element): ChoiceRow {
  const consequence = button.querySelector(".choice-note")?.textContent;
  return {
    label: (words.querySelector(".choice-label") ?? words).textContent?.trim() ?? "",
    ...(consequence ? { consequence } : {}),
    ...(words.querySelector(".choice-mark") ? { recommended: true as const } : {}),
  };
}
