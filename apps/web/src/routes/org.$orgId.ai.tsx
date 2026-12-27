import { createFileRoute, redirect } from "@tanstack/react-router";

/** The old Painel de IA's address: its screen is Configurações › IA e uso; `?agent=` still opens "Trocar a IA". */
export const Route = createFileRoute("/org/$orgId/ai")({
  validateSearch: (search: Record<string, unknown>): { agent?: string } => ({
    agent: typeof search.agent === "string" && search.agent ? search.agent : undefined,
  }),
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: "/org/$orgId/settings/$section",
      params: { orgId: params.orgId, section: "usage" },
      search: { agent: search.agent },
      replace: true,
    });
  },
});
