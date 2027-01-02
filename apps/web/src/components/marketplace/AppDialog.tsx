import { useInstallMarketplaceApp, useMarketplaceApp, useUpdateMarketplaceApp } from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import { Alert, Button, Chip, Dialog, DialogBody, DialogFooter, Field, Segmented, Spinner } from "@contobot/ui";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "@/pages/marketplace.css";
import { AppPage } from "./AppPage";
import { categoryName, useMarketplaceWords } from "./words";

/**
 * One mini-app of the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md): its page to try, then added as a copy or,
 * where there is one, updated. What is added or updated to is the version looked at here, never a later one.
 */
export function AppDialog({ itemId, name, onClose }: { itemId: string; name: string; onClose: () => void }) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const w = useMarketplaceWords();
  const toast = useToast();
  const navigate = useNavigate();
  const page = useMarketplaceApp(org.id, itemId);
  const install = useInstallMarketplaceApp(org.id);
  const update = useUpdateMarketplaceApp(org.id);
  const [onlyMe, setOnlyMe] = useState(false);
  const app = page.data;
  const shared = app?.canShare === true && !onlyMe;
  const busy = install.isPending || update.isPending;
  const failed = install.error ?? update.error;
  const open = (appId: string) => void navigate({ to: "/org/$orgId/apps/$appId", params: { orgId: org.id, appId } });
  const about = app && (app.description || app.summary);
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && !busy && onClose()}
      title={app?.name ?? name}
      closeLabel={t("common.close")}
      width={760}
    >
      <DialogBody className="mp-detail">
        {page.isLoading && (
          <div className="mp-apppage mp-apppage--wait" aria-busy="true">
            <Spinner />
            <span className="ac-visually-hidden">{t("common.loadingPage")}</span>
          </div>
        )}
        {page.isError && <Alert>{errorText(t, page.error, i18n.language)}</Alert>}
        {app && (
          <>
            <div className="mp-facts">
              {about && <p className="mp-facts__about">{about}</p>}
              <span className="mp-chips">
                <Chip>{categoryName(w, app.category)}</Chip>
                <Chip>{w.origin.versionChip(app.version)}</Chip>
                {app.tags.map((tag) => (
                  <Chip key={tag} className="mp-tag">
                    {tag}
                  </Chip>
                ))}
              </span>
              {app.authorName && <p className="mp-card__meta">{t("marketplaceApps.by", { author: app.authorName })}</p>}
            </div>
            {app.canUpdate && (
              <Alert tone="neutral" icon="refresh">
                {t("marketplaceApps.updateNote", { from: app.installedVersion, to: app.version })}
              </Alert>
            )}
            <div className="mp-appview">
              <AppPage orgId={org.id} title={app.name} html={app.html} />
              <p className="mp-card__meta">{t("marketplaceApps.previewHint")}</p>
            </div>
            <Alert tone="neutral" icon="shield">
              {t("marketplaceApps.isolated")}
              {app.savesData && ` ${t("marketplaceApps.saves")}`}
            </Alert>
            {!app.installedAppId && !app.canInstall && (
              <p className="mp-card__meta">{t("marketplaceApps.cannotAdd")}</p>
            )}
            {!app.installedAppId && app.canShare && (
              <Field label={t("marketplaceApps.who")} group>
                <Segmented
                  value={onlyMe ? "me" : "everyone"}
                  onValueChange={(value) => setOnlyMe(value === "me")}
                  label={t("marketplaceApps.who")}
                  options={[
                    { value: "everyone", label: t("marketplaceApps.everyone") },
                    { value: "me", label: t("marketplaceApps.onlyMe") },
                  ]}
                />
              </Field>
            )}
            {!app.installedAppId && app.canInstall && !app.canShare && (
              <p className="mp-card__meta">{t("marketplaceApps.onlyMeNote")}</p>
            )}
            {failed && <Alert>{errorText(t, failed, i18n.language)}</Alert>}
          </>
        )}
      </DialogBody>
      <DialogFooter bar>
        <Button disabled={busy} onClick={onClose}>
          {t("common.close")}
        </Button>
        {app?.installedAppId && (
          <Button
            variant={app.canUpdate ? "default" : "primary"}
            disabled={busy}
            onClick={() => app.installedAppId && open(app.installedAppId)}
          >
            {t("marketplaceApps.open")}
          </Button>
        )}
        {app?.installedAppId && app.canUpdate && (
          <Button
            variant="primary"
            loading={update.isPending}
            onClick={() =>
              app.installedAppId &&
              update.mutate(
                { appId: app.installedAppId, version: app.version },
                {
                  onSuccess: (done) => {
                    toast.show(t("marketplaceApps.updatedToast", { name: done.app.name }), "success");
                    onClose();
                  },
                },
              )
            }
          >
            {t("marketplaceApps.update")}
          </Button>
        )}
        {app && !app.installedAppId && app.canInstall && (
          <Button
            variant="primary"
            loading={install.isPending}
            onClick={() =>
              install.mutate(
                { itemId, input: { shared, version: app.version } },
                {
                  onSuccess: (done) => {
                    toast.show(t("marketplaceApps.addedToast", { name: done.app.name }), "success", {
                      label: t("marketplaceApps.open"),
                      run: () => open(done.app.id),
                    });
                    onClose();
                  },
                },
              )
            }
          >
            {t("marketplaceApps.add")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
