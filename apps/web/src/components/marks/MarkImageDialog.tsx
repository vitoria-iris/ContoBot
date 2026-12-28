import { MAX_MARKS } from "@contobot/client/lib/marks";
import { Button, Dialog, DialogBody, DialogFooter, Spinner } from "@contobot/ui";
import { type KeyboardEvent, type MouseEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { addMark, updateMark, useMarks } from "@/lib/marks";
import { MarkList } from "./MarkList";

/** How far one arrow key moves a pin, as a share of the picture; Shift moves it five times as far. */
const NUDGE = 0.01;
const STEPS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Points on a picture (docs/adr/doug-0087-browser-annotation-mode.md): a click places a numbered pin and its note field
 * under the picture, arrows move a focused pin. Closing keeps them for the next message; nothing is sent from here.
 */
export function MarkImageDialog({
  artifactId,
  version,
  name,
  onClose,
}: {
  artifactId: string;
  version: number;
  name: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const all = useMarks();
  const here = all.filter((m) => m.kind === "image" && m.artifactId === artifactId && m.version === version);
  const picture = useRef<HTMLImageElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [focusId, setFocusId] = useState<string | null>(null);
  const full = all.length >= MAX_MARKS;

  const place = (x: number, y: number) => {
    const img = picture.current;
    if (!img || state !== "ready") return;
    setFocusId(addMark({ kind: "image", artifactId, version, name, x: clamp(x), y: clamp(y), picture: img }));
  };
  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // Enter or Space on the picture: no pointer to read, the pin starts in the middle for the arrows to move.
    if (e.detail === 0 || !r.width || !r.height) place(0.5, 0.5);
    else place((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  };
  const nudge = (id: string, x: number, y: number) => (e: KeyboardEvent) => {
    const step = STEPS[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const by = e.shiftKey ? NUDGE * 5 : NUDGE;
    updateMark(id, { x: clamp(x + step[0] * by), y: clamp(y + step[1] * by) });
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("marks.imageTitle")}
      closeLabel={t("common.close")}
      width={920}
      className="mark-dialog"
    >
      <DialogBody>
        <p className="small muted">{full ? t("marks.full", { max: MAX_MARKS }) : t("marks.imageHint")}</p>
        <div className="mark-picture">
          <div className="mark-picture__frame">
            <button type="button" className="mark-picture__target" onClick={onClick} disabled={full}>
              <img
                ref={picture}
                src={api.artifacts.pictureUrl(org.id, artifactId, { version, size: "view" })}
                alt={t("marks.pictureAlt", { name })}
                draggable={false}
                onLoad={() => setState("ready")}
                onError={() => setState("failed")}
              />
            </button>
            {here.map((m) =>
              m.kind === "image" ? (
                <button
                  key={m.id}
                  type="button"
                  className="mark-pin"
                  style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }}
                  aria-label={t("marks.pin", { index: m.index })}
                  onClick={() => setFocusId(m.id)}
                  onKeyDown={nudge(m.id, m.x, m.y)}
                >
                  {m.index}
                </button>
              ) : null,
            )}
          </div>
          {state === "loading" && <Spinner />}
          {state === "failed" && <p className="small muted">{t("files.previewFailed")}</p>}
        </div>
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
