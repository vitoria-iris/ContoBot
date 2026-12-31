import { DougLogoImage } from "@contobot/ui/boot";
import { useTranslation } from "react-i18next";

/** The right half of a tablet before a conversation is opened (docs/adr/doug-0248-one-list-browser.md). */
export function PickConversation() {
  const { t } = useTranslation();
  return (
    <div className="inbox-pick">
      <DougLogoImage size={96} label="" />
      <p>{t("places.inbox.pick")}</p>
    </div>
  );
}
