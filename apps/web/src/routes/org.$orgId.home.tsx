import { labShape } from "@contobot/client/boot";
import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";
import { Main } from "@/components/Main";
import { COMPACT_QUERY, useNavDrawer } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { inDesktopApp } from "@/lib/desktop-env";
import { allReady, readyLazy } from "@/lib/ready-lazy";

const LazyHomePage = readyLazy(() => import("@/pages/HomePage").then((m) => ({ default: m.HomePage })));
const LazyConversationsPage = readyLazy(() =>
  import("@/pages/ConversationsPage").then((m) => ({ default: m.ConversationsPage })),
);
const LazyLabHome = readyLazy(() => import("@/pages/LabHome").then((m) => ({ default: m.LabHome })));

/** A widget of My Home opened in its side panel, from a notification or a link (ADR 0135). */
function widgetSearch(search: Record<string, unknown>): { widget?: string } {
  const v = search.widget;
  return typeof v === "string" && v ? { widget: v } : {};
}

/** A phone's browser (`NavDrawer`'s `mobileWeb`), asked before anything is drawn. */
const onPhoneSite = () => typeof window !== "undefined" && window.matchMedia(COMPACT_QUERY).matches && !inDesktopApp();

/** Home: what waits on me, what my agents are doing, my widgets (ADR 0108, ADR 0135). `?widget=<id>` opens one. */
export const Route = createFileRoute("/org/$orgId/home")({
  validateSearch: widgetSearch,
  loader: ({ context: { membership } }) =>
    membership
      ? (allReady([
          (onPhoneSite() ? LazyConversationsPage : labShape(membership) ? LazyLabHome : LazyHomePage).ready(),
        ]) ?? undefined)
      : undefined,
  component: function Home() {
    // The lab's "Esperando por você" (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26); Modo Dev keeps Início.
    const { org } = useOrg();
    // On a phone browser Início is "Hoje", over Conversas: this address and its `?widget=` open it there.
    const drawer = useNavDrawer();
    if (drawer?.mobileWeb)
      return (
        <Main>
          <Suspense fallback={null}>
            <LazyConversationsPage />
          </Suspense>
        </Main>
      );
    const Page = labShape(org) ? LazyLabHome : LazyHomePage;
    return (
      <Main>
        <Suspense fallback={null}>
          <Page />
        </Suspense>
      </Main>
    );
  },
});
