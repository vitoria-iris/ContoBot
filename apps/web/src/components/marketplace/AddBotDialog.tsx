import type { MarketplaceBotView } from "@contobot/client";
import { marketplaceLabels } from "@contobot/i18n/marketplace";
import { Alert, Button, Dialog, DialogBody, DialogFooter, GroupHeading } from "@contobot/ui";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { faceOf, SuggestedAi } from "./parts";
import { useMarketplaceWords } from "./words";

export function AddBotDialog({
  bot,
  onCancel,
  onAdd,
  onDetails,
  busy,
  skills = true,
  knowledge = true,
  error,
}: {
  bot: MarketplaceBotView;
  onCancel: () => void;
  onAdd: () => void;
  onDetails?: () => void;
  busy: boolean;
  skills?: boolean;
  knowledge?: boolean;
  error?: string;
}) {
  const { i18n } = useTranslation();
  const l = marketplaceLabels(i18n.language);
  const w = useMarketplaceWords();
  const included = [
    skills && bot.skills.length ? w.count.skills(bot.skills.length) : null,
    knowledge && bot.knowledge.length ? w.count.knowledge(bot.knowledge.length) : null,
  ].filter(Boolean);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
      title={l.add(bot.name)}
      subtitle={l.check}
      leading={<AgentAvatar agent={faceOf(bot)} size="md" name={bot.name} />}
      closeLabel={w.close}
      width={560}
    >
      <DialogBody className="mp-detail mp-review">
        <section className="mp-facts">
          <GroupHeading title={l.who} level={3} />
          <b>
            {bot.name} · @{bot.handle}
          </b>
          {bot.role && <p className="mp-card__role">{bot.role}</p>}
          <p className="mp-facts__about">{bot.summary || bot.description}</p>
        </section>
        {included.length > 0 && (
          <section className="mp-facts">
            <GroupHeading title={l.included} level={3} />
            <b>{included.join(" · ")}</b>
            {skills && bot.skills.length > 0 && (
              <p className="mp-facts__about">{bot.skills.map((s) => s.name).join(", ")}</p>
            )}
          </section>
        )}
        <SuggestedAi model={bot.suggestedModel} />
        {bot.instructions.trim() && (
          <Alert tone="neutral" icon="info">
            {l.note}{" "}
            {onDetails && (
              <Button variant="link" onClick={onDetails} disabled={busy}>
                {w.details}
              </Button>
            )}
          </Alert>
        )}
        {error && <Alert>{error}</Alert>}
      </DialogBody>
      <DialogFooter bar>
        <Button onClick={onCancel} disabled={busy}>
          {w.cancel}
        </Button>
        <Button variant="primary" loading={busy} disabled={busy} onClick={onAdd}>
          {l.add(bot.name)}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
