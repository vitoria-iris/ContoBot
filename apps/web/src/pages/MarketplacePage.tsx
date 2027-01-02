import type {
  MarketplaceAppView,
  MarketplaceBotView,
  MarketplaceOperationView,
  MarketplaceSkillView,
} from "@contobot/client";
import { useImportMarketplaceBot, useMarketplaceCatalog, useSyncMarketplaceOrg } from "@contobot/client";
import { makesAgents } from "@contobot/client/lib/permissions";
import { marketplaceLabels } from "@contobot/i18n/marketplace";
import {
  Button,
  Dialog,
  DialogBody,
  EmptyState,
  FilterToggle,
  GroupHeading,
  Menu,
  MenuItem,
  PageHeader,
  SearchField,
  Segmented,
  Toolbar,
} from "@contobot/ui";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AskAgentButton } from "@/components/AskAgentButton";
import { useChooseComputer } from "@/components/ChooseComputer";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { AddBotDialog } from "@/components/marketplace/AddBotDialog";
import { AppCard } from "@/components/marketplace/AppCard";
import { AppDialog } from "@/components/marketplace/AppDialog";
import { BotCard } from "@/components/marketplace/BotCard";
import { BotDetailDialog } from "@/components/marketplace/BotDetailDialog";
import { DougHighlight } from "@/components/marketplace/DougHighlight";
import { useBotImported } from "@/components/marketplace/hooks";
import { OperationCard } from "@/components/marketplace/OperationCard";
import { OperationDialog } from "@/components/marketplace/OperationDialog";
import { PublishMarketplaceDialog } from "@/components/marketplace/PublishMarketplaceDialog";
import { faceOf } from "@/components/marketplace/parts";
import { SendSkillDialog } from "@/components/marketplace/SendSkillDialog";
import { SkillCard } from "@/components/marketplace/SkillCard";
import { SkillDetailDialog } from "@/components/marketplace/SkillDetailDialog";
import { searchItems } from "@/components/marketplace/search";
import { categoryName, useMarketplaceError, useMarketplaceWords } from "@/components/marketplace/words";
import { useNewAgent } from "@/components/new-agent/NewAgentDialog";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./marketplace.css";

import { isMarketplaceTab, MARKETPLACE_TABS, type MarketplaceTab } from "./marketplace-tabs";

export { isMarketplaceTab, MARKETPLACE_TABS, type MarketplaceTab };

/**
 * The Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md): the ready-made bots, skills and, where the server has
 * them, mini-apps (docs/adr/doug-0263-marketplace-mini-apps.md), and what this
 * workspace and the server's others published. A bot comes after review, a skill goes to the bots picked. The whole
 * catalog comes once and is narrowed here, so typing and switching never wait on the server.
 */
