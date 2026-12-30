import { createFileRoute, Navigate, redirect } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { useNavDrawer } from "@/components/NavDrawer";
import { SettingsPage } from "@/pages/SettingsPage";
import { settingsSearch } from "@/pages/settings-route";

/**
 * Settings, no section named: Geral for who opens it. Older OAuth returns (`/settings?connected=…`, `?review=1`)
 * land on Conectores, where they are handled.
 */
export const Route = createFileRoute("/org/$orgId/settings")({
  validateSearch: settingsSearch,
  beforeLoad: ({ params, search }) => {
    if (search.connected !== undefined || search.review !== undefined || search.mail !== undefined) {
      throw redirect({
        to: "/org/$orgId/settings/$section",
        params: { orgId: params.orgId, section: "connectors" },
        search,
      });
    }
  },
  component: function Settings() {
    const { orgId } = Route.useParams();
    // On a phone browser the list of settings is Mais.
    if (useNavDrawer()?.mobileWeb) return <Navigate to="/org/$orgId/tools" params={{ orgId }} replace />;
    return (
      <Main>
        <SettingsPage />
      </Main>
    );
  },
});
