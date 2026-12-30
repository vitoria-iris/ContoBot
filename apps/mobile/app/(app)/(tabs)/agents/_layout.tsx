import { useTranslation } from "react-i18next";
import { TabStack } from "@/ui";

/** Agentes (`/agents`): the team and what each one is on now. */
export default function AgentsStack() {
  const { t } = useTranslation();
  return <TabStack title={t("phoneNav.agents")} />;
}
