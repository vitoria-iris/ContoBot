import { useTranslation } from "react-i18next";
import { TabStack } from "@/ui";

/** Pendências (`/activity`): what waits on the person. */
export default function PendingStack() {
  const { t } = useTranslation();
  return <TabStack title={t("phoneNav.pending")} />;
}
