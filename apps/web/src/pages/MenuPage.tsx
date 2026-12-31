import { useNotificationCount, usePlanUsage, usePortalToSchedule, useVideoReviews } from "@contobot/client";
import { can } from "@contobot/client/lib/permissions";
import { groupUsageAccounts } from "@contobot/client/lib/plan-usage";
import { shownName } from "@contobot/client/lib/shown-name";
import { labShape } from "@contobot/client/lib/simple-mode";
import { Button, Dialog, DialogBody, DialogFooter, Icon, type IconName, Meter, ProviderLogo } from "@contobot/ui";
import { planWindows } from "@contobot/ui/plan-state";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavDrawer } from "@/components/NavDrawer";
import { openNews, useWebNews } from "@/components/news/open-news";
import { useOrg } from "@/components/org-context";
import { MyFace } from "@/components/ProfilePhotoView";
import { countToSchedule, mobileTabBadge, noticesTo } from "@/components/phone-places";
import { useHiddenTools, usePortalOn, usePortalPlaced } from "@/components/sidebar-setup-hooks";
import { WorkspaceSwitcher } from "@/components/WorkspaceSwitcher";
import "@/components/inbox/inbox.css";

const LazyAccountSheet = lazy(() => import("@/components/AccountSheet").then((m) => ({ default: m.AccountSheet })));

interface Place {
  to: string;
  params?: Record<string, string>;
  icon: IconName;
  label: string;
  count?: number;
}

/**
 * The menu behind the person's face (docs/adr/doug-0248-one-list-browser.md), as the phone app's: everything that isn't
 * a conversation. Who they are and the workspace open now (a press lists the others), the places with what waits in
 * each, the notifications and the tools asked for most, then the plan's limits, the settings and Novidades.
 */
