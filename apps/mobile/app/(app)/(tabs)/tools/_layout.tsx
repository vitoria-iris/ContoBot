import { useTranslation } from "react-i18next";
import { TabStack } from "@/ui";

/** Mais (`/tools`): every tool and every setting. */
export default function MoreStack() {
  const { t } = useTranslation();
  return <TabStack title={t("phoneNav.more")} />;
}
