import type { MarketplaceBotView, MarketplaceSkillView, MarketplaceSuggestedModel } from "@contobot/client";
import { useDeleteMarketplaceListing, useSendMarketplaceToFeed } from "@contobot/client";
import { marketplaceLabels } from "@contobot/i18n/marketplace";
import { marketplaceReviewOf, marketplaceReviewWords } from "@contobot/i18n/marketplace-review";
import { Button, Chip, Dialog, DialogFooter, GroupHeading } from "@contobot/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { categoryName, useMarketplaceError, useMarketplaceWords } from "./words";

/** A bot's face with none of the workspace's agents behind it: drawn from what the listing says. */
export const faceOf = (bot: MarketplaceBotView) => ({
  name: bot.name,
  handle: bot.handle,
  role: bot.role,
  appearance: bot.appearance ?? undefined,
});

/** "Workspace" or "Comunidade", on what someone published, here or on every server; its own people see its review. */
export function SourceChip({ item }: { item: MarketplaceBotView | MarketplaceSkillView }) {
  const { i18n } = useTranslation();
  const w = useMarketplaceWords();
  if (item.source === "feed") return <Chip>{w.feed.chip}</Chip>;
  const review = item.feed ? marketplaceReviewOf(i18n.language, item).chip : null;
  if (review) return <Chip>{review}</Chip>;
  return item.source === "listing" ? <Chip>{w.visibility[item.visibility]}</Chip> : null;
}

/**
 * A listing of this workspace on its way to every ContoBot server (docs/adr/doug-0151-marketplace-feed.md): how its review
 * stands and why, and before it is sent, what the review means (doug-0259) beside the button that sends it. Its words are
 * corrected from here too, whatever the review said.
 */
export function FeedSend({
  item,
  onEdit,
}: {
  item: MarketplaceBotView | MarketplaceSkillView;
  /** Opens the publish form on this listing's own words. */
  onEdit: () => void;
}) {
  const { org } = useOrg();
  const { i18n } = useTranslation();
  const r = marketplaceReviewWords(i18n.language);
  const say = useMarketplaceError();
  const toast = useToast();
  const send = useSendMarketplaceToFeed(org.id);
  const review = marketplaceReviewOf(i18n.language, item);
  return (
    <div className="mp-feed">
      <div className="ac-actline">
        <span className="mp-chips">
          {review.chip && <Chip>{review.chip}</Chip>}
          <span className="mp-card__meta">{review.text}</span>
        </span>
        {(review.send || item.canPublishVersion) && (
          <span className="ac-acts">
            {item.canPublishVersion && (
              <Button size="sm" icon="edit" disabled={send.isPending} onClick={onEdit}>
                {r.edit}
              </Button>
            )}
            {review.send && (
              <Button
                size="sm"
                icon="upload"
                loading={send.isPending}
                onClick={() =>
                  send.mutate(item.id.replace(/^listing-/, ""), {
                    onSuccess: (sent) => toast.show(sent.state === "approved" ? r.live(item.name) : r.sent(item.name)),
                    onError: (e) => toast.show(say(e), "error"),
                  })
                }
              >
                {review.send}
              </Button>
            )}
          </span>
        )}
      </div>
      {review.send && <p className="mp-card__meta">{r.notice("role" in item ? "bot" : "skill", item.authorName)}</p>}
    </div>
  );
}

/**
 * The AI a bot was made for, in its details and before it is added (docs/adr/doug-0259-marketplace-panel-items.md): words
 * alone, since the workspace may not have that AI connected and the agent starts on its default model.
 */
export function SuggestedAi({ model }: { model?: MarketplaceSuggestedModel | null }) {
  const { i18n } = useTranslation();
  const l = marketplaceLabels(i18n.language);
  if (!model) return null;
  return (
    <section className="mp-facts">
      <GroupHeading title={l.suggestedAi} level={3} />
      <b>{model.label}</b>
      {model.reason && <p className="mp-facts__about">{model.reason}</p>}
      <p className="mp-card__meta">{l.suggestedNote}</p>
    </section>
  );
}

/** An item's tags, the same chips on its card and in its details. */
export function Tags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="mp-chips">
      {tags.map((tag) => (
        <Chip key={tag} className="mp-tag">
          {tag}
        </Chip>
      ))}
    </span>
  );
}

/** Under the details' title: whose it is, where it came from, its category and its tags, then what it is for. */
export function Facts({ item }: { item: MarketplaceBotView | MarketplaceSkillView }) {
  const w = useMarketplaceWords();
  const about = item.description || item.summary;
  return (
    <div className="mp-facts">
      {"role" in item && item.role && <p className="mp-card__role">{item.role}</p>}
      {about && <p className="mp-facts__about">{about}</p>}
      <span className="mp-chips">
        <Chip>{categoryName(w, item.category)}</Chip>
        <Chip>{w.visibility[item.visibility]}</Chip>
        <Chip>{w.origin.versionChip(item.version)}</Chip>
        {item.tags.map((tag) => (
          <Chip key={tag} className="mp-tag">
            {tag}
          </Chip>
        ))}
      </span>
      {item.authorName && <p className="mp-card__meta">{w.by(item.authorName)}</p>}
    </div>
  );
}

/** "Excluir publicação", asked first: the Marketplace loses it, what was imported stays. */
export function DeleteListingButton({
  item,
  onDeleted,
}: {
  item: MarketplaceBotView | MarketplaceSkillView;
  onDeleted: () => void;
}) {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const remove = useDeleteMarketplaceListing(org.id);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="ghost" icon="trash" onClick={() => setAsking(true)}>
        {w.remove.action}
      </Button>
      <Dialog
        open={asking}
        onOpenChange={(open) => !open && !remove.isPending && setAsking(false)}
        title={w.remove.title}
        description={w.remove.text(item.name)}
        closeLabel={w.close}
        width={440}
      >
        <DialogFooter>
          <Button disabled={remove.isPending} onClick={() => setAsking(false)}>
            {w.cancel}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              // The catalog names a listing `listing-<uuid>`, its address the uuid alone (doug-0114).
              remove.mutate(item.id.replace(/^listing-/, ""), {
                onSuccess: () => {
                  toast.show(w.remove.done(item.name));
                  onDeleted();
                },
                onError: (e) => {
                  toast.show(say(e), "error");
                  setAsking(false);
                },
              })
            }
          >
            {w.remove.confirm}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
