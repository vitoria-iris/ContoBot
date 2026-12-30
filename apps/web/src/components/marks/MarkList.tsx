import { Icon } from "@contobot/ui";
import { useTranslation } from "react-i18next";
import { type PendingMark, removeMark, updateMark } from "@/lib/marks";
import "./marks.css";

/** What a mark is on, in a few words: the file and nothing else for a picture, `file:line` for code. */
export function markPlace(mark: { kind: "image"; name: string } | { kind: "code"; source: string; line: number }) {
  return mark.kind === "image" ? mark.name : `${mark.source}:${mark.line}`;
}

/** The pins with their notes, one row each: the same list in the dialog that places them and over the composer. */
export function MarkList({ marks, focusId }: { marks: readonly PendingMark[]; focusId?: string | null }) {
  const { t } = useTranslation();
  if (marks.length === 0) return null;
  return (
    <ul className="composer-pins" aria-label={t("marks.list")}>
      {marks.map((m) => (
        <li key={m.id} className="composer-pin mark-row">
          <span className="composer-pin__badge" aria-hidden="true">
            #{m.index}
          </span>
          <span className="composer-pin__meta" title={markPlace(m)}>
            {markPlace(m)}
          </span>
          <input
            type="text"
            className="composer-pin__input"
            // The pin just placed takes the words at once.
            ref={(el) => {
              if (el && focusId === m.id && !el.dataset.focused) {
                el.dataset.focused = "true";
                el.focus();
              }
            }}
            value={m.note}
            maxLength={1000}
            placeholder={t("marks.notePlaceholder")}
            aria-label={t("marks.noteLabel", { index: m.index })}
            onChange={(e) => updateMark(m.id, { note: e.target.value })}
            // Enter ends the note and nothing else: only the send button sends.
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
          <button
            type="button"
            className="composer-pin__remove"
            aria-label={t("marks.remove", { index: m.index })}
            onClick={() => removeMark(m.id)}
          >
            <Icon name="close" size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}
