import { highlightsOf, type NewsChange, type NewsRelease, releaseDay } from "@contobot/client/lib/changelog";
import { Button, Chip, Dialog, DialogBody, DialogFooter, Icon, Mascote } from "@contobot/ui";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useWebNews } from "./open-news";
import "./news.css";

/**
 * Novidades (docs/adr/doug-0166-novidades.md): one version at a time, newest first, each with its few changes said in
 * the reader's words. "Ver as notas completas" lists every version in the same window, fixes included, with a way to
 * each page. The left and right arrows go from version to version.
 */
export function NewsDialog({ orgId, onClose }: { orgId: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { releases } = useWebNews(orgId);
  const [at, setAt] = useState(0);
  const [all, setAll] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const last = releases.length - 1;
  const release = releases[at];
  const named = (r: NewsRelease) =>
    `${t("news.version", { version: r.version })} · ${releaseDay(r.date, i18n.language)}`;

  useEffect(() => {
    if (all) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === "ArrowRight") setAt((n) => Math.min(n + 1, last));
      else if (e.key === "ArrowLeft") setAt((n) => Math.max(n - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [all, last]);

  // The button pressed goes away with its view: the focus moves to what took its place.
  const show = (full: boolean) => {
    setAll(full);
    requestAnimationFrame(() => body.current?.focus());
  };
  const visit = (where: string) => {
    onClose();
    void navigate({ to: `/org/${orgId}${where}` } as never);
  };
  if (!release) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={all ? t("news.allTitle") : t("news.title")}
      subtitle={all ? "" : named(release)}
      closeLabel={t("common.close")}
      width={560}
      className="news"
      leading={<Mascote forma="arco-iris" tamanho={40} />}
    >
      <DialogBody
        key={all ? "all" : release.version}
        ref={body}
        className="news__body"
        tabIndex={-1}
        role="group"
        aria-label={all ? t("news.allTitle") : named(release)}
      >
        {all ? (
          releases.map((r) => (
            <section key={r.version} className="news__release">
              <h3 className="news__version">{named(r)}</h3>
              <Changes changes={r.changes} onVisit={visit} />
            </section>
          ))
        ) : (
          <Changes changes={highlightsOf(release)} />
        )}
      </DialogBody>
      {all ? (
        <DialogFooter bar>
          <Button onClick={() => show(false)}>{t("common.back")}</Button>
        </DialogFooter>
      ) : (
        <DialogFooter
          bar
          note={
            <Button variant="link" onClick={() => show(true)}>
              {t("news.all")}
            </Button>
          }
        >
          {last > 0 && (
            <span className="news__pages">
              <Button
                variant="ghost"
                iconOnly
                icon="chevronLeft"
                aria-label={t("news.newer")}
                aria-disabled={at === 0}
                onClick={() => setAt((n) => Math.max(n - 1, 0))}
              />
              <span className="news__page">{t("news.page", { page: at + 1, total: releases.length })}</span>
              <Button
                variant="ghost"
                iconOnly
                icon="chevronRight"
                aria-label={t("news.older")}
                aria-disabled={at === last}
                onClick={() => setAt((n) => Math.min(n + 1, last))}
              />
            </span>
          )}
          <Button variant="primary" onClick={() => (at < last ? setAt(at + 1) : onClose())}>
            {at < last ? t("news.next") : t("news.done")}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}

function Changes({ changes, onVisit }: { changes: readonly NewsChange[]; onVisit?: (where: string) => void }) {
  const { t } = useTranslation();
  return (
    <ul className="news__list">
      {changes.map(({ id, kind, where }) => (
        <li key={id} className="news__change">
          <p className="news__title">
            <Chip className="news__kind" tone={kind === "new" ? "info" : "neutral"}>
              {t(`news.kinds.${kind}`)}
            </Chip>{" "}
            <b>{t(`news.changes.${id}.title`)}</b>
          </p>
          <p className="news__text">{t(`news.changes.${id}.body`)}</p>
          {onVisit && where && (
            <Button
              size="sm"
              variant="link"
              className="news__open"
              aria-label={`${t("news.open")}: ${t(`news.changes.${id}.title`)}`}
              onClick={() => onVisit(where)}
            >
              {t("news.open")}
              <Icon name="chevronRight" size={14} />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
