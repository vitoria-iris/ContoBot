import {
  useAgentGroups,
  useAllAgents,
  useArchivedChannels,
  useChannels,
  useDms,
  useMarkChannelRead,
  useNotificationCount,
  usePortalOverview,
  usePortalToSchedule,
  useWaitingOnMe,
  useWorkspaceFolders,
} from "@contobot/client";
import { hiddenAgentIds, mayAsk } from "@contobot/client/lib/audience";
import { setDraftFor } from "@contobot/client/lib/drafts";
import { agentGrammar } from "@contobot/client/lib/grammar";
import { sectorsWith } from "@contobot/client/lib/lab-list";
import { can, makesAgents } from "@contobot/client/lib/permissions";
import { clientRoomOf } from "@contobot/client/lib/portal";
import { rightHandOf } from "@contobot/client/lib/right-hand";
import { labShape } from "@contobot/client/lib/simple-mode";
import { badgeCount } from "@contobot/client/lib/unread";
import { Dialog, DialogBody, Icon, Menu, MenuItem, MenuSeparator } from "@contobot/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDirectory } from "@/hooks/useDirectory";
import { useAgentPresence, usePersonPresence } from "@/hooks/usePresence";
import { useSidebarPins } from "@/hooks/useSidebarPins";
import { type SectionId, useSidebarSections } from "@/hooks/useSidebarSections";
import { useUnreadTitle } from "@/hooks/useUnreadTitle";
import { markOpen } from "@/lib/perf";
import { AgentDoingLine } from "../AgentDoingLine";
import { conversationRows, type Row, rowFace, when } from "../lab/conversation-rows";
import { useOrg } from "../org-context";
import { MyFace } from "../ProfilePhotoView";
import { countToSchedule, noticesTo } from "../phone-places";
import { openPalette } from "../shell-events";
import { ClientFaces } from "../sidebar-helpers";
import { usePortalOn } from "../sidebar-setup-hooks";
import { ALL_TAB, type InboxBranch, inboxChips, inboxRows, inboxStrip, inboxTab, inboxTree, UNREAD_TAB } from "./scope";
import "./inbox.css";

const LazyNewChannelDialog = lazy(() => import("../NewChannelDialog").then((m) => ({ default: m.NewChannelDialog })));
const LazyArchivedChannels = lazy(() =>
  import("../ArchivedChannelsDialog").then((m) => ({ default: m.ArchivedChannelsDialog })),
);
const LazyQgNewFolder = lazy(() => import("../lab/QgTree").then((m) => ({ default: m.QgNewFolder })));

const NO_TREE = { folders: [], items: [] };

/**
 * The conversations as one list (docs/adr/doug-0248-one-list-browser.md): a phone browser's home, and the left side of
 * a tablet's. On top the person's face (the menu), the search and "+"; then what waits on them in one band; the
 * ContoBot and the pinned as faces; a chip per sector and category; and on Todas the workspace's folders, which open and
 * close, over every other conversation, the latest message on top.
 */
