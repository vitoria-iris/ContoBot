import { useAuthConfig } from "@contobot/client";
import { shownName } from "@contobot/client/lib/shown-name";
import { labShape } from "@contobot/client/lib/simple-mode";
import { setSupportCameFrom } from "@contobot/client/lib/support";
import { badgeCount } from "@contobot/client/lib/unread";
import { isPersonal } from "@contobot/client/lib/workspace-mode";
import { Icon, PageHeader } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { MyFace } from "@/components/ProfilePhoto";
import { openPalette } from "@/components/shell-events";
import { usePortalPlaced } from "@/components/sidebar-setup-hooks";
import { useAccountCounts } from "@/hooks/useAccountCounts";
import { useWorkCounts } from "@/hooks/usePendingCount";
import { usePersonalView } from "@/hooks/usePersonalView";
import { useSignOut } from "@/hooks/useSignOut";
import { type MoreGroupId, type MoreRow, moreGroups } from "@/lib/more-rows";
import { type ToolsGridId, useToolTiles } from "./ToolsPage";
import "@/components/account-sheet.css";
import "./tools.css";
import "./more-page.css";

/** How many tools show as icons before "Ver todas": two rows of four with it, as the app's. */
const FIRST = 7;
/** Agentes, Pendências and the settings' rows below are these tiles' own places here. */
const ELSEWHERE: ReadonlySet<ToolsGridId> = new Set(["team", "vault", "computer", "memory"]);
/** In the lab's shape the inbox is Pendências itself; with Modo Dev Pendências is the decisions, and it stays a tool. */
const isPending = (id: ToolsGridId, lab: boolean) => lab && id === "notifications";

/**
 * Mais at a phone's width (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30), as the app's: the person and the way
 * to their account, Gestão, Revisão and the tools as icons, then every setting once in three groups, and Sair. A wide
 * window keeps Ferramentas (`ToolsPage`) and its settings.
 */
export function MorePage() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const { signOut } = useSignOut();
  const server = useAuthConfig().data;
  const { others } = usePersonalView();
  const { first, more, label, face, count, to } = useToolTiles();
  const portalPlaced = usePortalPlaced();
  const work = useWorkCounts();
  const [all, setAll] = useState(false);
  const { people, apps, fullest } = useAccountCounts(true);
  const personal = isPersonal(org);

  const icons: { id: string; label: string; face: ReactNode; count: number; to: string }[] = [
    ...(portalPlaced
      ? [
          {
            id: "portal",
            label: t("places.portal"),
            face: <Icon name="flag" size={20} />,
            count: work.portal,
            to: "/org/$orgId/portal",
          },
        ]
      : []),
    {
      id: "review",
      label: t("places.review"),
      face: <Icon name="play" size={20} />,
      count: work.review,
      to: "/org/$orgId/review",
    },
    ...[...first, ...more]
      .filter((id) => !ELSEWHERE.has(id) && !isPending(id, labShape(org)))
      .map((id) => ({ id, label: label(id), face: face(id, 20), count: count(id), to: to(id) })),
  ];
  // Only one left over shows itself: "Ver todas" never stands for a single tool.
  const folds = icons.length > FIRST + 1;
  const shown = folds && !all ? icons.slice(0, FIRST) : icons;

  const value: Partial<Record<MoreRow["id"], string>> = {
    ...(people > 0 ? { members: String(people) } : {}),
    ...(apps !== null ? { connectors: String(apps) } : {}),
    ...(fullest >= 0 ? { usage: `${Math.round(fullest)}%` } : {}),
  };
  const title: Record<MoreGroupId, string | null> = {
    you: t("phoneNav.group.you"),
    agents: t("phoneNav.group.agents"),
    company: personal ? t("settings.title") : t("phoneNav.group.company"),
    end: null,
  };
  const inside = (row: MoreRow) => (
    <>
      <span className="vd-acct__icon">
        <Icon name={row.icon} size={18} />
      </span>
      <span className="vd-acct__label">{t(row.label as never)}</span>
      {value[row.id] && <span className="vd-acct__count">{value[row.id]}</span>}
      <Icon name="chevronRight" size={16} className="vd-acct__chev" />
    </>
  );
  const rowOf = (row: MoreRow) =>
    row.id === "workspaces" ? (
      // The switcher's own list, at the top of the page.
      <button
        type="button"
        className="vd-acct__row"
        onClick={() => document.querySelector<HTMLElement>(".shell__bar .vd-wspill--phone")?.click()}
      >
        {inside(row)}
      </button>
    ) : (
      <Link
        to={(row.to ?? "/org/$orgId/settings/$section") as never}
        params={{ orgId: org.id, ...(row.section ? { section: row.section } : {}) } as never}
        className="vd-acct__row"
        // Support's draft names the page the person came from.
        onClick={row.id === "support" ? () => setSupportCameFrom(`/org/${org.id}/tools`) : undefined}
      >
        {inside(row)}
      </Link>
    );

  return (
    <div className="page tools-page more-page">
      <PageHeader
        title={t("phoneNav.more")}
        actions={
          <button
            type="button"
            className="vd-home-search vd-pill"
            aria-label={t("places.search")}
            onClick={openPalette}
          >
            <Icon name="search" size={14} />
            <span>{t("places.searchShort")}</span>
          </button>
        }
      />
      <Link
        to="/org/$orgId/settings/$section"
        params={{ orgId: org.id, section: "account" }}
        className="more-page__me vd-card"
        aria-label={`${shownName(me.user.name)}, ${t("places.settings.entry.account")}`}
      >
        <MyFace size="lg" />
        <span className="more-page__who">
          <b className="ac-captop">{shownName(me.user.name)}</b>
          <small>{[t(`roles.${org.role}`), personal ? "" : org.name].filter(Boolean).join(" · ")}</small>
        </span>
        <Icon name="chevronRight" size={16} className="vd-acct__chev" />
      </Link>
      <ul className="more-page__icons" aria-label={t("phoneNav.allToolsTitle")}>
        {shown.map((x) => (
          <li key={x.id}>
            <Link
              to={x.to as never}
              params={{ orgId: org.id } as never}
              className="more-page__icon"
              data-tool={x.id}
              aria-label={
                x.count > 0 ? `${x.label}, ${t("notifications.summaryWaiting", { count: x.count })}` : undefined
              }
            >
              <span className="more-page__glyph vd-card">
                {x.face}
                {x.count > 0 && <span className="vd-roster__count">{badgeCount(x.count)}</span>}
              </span>
              <span>{x.label}</span>
            </Link>
          </li>
        ))}
        {folds && (
          <li>
            <button type="button" className="more-page__icon" aria-expanded={all} onClick={() => setAll(!all)}>
              <span className="more-page__glyph vd-card">
                <Icon name={all ? "chevronUp" : "grid"} size={20} />
              </span>
              <span>{t(all ? "phoneNav.fewerTools" : "phoneNav.allTools")}</span>
            </button>
          </li>
        )}
      </ul>
      {moreGroups(org, server, others).map((g) => (
        <section key={g.id} aria-label={title[g.id] ?? t("shell.more")}>
          {title[g.id] && <h2 className="vd-label more-page__label">{title[g.id]}</h2>}
          <ul className="vd-acct__group vd-card">
            {g.rows.map((row) => (
              <li key={row.id}>{rowOf(row)}</li>
            ))}
          </ul>
        </section>
      ))}
      <button type="button" className="vd-acct__out vd-card" onClick={() => void signOut()}>
        {t("auth.signOut")}
      </button>
    </div>
  );
}
