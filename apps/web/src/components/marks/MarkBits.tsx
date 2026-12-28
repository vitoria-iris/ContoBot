import type { MessageMark } from "@contobot/client/lib/marks";
import { Icon } from "@contobot/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { clearMarks, useMarks } from "@/lib/marks";
import { MarkList, markPlace } from "./MarkList";

/** Over the composer: what was pointed at, with its notes, waiting for the send button. */
export function MarkBar({ onDrop }: { onDrop?: () => void }) {
  const { t } = useTranslation();
  const marks = useMarks();
  if (marks.length === 0) return null;
  return (
    <div className="composer-annotations" role="note">
      <div className="composer-quote composer-page">
        <span className="composer-page__lead ac-iconline">
          <Icon name="pin" size={16} />
          <span className="composer-quote__who composer-page__title">{t("marks.count", { count: marks.length })}</span>
        </span>
        <button
          type="button"
          className="composer-reply__close"
          aria-label={t("marks.drop")}
          onClick={() => {
            clearMarks();
            onDrop?.();
          }}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <MarkList marks={marks} />
    </div>
  );
}

/** The line over a message sent with marks: how many, and on opening, where each is and what was written. */
export function MarkRefLine({ marks }: { marks: MessageMark[] }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="msg-page-wrap">
      <div className="msg-page-head">
        <button
          type="button"
          className="msg-page__badge"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <Icon name="pin" size={14} />
          <span>{t("marks.count", { count: marks.length })}</span>
          <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} />
        </button>
      </div>
      {expanded && (
        <ul className="msg-page__pins">
          {marks.map((m) => (
            <li key={m.index} className="msg-page__pin">
              <span className="msg-page__pin-num">#{m.index}</span>
              <div className="msg-page__pin-body">
                {m.note && <span className="msg-page__pin-note">{m.note}</span>}
                <span className="msg-page__pin-el">
                  <code>{markPlace(m)}</code>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
