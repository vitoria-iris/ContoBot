import { useTranslation } from "react-i18next";
import { TabStack } from "@/ui";

/** The conversations, the app's home (`/`). */
export default function HomeStack() {
  const { t } = useTranslation();
  return <TabStack title={t("mobile.vidro.place.chats")} />;
}