export function MarketplacePage({
  tab,
  category,
  onFilter,
}: {
  tab: MarketplaceTab;
  category?: string;
  onFilter: (next: { tab: MarketplaceTab; category?: string }) => void;
}) {
  const { t, i18n } = useTranslation();
  const labels = marketplaceLabels(i18n.language);
  const [rules, setRules] = useState(false);
  const newAgent = useNewAgent();
  const navigate = useNavigate();
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const toast = useToast();
  const say = useMarketplaceError();
  const catalog = useMarketplaceCatalog(org.id, { locale: i18n.language });
  const importBot = useImportMarketplaceBot(org.id);
  const chooseComputer = useChooseComputer();
  const syncOrg = useSyncMarketplaceOrg(org.id);
  const imported = useBotImported();
  const [importing, setImporting] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [published, setPublished] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [review, setReview] = useState<MarketplaceBotView | null>(null);
  const [openBot, setBot] = useState<MarketplaceBotView | null>(null);
  const [operation, setOperation] = useState<MarketplaceOperationView | null>(null);
  const [openSkill, setSkill] = useState<MarketplaceSkillView | null>(null);
  const [sending, setSending] = useState<MarketplaceSkillView | null>(null);
  const [app, setApp] = useState<MarketplaceAppView | null>(null);
  const data = catalog.data;
  // Open details say what the catalog says now (a review that moved, words just corrected), not when they opened.
  const bot = openBot && (data?.bots.find((b) => b.id === openBot.id) ?? openBot);
  const skill = openSkill && (data?.skills.find((s) => s.id === openSkill.id) ?? openSkill);
  const everything = [...(data?.bots ?? []), ...(data?.skills ?? [])];
  const allOperations = data?.operations ?? [];
  const allApps = data?.apps ?? [];
  // A server without mini-apps never names them; while it loads, the address may.
  const tabs = MARKETPLACE_TABS.filter((value) => value !== "apps" || data?.apps !== undefined);
  const updatesCount = everything.filter((item) => item.updateAvailable).length;
  const anyPublished = everything.some((item) => item.source === "listing");
  // Only the categories that hold something, and the one in the address, so it can always be turned off.
  const categories = (data?.categories ?? []).filter(
    (c) => c === category || [...everything, ...allOperations, ...allApps].some((item) => item.category === c),
  );
  // The filter goes with the last listing: its toggle would be gone, and nothing could turn it off.
  const onlyPublished = published && anyPublished;
  const narrowed = <T extends MarketplaceBotView | MarketplaceSkillView>(items: T[]) =>
    searchItems(items, query).filter(
      (item) => (!category || item.category === category) && (!onlyPublished || item.source === "listing"),
    );
  // A tab the page doesn't know shows everything, as the route does.
  const shown: MarketplaceTab = tabs.includes(tab) || (!data && isMarketplaceTab(tab)) ? tab : "all";
  const bots = data && (shown === "all" || shown === "bots") ? narrowed(data.bots) : [];
  const home = shown === "all" && !query.trim() && !category && !onlyPublished;
  const featured = home ? bots.find((b) => b.source === "builtin") : undefined;
  const create = () =>
    newAgent ? newAgent.open() : void navigate({ to: "/org/$orgId/agents/new", params: { orgId: org.id } });
  const skills = data && (shown === "all" || shown === "skills") ? narrowed(data.skills) : [];
  // Curated only: nothing published is an operation, so "Publicados" leaves none.
  const operations =
    data && (shown === "all" || shown === "operations") && !onlyPublished
      ? searchItems(allOperations, query).filter((op) => !category || op.category === category)
      : [];
  // None is a listing of this workspace's: one sent lives in its own page until it is approved.
  const apps =
    (shown === "all" || shown === "apps") && !onlyPublished
      ? searchItems(allApps, query).filter((a) => !category || a.category === category)
      : [];
  const found = bots.length + skills.length + operations.length + apps.length;
  const reset = () => {
    setQuery("");
    setPublished(false);
    onFilter({ tab });
  };
  const importNow = async (item: MarketplaceBotView) => {
    const on = await chooseComputer(org.id);
    if (!on) return;
    setImporting(item.id);
    importBot.mutate(
      { itemId: item.id, input: { locale: i18n.language, ...on } },
      {
        onSuccess: (result) => {
          setReview(null);
          imported(result);
        },
        onError: (e) => {
          setReview(null);
          toast.show(say(e), "error");
        },
        onSettled: () => setImporting(null),
      },
    );
  };
  return (
    <div className="page page--list marketplace">
      <PageHeader
        title={w.title}
        meta={w.subtitle}
        actions={
          <div className="ac-acts">
            {updatesCount > 0 && (
              <Button
                icon="refresh"
                loading={syncOrg.isPending}
                onClick={() =>
                  syncOrg.mutate(undefined, {
                    onSuccess: (res) => toast.show(w.origin.syncedAll(res.agents.length, res.skills.length)),
                    onError: (e) => toast.show(say(e), "error"),
                  })
                }
              >
                {w.origin.syncAll(updatesCount)}
              </Button>
            )}
            {data?.permissions.canPublish && (
              <Button icon="upload" onClick={() => setPublishing(true)}>
                {w.publish}
              </Button>
            )}
            {data && (data.permissions.canPublish || makesAgents(org)) && (
              <Menu
                label={t("places.session.more")}
                align="end"
                trigger={<Button variant="ghost" iconOnly icon="more" aria-label={t("places.session.more")} />}
              >
                {data.permissions.canPublish && (
                  <MenuItem icon="info" onSelect={() => setRules(true)}>
                    {labels.rules}
                  </MenuItem>
                )}
                {makesAgents(org) && (
                  <MenuItem icon="plus" onSelect={create}>
                    {labels.own}
                  </MenuItem>
                )}
              </Menu>
            )}
          </div>
        }
      />
      {featured && (
        <section className="mp-feature" aria-labelledby="mp-feature-name">
          <div className="mp-feature__copy">
            <h2>{featured.summary || featured.role || featured.name}</h2>
            {featured.description && featured.description !== featured.summary && <p>{featured.description}</p>}
            {featured.authorName && <p>{w.by(featured.authorName)}</p>}
            {featured.tags.length > 0 && (
              <ul>
                {featured.tags.map((tag) => (
                  <li key={tag}>{tag}</li>
                ))}
              </ul>
            )}
            <Button onClick={() => setBot(featured)}>{labels.view(featured.name)}</Button>
          </div>
          <div className="mp-feature__person">
            <AgentAvatar agent={faceOf(featured)} size="xl" name={featured.name} />
            <div className="mp-feature__person-text">
              <b id="mp-feature-name">{featured.name}</b>
              <span>{featured.role}</span>
            </div>
          </div>
        </section>
      )}
      {home && data?.permissions.canPublish && (
        <div className="mp-publish">
          <b>{labels.share}</b>
          <Button variant="link" onClick={() => setRules(true)}>
            {labels.rules}
          </Button>
        </div>
      )}
      {rules && data?.permissions.canPublish && (
        <Dialog open title={labels.rules} closeLabel={w.close} onOpenChange={setRules}>
          <DialogBody>
            <h3>{w.publishing.bot}</h3>
            <p>{w.publishing.botNote}</p>
            <h3>{w.publishing.skill}</h3>
            <p>{w.publishing.skillNote}</p>
            <Button
              variant="primary"
              onClick={() => {
                setRules(false);
                setPublishing(true);
              }}
            >
              {w.publish}
            </Button>
          </DialogBody>
        </Dialog>
      )}
      <Toolbar
        label={w.filters}
        search={
          <SearchField
            aria-label={w.search}
            placeholder={w.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            clearLabel={w.clearSearch}
          />
        }
      >
        <Segmented
          value={shown}
          onValueChange={(next) => onFilter({ tab: next, category })}
          label={w.view}
          options={tabs.map((value) => ({
            value,
            label: value === "apps" ? t("marketplaceApps.tab") : w.tabs[value],
          }))}
        />
        {anyPublished && (
          <FilterToggle pressed={onlyPublished} onPressedChange={setPublished}>
            {w.published}
          </FilterToggle>
        )}
        {categories.map((c) => (
          <FilterToggle
            key={c}
            pressed={category === c}
            onPressedChange={(on) => onFilter({ tab, category: on ? c : undefined })}
          >
            {categoryName(w, c)}
          </FilterToggle>
        ))}
      </Toolbar>
      {/* The Doug team's agents this workspace lacks, first (docs/adr/doug-0051-team-by-business.md, addendum 2026-12-06). */}
      {(shown === "all" || shown === "bots") && !category && !onlyPublished && data && (
        <DougHighlight query={query} canAdd={data.permissions.canImportBots} />
      )}
      {catalog.isLoading && <LoadingCards count={6} />}
      {catalog.isError && !data && <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />}
      {data && found === 0 && (
        <EmptyState
          size="page"
          icon="search"
          title={w.empty.title}
          actions={<Button onClick={reset}>{w.empty.reset}</Button>}
        >
          {w.empty.text}
        </EmptyState>
      )}
      {data && found > 0 && (
        <div className="ac-groups">
          {operations.length > 0 && (
            <section aria-labelledby="mp-operations">
              <GroupHeading id="mp-operations" title={w.tabs.operations} count={operations.length} />
              <ul className="mp-grid" aria-labelledby="mp-operations">
                {operations.map((op) => (
                  <li key={op.id}>
                    <OperationCard
                      operation={op}
                      canInstall={data.permissions.canImportBots}
                      onInstall={() => setOperation(op)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {bots.length > 0 && (
            <section aria-labelledby="mp-bots">
              <GroupHeading id="mp-bots" title={w.tabs.bots} count={bots.length} />
              <ul className="mp-grid" aria-labelledby="mp-bots">
                {bots.map((b) => (
                  <li key={b.id}>
                    <BotCard
                      bot={b}
                      canImport={data.permissions.canImportBots}
                      importing={importing === b.id}
                      busy={importBot.isPending}
                      onImport={() => setReview(b)}
                      onDetails={() => setBot(b)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {skills.length > 0 && (
            <section aria-labelledby="mp-skills">
              <GroupHeading id="mp-skills" title={w.tabs.skills} count={skills.length} />
              <ul className="mp-grid" aria-labelledby="mp-skills">
                {skills.map((s) => (
                  <li key={s.id}>
                    <SkillCard skill={s} onSend={() => setSending(s)} onDetails={() => setSkill(s)} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {apps.length > 0 && (
            <section aria-labelledby="mp-apps">
              <GroupHeading id="mp-apps" title={t("marketplaceApps.tab")} count={apps.length} />
              <ul className="mp-grid" aria-labelledby="mp-apps">
                {apps.map((a) => (
                  <li key={a.id}>
                    <AppCard app={a} onLook={() => setApp(a)} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {home && data && makesAgents(org) && (
        <div className="mp-publish">
          <AskAgentButton draft={t("rightHand.intro.again.messagePersonal")} />
          <Button icon="plus" onClick={create}>
            {labels.own}
          </Button>
        </div>
      )}
      {data && operation && (
        <OperationDialog
          key={operation.id}
          operation={operation}
          canInstall={data.permissions.canImportBots}
          onClose={() => setOperation(null)}
        />
      )}
      {review && data?.permissions.canImportBots && (
        <AddBotDialog
          bot={review}
          busy={importBot.isPending}
          onCancel={() => setReview(null)}
          onDetails={() => {
            setBot(review);
            setReview(null);
          }}
          onAdd={() => importNow(review)}
        />
      )}
      {data && bot && (
        <BotDetailDialog
          key={bot.id}
          bot={bot}
          canImport={data.permissions.canImportBots}
          canSendToFeed={data.permissions.canSendToFeed ?? false}
          onClose={() => setBot(null)}
        />
      )}
      {skill && (
        <SkillDetailDialog
          key={skill.id}
          skill={skill}
          canSendToFeed={data?.permissions.canSendToFeed ?? false}
          onClose={() => setSkill(null)}
          onSend={() => {
            setSkill(null);
            setSending(skill);
          }}
          onBot={(id) => {
            const found = data?.bots.find((b) => b.id === id);
            if (!found) return;
            setSkill(null);
            setBot(found);
          }}
        />
      )}
      {data && sending && (
        <SendSkillDialog
          key={sending.id}
          skill={sending}
          agents={data.editableAgents}
          permissions={data.permissions}
          onClose={() => setSending(null)}
        />
      )}
      {app && <AppDialog key={app.id} itemId={app.id} name={app.name} onClose={() => setApp(null)} />}
      {publishing && <PublishMarketplaceDialog onClose={() => setPublishing(false)} />}
    </div>
  );
}
