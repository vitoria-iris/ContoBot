import {
  type AgentGroup,
  keys,
  useAgentGroups,
  useArchivedChannels,
  useChannelCategories,
  useChannels,
  useCreateWorkspaceFolder,
  useMarkChannelRead,
  useMe,
  useMuteChannel,
  usePortalOverview,
  useServerUpdate,
  useWorkspaceFolders,
} from "@contobot/client";
import { canTalk } from "@contobot/client/lib/audience";
import { FOLDER_LIMIT, sectorFolders, sectorTab } from "@contobot/client/lib/lab-list";
import { waitingComputerByAgent } from "@contobot/client/lib/machine-outages";
import { can } from "@contobot/client/lib/permissions";
import { groupsAreClients } from "@contobot/client/lib/portal";
import { rightHandOf } from "@contobot/client/lib/right-hand";
import { labShape } from "@contobot/client/lib/simple-mode";
import { WORKING_POLL_MS } from "@contobot/client/lib/working";
import { isPersonal, modeKey } from "@contobot/client/lib/workspace-mode";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import {
  type ComponentProps,
  type ReactNode,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import { LivePause } from "@/agent/live";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { FILTER_MARK, Filters, GroupedRow, PULL_TINT, PullOrbit, RoleMark, SkeletonList, SwipeRow, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { useSettledFocus } from "@/ui/settled-focus";
import { useCreateAgent } from "../agents/elsewhere";
import { HouseTextsNotice } from "../agents/HouseTexts";
import { arrangesCategories, categoryHrefs } from "../categories/logic";
import { useCategoryMenus } from "../categories/menus";
import { warmConversation } from "../chat/warm";
import { SetupNotice } from "../computer/SetupWait";
import { chatHref } from "../links/logic";
import { useOpenStart } from "../me/useStart";
import { mayCreate } from "../new/logic";
import { useOpenDm } from "../new/useOpenDm";
import { useMachineOutages } from "../outages/queries";
import { usePortalOn } from "../portal/hooks";
import type { SearchFilter } from "../search/logic";
import { SearchResults } from "../search/SearchResults";
import { useColors, useDirectory, useOrgId, usePullRefresh } from "../shared/hooks";
import { showActionSheet } from "../shared/PickerSheet";
import { PromptForm } from "../shared/PromptForm";
import { useConversations, useHiddenAgents, useWorkingNow } from "../shared/queries";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { useTabHeader } from "../shared/tabHeader";
import { TabScreen } from "../shell/TabScreen";
import { CHATS_SEARCH_ROOM, ChatsSearchBar } from "./ChatsSearchBar";
import { ConversationRowView, UnreadPill } from "./ConversationRowView";
import {
  ALL_TAB,
  categoryOfTab,
  categoryTab,
  folderOfTab,
  folderTab,
  kindOf,
  kindTabs,
  rowsInFolder,
  UNREAD_TAB,
} from "./chat-tabs";
import {
  type ChatSort,
  favoriteRows,
  filedKeysOf,
  folderIsOpen,
  looseAgentRows,
  looseChannelRows,
  loosePeopleRows,
  mentionQuery,
  moreActionIds,
  sortConversations,
  toggleFolderOpen,
  unreadChannelIds,
} from "./clean-list";
import { DeletingNotice } from "./DeletingNotice";
import { FavoritesStrip } from "./FavoritesStrip";
import { FirstAgentEmpty } from "./Greeting";
import { CollapsibleSection, SeeAllRow, useHomeCollapsed } from "./HomeSection";
import { HomeServerError, HomeServerNotice } from "./HomeServerError";
import { labHome, labKeyOf, withoutPinnedLab } from "./lab-list";
import { categoryHref, useLabMenus } from "./lab-menus";
import { agentStarters, type ConversationRow, withoutPinnedAgent, withoutQuietGeneral, withRightHand } from "./logic";
import { PinnedContoCard } from "./PinnedContoCard";
import { shouldShowPinnedConto } from "./pinned-conto";
import { usePins } from "./pins";
import { labParts, openSectorOf, sectorPart, sectorsShown } from "./sectors";
import { TodayStrip } from "./TodayStrip";
import { UpdateHero, UpdateHeroChangelog } from "./UpdateHero";
import { dismissUpdateHero, resolveUpdateHero } from "./update-hero";
import { useAgentRowStates } from "./useHomeNow";
import { useHidesQuietGeneral, useLabSource } from "./useLabSource";
import { useWaitingItems } from "./useWaitingItems";
import { type FolderBranch, workspaceTree } from "./workspace-tree";

/**
 * Conversas, the app's first tab (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): "Hoje" closed to one line
 * over the title, the favorites' faces, the chips and one list, newest first, as a chat app's. A chip narrows the list:
 * what has something new, agents, groups or clients, people, a folder, a sector, a category. Who prefers it divided
 * keeps the sections ("Agrupar por tipo", in the "…"). Above the list, what a workspace has to say on its own: a new
 * version, its computer being prepared, that it is being deleted. While the list loads, rows of its own shape stand in.
 * Empty, it invites the first agent. When the server doesn't answer it says so (`HomeServerError`), over the kept rows
 * as a card, and tries again on its own. A personal workspace (ADR 0159) calls its channels group conversations and,
 * while its person is alone in it, leaves a quiet #general out.
 */
const OTHER_CHANNELS = "otherChannels";
const NO_GROUPS: AgentGroup[] = [];

export function ChatsScreen() {
  return (
    <SheetHostProvider>
      <Home />
    </SheetHostProvider>
  );
}

function Home() {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const { org } = useOrg();
  const personal = isPersonal(org);
  const hideGeneral = useHidesQuietGeneral();
  const focused = useSettledFocus();
  const header = useTabHeader();
  const createAgent = useCreateAgent();
  const createFolder = useCreateWorkspaceFolder(orgId);
  const markRead = useMarkChannelRead(orgId);
  const [sort, setSort] = useState<ChatSort>(() => (readValueSync(STORED.chatSort) === "name" ? "name" : "latest"));
  const [grouped, setGrouped] = useState(() => readValueSync(STORED.chatGrouped) === "1");
  const [foldersOpen, setFoldersOpen] = useState<string[]>(() => {
    try {
      const raw = readValueSync(STORED.cleanFoldersOpen);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const sheet = useSheet();
  // Procurar in place: the roster and the messages that match, as the words come; a chip keeps one kind.
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<SearchFilter>("all");
  const searchKinds: { key: SearchFilter; label: string }[] = [
    { key: "all", label: t("mobile.find.filter.all") },
    { key: "chats", label: t("mobile.find.conversations") },
    { key: "messages", label: t("mobile.find.messages") },
    { key: "files", label: t("mobile.find.files") },
  ];
  const dir = useDirectory();
  const list = useConversations();
  const work = useWorkingNow();
  const waiting = useWaitingItems();
  const { collapsed, toggle } = useHomeCollapsed();
  const categories = useChannelCategories(orgId);
  // An administrator reads every channel (ADR 0151): the ones they aren't in wait at the end of the home.
  const allChannels = useChannels(orgId).data;
  const others = (allChannels ?? []).filter((c) => c.seenAsAdmin);
  // "Clientes" or "Grupos": the web's rule (`groupsAreClients`), a group matched to one of the portal's clients.
  const portalOn = usePortalOn();
  const portal = usePortalOverview(orgId, !personal && portalOn);
  const clientsHere = groupsAreClients(allChannels ?? [], {
    team: !personal,
    portalOn,
    clients: portal.data?.clients,
    failed: portal.isError,
  });
  const archived = useArchivedChannels(orgId).data?.length ?? 0;
  const menus = useCategoryMenus();
  const mute = useMuteChannel(orgId);

  const outages = useMachineOutages();
  const offline = useMemo(() => waitingComputerByAgent(outages.outages), [outages.outages]);
  const { hidden } = useHiddenAgents();
  const agentStates = useAgentRowStates(list.rows, work, waiting.items, offline);
  const pull = usePullRefresh(() => Promise.allSettled([list.refetch(), waiting.refetch(), outages.refetch()]));
  const openDm = useOpenDm();
  const startDm = useCallback((agentId: string) => void openDm({ agentId }), [openDm]);
  // The right hand (ADR 0137) is one of Agentes' rows, by its latest message as every agent; before its first
  // conversation it waits at the list's end, to start one. Outside its audience, none.
  const rightHand = rightHandOf(dir.agents);
  // ContoBot is pinned above the tools (docs/adr/doug-0016-doug-pinned.md): its row leaves Agentes while it is there.
  const pinnedId = rightHand && canTalk(rightHand) ? rightHand.id : undefined;
  const allRows = withRightHand(list.rows, rightHand && canTalk(rightHand) ? rightHand : undefined);
  const starters = useMemo(
    () => withoutPinnedAgent(agentStarters(dir.agents, hidden), pinnedId),
    [dir.agents, hidden, pinnedId],
  );
  const pins = usePins();
  // The lab's shape (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26) has the team's sectors and the person's
  // own categories as chips; Modo Dev and a personal workspace have the channels' categories (ADR 0080).
  const lab = labShape(org);
  const labMenus = useLabMenus(pinnedId);
  const labSource = useLabSource();
  const sourceRows = labSource.length ? labSource : withoutQuietGeneral(allRows, hideGeneral);
  const pinnedRow = pinnedId
    ? [...allRows, ...labSource].find(
        (r): r is Extract<ConversationRow, { kind: "dm" }> =>
          r.kind === "dm" && r.with.type === "agent" && r.with.id === pinnedId,
      )
    : undefined;
  // The team's sectors (agent groups, ADR 0083): only the ones with an agent the list shows.
  const groups = useAgentGroups(orgId).data ?? NO_GROUPS;
  const sectors = lab ? sectorsShown(groups, labSource) : NO_GROUPS;
  const layout = useWorkspaceFolders(orgId).data;
  const tree = layout?.folders.length ? workspaceTree(layout, withoutPinnedAgent(sourceRows, pinnedId)) : null;
  const folders = tree?.folders ?? [];
  const channelCategories = lab
    ? []
    : (categories.data ?? []).filter((x) => sourceRows.some((r) => r.kind === "channel" && r.categoryId === x.id));
  // The chip chosen over the list; one that went falls back to Todas.
  const [tab, setTab] = useState<string>(ALL_TAB);
  const kinds = kindTabs(sourceRows);
  const openSector = openSectorOf(tab, sectors);
  const openCategory = lab ? (labMenus.folders.find((f) => f.id === tab) ?? null) : null;
  const openFolder = folders.find((b) => b.folder.id === folderOfTab(tab)) ?? null;
  const openChannels = channelCategories.find((x) => x.id === categoryOfTab(tab)) ?? null;
  const openKind = kinds.find((k) => k === tab) ?? null;
  const unreadOnly = tab === UNREAD_TAB;
  const chosenTab = unreadOnly || openSector || openCategory || openFolder || openChannels || openKind ? tab : ALL_TAB;
  // A press answers in the chips and in the lists already drawn at once (`usePressedTab`); the rest of the screen
  // follows in a transition.
  const [pressed] = useState(createPressedTab);
  const [picks, setPicks] = useState(0);
  const pickTab = useCallback(
    (k: string) => {
      pressed.set(k);
      startTransition(() => {
        setTab(k);
        setPicks((n) => n + 1);
      });
    },
    [pressed],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: each press the screen caught up with, the same chip again too.
  useEffect(() => {
    // One pressed since is still on its way.
    if (pressed.get() === chosenTab) pressed.set(null);
  }, [picks, chosenTab, pressed]);
  const unreadCount = allRows.filter((r) => r.unread > 0).length;
  const onAll = chosenTab === ALL_TAB;
  const showPinnedConto = shouldShowPinnedConto({
    hasPinnedRow: Boolean(pinnedRow),
    pinnedUnread: pinnedRow?.unread ?? 0,
    unreadOnly,
    narrowed: !onAll && !unreadOnly,
  });
  // The favorites' faces, the right hand's left to its own card over them.
  const favorites = favoriteRows(sourceRows, pins.order).filter((r) => labKeyOf(r) !== `a:${pinnedId}`);
  // Their keys as Todas shows them, for "Mover para cima" / "Mover para baixo".
  labMenus.shownPins.current = favorites.flatMap((r) => labKeyOf(r) ?? []);
  // A list that failed to load isn't an empty workspace: it says the server didn't answer.
  const failed = list.failed && list.rows.length === 0;
  // Agents already in the team fill the home (Agentes) instead of the invitation to create the first one.
  const empty = !tree && !list.loading && !failed && allRows.length === 0 && starters.length === 0 && !pinnedId;
  // One conversation's row: its long press (the lab's menu or the sections'), and swiped left Fixar no topo (or
  // Desafixar) and on a channel Silenciar (or Reativar), on panes.
  const rowMenus = lab ? labMenus : menus;
  // Every visible row joins the shared mobile live-avatar budget (working agents first, capped at MOBILE_ALIVE_MAX).
  const rowOf = (r: ConversationRow, shown: boolean, pinned: boolean, divider = false) => {
    const view = (
      <ConversationRowView
        key={r.key}
        row={r}
        live={shown}
        divider={divider}
        agent={agentStates.get(r.key)}
        pinned={pinned}
        onHold={rowMenus.openRowMenu}
        holdLabel={t("sidebarPins.pin")}
        holdActions={rowMenus.rowActionsOf}
        {...(r.kind === "dm" && !r.channelId ? { onStart: startDm } : {})}
      />
    );
    // Swiped left: Fixar no topo (or Desafixar), the menu's first action, and on a channel Silenciar (or
    // Reativar) beside it, on panes; the row stays opaque over them (the hairline and the sky never show).
    const pin = rowMenus.rowActionsOf(r).find((a) => a.key === "pin");
    if (!pin) return view;
    const pinPane = {
      label: pin.label,
      icon: "pin" as const,
      color: c.agent,
      ink: c.onAgent,
      onAction: pin.run,
    };
    const mutePane =
      r.kind === "channel"
        ? {
            label: t(r.muted ? "mobile.chats.swipe.unmute" : "mobile.chats.swipe.mute"),
            icon: "mute" as const,
            color: c.muted,
            ink: c.bg,
            onAction: () => mute.mutate({ channelId: r.channelId, muted: !r.muted }),
          }
        : null;
    return (
      <SwipeRow key={r.key} right={mutePane ? [pinPane, mutePane] : pinPane}>
        {/* On the stage itself (its lights show through), the swipe's panes hidden until it moves. */}
        <View>{view}</View>
      </SwipeRow>
    );
  };
  // A chip shows its first screen of conversations at once and the rest right after, and stays drawn once seen.
  const keptTabs = useKeptTabs(chosenTab);
  let room = keptTabs.includes(chosenTab) ? Number.POSITIVE_INFINITY : FIRST_ROWS;
  const rowsOf = (rows: readonly ConversationRow[], pinned = false) => {
    const now = rows.slice(0, room);
    room -= now.length;
    return now.map((r, i) => rowOf(r, true, pinned, i > 0));
  };
  const ready = !org?.deletion && !failed && !empty && !list.loading;
  const channelsWord = personal
    ? t("shell.channelsPersonal")
    : clientsHere
      ? t("mobile.vidro.home.clients")
      : t("shell.channels");
  const kindWords = {
    agents: t("mobile.chats.section.agents"),
    channels: channelsWord,
    people: t("mobile.chats.section.people"),
  };
  const newCategory = lab
    ? // At the most categories there may be (`FOLDER_LIMIT`), no "+": one goes before another comes.
      labMenus.folders.length < FOLDER_LIMIT
      ? labMenus.newFolder
      : null
    : arrangesCategories(org)
      ? () => router.push(categoryHrefs.create())
      : null;
  // What a held chip opens: a sector's and a category's own menus.
  const holdOf = (k: string): { name: string; run: () => void } | null => {
    const sector = openSectorOf(k, sectors);
    if (sector && can(org, "manage_agents"))
      return { name: sector.name, run: () => labMenus.sectorMenu(sector.name, sector.id) };
    const own = labMenus.folders.find((f) => f.id === k);
    if (own && lab) return { name: own.name, run: () => labMenus.folderMenu(own) };
    const shared = channelCategories.find((x) => categoryTab(x.id) === k);
    const run = shared ? menus.categoryMenu(shared.id, shared.name) : undefined;
    return shared && run ? { name: shared.name, run } : null;
  };
  const items = [
    { key: ALL_TAB, label: t("lab.all") },
    { key: UNREAD_TAB, label: t("lab.unread"), ...(unreadCount > 0 ? { count: unreadCount } : {}) },
    ...kinds.map((k) => ({ key: k, label: kindWords[k] })),
    ...folders.map((b) => ({ key: folderTab(b.folder.id), label: b.folder.name })),
    // The team's sectors, each with its mark, then the categories.
    ...sectors.map((g) => ({
      key: sectorTab(g.id),
      label: g.name,
      mark: <RoleMark color={g.color ?? "graphite"} icon={g.icon ?? "person"} size={FILTER_MARK} />,
    })),
    ...(lab ? labMenus.folders.map((f) => ({ key: f.id, label: f.name })) : []),
    ...channelCategories.map((x) => ({ key: categoryTab(x.id), label: x.name })),
  ];
  const chips = ready ? (
    <View style={styles.chips}>
      <TabFilters
        pressed={pressed}
        items={items}
        value={chosenTab}
        onChange={pickTab}
        onHold={{
          keys: items.flatMap((x) => (holdOf(x.key) ? [x.key] : [])),
          label: (k) => t("lab.folders.options", { name: holdOf(k)?.name ?? "" }),
          run: (k) => holdOf(k)?.run(),
        }}
        {...(newCategory ? { add: { label: t("lab.folders.new"), onPress: newCategory } } : {})}
      />
    </View>
  ) : undefined;
  // A closed folder or Grupos says how much is unread in it.
  const unreadIn = (rows: readonly ConversationRow[]) => {
    const unread = rows.reduce((n, r) => n + r.unread, 0);
    return unread > 0
      ? { label: t("mobile.chats.unreadLabel", { count: unread }), node: <UnreadPill value={unread} mention={false} /> }
      : null;
  };
  const folderView = (branch: FolderBranch): ReactNode => {
    const { folder, rows, children, count } = branch;
    const closed = !folderIsOpen(foldersOpen, folder.id);
    return (
      <CollapsibleSection
        key={`workspace-folder:${folder.id}`}
        title={folder.name}
        count={count}
        collapsed={closed}
        onToggle={() =>
          setFoldersOpen((now) => {
            const next = toggleFolderOpen(now, folder.id);
            writeValueSync(STORED.cleanFoldersOpen, JSON.stringify(next));
            return next;
          })
        }
        summary={unreadIn(rowsInFolder(branch))}
      >
        <View style={styles.folderContents}>
          {rows.map((r, i) => rowOf(r, !closed, false, i > 0))}
          {children.map(folderView)}
          {!count && !children.length ? (
            <Text variant="small" tone="faint" style={styles.folderEmpty}>
              {t("lab.qg.empty")}
            </Text>
          ) : null}
        </View>
      </CollapsibleSection>
    );
  };
  // A chip's own list, its pinned first; Todas has the favorites' faces for them.
  const narrowed = (): { pinned: ConversationRow[]; rest: ConversationRow[] } => {
    if (openSector || openCategory) {
      const found = labHome(
        labSource,
        pins.pins,
        openSector ? sectorFolders([openSector]) : labMenus.folders,
        pinnedId,
        labMenus.nameOf,
        chosenTab,
        pins.pinOrder,
      );
      const { pinned, rest } = openSector ? withoutPinnedLab(found, pinnedId) : found;
      return { pinned: pinned.map((r) => r.row), rest: rest.map((r) => r.row) };
    }
    const here = sourceRows.filter((r) =>
      unreadOnly
        ? r.unread > 0 && !(showPinnedConto && labKeyOf(r) === `a:${pinnedId}`)
        : openChannels
          ? r.kind === "channel" && r.categoryId === openChannels.id
          : kindOf(r) === openKind,
    );
    return { pinned: [], rest: sortConversations(here, sort) };
  };
  const chipView = () => {
    if (openFolder)
      return (
        <>
          {rowsOf(sortConversations(openFolder.rows, sort))}
          {openFolder.children.map(folderView)}
          {openFolder.count === 0 && openFolder.children.length === 0 ? <Nothing text={t("lab.qg.empty")} /> : null}
        </>
      );
    const { pinned, rest } = narrowed();
    const none = pinned.length + rest.length === 0 && !showPinnedConto;
    return (
      <>
        {pinned.length > 0 ? <View>{rowsOf(pinned, pins.chosen)}</View> : null}
        {rest.length > 0 ? <View>{rowsOf(rest)}</View> : null}
        {none ? <Nothing text={openCategory ? t("lab.folders.empty") : t("lab.noUnread")} /> : null}
        {/* An empty category's way to fill it, as the web's: the screen that made it. */}
        {none && openCategory ? (
          <SeeAllRow label={t("lab.folders.edit")} onPress={() => router.push(categoryHref({ id: openCategory.id }))} />
        ) : null}
      </>
    );
  };

  const me = useMe();
  const serverUpdate = useServerUpdate();
  const [, setHeroRev] = useState(0);
  const [notesOpen, setNotesOpen] = useState(false);
  const heroModel = resolveUpdateHero({
    notice: me.data?.updateAvailable ?? null,
    serverUpdate: serverUpdate.data ?? null,
    locale: i18n.language,
  });
  const showHero = Boolean(heroModel && !query.trim() && !org?.deletion && !failed && !list.loading);
  useEffect(() => {
    if (!showHero) setNotesOpen(false);
  }, [showHero]);

  const dismissHero = useCallback(() => {
    if (!heroModel) return;
    setNotesOpen(false);
    dismissUpdateHero(heroModel.key);
    setHeroRev((n) => n + 1);
  }, [heroModel]);

  const todayStrip =
    ready && !query.trim() ? (
      <SectionErrorBoundary component="TodayStrip" screen="/">
        <View style={styles.widgets}>
          <TodayStrip />
        </View>
      </SectionErrorBoundary>
    ) : undefined;

  const asked = mentionQuery(query);
  const searchWords = asked.mention ? asked.words : query.trim();
  const openMore = () => {
    const ids = moreActionIds({
      canAgent: mayCreate(org, "agent"),
      canFolder: can(org, "administrator"),
      canChannel: mayCreate(org, "channel"),
      archived,
    });
    const run: Record<(typeof ids)[number], () => void> = {
      agent: () => createAgent(),
      folder: () =>
        sheet.open(
          <PromptForm
            title={t("mobile.clean.newFolder")}
            placeholder={t("mobile.clean.folderName")}
            submitLabel={t("mobile.clean.folderCreate")}
            onSubmit={async (name) => {
              await createFolder.mutateAsync({ name });
              sheet.close();
            }}
          />,
        ),
      channel: () => router.push("/new-channel"),
      sort: () =>
        showActionSheet(t("mobile.clean.sort"), [
          {
            label: t("mobile.clean.sortLatest"),
            checked: sort === "latest",
            onPress: () => {
              setSort("latest");
              writeValueSync(STORED.chatSort, "latest");
            },
          },
          {
            label: t("mobile.clean.sortName"),
            checked: sort === "name",
            onPress: () => {
              setSort("name");
              writeValueSync(STORED.chatSort, "name");
            },
          },
        ]),
      group: () => {
        setGrouped(!grouped);
        writeValueSync(STORED.chatGrouped, grouped ? "0" : "1");
      },
      read: () => {
        for (const id of unreadChannelIds(sourceRows)) markRead.mutate(id);
      },
      archived: () => router.push("/archived-channels"),
    };
    const labels: Record<(typeof ids)[number], string> = {
      agent: t("mobile.clean.addAgent"),
      folder: t("mobile.clean.newFolder"),
      channel: t(personal ? "shell.sidebarMenu.newChannelPersonal" : "mobile.clean.newChannel"),
      sort: t("mobile.clean.sort"),
      group: t(grouped ? "phoneNav.oneList" : "phoneNav.groupByType"),
      read: t("mobile.clean.markRead"),
      archived: t("mobile.clean.archived"),
    };
    showActionSheet(
      t("mobile.clean.more"),
      ids.map((id) => ({ label: labels[id], onPress: run[id] })),
    );
  };
  // Todas in sections: the team's folders, agents, groups and people, each closing on its own.
  const groupedView = () => {
    const filed = filedKeysOf(layout?.items ?? []);
    const taken = new Set([
      ...favorites.flatMap((r) => labKeyOf(r) ?? []),
      ...(showPinnedConto ? [`a:${pinnedId}`] : []),
    ]);
    const agents = looseAgentRows(sourceRows, filed, taken);
    // The team's sectors part its agents, then the ones in none.
    const inSectors = labParts(
      agents.flatMap((row) => {
        const key = labKeyOf(row);
        return key ? [{ key, name: "", at: row.at, row }] : [];
      }),
      sectors,
    );
    const parts = [
      ...(inSectors?.sectors ?? []).map(({ sector, rows }) => ({
        key: sectorPart(sector.id),
        title: sector.name,
        rows: rows.map((r) => r.row),
      })),
      { key: "agents", title: kindWords.agents, rows: inSectors ? inSectors.rest.map((r) => r.row) : agents },
      { key: "channels", title: kindWords.channels, rows: looseChannelRows(sourceRows, filed, taken) },
      { key: "people", title: kindWords.people, rows: loosePeopleRows(sourceRows, filed, taken) },
    ];
    return (
      <>
        {folders.map(folderView)}
        {parts.map((p) =>
          p.rows.length > 0 ? (
            <CollapsibleSection
              key={p.key}
              title={p.title}
              count={p.rows.length}
              collapsed={collapsed.includes(p.key)}
              onToggle={() => toggle(p.key)}
              summary={unreadIn(p.rows)}
            >
              {rowsOf(sortConversations(p.rows, sort))}
            </CollapsibleSection>
          ) : null,
        )}
      </>
    );
  };
  const allView = () => {
    const taken = new Set([
      ...favorites.flatMap((r) => labKeyOf(r) ?? []),
      ...(showPinnedConto ? [`a:${pinnedId}`] : []),
    ]);
    return (
      <>
        <FavoritesStrip rows={favorites} onStart={startDm} onHold={rowMenus.openRowMenu} />
        {grouped
          ? groupedView()
          : rowsOf(
              sortConversations(
                sourceRows.filter((r) => !taken.has(labKeyOf(r) ?? "")),
                sort,
              ),
            )}
      </>
    );
  };

  const tabScreen = (
    <TabScreen
      title={t("phoneNav.chats")}
      bare
      {...header}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={PULL_TINT} />}
      pullMark={<PullOrbit refreshing={pull.refreshing} />}
      hidePullConto={showHero}
      find={{
        query,
        onQuery: setQuery,
        chips: <Filters items={searchKinds} value={kind} onChange={(k) => setKind(k as SearchFilter)} />,
      }}
      large
      // Its search sits at the foot of the list (`ChatsSearchBar`).
      noSearch
      actions={[
        // Leads to everyone to talk to, and to a new group: the one action here that starts something.
        {
          icon: "compose",
          sf: "square.and.pencil",
          label: t("places.clean.newChat"),
          main: true,
          onPress: () => router.push("/new"),
        },
        { icon: "more", sf: "ellipsis", label: t("mobile.clean.more"), onPress: openMore },
      ]}
      {...(todayStrip && !showHero ? { above: todayStrip } : {})}
      below={query.trim() ? undefined : chips}
      aboveWithScroll={
        showHero && heroModel
          ? (scrollY) => (
              <>
                <UpdateHero
                  model={heroModel}
                  scrollY={scrollY}
                  notesOpen={notesOpen}
                  paused={notesOpen}
                  onToggleNotes={() => setNotesOpen((prev) => !prev)}
                  onDismiss={dismissHero}
                />
                {todayStrip}
              </>
            )
          : undefined
      }
    >
      {searchWords ? (
        <SearchResults q={searchWords} filter={asked.mention ? "chats" : kind} />
      ) : (
        <>
          {/* Being deleted, its line comes first and alone: its work stopped, nothing else is news (ADR 0088 §7). */}
          {org?.deletion ? (
            <DeletingNotice />
          ) : (
            <>
              <SetupNotice />
              {lab ? null : <HouseTextsNotice />}
              {/* What stopped work is a row inside "Hoje" (`TodayStrip`), its notices whole in a sheet: nothing pushes
                  the conversations down. */}
            </>
          )}
          {list.stale && !failed ? <HomeServerNotice retry={list.refetch} /> : null}
          {/* Fixado: the right hand first, in a compact glass card (never twice below). */}
          {!failed && !empty && !list.loading && showPinnedConto && pinnedRow ? (
            <PinnedContoCard
              row={pinnedRow}
              agent={agentStates.get(pinnedRow.key)}
              onStart={startDm}
              onHold={rowMenus.openRowMenu}
              holdLabel={t("sidebarPins.pin")}
            />
          ) : null}
          {failed ? (
            <HomeServerError retry={list.refetch} />
          ) : empty ? (
            <FirstAgentEmpty />
          ) : list.loading ? (
            // While the list loads: quiet rows, never a count (a "0" read as nothing there).
            <SkeletonList rows={6} />
          ) : (
            <KeptLists key={orgId} shown={chosenTab} kept={keptTabs} pressed={pressed}>
              {onAll ? allView() : chipView()}
            </KeptLists>
          )}
          {onAll && others.length > 0 ? (
            <CollapsibleSection
              title={t(modeKey(org, "shell.otherChannels"))}
              count={others.length}
              collapsed={collapsed.includes(OTHER_CHANNELS)}
              onToggle={() => toggle(OTHER_CHANNELS)}
            >
              {others.map((o) => (
                <GroupedRow key={o.id} icon="lock" label={`#${o.name}`} onPress={() => router.push(chatHref(o.id))} />
              ))}
            </CollapsibleSection>
          ) : null}
          {onAll && archived > 0 && !failed && !list.loading ? (
            <SeeAllRow
              label={t("channel.archivedCount", { count: archived })}
              onPress={() => router.push("/archived-channels")}
            />
          ) : null}
          <View style={{ height: CHATS_SEARCH_ROOM }} />
        </>
      )}
    </TabScreen>
  );

  const notesShown = Boolean(showHero && heroModel && notesOpen);
  return (
    <View style={styles.root}>
      <WhileOnShow orgId={orgId} />
      {/* Under the open release notes the page rests: its loops stop (its own reconnect banner too, one is enough) and
          a screen reader stays in the notes. */}
      <LivePause paused={notesShown}>
        <View
          style={styles.root}
          accessibilityElementsHidden={notesShown}
          importantForAccessibility={notesShown ? "no-hide-descendants" : "auto"}
        >
          {tabScreen}
          {!searchWords ? <ChatsSearchBar query={query} onQuery={setQuery} /> : null}
        </View>
      </LivePause>
      {showHero && heroModel && notesOpen ? (
        <LivePause paused={!focused}>
          <UpdateHeroChangelog
            model={heroModel}
            paused={!focused}
            onClose={() => setNotesOpen(false)}
            onDismiss={dismissHero}
          />
        </LivePause>
      ) : null}
    </View>
  );
}

/** A chip with nothing in it, said in one line. */
function Nothing({ text }: { text: string }) {
  return (
    <Text variant="small" tone="faint" style={styles.folderEmpty}>
      {text}
    </Text>
  );
}

/** Conversations drawn in the frame a chip is pressed: a tall phone's screen of them. */
const FIRST_ROWS = 12;

/** Lists kept drawn behind the one on show: the last chips the person was in. */
const KEPT_TABS = 4;

/**
 * The chips whose whole list is drawn, the latest first. A chip pressed for the first time draws its first rows now and
 * joins them right after, in a transition: the tap answers in the next frame however long the list is.
 */
function useKeptTabs(tab: string): readonly string[] {
  const [kept, setKept] = useState<readonly string[]>([]);
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      startTransition(() =>
        setKept((k) => (k[0] === tab ? k : [tab, ...k.filter((x) => x !== tab)].slice(0, KEPT_TABS))),
      ),
    );
    return () => cancelAnimationFrame(frame);
  }, [tab]);
  return kept;
}

/**
 * The chosen chip's list, the ones seen before drawn out of sight as they were left: going back to Todas shows rows
 * that already exist instead of making each again. A hidden one costs nothing meanwhile (its element is the same, its
 * loops rest) and is brought up to date as it shows.
 */
function KeptLists({
  shown,
  kept,
  pressed,
  children,
}: {
  shown: string;
  kept: readonly string[];
  pressed: PressedTab;
  children: ReactNode;
}) {
  const lists = useRef(new Map<string, ReactNode>());
  lists.current.set(shown, children);
  for (const tab of lists.current.keys()) if (tab !== shown && !kept.includes(tab)) lists.current.delete(tab);
  const now = usePressedTab(pressed, shown);
  const front = lists.current.has(now) ? now : shown;
  return [...lists.current].map(([tab, list]) => (
    <View key={tab} style={tab === front ? null : styles.away}>
      <LivePause paused={tab !== front}>{list}</LivePause>
    </View>
  ));
}

/** The chip just pressed, until the screen has caught up with it: read by the two parts that answer the press. */
type PressedTab = ReturnType<typeof createPressedTab>;
function createPressedTab() {
  let tab: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => tab,
    set: (next: string | null) => {
      if (next === tab) return;
      tab = next;
      for (const l of listeners) l();
    },
    follow: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const usePressedTab = (pressed: PressedTab, chosen: string) =>
  useSyncExternalStore(pressed.follow, pressed.get, pressed.get) ?? chosen;

/** The chips, the one pressed lit in the frame of the press. */
function TabFilters({
  pressed,
  value,
  ...rest
}: ComponentProps<typeof Filters> & { value: string; pressed: PressedTab }) {
  return <Filters {...rest} value={usePressedTab(pressed, value)} />;
}

/**
 * What follows the screen's focus at once, drawing nothing: the screen the person chose to open when the app starts
 * goes over Conversas, once (ADR 0108), and who is working is asked again while the list shows. Read in the list
 * itself, the focus drew every row again in the middle of opening a conversation.
 */
function WhileOnShow({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const focused = useIsFocused();
  useOpenStart(focused);
  useEffect(() => {
    if (!focused) return;
    const timer = setInterval(() => void qc.invalidateQueries({ queryKey: keys.working(orgId) }), WORKING_POLL_MS);
    return () => clearInterval(timer);
  }, [focused, qc, orgId]);
  // The first conversation opens as fast as the next ones.
  useEffect(() => (focused ? warmConversation() : undefined), [focused]);
  return null;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  away: { display: "none" },
  folderContents: { paddingLeft: 16 },
  folderEmpty: { paddingHorizontal: 22, paddingVertical: 8 },
  // The chips sit 4 under the title's row and 8 over the first conversation.
  chips: { paddingTop: 0, paddingBottom: 6 },
  // The widgets 8 under the top bar.
  widgets: { paddingTop: 8 },
});
