import type { LocalApp } from "@contobot/client";
import { useUpdateLocalApp } from "@contobot/client";
import { Button, Chip, Input, Menu, MenuItem, MenuSeparator } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { LocalAppInstalledEntry } from "@/lib/desktop";
import { useToast } from "@/lib/toast";
import { useAppMarketplace } from "./app-marketplace";
import { LocalAppMark } from "./LocalAppMark";
import { useLocalAppError, useLocalAppsWords } from "./words";

function AppPreviewStrip({ app }: { app: LocalApp }) {
  const w = useLocalAppsWords();
  const hasState = !app.sample && (app.uses.includes("state") || app.uses.length === 0);
  const connectorCount = app.uses.filter((u) => u !== "state").length;

  if (app.id === "la_starter_ledger__") {
    return (
      <div className="la-preview" aria-hidden="true">
        <div className="la-preview__top">
          <span className="la-preview__kpi">{w.preview.ledger.kpi}</span>
          <span className="la-preview__tag">{w.preview.ledger.tag}</span>
        </div>
        <div className="la-preview__bars">
          <span className="la-bar-col la-bar-col--strong" style={{ height: "64%" }} />
          <span className="la-bar-col" style={{ height: "42%" }} />
          <span className="la-bar-col la-bar-col--strong" style={{ height: "78%" }} />
          <span className="la-bar-col" style={{ height: "48%" }} />
          <span className="la-bar-col la-bar-col--strong" style={{ height: "92%" }} />
          <span className="la-bar-col" style={{ height: "54%" }} />
        </div>
      </div>
    );
  }

  if (app.id === "la_starter_cohorts_") {
    return (
      <div className="la-preview" aria-hidden="true">
        <div className="la-preview__top">
          <span className="la-preview__kpi">{w.preview.cohorts.kpi}</span>
          <span className="la-preview__tag">{w.preview.cohorts.tag}</span>
        </div>
        <div className="la-preview__lines">
          <div className="la-preview__line">
            <span className="la-line-fill la-line-fill--strong" style={{ width: "82%" }} />
          </div>
          <div className="la-preview__line">
            <span className="la-line-fill" style={{ width: "54%" }} />
          </div>
          <div className="la-preview__line">
            <span className="la-line-fill la-line-fill--dim" style={{ width: "26%" }} />
          </div>
        </div>
      </div>
    );
  }

  if (app.id === "la_starter_fleet___") {
    return (
      <div className="la-preview" aria-hidden="true">
        <div className="la-preview__top">
          <span className="la-preview__kpi">{w.preview.fleet.kpi}</span>
          <span className="la-preview__tag">{w.preview.fleet.tag}</span>
        </div>
        <div className="la-preview__lines">
          <div className="la-preview__row">
            <span className="la-dot la-dot--strong" />
            <span className="la-line-fill la-line-fill--strong" style={{ width: "68%" }} />
          </div>
          <div className="la-preview__row">
            <span className="la-dot" />
            <span className="la-line-fill" style={{ width: "44%" }} />
          </div>
        </div>
      </div>
    );
  }

  if (app.id === "la_starter_bigtable") {
    return (
      <div className="la-preview" aria-hidden="true">
        <div className="la-preview__top">
          <span className="la-preview__kpi">{w.preview.bigtable.kpi}</span>
          <span className="la-preview__tag">{w.preview.bigtable.tag}</span>
        </div>
        <div className="la-preview__lines">
          <div className="la-preview__line">
            <span className="la-line-fill la-line-fill--strong" style={{ width: "74%" }} />
          </div>
          <div className="la-preview__line">
            <span className="la-line-fill" style={{ width: "48%" }} />
          </div>
          <div className="la-preview__line">
            <span className="la-line-fill la-line-fill--dim" style={{ width: "31%" }} />
          </div>
        </div>
      </div>
    );
  }

  const label = app.pinnedRev !== null ? `${w.badges.pinned} · v${app.pinnedRev}` : `v${app.activeRev}`;
  return (
    <div className="la-preview la-preview--saved" aria-hidden="true">
      <div className="la-preview__top">
        <span className="la-preview__kpi">{label}</span>
        <span className="la-preview__tag">
          {connectorCount > 0
            ? w.connectors.label(connectorCount)
            : hasState
              ? w.badges.savesState
              : w.preview.saved.tag}
        </span>
      </div>
      <div className="la-preview__lines">
        <div className="la-preview__row">
          <span className="la-dot la-dot--strong" />
          <span className="la-line-fill la-line-fill--strong" style={{ width: "62%" }} />
        </div>
        <div className="la-preview__row">
          <span className="la-dot" />
          <span className="la-line-fill" style={{ width: "38%" }} />
        </div>
      </div>
    </div>
  );
}

/**
 * Card representing a saved or starter Mini-App inside the workspace catalog.
 */
