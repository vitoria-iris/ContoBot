import type { Approval } from "@contobot/client";
import { accessOffer, useApprovalAccess } from "@contobot/client/lib/approval-access";
import { accessName } from "@contobot/client/lib/approval-words";
import { cx, Segmented } from "@contobot/ui";
import { useTranslation } from "react-i18next";
import "./approval-access.css";

/**
 * What a connector's access request will be given, for whoever decides it: read only, or read and write, with what
 * each does in one line. An app that can't separate the two says so instead of offering a level it wouldn't keep.
 */
export function ApprovalAccess({ approval, className }: { approval: Approval; className?: string }) {
  const { t } = useTranslation();
  const offer = accessOffer(approval);
  if (!offer) return null;
  if (offer === "choose") return <AccessPicker approval={approval} className={className} />;
  return (
    <p className={cx("ap-access__text", className)}>
      {t(`approval.access.${offer}`, { name: accessName(approval.title) })}
    </p>
  );
}

function AccessPicker({ approval, className }: { approval: Approval; className?: string }) {
  const { t } = useTranslation();
  const { level, differs, pick } = useApprovalAccess(approval);
  return (
    <div className={cx("ap-access", className)}>
      <Segmented
        block
        label={t("approval.access.label")}
        value={level}
        onValueChange={pick}
        options={[
          { value: "read", label: t("approval.access.read") },
          { value: "write", label: t("approval.access.write") },
        ]}
      />
      <p className="ap-access__text" aria-live="polite">
        {[
          t(`approval.access.${level}Text`),
          approval.access?.connector === "google-workspace" ? t("approval.access.gmail") : null,
          differs ? t(`approval.access.${differs}`) : null,
        ]
          .filter(Boolean)
          .join(" ")}
      </p>
    </div>
  );
}
