import type { MarketplaceAppView } from "@contobot/client";
import { Button, Card, Chip, Icon } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { Tags } from "./parts";
import { categoryName, useMarketplaceWords } from "./words";

/** A mini-app on the Marketplace: what it does, and the way to look at it, which comes before adding it (doug-0263). */
export function AppCard({ app, onLook }: { app: MarketplaceAppView; onLook: () => void }) {
  const { org } = useOrg();
  const { t } = useTranslation();
  const w = useMarketplaceWords();
  const look = t("marketplaceApps.lookNamed", { name: app.name });
  return (
    <Card as="article" className="mp-card" aria-label={app.name}>
      <div className="mp-card__head ac-actline">
        <span className="mp-card__who ac-iconline">
          <span className="mp-tile" aria-hidden="true">
            <Icon name="layers" size={16} />
          </span>
          <b className="mp-card__name">{app.name}</b>
        </span>
        <span className="mp-chips">
          <Chip>{categoryName(w, app.category)}</Chip>
          {app.version > 1 && <Chip>{w.origin.versionChip(app.version)}</Chip>}
          {app.installedAppId && (
            <Chip icon="check" tone="done">
              {t("marketplaceApps.added")}
            </Chip>
          )}
          {app.updateAvailable && (
            <Chip icon="refresh" tone="waiting">
              {t("marketplaceApps.updateBadge")}
            </Chip>
          )}
        </span>
      </div>
      <p className="mp-card__about">{app.summary || app.description}</p>
      {app.authorName && <p className="mp-card__meta">{t("marketplaceApps.by", { author: app.authorName })}</p>}
      <Tags tags={app.tags} />
      <div className="mp-card__acts ac-acts">
        {app.installedAppId && !app.updateAvailable ? (
          <>
            <Button variant="primary" size="sm" asChild>
              <Link to="/org/$orgId/apps/$appId" params={{ orgId: org.id, appId: app.installedAppId }}>
                {t("marketplaceApps.open")}
              </Link>
            </Button>
            <Button size="sm" aria-label={look} onClick={onLook}>
              {w.details}
            </Button>
          </>
        ) : (
          <Button variant="primary" size="sm" aria-label={look} onClick={onLook}>
            {t(app.updateAvailable ? "marketplaceApps.seeUpdate" : "marketplaceApps.look")}
          </Button>
        )}
      </div>
    </Card>
  );
}
