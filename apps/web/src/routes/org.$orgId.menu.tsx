import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Main } from "@/components/Main";

const LazyMenuPage = lazy(() => import("@/pages/MenuPage").then((m) => ({ default: m.MenuPage })));

/** The menu behind the person's face on a phone's and a tablet's browser (docs/adr/doug-0248-one-list-browser.md). */
export const Route = createFileRoute("/org/$orgId/menu")({
  component: () => (
    <Main>
      <Suspense fallback={null}>
        <LazyMenuPage />
      </Suspense>
    </Main>
  ),
});
