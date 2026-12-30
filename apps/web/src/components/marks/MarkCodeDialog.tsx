import { codeHighlighter } from "@contobot/client/lib/code";
import { MAX_MARKS } from "@contobot/client/lib/marks";
import { Button, Dialog, DialogBody, DialogFooter } from "@contobot/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { addMark, useMarks } from "@/lib/marks";
import { MarkList } from "./MarkList";

/** A line that can be pointed at: its number as the person reads it, and its text. */
export interface MarkableLine {
  n: number;
  text: string;
}

/** Past this many lines the rest is left out, so a huge file stays quick to point in. */
const MAX_LINES = 2000;

export const linesOf = (text: string): MarkableLine[] => text.split("\n").map((line, i) => ({ n: i + 1, text: line }));

/**
 * Points at lines of code (docs/adr/doug-0087-browser-annotation-mode.md): a press on a line numbers it and opens its
 * note field under the code. Closing keeps them for the next message; nothing is sent from here.
 */
export function MarkCodeDialog({
  source,
  lang,
  lines,
  onClose,
}: {
  source: string;
  lang: string;
  lines: MarkableLine[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const all = useMarks();
  const [focusId, setFocusId] = useState<string | null>(null);
  const full = all.length >= MAX_MARKS;
  const shown = useMemo(() => {
    const highlight = codeHighlighter(lang);
    return lines.slice(0, MAX_LINES).map((l) => ({ ...l, tokens: highlight(l.text) }));
  }, [lang, lines]);
  const here = all.filter((m) => m.kind === "code" && m.source === source);
  const pinned = new Map(here.flatMap((m) => (m.kind === "code" ? [[`${m.line}:${m.text}`, m]] : [])));

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("marks.codeTitle", { name: source })}
      closeLabel={t("common.close")}
      width={920}
      className="mark-dialog"
    >
      <DialogBody>
        <p className="small muted">{full ? t("marks.full", { max: MAX_MARKS }) : t("marks.codeHint")}</p>
        <ol className="mark-code">
          {shown.map((l, i) => {
            const mark = pinned.get(`${l.n}:${l.text.slice(0, 500)}`);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one text, in order
              <li key={i}>
                <button
                  type="button"
                  className="mark-code__line"
                  data-marked={mark ? "true" : undefined}
                  aria-label={t("marks.line", { line: l.n, text: l.text.trim().slice(0, 80) })}
                  disabled={full && !mark}
                  onClick={() =>
                    setFocusId(
                      mark ? mark.id : addMark({ kind: "code", source, line: l.n, text: l.text.slice(0, 500) }),
                    )
                  }
                >
                  <span className="mark-code__pin" aria-hidden="true">
                    {mark && <span className="mark-code__badge">#{mark.index}</span>}
                  </span>
                  <span className="mark-code__n" aria-hidden="true">
                    {l.n}
                  </span>
                  <code>
                    {l.tokens.map((tok, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the tokens of one line, in order
                      <span key={j} className={tok.kind === "plain" ? undefined : `code-tok code-tok--${tok.kind}`}>
                        {tok.text}
                      </span>
                    ))}
                  </code>
                </button>
              </li>
            );
          })}
        </ol>
        {lines.length > MAX_LINES && <p className="small muted">{t("marks.cut", { max: MAX_LINES })}</p>}
        <MarkList marks={here} focusId={focusId} />
      </DialogBody>
      <DialogFooter>
        <Button variant="primary" onClick={onClose}>
          {t("marks.done")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
