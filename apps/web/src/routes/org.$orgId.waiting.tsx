import { labShape } from "@contobot/client/boot";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { useNavDrawer } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { NotificationsPage } from "@/pages/NotificationsPage";

/**
 * "Esperando você" (ADR 0172): the inbox showing only what waits on me. In the lab's shape that list is Revisão's
 * Decisões (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-27), so an old link opens it there.
 */
export const Route = createFileRoute("/org/$orgId/waiting")({
  component: function Waiting() {
    const { org } = useOrg();
    // On a phone browser what waits is Pendências, the inbox there.
    if (useNavDrawer()?.mobileWeb && labShape(org))
      return <Navigate to="/org/$orgId/notifications" params={{ orgId: org.id }} replace />;
    if (labShape(org))
      return <Navigate to="/org/$orgId/review" params={{ orgId: org.id }} search={{ part: "decisions" }} replace />;
    return (
      <Main>
        <NotificationsPage waitingOnly />
      </Main>
    );
  },
});
