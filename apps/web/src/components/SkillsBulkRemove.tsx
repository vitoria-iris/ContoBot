import type { Skill } from "@contobot/client";
import { useSkillAction } from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import { joinNames } from "@contobot/client/lib/format";
import { Button, Dialog, DialogBody, DialogFooter, Icon, List } from "@contobot/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * The one confirmation for several skills: what goes and who loses each, then the usual removal call for one skill
 * after the other, each said as it happens. Stop leaves the ones not reached as they were. `onRemoved` and `onRefused`
 * are told as each answers, `onEnd` once, with the ones that went.
 */
export function SkillsBulkRemove({
  orgId,
  skills,
  users,
  onCancel,
  onRemoved,
  onRefused,
  onEnd,
}: {
  orgId: string;
  /** What was selected when the confirmation opened, so a row that goes doesn't leave the list being read. */
  skills: Skill[];
  users: Map<string, { id: string; name: string }[]>;
  onCancel: () => void;
  onRemoved: (id: string) => void;
  onRefused: (id: string, message: string) => void;
  onEnd: (removed: Skill[]) => void;
}) {
  const { t, i18n } = useTranslation();
  // Its refusals are said on each skill, so the app's own error toast stays out.
  const action = useSkillAction(orgId, { silent: true });
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [states, setStates] = useState<ReadonlyMap<string, "removing" | "removed" | "refused">>(new Map());
  const stop = useRef(false);
  // Who uses each was read when this opened: a removal empties it as the lists are read again.
  const [used] = useState(() => new Map(skills.map((s) => [s.id, users.get(s.id) ?? []])));
  const anyUsed = [...used.values()].some((u) => u.length > 0);
  const count = skills.length;
  const done = [...states.values()].filter((s) => s !== "removing").length;

  const run = async () => {
    setRunning(true);
    const removed: Skill[] = [];
    for (const skill of skills) {
      if (stop.current) break;
      setStates((m) => new Map(m).set(skill.id, "removing"));
      try {
        await action.mutateAsync({ type: "remove", id: skill.id });
        removed.push(skill);
        setStates((m) => new Map(m).set(skill.id, "removed"));
        onRemoved(skill.id);
      } catch (e) {
        setStates((m) => new Map(m).set(skill.id, "refused"));
        onRefused(skill.id, errorText(t, e, i18n.language));
      }
    }
    onEnd(removed);
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !running && onCancel()}
      title={t("skills.bulk.title", { count })}
      description={t(anyUsed ? "skills.bulk.leadAgents" : "skills.bulk.lead", { count })}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogBody>
        <div className="skill-bulk__items">
          <List aria-label={t("skills.title")}>
            {skills.map((s) => {
              const state = states.get(s.id);
              const who = used.get(s.id) ?? [];
              return (
                <div key={s.id} className="ac-list__row skill-bulk__item">
                  <span className="skill-bulk__words">
                    <span className="skill-bulk__name">{s.name}</span>
                    {who.length > 0 && (
                      <span className="small muted">
                        {t("skills.bulk.usedBy", {
                          names: joinNames(
                            who.map((a) => a.name),
                            t,
                          ),
                        })}
                      </span>
                    )}
                  </span>
                  {state === "removing" && <Icon name="spinner" size={16} label={t("skills.bulk.removing")} />}
                  {state === "removed" && <Icon name="check" size={16} label={t("skills.bulk.removed")} />}
                  {state === "refused" && <Icon name="alert" size={16} label={t("skills.bulk.refused")} />}
                </div>
              );
            })}
          </List>
        </div>
        {running && (
          <p className="small muted tabular" role="status">
            {t("skills.bulk.progress", { done, total: count })}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        {running ? (
          <Button
            disabled={stopping}
            onClick={() => {
              stop.current = true;
              setStopping(true);
            }}
          >
            {t("skills.bulk.stop")}
          </Button>
        ) : (
          <Button onClick={onCancel}>{t("common.cancel")}</Button>
        )}
        <Button variant="danger" disabled={running} loading={running} onClick={run}>
          {t("skills.remove")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
