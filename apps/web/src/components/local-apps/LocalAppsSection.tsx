import type { LocalApp } from "@contobot/client";
import { useLocalApps, useRemoveLocalApp, useRestoreStarterLocalApp, useSaveLocalApp } from "@contobot/client";
import { Button, EmptyState, Icon, SearchField, Segmented, Select, Toolbar } from "@contobot/ui";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { desktopHasLocalApps, type LocalAppInstalledEntry, localAppDesktop } from "@/lib/desktop";
import { useToast } from "@/lib/toast";
import { LocalAppCard } from "./LocalAppCard";
import { useLocalAppError, useLocalAppsWords } from "./words";
import "./local-apps.css";

export type LocalAppsFilter = "all" | "saved" | "samples";
export type LocalAppsSort = "recent" | "name";

const FILTER_OPTIONS: readonly LocalAppsFilter[] = ["all", "saved", "samples"];

/**
 * Searchable, sortable Mini-Apps gallery with grouped sections, Electron desktop integration, and undoable removal.
 */
export function LocalAppsSection({ orgId }: { orgId: string }) {
  const navigate = useNavigate();
  const toast = useToast();
  const w = useLocalAppsWords();
  const say = useLocalAppError();

  const list = useLocalApps(orgId);
  const remove = useRemoveLocalApp(orgId);
  const restoreStarter = useRestoreStarterLocalApp(orgId);
  const save = useSaveLocalApp(orgId);

  const [filter, setFilter] = useState<LocalAppsFilter>("all");
  const [sort, setSort] = useState<LocalAppsSort>("recent");
  const [query, setQuery] = useState("");
  const [installed, setInstalled] = useState<Record<string, LocalAppInstalledEntry>>({});
  const [desktopBusyId, setDesktopBusyId] = useState<string | null>(null);
  const [lastRemoved, setLastRemoved] = useState<LocalApp | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasDesktop = desktopHasLocalApps();

  const refreshInstalled = useCallback(async () => {
    if (!hasDesktop) return;
    try {
      const rows = await localAppDesktop.listInstalled(orgId);
      const next: Record<string, LocalAppInstalledEntry> = {};
      for (const row of rows) next[row.appId] = row;
      setInstalled(next);
    } catch {
      // Non-fatal: desktop bridge may not have any apps installed yet.
    }
  }, [hasDesktop, orgId]);

  useEffect(() => {
    void refreshInstalled();
  }, [refreshInstalled]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const apps = list.data ?? [];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = apps.filter((app) => {
      if (filter === "saved" && app.sample) return false;
      if (filter === "samples" && !app.sample) return false;
      if (!q) return true;
      const haystack =
        `${app.name} ${app.description ?? ""} ${app.agentName ?? ""} ${app.uses.join(" ")}`.toLowerCase();
      return haystack.includes(q);
    });
    if (sort === "name") {
      return [...rows].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    }
    return [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [apps, filter, query, sort]);

  const savedApps = useMemo(() => filtered.filter((app) => !app.sample), [filtered]);
  const sampleApps = useMemo(() => filtered.filter((app) => app.sample), [filtered]);
  const showGrouped = filter === "all" && query.trim() === "";

  const undoRemove = useCallback(
    async (target: LocalApp) => {
      setLastRemoved(null);
      try {
        if (target.sample) {
          await restoreStarter.mutateAsync(target.id);
        } else if (target.artifactId && target.sourceExists) {
          await save.mutateAsync({ artifactId: target.artifactId, name: target.name });
        }
        toast.show(w.restored, "success");
      } catch (error) {
        toast.show(say(error), "error");
      }
    },
    [restoreStarter, save, say, toast, w.restored],
  );

  const handleRemove = async (app: LocalApp) => {
    try {
      await remove.mutateAsync(app.id);
      if (hasDesktop) {
        await localAppDesktop.uninstall(orgId, app.id).catch(() => {});
        const keepIds = apps.filter((item) => item.id !== app.id).map((item) => item.id);
        await localAppDesktop.cleanup(orgId, keepIds).catch(() => {});
        await refreshInstalled();
      }
      const canUndo = app.sample || (Boolean(app.artifactId) && app.sourceExists);
      if (canUndo) {
        setLastRemoved(app);
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setLastRemoved(null), 6000);
        toast.show(w.removed(app.name), "neutral", {
          label: w.undo,
          run: () => void undoRemove(app),
        });
      } else {
        toast.show(w.removed(app.name), "neutral");
      }
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  const handleOpenChat = (app: LocalApp) => {
    if (!app.channelId) return;
    void navigate({
      to: "/org/$orgId/c/$channelId",
      params: { orgId, channelId: app.channelId },
      search: app.threadId ? { thread: app.threadId } : {},
    });
  };

  const handleDesktopAction = async (
    action: "install" | "uninstall" | "addDesktop" | "removeDesktop",
    app: LocalApp,
  ) => {
    setDesktopBusyId(app.id);
    try {
      if (action === "install") {
        await localAppDesktop.install(orgId, app.id, app.name);
        toast.show(w.installed, "success");
      } else if (action === "uninstall") {
        await localAppDesktop.uninstall(orgId, app.id);
        toast.show(w.uninstalled, "neutral");
      } else if (action === "addDesktop") {
        await localAppDesktop.addToDesktop(orgId, app.id, app.name);
        toast.show(w.addedToDesktop, "success");
      } else {
        await localAppDesktop.removeFromDesktop(orgId, app.id);
        toast.show(w.removedFromDesktop, "neutral");
      }
      await refreshInstalled();
    } catch (error) {
      toast.show(say(error), "error");
    } finally {
      setDesktopBusyId(null);
    }
  };

  const renderCard = (app: LocalApp) => (
    <li key={app.id}>
      <LocalAppCard
        orgId={orgId}
        app={app}
        installedEntry={installed[app.id]}
        desktopBusy={desktopBusyId === app.id}
        onOpenWindow={(target) => void localAppDesktop.openWindow(orgId, target.id, target.name)}
        onOpenChat={handleOpenChat}
        onRemove={(target) => void handleRemove(target)}
        onDesktopAction={(action, target) => void handleDesktopAction(action, target)}
        hasDesktop={hasDesktop}
      />
    </li>
  );

  return (
    <div className="la-catalog">
      {lastRemoved && (
        <div className="ac-alert ac-alert--neutral la-undo" role="status">
          <span>{w.removed(lastRemoved.name)}</span>
          <Button type="button" size="sm" variant="default" icon="undo" onClick={() => void undoRemove(lastRemoved)}>
            {w.undo}
          </Button>
        </div>
      )}

      <Toolbar
        label={w.filterLabel}
        search={
          <SearchField
            aria-label={w.search}
            placeholder={w.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            clearLabel={w.clearSearch}
          />
        }
      >
        <div className="la-toolbar-controls">
          <Segmented
            value={filter}
            onValueChange={setFilter}
            label={w.filterLabel}
            options={FILTER_OPTIONS.map((value) => ({ value, label: w.tabs[value] }))}
          />
          <Select
            size="sm"
            aria-label={w.sortLabel}
            value={sort}
            onValueChange={(value) => setSort(value as LocalAppsSort)}
            options={[
              { value: "recent", label: w.sort.recent },
              { value: "name", label: w.sort.name },
            ]}
          />
        </div>
      </Toolbar>

      {list.isLoading && <LoadingCards count={4} />}
      {list.isError && !list.data && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}

      {list.data && apps.length === 0 && (
        <EmptyState size="page" icon="layers" title={w.empty.allTitle}>
          {w.empty.allText}
        </EmptyState>
      )}

      {list.data && apps.length > 0 && filtered.length === 0 && (
        <EmptyState
          size="page"
          icon="search"
          title={w.empty.filteredTitle}
          actions={
            <Button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
            >
              {w.empty.reset}
            </Button>
          }
        >
          {w.empty.filteredText}
        </EmptyState>
      )}

      {list.data && filtered.length > 0 && showGrouped && (
        <div className="la-sections">
          <section className="la-section" aria-labelledby="la-sec-saved">
            <div className="la-section__head">
              <h2 id="la-sec-saved" className="la-section__title">
                {w.sections.saved}
              </h2>
              <span className="la-section__count">{w.sections.savedCount(savedApps.length)}</span>
            </div>
            <ul className="la-grid" aria-label={w.sections.saved}>
              {savedApps.map(renderCard)}
              <li className="la-cta-slot">
                <div className="la-cta-card">
                  <span className="la-mark la-mark--sample" aria-hidden="true">
                    <Icon name="plus" size={16} />
                  </span>
                  <strong className="la-cta-card__title">{w.cta.title}</strong>
                  <p className="la-cta-card__text">{w.cta.text}</p>
                </div>
              </li>
            </ul>
          </section>

          {sampleApps.length > 0 && (
            <section className="la-section" aria-labelledby="la-sec-samples">
              <div className="la-section__head">
                <h2 id="la-sec-samples" className="la-section__title">
                  {w.sections.samples}
                </h2>
                <span className="la-section__count">
                  {w.sections.samplesCount(sampleApps.length)} · {w.sections.samplesHint}
                </span>
              </div>
              <ul className="la-grid" aria-label={w.sections.samples}>
                {sampleApps.map(renderCard)}
              </ul>
            </section>
          )}
        </div>
      )}

      {list.data && filtered.length > 0 && !showGrouped && (
        <ul className="la-grid" aria-label={w.title}>
          {filtered.map(renderCard)}
        </ul>
      )}
    </div>
  );
}
