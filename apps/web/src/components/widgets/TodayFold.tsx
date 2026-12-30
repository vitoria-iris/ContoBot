import { labShape } from "@contobot/client/lib/simple-mode";
import { Icon } from "@contobot/ui";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { usePendingCount } from "@/hooks/usePendingCount";
import { useOpenParam } from "@/lib/open-param";
import { storage } from "@/lib/storage";

const LazyHomePage = lazy(() => import("@/pages/HomePage").then((m) => ({ default: m.HomePage })));
const LazyLabHome = lazy(() => import("@/pages/LabHome").then((m) => ({ default: m.LabHome })));

const KEY = "phone-today-open";

/**
 * "Hoje" over Conversas at a phone's width (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30), as the app's: one
 * closed line saying what waits, whose chevron opens the whole of what was Início (the greeting, the day, the person's
 * widgets and the way to choose them), read only then. This browser remembers it open, and a link to one of the
 * widgets (`?widget=`) opens it.
 */
export function TodayFold() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [kept, setKept] = useState(() => storage.get(KEY) === "1");
  const [widget, setWidget] = useOpenParam("widget");
  const open = kept || widget !== null;
  const waits = usePendingCount();
  const Page = labShape(org) ? LazyLabHome : LazyHomePage;
  const toggle = () => {
    const next = !open;
    setKept(next);
    if (next) storage.set(KEY, "1");
    else storage.remove(KEY);
    if (!next && widget !== null) setWidget(null);
  };
  return (
    <section className="vd-today" aria-label={t("common.today")}>
      <button type="button" className="vd-today__head" aria-expanded={open} onClick={toggle}>
        <b>{t("common.today")}</b>
        <span>{waits > 0 ? t("home.summary.waiting", { count: waits }) : t("home.summary.calm")}</span>
        <Icon name="chevronDown" size={16} className="vd-today__chev" />
      </button>
      {open && (
        <div className="vd-today__body">
          <Suspense fallback={null}>
            <Page embedded />
          </Suspense>
        </div>
      )}
    </section>
  );
}