export function MenuPage() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const orgId = org.id;
  const drawer = useNavDrawer();
  const portalOn = usePortalOn();
  const portalPlaced = usePortalPlaced();
  const hidden = useHiddenTools();
  const waiting = useNotificationCount(orgId).data?.waiting ?? 0;
  const reviews = useVideoReviews(orgId, true).data ?? [];
  const toSchedule = usePortalToSchedule(orgId, portalOn && can(org, "assign_work")).data?.items ?? [];
  const usage = usePlanUsage(orgId);
  const news = useWebNews(orgId);
  const [limits, setLimits] = useState(false);
  const [settings, setSettings] = useState(false);
  const [everSettings, setEverSettings] = useState(false);
  const bars = useMemo(
    () =>
      (usage.data ? groupUsageAccounts(usage.data.accounts, undefined) : [])
        .filter((a) => !a.signedOut)
        .map((a) => {
          const first = a.usage ? planWindows(a.usage)[0] : undefined;
          return {
            id: a.key,
            name: a.label ?? a.machineName,
            logo: a.provider ?? a.kind,
            remaining: first ? 100 - Math.max(0, Math.min(100, first.used)) : null,
          };
        }),
    [usage.data],
  );
  const left = bars.flatMap((b) => (b.remaining === null ? [] : [b.remaining])).sort((a, b) => a - b)[0];
  const ready = portalOn ? countToSchedule(toSchedule) : 0;

  const places: Place[] = [
    { to: "/org/$orgId/today", icon: "dashboard", label: t("places.inbox.summary") },
    ...(portalPlaced
      ? [{ to: "/org/$orgId/portal", icon: "home" as const, label: t("places.portal"), count: ready }]
      : []),
    {
      to: "/org/$orgId/review",
      icon: "play",
      label: t("places.review"),
      count: reviews.filter((r) => r.status === "in_review").length,
    },
    { to: "/org/$orgId/tools", icon: "grid", label: t("places.tools") },
  ];
  const tools: Place[] = [
    {
      to: noticesTo(labShape(org)),
      icon: "bell",
      label: labShape(org) ? t("notifications.title") : t("places.decisions"),
      count: waiting + ready,
    },
    ...(
      [
        { id: "issues", to: "/org/$orgId/issues", icon: "issues", label: t("shell.issues") },
        { id: "routines", to: "/org/$orgId/routines", icon: "routines", label: t("places.tiles.routines") },
        { id: "calendar", to: "/org/$orgId/calendar", icon: "calendar", label: t("places.tiles.calendar") },
        { id: "drive", to: "/org/$orgId/drive", icon: "drive", label: t("places.tiles.drive") },
      ] as const
    ).filter((p) => !hidden.includes(p.id)),
    {
      to: "/org/$orgId/settings/$section",
      params: { section: "devices" },
      icon: "computer",
      label: t("places.clean.computer"),
    },
  ];
  const row = (p: Place) => {
    const badge = mobileTabBadge(p.count ?? 0);
    return (
      <li key={p.to}>
        <Link to={p.to as never} params={{ orgId, ...p.params } as never} className="inbox-menu__row">
          <Icon name={p.icon} size={20} />
          <span className="inbox-menu__label">{p.label}</span>
          {badge ? <span className="inbox-menu__value">{badge}</span> : null}
          <Icon name="chevronRight" size={16} className="inbox-menu__chev" />
        </Link>
      </li>
    );
  };
  return (
    <div className="inbox-menu">
      {drawer?.oneList === "page" ? (
        <Link to="/org/$orgId/home" params={{ orgId }} className="inbox__round" aria-label={t("common.close")}>
          <Icon name="close" size={20} />
        </Link>
      ) : null}
      <div className="inbox-menu__who">
        <MyFace size="lg" />
        <div className="inbox-menu__names">
          <h1>{shownName(me.user.name)}</h1>
          <WorkspaceSwitcher brand={org.name} phone />
        </div>
      </div>
      <nav aria-label={t("places.nav")} className="inbox-menu__groups">
        <ul className="inbox-menu__group">{places.map(row)}</ul>
        <ul className="inbox-menu__group">{tools.map(row)}</ul>
        <ul className="inbox-menu__group">
          <li>
            <button type="button" className="inbox-menu__row" onClick={() => setLimits(true)}>
              <Icon name="chart" size={20} />
              <span className="inbox-menu__label">{t("places.clean.limitsTitle")}</span>
              {left === undefined ? null : (
                <span className="inbox-menu__value">{t("places.clean.limitsLeft", { percent: Math.round(left) })}</span>
              )}
              <Icon name="chevronRight" size={16} className="inbox-menu__chev" />
            </button>
          </li>
          <li>
            <button
              type="button"
              className="inbox-menu__row"
              aria-haspopup="dialog"
              onClick={() => {
                setEverSettings(true);
                setSettings(true);
              }}
            >
              <Icon name="cog" size={20} />
              <span className="inbox-menu__label">{t("shell.settings")}</span>
              <Icon name="chevronRight" size={16} className="inbox-menu__chev" />
            </button>
          </li>
          <li>
            <button type="button" className="inbox-menu__row" aria-haspopup="dialog" onClick={openNews}>
              <Icon name="news" size={20} />
              <span className="inbox-menu__label">{t("shell.news")}</span>
              {news.unseen > 0 ? <span className="inbox-menu__value">{news.unseen}</span> : null}
              <Icon name="chevronRight" size={16} className="inbox-menu__chev" />
            </button>
          </li>
        </ul>
      </nav>
      {everSettings ? (
        <Suspense fallback={null}>
          <LazyAccountSheet
            open={settings}
            onOpenChange={setSettings}
            // "Trocar": the switcher's own list, once the sheet has let go of the focus.
            onSwitch={() =>
              window.setTimeout(
                () => document.querySelector<HTMLElement>(".inbox-menu__who .vd-wspill--phone")?.click(),
                0,
              )
            }
          />
        </Suspense>
      ) : null}
      <Dialog
        open={limits}
        onOpenChange={setLimits}
        title={t("places.clean.limitsTitle")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          {bars.every((b) => b.remaining === null) ? <p>{t("places.clean.limitsEmpty")}</p> : null}
          {bars.map((bar) => (
            <div key={bar.id} className="inbox-menu__limit">
              <ProviderLogo id={bar.logo} size="sm" />
              <span>{bar.name}</span>
              <span>
                {bar.remaining === null
                  ? t("places.clean.limitsUnknown")
                  : t("places.clean.limitsLeft", { percent: Math.round(bar.remaining) })}
              </span>
              {bar.remaining !== null ? <Meter value={bar.remaining} max={100} label={bar.name} /> : null}
            </div>
          ))}
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setLimits(false)}>{t("common.close")}</Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
