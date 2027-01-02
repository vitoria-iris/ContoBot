import { createFileRoute } from "@tanstack/react-router";
import { TeamsConnectPage } from "@/pages/TeamsConnectPage";

export const Route = createFileRoute("/connect/teams/$token")({
  component: function ConnectTeams() {
    const { token } = Route.useParams();
    return <TeamsConnectPage token={token} />;
  },
});
