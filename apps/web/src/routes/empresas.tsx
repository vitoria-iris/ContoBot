import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { showsCompanyRequests } from "@/app/guards";
import { CompaniesPage } from "@/pages/CompaniesPage";

/**
 * The links already sent by email: `?lista=<token>` confirms an address of the waiting list, `?confirm=<token>` and
 * `?delete=<token>` confirm and erase a company request. With no token there is nothing to show: sign-in.
 * ContoBot's own servers without the public routes answer not found (ADR doug-0033).
 */
export const Route = createFileRoute("/empresas")({
  validateSearch: (search: Record<string, unknown>): { confirm?: string; lista?: string; delete?: string } => ({
    ...(typeof search.confirm === "string" ? { confirm: search.confirm } : {}),
    ...(typeof search.lista === "string" ? { lista: search.lista } : {}),
    ...(typeof search.delete === "string" ? { delete: search.delete } : {}),
  }),
  beforeLoad: ({ search }) => {
    if (!search.confirm && !search.lista && !search.delete) throw redirect({ to: "/login" });
  },
  loader: async ({ context }) => {
    if (!(await showsCompanyRequests(context))) throw notFound();
    return null;
  },
  component: CompaniesPage,
});
