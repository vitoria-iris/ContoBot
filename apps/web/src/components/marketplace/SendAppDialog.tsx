import {
  type LocalApp,
  MARKETPLACE_CATEGORIES,
  type MarketplaceAppPublishPreview,
  type MarketplaceCategory,
  useAppPublishPreview,
  useSendMarketplaceApp,
} from "@contobot/client";
import { errorText } from "@contobot/client/lib/errors";
import { LISTING_LIMITS, tagsOf } from "@contobot/client/lib/marketplace-edit";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  Segmented,
  Select,
  Spinner,
  Textarea,
} from "@contobot/ui";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "@/pages/marketplace.css";
import { AppPage } from "./AppPage";
import { useMarketplaceWords } from "./words";

/** Names a server takes for an installed mini-app. */
const NAME_MAX = 80;

/** What a page seems to hold of people's data, each kind with the first ones found: in its code too, where no one sees it. */
function DataAlerts({ alerts }: { alerts: MarketplaceAppPublishPreview["alerts"] }) {
  const { t } = useTranslation();
  if (alerts.length === 0) return null;
  const nameOf = {
    cpf: "CPF",
    cnpj: "CNPJ",
    email: t("marketplaceApps.email"),
    phone: t("marketplaceApps.phone"),
  };
  return (
    <section className="mp-dataalert" role="alert">
      <b>{t("marketplaceApps.alertsTitle")}</b>
      <ul>
        {alerts.map((a) => (
          <li key={a.kind}>
            <Chip tone="waiting">
              {nameOf[a.kind]} ({a.count})
            </Chip>
            <span>
              {a.examples.join(", ")}
              {a.count > a.examples.length && "…"}
            </span>
          </li>
        ))}
      </ul>
      <p>{t("marketplaceApps.alertsText")}</p>
    </section>
  );
}

/**
 * Sends a mini-app to the Marketplace's review (docs/adr/doug-0263-marketplace-mini-apps.md): its card first, then the
 * page exactly as it becomes public, with its code and what it seems to hold of people's data, and nothing goes before
 * its author says it can.
 */
export function SendAppDialog({ app, onClose }: { app: LocalApp; onClose: () => void }) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const preview = useAppPublishPreview(org.id, app.id);
  return preview.data ? (
    <SendForm preview={preview.data} onClose={onClose} />
  ) : (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("marketplaceApps.send")}
      closeLabel={t("common.close")}
      width={760}
    >
      <DialogBody>
        {preview.isError ? (
          <Alert>{errorText(t, preview.error, i18n.language)}</Alert>
        ) : (
          <div className="mp-apppage mp-apppage--wait" aria-busy="true">
            <Spinner />
            <span className="ac-visually-hidden">{t("common.loadingPage")}</span>
          </div>
        )}
      </DialogBody>
      <DialogFooter bar>
        <Button onClick={onClose}>{t("common.close")}</Button>
      </DialogFooter>
    </Dialog>
  );
}

