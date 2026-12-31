import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";
import { Summary, summaryReady } from "@/components/inbox/HomePlaces";
import { PickConversation } from "@/components/inbox/PickConversation";
import { Main } from "@/components/Main";
import { useNavDrawer } from "@/components/NavDrawer";
import { readyLazy } from "@/lib/ready-lazy";

const LazyInbox = readyLazy(() => import("@/components/inbox/Inbox").then((m) => ({ default: m.Inbox })));

/** A widget of My Home opened in its side panel, from a notification or a link (ADR 0135). */
function widgetSearch(search: Record<string, unknown>): { widget?: string } {
  const v = search.widget;
  return typeof v === "string" && v ? { widget: v } : {};
}

/**
 * Home. On a computer, the summary (`?widget=<id>` opens one of its widgets, on any screen). On a phone's browser, the
 * conversations; on a tablet's they are already beside the page, which waits for one to be chosen
 * (docs/adr/doug-0248-one-list-browser.md).
 */
export const Route = createFileRoute("/org/$orgId/home")({
  validateSearch: widgetSearch,
  loader: ({ context: { membership } }) => (membership ? (summaryReady(membership) ?? undefined) : undefined),
  component: function Home() {
    const { widget } = Route.useSearch();
    const drawer = useNavDrawer();
    const list = widget ? null : drawer?.oneList;
    return (
      <Main>
        {list === "page" ? (
          <Suspense fallback={null}>
            <LazyInbox />
          </Suspense>
        ) : list === "side" ? (
          <PickConversation />
        ) : (
          <Summary />
        )}
      </Main>
    );
  },
});
