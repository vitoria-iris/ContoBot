import { useArtifactVersions } from "@contobot/client";
import { Dialog, DialogBody, Select } from "@contobot/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import "@/components/marks/marks.css";

/**
 * A remade picture beside the one before (docs/adr/doug-0087-browser-annotation-mode.md, versions): the shown version
 * on the right, on the left the one before it or any other the person picks.
 */
export function CompareDialog({
  artifactId,
  title,
  shown,
  onClose,
}: {
  artifactId: string;
  title: string;
  /** The version the viewer shows. */
  shown: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const versions = useArtifactVersions(org.id, artifactId).data ?? [];
  // The first version has none before it: it stands beside the newest.
  const [picked, setPicked] = useState<number | null>(null);
  const others = versions.map((v) => v.version).filter((v) => v !== shown);
  const other = picked ?? (shown > 1 ? shown - 1 : others[0]);
  const figure = (version: number) => (
    <figure key={version}>
      <img
        src={api.artifacts.pictureUrl(org.id, artifactId, { version, size: "view" })}
        alt={t("marks.versionAlt", { title, version })}
      />
      <figcaption className="small muted">{t("marks.version", { version })}</figcaption>
    </figure>
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("marks.compareTitle")}
      closeLabel={t("common.close")}
      width={920}
    >
      <DialogBody>
        {others.length > 1 && other !== undefined && (
          <Select
            size="sm"
            aria-label={t("marks.compareWith")}
            value={String(other)}
            onValueChange={(v) => setPicked(Number(v))}
            options={others.map((v) => ({ value: String(v), label: t("marks.version", { version: v }) }))}
          />
        )}
        <div className="compare-pair">
          {other !== undefined && figure(other)}
          {figure(shown)}
        </div>
      </DialogBody>
    </Dialog>
  );
}