export function LocalAppCard({
  orgId,
  app,
  installedEntry,
  desktopBusy,
  onOpenWindow,
  onOpenChat,
  onRemove,
  onDesktopAction,
  hasDesktop,
}: {
  orgId: string;
  app: LocalApp;
  installedEntry?: LocalAppInstalledEntry;
  desktopBusy?: boolean;
  onOpenWindow: (app: LocalApp) => void;
  onOpenChat: (app: LocalApp) => void;
  onRemove: (app: LocalApp) => void;
  onDesktopAction?: (action: "install" | "uninstall" | "addDesktop" | "removeDesktop", app: LocalApp) => void;
  hasDesktop: boolean;
}) {
  const w = useLocalAppsWords();
  const say = useLocalAppError();
  const toast = useToast();
  const update = useUpdateLocalApp(orgId);
  const market = useAppMarketplace(orgId, app);

  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(app.name);

  const connectorUses = app.uses.filter((u) => u !== "state");
  const hasState = !app.sample && (app.uses.includes("state") || app.uses.length === 0);
  const hasShortcut = Boolean(installedEntry?.desktopPath);
  const isInstalled = Boolean(installedEntry?.launcherPath || installedEntry?.installedAt);

  const startRename = () => {
    setDraft(app.name);
    setRenaming(true);
  };

  const commitRename = async () => {
    const trimmed = draft.trim();
    if (!trimmed || trimmed === app.name) {
      setDraft(app.name);
      setRenaming(false);
      return;
    }
    try {
      await update.mutateAsync({ appId: app.id, input: { name: trimmed } });
      setRenaming(false);
    } catch (error) {
      toast.show(say(error), "error");
    }
  };

  const subtitle = app.sample
    ? w.meta.sample
    : market.by
      ? market.by
      : app.agentName
        ? `${app.agentName} · v${app.activeRev}`
        : `v${app.activeRev}`;

  return (
    <article className="la-card" data-testid={`local-app-card-${app.id}`}>
      <Link
        to="/org/$orgId/apps/$appId"
        params={{ orgId, appId: app.id }}
        className="la-card__preview-link"
        tabIndex={-1}
        aria-hidden="true"
      >
        <AppPreviewStrip app={app} />
      </Link>

      <div className="la-card__body">
        <div className="la-card__head">
          <LocalAppMark appId={app.id} name={app.name} starter={app.sample} size={32} />
          <div className="la-card__titles">
            {renaming ? (
              <form
                className="la-rename"
                onSubmit={(e) => {
                  e.preventDefault();
                  void commitRename();
                }}
              >
                <Input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setDraft(app.name);
                      setRenaming(false);
                    }
                  }}
                  aria-label={w.rename}
                  disabled={update.isPending}
                  autoFocus
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="default"
                  iconOnly
                  icon="check"
                  loading={update.isPending}
                  aria-label={w.saveName}
                />
              </form>
            ) : (
              <Link to="/org/$orgId/apps/$appId" params={{ orgId, appId: app.id }} className="la-card__name">
                {app.name}
              </Link>
            )}
            <span className="la-card__meta">{subtitle}</span>
          </div>
          <Menu
            align="end"
            label={w.moreActions}
            trigger={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                iconOnly
                icon="more"
                aria-label={w.moreActions}
                title={w.moreActions}
              />
            }
          >
            {app.canChange && (
              <MenuItem icon="edit" onSelect={startRename}>
                {w.rename}
              </MenuItem>
            )}
            <MenuItem icon="external" onSelect={() => onOpenWindow(app)}>
              {w.openWindow}
            </MenuItem>
            {app.chatExists && app.channelId && (
              <MenuItem icon="message" onSelect={() => onOpenChat(app)}>
                {w.openChat}
              </MenuItem>
            )}
            {market.items}
            {hasDesktop && onDesktopAction && (
              <>
                <MenuSeparator />
                <MenuItem
                  icon="computer"
                  disabled={desktopBusy}
                  onSelect={() => onDesktopAction(hasShortcut ? "removeDesktop" : "addDesktop", app)}
                >
                  {hasShortcut ? w.removeFromDesktop : w.addToDesktop}
                </MenuItem>
                <MenuItem
                  icon="layers"
                  disabled={desktopBusy}
                  onSelect={() => onDesktopAction(isInstalled ? "uninstall" : "install", app)}
                >
                  {isInstalled ? w.uninstallApp : w.installApp}
                </MenuItem>
              </>
            )}
            {app.canChange && (
              <>
                <MenuSeparator />
                <MenuItem icon="trash" danger onSelect={() => onRemove(app)}>
                  {w.remove}
                </MenuItem>
              </>
            )}
          </Menu>
        </div>

        {app.description && <p className="la-card__desc">{app.description}</p>}

        <div className="la-card__foot">
          <div className="la-card__chips">
            {app.sample && <Chip>{w.badges.sample}</Chip>}
            {market.chips}
            {app.pinnedRev !== null && (
              <Chip icon="pin">
                {w.badges.pinned} · v{app.pinnedRev}
              </Chip>
            )}
            {hasState && <Chip>{w.badges.savesState}</Chip>}
            {connectorUses.length > 0 && <Chip icon="plug">{w.connectors.label(connectorUses.length)}</Chip>}
            {hasShortcut ? <Chip>{w.badges.desktop}</Chip> : isInstalled ? <Chip>{w.badges.installed}</Chip> : null}
          </div>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            iconOnly
            icon="external"
            aria-label={w.openWindow}
            title={w.openWindow}
            onClick={() => onOpenWindow(app)}
          />
        </div>
      </div>
      {market.dialogs}
    </article>
  );
}