export function Inbox() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const orgId = org.id;
  const dir = useDirectory(orgId);
  const agentsKnown = useAllAgents(orgId).data !== undefined;
  const dms = useDms(orgId).data;
  const channels = useChannels(orgId).data;
  const hidden = useMemo(() => hiddenAgentIds(org, dir.agents), [org, dir.agents]);
  useUnreadTitle(orgId, hidden);
  const { view, order } = useSidebarPins();
  const groups = useAgentGroups(orgId).data ?? [];
  const tree = useWorkspaceFolders(orgId).data ?? NO_TREE;
  const [chosen, setChosen] = useState(ALL_TAB);
  const [byName, setByName] = useState(false);

  const { agentRows, personRows, groupRows } = conversationRows({
    t,
    meId: me.user.id,
    agents: dir.agents,
    members: dir.members,
    dms,
    channels: channels ?? [],
    hidden,
  });
  const rows = [...agentRows, ...personRows, ...groupRows];
  const parts = { sectors: sectorsWith(groups, agentRows), categories: view.folders ?? [] };
  const chips = inboxChips(parts);
  const tab = inboxTab(chosen, chips);
  const strip = inboxStrip(rows, order);
  const branches = tab === ALL_TAB ? inboxTree(tree, rows) : [];
  const apart = new Set<string>([...strip, ...branches.flatMap((b) => b.all)].map((r) => r.key));
  const shown = inboxRows(tab, rows, parts, new Set<string>(order), byName, apart);
  const sections = useSidebarSections(me.user.id, orgId);
  const unread = rows.filter((r) => r.unread > 0).length;
  // A client's room shows who spoke last in it; any other group is its photo or a round "#", as in the sidebar.
  const portalOn = usePortalOn();
  const clients = usePortalOverview(orgId, portalOn).data?.clients;
  const doug = agentRows.find((r) => r.doug)?.agent?.id ?? null;
  const face = (r: Row) =>
    clients && r.channel?.lastMessage && clientRoomOf(r.channel, clients) ? (
      <ClientFaces last={r.channel.lastMessage} rightHandId={doug} />
    ) : null;
  const item = (r: Row) => <InboxItem key={r.key} row={r} face={face(r)} />;
  const loading = !agentsKnown || dms === undefined || channels === undefined;

  return (
    <div className="inbox">
      <h1 className="ac-visually-hidden">{t("places.conversations")}</h1>
      <div className="inbox__top">
        <Link
          to="/org/$orgId/menu"
          params={{ orgId }}
          className="inbox__round inbox__me"
          aria-label={t("shell.openNav")}
        >
          <MyFace size="md" />
        </Link>
        <span className="inbox__acts">
          <button type="button" className="inbox__round" aria-label={t("palette.jump")} onClick={openPalette}>
            <Icon name="search" size={20} />
          </button>
          <InboxNew byName={byName} onByName={setByName} rows={rows} />
        </span>
      </div>
      <DecisionsBand />
      <InboxStrip rows={strip} face={face} />
      <fieldset className="inbox__chips" aria-label={t("lab.show")}>
        {[
          { tab: ALL_TAB, name: t("lab.all"), count: 0 },
          { tab: UNREAD_TAB, name: t("lab.unread"), count: unread },
          ...chips.map((c) => ({ ...c, count: 0 })),
        ].map((c) => (
          <button
            key={c.tab}
            type="button"
            className="inbox__chip"
            aria-pressed={c.tab === tab}
            onClick={() => setChosen(c.tab)}
          >
            {c.name}
            {c.count > 0 ? <span className="inbox__chip-count">{badgeCount(c.count)}</span> : null}
          </button>
        ))}
      </fieldset>
      {loading && rows.length === 0 ? (
        <div className="inbox__ghost" role="status" aria-label={t("common.loadingList")}>
          {["62%", "48%", "70%", "54%", "66%", "50%"].map((w) => (
            <span key={w} style={{ "--w": w } as never} />
          ))}
        </div>
      ) : shown.length === 0 && apart.size === 0 ? (
        <p className="inbox__empty">
          {tab === UNREAD_TAB ? t("lab.noUnread") : tab === ALL_TAB ? t("lab.noMatch") : t("lab.folders.empty")}
        </p>
      ) : (
        <ul className="inbox__list">
          {branches.map((b) => (
            <InboxFolder key={b.folder.id} branch={b} sections={sections} item={item} />
          ))}
          {shown.map(item)}
        </ul>
      )}
    </div>
  );
}

/** What waits on the person: how many decisions and what the first ones are. Nothing waiting, nothing drawn. */
function DecisionsBand() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const portalOn = usePortalOn();
  const waiting = useNotificationCount(org.id).data?.waiting ?? 0;
  const toSchedule = usePortalToSchedule(org.id, portalOn && can(org, "assign_work")).data?.items ?? [];
  const asked = useWaitingOnMe(org.id).data?.items ?? [];
  const count = waiting + (portalOn ? countToSchedule(toSchedule) : 0);
  if (count === 0) return null;
  const what = asked
    .slice(0, 3)
    .map((i) => i.question.trim())
    .filter(Boolean)
    .join(", ");
  return (
    <Link to={noticesTo(labShape(org))} params={{ orgId: org.id }} className="inbox__band">
      <span className="inbox__band-words">
        <b>{t("places.inbox.decisions", { count })}</b>
        {what ? <small>{what}</small> : null}
      </span>
      <Icon name="chevronRight" size={18} />
    </Link>
  );
}

