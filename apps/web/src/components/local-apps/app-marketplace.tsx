import { instanceQuery, type LocalApp, useTakeMarketplaceAppBack } from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import { Button, Chip, Dialog, DialogFooter, MenuItem, MenuSeparator } from "@contobot/ui";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { AppDialog } from "@/components/marketplace/AppDialog";
import { SendAppDialog } from "@/components/marketplace/SendAppDialog";
import { useToast } from "@/lib/toast";

/**
 * What a mini-app of this workspace has to do with the Marketplace (docs/adr/doug-0263-marketplace-mini-apps.md), for its
 * card and its page: where a copy came from and its new version, or where one of ours stands on its way there.
 */
export function useAppMarketplace(
  orgId: string,
  app: LocalApp | undefined,
): { by: string | null; chips: ReactNode; items: ReactNode; dialogs: ReactNode } {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const takeBack = useTakeMarketplaceAppBack(orgId);
  const reads = useQuery(instanceQuery(useApi())).data?.marketplaceFeed === true;
  const [open, setOpen] = useState<"update" | "send" | "takeBack" | null>(null);
  const close = () => setOpen(null);
  if (!app || app.sample) return { by: null, chips: null, items: null, dialogs: null };

  const from = app.marketplace;
  if (from) {
    return {
      by: from.authorName ? t("marketplaceApps.by", { author: from.authorName }) : null,
      chips: (
        <>
          {!from.shared && <Chip icon="lock">{t("marketplaceApps.onlyYou")}</Chip>}
          {from.updateAvailable && (
            <Chip icon="refresh" tone="waiting">
              {t("marketplaceApps.updateBadge")}
            </Chip>
          )}
        </>
      ),
      items:
        from.updateAvailable && app.canChange ? (
          <MenuItem icon="refresh" onSelect={() => setOpen("update")}>
            {t("marketplaceApps.seeUpdate")}
          </MenuItem>
        ) : null,
      dialogs: open === "update" ? <AppDialog itemId={from.itemKey} name={app.name} onClose={close} /> : null,
    };
  }

  const state = app.submission?.state;
  const there = state === "pending" || state === "approved";
  const mark =
    state === "pending"
      ? t("marketplaceApps.inReview")
      : state === "approved"
        ? t("marketplaceApps.published")
        : state === "rejected"
          ? t("marketplaceApps.declined")
          : null;
  const sends = reads && app.canChange;
  return {
    by: null,
    chips: mark && <Chip>{mark}</Chip>,
    items: sends ? (
      <>
        <MenuSeparator />
        <MenuItem icon="upload" onSelect={() => setOpen("send")}>
          {t(there ? "marketplaceApps.sendCurrent" : "marketplaceApps.send")}
        </MenuItem>
        {there && (
          <MenuItem icon="undo" onSelect={() => setOpen("takeBack")}>
            {t("marketplaceApps.takeBack")}
          </MenuItem>
        )}
      </>
    ) : null,
    dialogs: (
      <>
        {open === "send" && <SendAppDialog app={app} onClose={close} />}
        {open === "takeBack" && (
          <Dialog
            open
            onOpenChange={(next) => !next && !takeBack.isPending && close()}
            title={t("marketplaceApps.takeBack")}
            description={t("marketplaceApps.takeBackText", { name: app.name })}
            closeLabel={t("common.close")}
            width={440}
          >
            <DialogFooter>
              <Button disabled={takeBack.isPending} onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="danger"
                loading={takeBack.isPending}
                onClick={() =>
                  takeBack.mutate(app.id, {
                    onSuccess: () => toast.show(t("marketplaceApps.takenBack", { name: app.name })),
                    onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
                    onSettled: close,
                  })
                }
              >
                {t("marketplaceApps.takeBack")}
              </Button>
            </DialogFooter>
          </Dialog>
        )}
      </>
    ),
  };
}