function SendForm({ preview, onClose }: { preview: MarketplaceAppPublishPreview; onClose: () => void }) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const w = useMarketplaceWords();
  const toast = useToast();
  const id = useId();
  const send = useSendMarketplaceApp(org.id);
  const first = {
    name: preview.card.name.slice(0, NAME_MAX),
    summary: preview.card.summary.slice(0, LISTING_LIMITS.summary),
    description: preview.card.description.slice(0, LISTING_LIMITS.description),
    category: MARKETPLACE_CATEGORIES.find((c) => c === preview.card.category) ?? "productivity",
    tags: preview.card.tags.join(", "),
    authorName: preview.card.authorName,
  };
  const [card, setCard] = useState(first);
  const [step, setStep] = useState<"card" | "page">("card");
  const [view, setView] = useState<"page" | "code">("page");
  const [sure, setSure] = useState(false);
  const change = (patch: Partial<typeof first>) => setCard((now) => ({ ...now, ...patch }));
  const written = Boolean(card.name.trim() && card.summary.trim());
  const note = preview.submission?.state === "rejected" ? preview.submission.note : null;
  const close = () => {
    if (!send.isPending) onClose();
  };
  const submit = () =>
    send.mutate(
      {
        appId: preview.appId,
        input: {
          confirmedPublic: true,
          pageHash: preview.pageHash,
          name: card.name.trim(),
          summary: card.summary.trim(),
          description: card.description.trim(),
          category: card.category,
          tags: tagsOf(card.tags),
          ...(card.authorName.trim() ? { authorName: card.authorName.trim() } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.show(t("marketplaceApps.sentToast", { name: card.name.trim() }), "success");
          onClose();
        },
      },
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={t("marketplaceApps.send")}
      closeLabel={t("common.close")}
      width={760}
      unsaved={sure || Object.keys(first).some((k) => card[k as keyof typeof first] !== first[k as keyof typeof first])}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (step === "card") {
            if (written) setStep("page");
          } else if (sure && !send.isPending) submit();
        }}
      >
        <DialogBody>
          {step === "card" ? (
            <>
              {note && (
                <Alert tone="neutral" icon="info">
                  {t("marketplaceApps.declinedNote", { note })}
                </Alert>
              )}
              <Field label={t("marketplaceApps.name")}>
                <Input value={card.name} maxLength={NAME_MAX} onChange={(e) => change({ name: e.target.value })} />
              </Field>
              <Field label={t("marketplaceApps.summary")}>
                <Input
                  value={card.summary}
                  maxLength={LISTING_LIMITS.summary}
                  onChange={(e) => change({ summary: e.target.value })}
                />
              </Field>
              <Field label={t("marketplaceApps.description")}>
                <Textarea
                  rows={3}
                  value={card.description}
                  maxLength={LISTING_LIMITS.description}
                  onChange={(e) => change({ description: e.target.value })}
                />
              </Field>
              <Field label={t("marketplaceApps.category")}>
                <Select<MarketplaceCategory>
                  value={card.category}
                  onValueChange={(category) => change({ category })}
                  options={MARKETPLACE_CATEGORIES.map((value) => ({ value, label: w.category[value] }))}
                />
              </Field>
              <Field label={t("marketplaceApps.tags")} example={t("marketplaceApps.tagsExample")}>
                <Input value={card.tags} onChange={(e) => change({ tags: e.target.value })} />
              </Field>
              <Field label={t("marketplaceApps.author")}>
                <Input
                  value={card.authorName}
                  maxLength={80}
                  placeholder={first.authorName}
                  onChange={(e) => change({ authorName: e.target.value })}
                />
              </Field>
            </>
          ) : (
            <>
              <Alert tone="neutral" icon="globe">
                {t("marketplaceApps.pageNote")}
              </Alert>
              <DataAlerts alerts={preview.alerts} />
              <div className="mp-appview">
                <Segmented
                  block
                  value={view}
                  onValueChange={setView}
                  label={t("marketplaceApps.seePage")}
                  options={[
                    { value: "page", label: t("marketplaceApps.page") },
                    { value: "code", label: t("marketplaceApps.code") },
                  ]}
                />
                {view === "page" ? (
                  <AppPage orgId={org.id} title={card.name} html={preview.html} />
                ) : (
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys scroll it
                  <pre
                    role="region"
                    className="mp-apppage mp-appcode"
                    tabIndex={0}
                    aria-label={t("marketplaceApps.code")}
                  >
                    {preview.html}
                  </pre>
                )}
                <p className="mp-card__meta">{t("marketplaceApps.staysNote")}</p>
              </div>
              <label className="mp-confirm" htmlFor={id}>
                <Checkbox id={id} checked={sure} onCheckedChange={setSure} disabled={send.isPending} />
                <span>{t("marketplaceApps.confirm")}</span>
              </label>
            </>
          )}
          {send.isError && <Alert>{errorText(t, send.error, i18n.language)}</Alert>}
        </DialogBody>
        <DialogFooter bar>
          {step === "card" ? (
            <Button onClick={close}>{t("common.cancel")}</Button>
          ) : (
            <Button disabled={send.isPending} onClick={() => setStep("card")}>
              {t("common.back")}
            </Button>
          )}
          {/* A button of its own each step, so the press that opens the page is never the one that sends it. */}
          {step === "card" ? (
            <Button key="see" type="submit" variant="primary" disabled={!written}>
              {t("marketplaceApps.seePage")}
            </Button>
          ) : (
            <Button key="send" type="submit" variant="primary" loading={send.isPending} disabled={!sure}>
              {t("marketplaceApps.sendReview")}
            </Button>
          )}
        </DialogFooter>
      </form>
    </Dialog>
  );
}
