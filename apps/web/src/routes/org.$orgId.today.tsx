import { createFileRoute } from "@tanstack/react-router";
import { Summary, summaryReady } from "@/components/inbox/HomePlaces";
import { Main } from "@/components/Main";

/** Resumo: the summary a phone's and a tablet's menu opens (docs/adr/doug-0248-one-list-browser.md). */
export const Route = createFileRoute("/org/$orgId/today")({
  loader: ({ context: { membership } }) => (membership ? (summaryReady(membership) ?? undefined) : undefined),
  component: () => (
    <Main>
      <Summary />
    </Main>
  ),
});