/** The ContoBot and what the person pinned, as faces: they stay on top whatever chip is on. */
function InboxStrip({ rows, face }: { rows: readonly Row[]; face: (r: Row) => ReactNode }) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  return (
    <ul className="inbox__strip" aria-label={t("places.clean.favorites")}>
      {rows.map((r) => (
        <li key={r.key}>
          <RowLink row={r} className="inbox__pin">
            <span className="inbox__pin-face">
              {face(r) ?? rowFace(r, null)}
              {r.unread > 0 ? (
                <span className="inbox__count" role="img" aria-label={t("shell.unread", { count: r.unread })}>
                  {badgeCount(r.unread)}
                </span>
              ) : null}
            </span>
            <span className="inbox__pin-name">{r.name}</span>
          </RowLink>
        </li>
      ))}
    </ul>
  );
}

/** A folder of the workspace (a QG), which opens and closes, its conversations and the folders inside it under it. */
function InboxFolder({
  branch: { folder, rows, children, all },
  sections,
  item,
}: {
  branch: InboxBranch<Row>;
  sections: Pick<ReturnType<typeof useSidebarSections>, "isOpen" | "toggle">;
  item: (r: Row) => ReactNode;
}) {
  const { t } = useTranslation();
  const id: SectionId = `lab:qg:${folder.id}`;
  const open = sections.isOpen(id);
  const bodyId = `inbox-folder-${folder.id}`;
  const unread = all.reduce((n, r) => n + r.unread, 0);
  return (
    <li className="inbox__folder">
      <button
        type="button"
        className="inbox__folder-head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => sections.toggle(id)}
      >
        <Icon name="chevronDown" size={16} className="inbox__folder-chev" />
        <Icon name="folder" size={18} style={folder.color ? { color: folder.color } : undefined} />
        <span className="inbox__folder-name">{folder.name}</span>
        {!open && unread > 0 ? (
          <span className="inbox__count" role="img" aria-label={t("shell.unread", { count: unread })}>
            {badgeCount(unread)}
          </span>
        ) : (
          <span className="inbox__folder-total" aria-hidden="true">
            {all.length}
          </span>
        )}
        <span className="ac-visually-hidden">{t("lab.qg.count", { count: all.length })}</span>
      </button>
      {open ? (
        <ul id={bodyId} className="inbox__folder-list">
          {rows.map(item)}
          {children.map((b) => (
            <InboxFolder key={b.folder.id} branch={b} sections={sections} item={item} />
          ))}
          {rows.length === 0 && children.length === 0 ? (
            <li className="inbox__folder-empty">{t("lab.qg.empty")}</li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/** A conversation's address, by what it is with. */
function RowLink({ row: r, className, children }: { row: Row; className: string; children: ReactNode }) {
  const { org } = useOrg();
  const common = { className, onClick: () => r.channelId && markOpen(r.channelId) };
  return r.agent ? (
    <Link {...common} to="/org/$orgId/dm/agent/$agentId" params={{ orgId: org.id, agentId: r.agent.id }}>
      {children}
    </Link>
  ) : r.member ? (
    <Link {...common} to="/org/$orgId/dm/person/$userId" params={{ orgId: org.id, userId: r.member.userId }}>
      {children}
    </Link>
  ) : (
    <Link {...common} to="/org/$orgId/c/$channelId" params={{ orgId: org.id, channelId: r.channelId ?? "" }}>
      {children}
    </Link>
  );
}

/** One conversation: its face, its name with an agent's role, when and what it last said, how much waits. */
function InboxItem({ row: r, face }: { row: Row; face: ReactNode }) {
  const { t, i18n } = useTranslation();
  const agent = useAgentPresence(r.agent?.id ?? null);
  const person = usePersonPresence(r.member?.userId ?? null);
  const role = r.agent?.role?.trim();
  const working = agent?.work?.state === "working";
  return (
    <li>
      <RowLink row={r} className="inbox__row">
        <span className="inbox__face">{face ?? rowFace(r, person?.presence ?? null)}</span>
        <span className="inbox__text">
          <span className="inbox__line">
            <b className="inbox__name">{r.name}</b>
            {role ? <span className="inbox__role">{role}</span> : null}
            {r.at ? (
              <time className="inbox__time" dateTime={r.at}>
                {when(i18n.language, r.at)}
              </time>
            ) : null}
          </span>
          <span className="inbox__line">
            {working && r.agent ? (
              <AgentDoingLine agentId={r.agent.id} className="inbox__said inbox__said--doing" askStep />
            ) : (
              <span className="inbox__said">{agent?.waiting ? t("shell.waiting") : (r.line ?? "")}</span>
            )}
            {r.unread > 0 ? (
              <span
                className="inbox__count"
                role="img"
                data-quiet={!r.calls || undefined}
                aria-label={t("shell.unread", { count: r.unread })}
              >
                {badgeCount(r.unread)}
              </span>
            ) : null}
          </span>
        </span>
      </RowLink>
    </li>
  );
}

/** "+": a conversation, an agent, a folder or a channel; then how the list stands. */
function InboxNew({
  byName,
  onByName,
  rows,
}: {
  byName: boolean;
  onByName: (byName: boolean) => void;
  rows: readonly Row[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const right = rightHandOf(useDirectory(org.id).agents);
  // Who can't talk to it (or a workspace with none) goes straight to the form.
  const asked = right && mayAsk(org, right) ? right : null;
  const mark = useMarkChannelRead(org.id);
  const archived = useArchivedChannels(org.id).data?.length ?? 0;
  const [open, setOpen] = useState<"agent" | "folder" | "channel" | "archived" | null>(null);
  const close = () => setOpen(null);
  const form = () => void navigate({ to: "/org/$orgId/agents/new", params: { orgId: org.id } });
  return (
    <>
      <Menu
        align="end"
        label={t("places.clean.more")}
        trigger={
          <button type="button" className="inbox__round" aria-label={t("places.clean.more")}>
            <Icon name="plus" size={20} />
          </button>
        }
      >
        <MenuItem icon="edit" onSelect={openPalette}>
          {t("places.clean.newChat")}
        </MenuItem>
        {makesAgents(org) ? (
          <MenuItem icon="agent" onSelect={() => (asked ? setOpen("agent") : form())}>
            {t("places.clean.addAgent")}
          </MenuItem>
        ) : null}
        {can(org, "administrator") ? (
          <MenuItem icon="folderPlus" onSelect={() => setOpen("folder")}>
            {t("places.clean.newFolder")}
          </MenuItem>
        ) : null}
        {can(org, "create_channels") ? (
          <MenuItem icon="channel" onSelect={() => setOpen("channel")}>
            {t("places.clean.newChannel")}
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem icon="sortDesc" onSelect={() => onByName(!byName)}>
          {byName ? t("places.clean.sortLatest") : t("places.clean.sortName")}
        </MenuItem>
        <MenuItem
          icon="checks"
          onSelect={() => {
            for (const r of rows) if (r.unread > 0 && r.channelId) mark.mutate(r.channelId);
          }}
        >
          {t("places.clean.markRead")}
        </MenuItem>
        {archived > 0 ? (
          <MenuItem icon="archive" onSelect={() => setOpen("archived")}>
            {t("places.clean.archived")}
          </MenuItem>
        ) : null}
      </Menu>
      {/* The phone app's two ways: ask the right hand, or fill the form in. */}
      <Dialog
        open={open === "agent" && Boolean(asked)}
        onOpenChange={(on) => !on && close()}
        title={t("places.clean.addAgent")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <div className="inbox__ways">
            {asked ? (
              <button
                type="button"
                onClick={() => {
                  close();
                  setDraftFor(`agent:${asked.id}`, t("newAgent.askDraft"));
                  void navigate({
                    to: "/org/$orgId/dm/agent/$agentId",
                    params: { orgId: org.id, agentId: asked.id },
                  });
                }}
              >
                {t("issues.askButton", agentGrammar(asked.name))}
              </button>
            ) : null}
            <Link to="/org/$orgId/agents/new" params={{ orgId: org.id }} onClick={close}>
              {t("newAgent.fillMyself")}
            </Link>
          </div>
        </DialogBody>
      </Dialog>
      <Suspense fallback={null}>
        {open === "folder" ? <LazyQgNewFolder onClose={close} /> : null}
        {open === "channel" ? <LazyNewChannelDialog open onOpenChange={(on) => !on && close()} /> : null}
        {open === "archived" ? <LazyArchivedChannels open onClose={close} /> : null}
      </Suspense>
    </>
  );
}
