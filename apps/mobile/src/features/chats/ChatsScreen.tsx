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
import { FOLDER_LIMIT, sectorOfTab, sectorTab } from "@contobot/client/lib/lab-list";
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
import {
  Button,
  FILTER_MARK,
  Filters,
  GroupedRow,
  Icon,
  PULL_TINT,
  PullOrbit,
  RoleMark,
  SCREEN_X,
  SkeletonList,
  SwipeRow,
  Text,
} from "@/ui";
import { router } from "@/ui/navigation";
import { PAGE_X, PLACE_X } from "@/ui/rhythm";
import { useSettledFocus } from "@/ui/settled-focus";
import { useCreateAgent } from "../agents/elsewhere";
import { HouseTextsNotice } from "../agents/HouseTexts";
import { AiLimitNotices } from "../ai/AiLimitNotices";
import { useCategoryMenus } from "../categories/menus";
import { warmConversation } from "../chat/warm";
import { SetupNotice } from "../computer/SetupWait";
import { AddWidgetSheet } from "../home/AddWidgetSheet";
import { HomeWidgets } from "../home/HomeWidgets";
import { useHomeWidgets } from "../home/useHomeWidgets";
import { useAvailableWidgets } from "../home/WidgetBodies";
import { widgetsShown } from "../home/widgets";
import { chatHref } from "../links/logic";
import { useOpenStart } from "../me/useStart";
import { mayCreate } from "../new/logic";
import { useOpenDm } from "../new/useOpenDm";
import { OutageNotices } from "../outages/OutageNotice";
import { useMachineOutages } from "../outages/queries";
import { usePortalOn } from "../portal/hooks";
import { useColors, useDirectory, useOrgId, usePullRefresh } from "../shared/hooks";
import { firstName, greetingKey } from "../shared/logic";
import { showActionSheet } from "../shared/PickerSheet";
import { PromptForm } from "../shared/PromptForm";
import { useConversations, useHiddenAgents, useWorkingNow } from "../shared/queries";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { useTabHeader } from "../shared/tabHeader";
import { TabScreen } from "../shell/TabScreen";
import { useWhatsAppShown } from "../whatsapp/logic";
import { ConversationRowView, UnreadPill } from "./ConversationRowView";
import { type ChatSort, favoriteRows, moreActionIds, unreadChannelIds } from "./clean-list";
import { DecisionsBand } from "./DecisionsBand";
import { DeletingNotice } from "./DeletingNotice";
import { FavoritesStrip } from "./FavoritesStrip";
import { FirstAgentEmpty } from "./Greeting";
import { CollapsibleSection, SeeAllRow, useHomeCollapsed } from "./HomeSection";
import { HomeServerError, HomeServerNotice } from "./HomeServerError";
import { ALL_TAB, branchRows, inboxRows, inboxScope, UNREAD_TAB } from "./inbox";
import { categoryHref, useLabMenus } from "./lab-menus";
import {
  agentStarters,
  type ConversationRow,
  type HomeBlock,
  homeLayout,
  type ListKind,
  teamLast,
  withoutPinnedAgent,
  withoutQuietGeneral,
  withRightHand,
} from "./logic";
import { PinnedContoCard } from "./PinnedContoCard";
import { usePins } from "./pins";
import { openSectorOf, sectorsShown } from "./sectors";
import { TodayStrip } from "./TodayStrip";
import { UpdateHero, UpdateHeroChangelog } from "./UpdateHero";
import { dismissUpdateHero, resolveUpdateHero } from "./update-hero";
import { useAgentRowStates } from "./useHomeNow";
import { useHidesQuietGeneral, useLabSource } from "./useLabSource";
import { useOpenChannel } from "./useOpenChannel";
import { useWaitingItems } from "./useWaitingItems";
import { type FolderBranch, groupSections, workspaceTree } from "./workspace-tree";

/** A section's "Ver todos", pushed: a kind, or one channel category (ADR 0080). */
export const openKindList = (kind: ListKind | `category-${string}`) => router.push(`/conversations/${kind}`);

/**
 * `chats`, the app's home (docs/adr/doug-0247-one-list-home.md): every conversation in one list, the ContoBot first,
 * what the person pinned, then the latest message on top. Over it, what waits on them (`DecisionsBand`), the pinned as
 * faces (`FavoritesStrip`) and a chip per sector and category; on Todas the workspace's folders come first, each one
 * opening and closing. An agent's row says it waits on your ok, waits for its computer, or what it is doing. A row
 * swiped left pins it, the long press's menu has the rest, and "+" starts or arranges something.
 * `summary`, Resumo, from the menu: the greeting, the day, the widgets, then folders, groups and team in sections.
 * While the list loads, rows of its own shape stand in (no spinner, nothing moves when it lands). Empty, it invites the
 * first agent. When the server doesn't answer it says so (`HomeServerError`), over the kept rows as a card, and tries
 * again on its own. A personal workspace (ADR 0159) leaves a quiet #general out while its person is alone in it.
 */
const OTHER_CHANNELS = "otherChannels";
const NO_GROUPS: AgentGroup[] = [];

export function ChatsScreen({ pane = "chats" }: { pane?: "summary" | "chats" }) {
  return (
    <SheetHostProvider>
      <Home pane={pane} />
    </SheetHostProvider>
  );
}

function Home({ pane }: { pane: "summary" | "chats" }) {
  const summary = pane === "summary";
  const { t, i18n } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const { org } = useOrg();
  const personal = isPersonal(org);
  const hideGeneral = useHidesQuietGeneral();
  const focused = useSettledFocus();
  // The bar holds ContoBot's signature alone: Buscar is one of the tools, "+" is in their "Mais".
  const header = useTabHeader();
  const createAgent = useCreateAgent();
  const createFolder = useCreateWorkspaceFolder(orgId);
  const markRead = useMarkChannelRead(orgId);
  const [sort, setSort] = useState<ChatSort>(() => (readValueSync(STORED.chatSort) === "name" ? "name" : "latest"));
  const sheet = useSheet();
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
  // On Resumo the ContoBot has a card of its own (docs/adr/doug-0016-doug-pinned.md): its row leaves Agentes there.
  const pinnedId = rightHand && canTalk(rightHand) ? rightHand.id : undefined;
  const allRows = withRightHand(list.rows, rightHand && canTalk(rightHand) ? rightHand : undefined);
  const rows = withoutPinnedAgent(allRows, pinnedId);
  const starters = useMemo(
    () => withoutPinnedAgent(agentStarters(dir.agents, hidden), pinnedId),
    [dir.agents, hidden, pinnedId],
  );
  const pins = usePins();
  // The conversations are one list in every workspace (docs/adr/doug-0247-one-list-home.md): the ContoBot and the pins
  // as faces, the workspace's folders, then everything else by its last message.
  const lab = labShape(org);
  const labMenus = useLabMenus(pinnedId);
  const labSource = useLabSource();
  const pinnedRow = pinnedId
    ? (allRows.find(
        (r): r is Extract<ConversationRow, { kind: "dm" }> =>
          r.kind === "dm" && r.with.type === "agent" && r.with.id === pinnedId,
      ) ??
      (lab
        ? labSource.find(
            (r): r is Extract<ConversationRow, { kind: "dm" }> =>
              r.kind === "dm" && r.with.type === "agent" && r.with.id === pinnedId,
          )
        : undefined))
    : undefined;
  // The chips over the list: Todas and Não lidas, then a team's sector (ADR 0083) and the person's own categories,
  // each with only its conversations. One that went falls back to Todas.
  const groups = useAgentGroups(orgId).data ?? NO_GROUPS;
  const sectors = lab ? sectorsShown(groups, labSource) : NO_GROUPS;
  const layout = useWorkspaceFolders(orgId).data;
  const tree = layout?.folders.length ? workspaceTree(layout, withoutPinnedAgent(labSource, pinnedId)) : null;
  const loose = tree?.loose ?? (() => true);
  const [labTab, setLabTab] = useState<string | null>(null);
  const scope = inboxScope(labTab, { sectors, categories: labMenus.folders });
  const chosenTab = scope.tab;
  // A press answers in the chips and in the lists already drawn at once (`usePressedTab`); the rest of the screen
  // follows in a transition.
  const [pressed] = useState(createPressedTab);
  const [picks, setPicks] = useState(0);
  const pickTab = useCallback(
    (k: string) => {
      pressed.set(k);
      startTransition(() => {
        setLabTab(k === ALL_TAB ? null : k);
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
  const inbox = inboxRows(scope, {
    rows: labSource,
    pins: pins.pins,
    pinOrder: pins.pinOrder,
    categories: labMenus.folders,
    rightHandId: pinnedId,
    nameOf: labMenus.nameOf,
    byName: sort === "name",
  });
  // The pinned rows Todas shows, for "Mover para cima" / "Mover para baixo" (only there, where all of them are).
  labMenus.shownPins.current =
    scope.kind === "all" ? inbox.pinned.filter((r) => r.key !== `a:${pinnedId}`).map((r) => r.key) : [];
  // Resumo's groups: the ones in no folder.
  const channels = tree
    ? labSource.filter((r): r is Extract<ConversationRow, { kind: "channel" }> => r.kind === "channel" && loose(r))
    : [];
  // Agents and people by their latest message alone, as WhatsApp's chats (docs/adr/doug-0014-latest-first.md): a pin
  // keeps only channels on top.
  const laid = homeLayout(
    withoutQuietGeneral(rows, hideGeneral).filter(loose),
    categories.data ?? [],
    undefined,
    starters.filter(loose),
    {
      ...pins.pins,
      agents: [],
      people: [],
    },
  );
  // The redesign's order (rule 3's roster): Fixado (ContoBot), Clientes (channels and their categories), then Time.
  const sections = groupSections(teamLast(laid), collapsed);
  // A section's title: a fixed one by its key (a personal workspace's channels are its group conversations), a
  // category by its name.
  const sectionTitle = (b: HomeBlock) =>
    b.name !== undefined
      ? b.name
      : personal && b.key === "channels"
        ? t("shell.channelsPersonal")
        : b.key === "channels"
          ? clientsHere
            ? t("mobile.vidro.home.clients")
            : t("shell.channels")
          : b.key === "agents"
            ? t("mobile.vidro.home.team")
            : t(`mobile.chats.section.${b.key as ListKind}`);
  // A list that failed to load isn't an empty workspace: it says the server didn't answer.
  const failed = list.failed && list.rows.length === 0;
  // Agents already in the team fill the home (Agentes) instead of the invitation to create the first one.
  const empty = !tree && !list.loading && !failed && allRows.length === 0 && starters.length === 0 && !pinnedId;
  // One conversation's row: its long press (the lab's menu or the sections'), and swiped left Fixar no topo (or
  // Desafixar) and on a channel Silenciar (or Reativar), on panes.
  // Beside its conversation (two panes), the row that is open stays lit.
  const openChannel = useOpenChannel();
  const rowMenus = lab || !summary ? labMenus : menus;
  // Every visible row joins the shared mobile live-avatar budget (working agents first, capped at MOBILE_ALIVE_MAX).
  const rowOf = (r: ConversationRow, shown: boolean, pinned: boolean, divider = false) => {
    const view = (
      <ConversationRowView
        key={r.key}
        row={r}
        live={shown}
        divider={divider}
        airy={!summary}
        selected={!summary && r.channelId !== "" && r.channelId === openChannel}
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
  // On Todas the pinned are the strip over the chips, and what is in a folder is there alone.
  const onTodas = scope.kind === "all";
  const inList = onTodas
    ? inbox.rest.filter((r) => loose(r.row)).map((r) => ({ ...r, pin: false }))
    : [
        ...inbox.pinned.map((r) => ({ ...r, pin: pins.chosen && r.key !== `a:${pinnedId}` })),
        ...inbox.rest.map((r) => ({ ...r, pin: false })),
      ];
  const strip = favoriteRows(labSource, pins.order, pinnedId);
  const shownRows = inList.slice(0, keptTabs.includes(chosenTab) ? undefined : FIRST_ROWS);
  const listReady = !org?.deletion && !failed && !empty && !list.loading;
  const chips = listReady ? (
    <View style={styles.chips}>
      <TabFilters
        pressed={pressed}
        items={[
          { key: ALL_TAB, label: t("lab.all") },
          { key: UNREAD_TAB, label: t("lab.unread"), ...(unreadCount > 0 ? { count: unreadCount } : {}) },
          // The team's sectors (each with its mark), then the person's own categories.
          ...sectors.map((g) => ({
            key: sectorTab(g.id),
            label: g.name,
            mark: <RoleMark color={g.color ?? "graphite"} icon={g.icon ?? "person"} size={FILTER_MARK} />,
          })),
          ...labMenus.folders.map((f) => ({ key: f.id, label: f.name })),
        ]}
        value={chosenTab}
        onChange={pickTab}
        onHold={{
          keys: [...sectors.map((g) => sectorTab(g.id)), ...labMenus.folders.map((f) => f.id)],
          label: (k) => {
            const id = sectorOfTab(k);
            const name = id ? sectors.find((g) => g.id === id)?.name : labMenus.folders.find((f) => f.id === k)?.name;
            return t("lab.folders.options", { name: name ?? "" });
          },
          run: (k) => {
            const sector = openSectorOf(k, sectors);
            if (sector) {
              router.push(`/sector/${sector.id}`);
              return;
            }
            const folder = labMenus.folders.find((f) => f.id === k);
            if (folder) labMenus.folderMenu(folder);
          },
        }}
        // At the most categories there may be (`FOLDER_LIMIT`), no "+": one goes before another comes.
        {...(labMenus.folders.length < FOLDER_LIMIT
          ? { add: { label: t("lab.folders.new"), onPress: labMenus.newFolder } }
          : {})}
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
    const key = `workspace-folder:${folder.id}`;
    const closed = collapsed.includes(key);
    return (
      <CollapsibleSection
        key={key}
        title={folder.name}
        count={count}
        collapsed={closed}
        onToggle={() => toggle(key)}
        summary={unreadIn(branchRows(branch))}
        {...(summary ? {} : { airy: true, mark: <Icon name="drive" size={18} color={folder.color ?? c.muted} /> })}
      >
        <View style={styles.folderContents}>
          {rows.map((r, i) => rowOf(r, !closed, false, summary && i > 0))}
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
  const inboxView = (
    <View>
      {onTodas ? tree?.folders.map(folderView) : null}
      {shownRows.map((r) => rowOf(r.row, true, r.pin))}
      {!onTodas && inList.length === 0 ? (
        <Text variant="small" tone="muted" style={styles.nothing}>
          {scope.kind === "unread" ? t("lab.noUnread") : t("lab.folders.empty")}
        </Text>
      ) : null}
      {/* An empty category's way to fill it, as the web's: the screen that made it. */}
      {scope.kind === "category" && inList.length === 0 ? (
        <SeeAllRow label={t("lab.folders.edit")} onPress={() => router.push(categoryHref({ id: scope.id }))} />
      ) : null}
    </View>
  );

  const me = useMe();
  const serverUpdate = useServerUpdate();
  const [, setHeroRev] = useState(0);
  const [notesOpen, setNotesOpen] = useState(false);
  const heroModel = resolveUpdateHero({
    notice: me.data?.updateAvailable ?? null,
    serverUpdate: serverUpdate.data ?? null,
    locale: i18n.language,
  });
  const showHero = Boolean(!summary && heroModel && !org?.deletion && !failed && !list.loading);
  const [pickingWidgets, setPickingWidgets] = useState(false);
  const { widgets, defaults, setWidgets } = useHomeWidgets();
  const availableWidgets = useAvailableWidgets(useWhatsAppShown());
  const widgetsOn = widgetsShown(widgets, availableWidgets, defaults);
  const greetName = firstName(me.data?.user.name ?? "");
  const greeting = greetName
    ? t(`mobile.home.greeting.${greetingKey()}`, { name: greetName })
    : t(`mobile.home.hello.${greetingKey()}`);
  const dateLabel = new Intl.DateTimeFormat(i18n.language, {
    weekday: "long",
    day: "numeric",
    month: "short",
  }).format(new Date());
  const waitingCount = waiting.items.length;
  const todayCount = work.length;
  const summaryLine = [
    dateLabel,
    todayCount > 0 ? t("mobile.vidro.toolLive.calendar", { count: todayCount }) : "",
    waitingCount > 0 ? t("home.summary.waiting", { count: waitingCount }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const looseAgents = (labSource.length ? labSource : rows).filter(
    (r) => r.kind === "dm" && r.with.type === "agent" && loose(r),
  );
  const summaryRoster = (
    <>
      {tree?.folders.map(folderView)}
      {channels.length ? (
        <CollapsibleSection
          title={clientsHere ? t("mobile.vidro.home.clients") : t("shell.channels")}
          count={channels.length}
          collapsed={collapsed.includes("channels")}
          onToggle={() => toggle("channels")}
          summary={unreadIn(channels)}
        >
          {channels.map((r, i) => rowOf(r, true, false, i > 0))}
        </CollapsibleSection>
      ) : (
        sections
          .filter((s) => s.key === "channels" || s.categoryId)
          .map((s) => {
            const off = collapsed.includes(s.key);
            return (
              <CollapsibleSection
                key={s.key}
                title={sectionTitle(s)}
                count={s.total}
                collapsed={off}
                onToggle={() => toggle(s.key)}
              >
                {s.rows.map((r, i) => rowOf(r, !off, false, i > 0))}
              </CollapsibleSection>
            );
          })
      )}
      {looseAgents.length ? (
        <CollapsibleSection
          title={t("mobile.vidro.home.team")}
          count={looseAgents.length}
          collapsed={collapsed.includes("agents")}
          onToggle={() => toggle("agents")}
        >
          {looseAgents.map((r, i) => rowOf(r, true, false, i > 0))}
        </CollapsibleSection>
      ) : null}
    </>
  );

  useEffect(() => {
    if (!showHero) setNotesOpen(false);
  }, [showHero]);

  const dismissHero = useCallback(() => {
    if (!heroModel) return;
    setNotesOpen(false);
    dismissUpdateHero(heroModel.key);
    setHeroRev((n) => n + 1);
  }, [heroModel]);

  const todayStripNode =
    summary && lab && listReady ? (
      <SectionErrorBoundary component="TodayStrip" screen="/">
        <View style={styles.widgets}>
          <TodayStrip />
        </View>
      </SectionErrorBoundary>
    ) : undefined;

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
      read: () => {
        for (const id of unreadChannelIds(labSource)) markRead.mutate(id);
      },
      archived: () => router.push("/archived-channels"),
    };
    const labels: Record<(typeof ids)[number], string> = {
      agent: t("mobile.clean.addAgent"),
      folder: t("mobile.clean.newFolder"),
      channel: t(personal ? "shell.sidebarMenu.newChannelPersonal" : "mobile.clean.newChannel"),
      sort: t("mobile.clean.sort"),
      read: t("mobile.clean.markRead"),
      archived: t("mobile.clean.archived"),
    };
    showActionSheet(t("mobile.clean.more"), [
      { label: t("places.clean.newChat"), onPress: () => router.push("/new") },
      ...ids.map((id) => ({ label: labels[id], onPress: run[id] })),
    ]);
  };
  const tabScreen = (
    <TabScreen
      title={summary ? t("mobile.homeTools.summary") : t("mobile.vidro.place.chats")}
      bare
      {...header}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={PULL_TINT} />}
      pullMark={<PullOrbit refreshing={pull.refreshing} />}
      hidePullConto={showHero}
      noSearch
      {...(summary
        ? { large: lab, ...(todayStripNode ? { above: todayStripNode } : {}) }
        : { home: { onNew: openMore }, below: chips })}
      aboveWithScroll={
        summary
          ? undefined
          : (scrollY) => (
              <>
                {showHero && heroModel ? (
                  <UpdateHero
                    model={heroModel}
                    scrollY={scrollY}
                    notesOpen={notesOpen}
                    paused={notesOpen}
                    onToggleNotes={() => setNotesOpen((prev) => !prev)}
                    onDismiss={dismissHero}
                  />
                ) : null}
                <SectionErrorBoundary component="DecisionsBand" screen="/" silent>
                  <DecisionsBand titles={waiting.items.map((i) => i.title)} />
                </SectionErrorBoundary>
                {listReady ? (
                  <FavoritesStrip
                    rows={strip}
                    onStart={startDm}
                    onHold={rowMenus.openRowMenu}
                    holdLabel={t("sidebarPins.pin")}
                  />
                ) : null}
              </>
            )
      }
    >
      {summary ? (
        <View style={styles.summaryHead}>
          <Text variant="display2" accessibilityRole="header">
            {greeting}
          </Text>
          <Text variant="small" tone="muted">
            {summaryLine}
          </Text>
          <View style={styles.summaryActs}>
            <Button
              variant="secondary"
              size="sm"
              label={t("home.customize.button")}
              onPress={() => setPickingWidgets(true)}
            />
            <Button
              variant="primary"
              size="sm"
              label={t("mobile.vidro.home.widget")}
              onPress={() => setPickingWidgets(true)}
            />
          </View>
          <AddWidgetSheet
            open={pickingWidgets}
            onClose={() => setPickingWidgets(false)}
            chosen={defaults ? widgetsOn : widgets}
            available={availableWidgets}
            onChange={setWidgets}
          />
        </View>
      ) : null}
      {/* Being deleted, its line comes first and alone: its work stopped, nothing else is news (ADR 0088 §7). */}
      {org?.deletion ? (
        <DeletingNotice />
      ) : (
        <>
          <SetupNotice />
          {lab ? null : <HouseTextsNotice />}
          {/* In the lab's list what stopped work is a row inside "Hoje" (`TodayStrip`), its notices whole in a
                  sheet: nothing pushes the conversations down. */}
          {lab ? null : <OutageNotices />}
          {lab ? null : <AiLimitNotices />}
        </>
      )}
      {list.stale && !failed ? <HomeServerNotice retry={list.refetch} /> : null}
      {failed || empty || list.loading ? null : (
        <>
          {/* The redesign's widgets (rule 11): Decisões and Alterações first, two to a page, hold to edit. The
                  lab's list has them over its title. */}
          {summary ? (
            <SectionErrorBoundary component="HomeWidgets" screen="/">
              <HomeWidgets />
            </SectionErrorBoundary>
          ) : null}
          {/* Fixado: ContoBot pinned #1 at the top in a compact green Liquid Glass card (never duplicated below). */}
          {summary && pinnedRow ? (
            <PinnedContoCard
              row={pinnedRow}
              agent={agentStates.get(pinnedRow.key)}
              onStart={startDm}
              onHold={rowMenus.openRowMenu}
              holdLabel={t("sidebarPins.pin")}
            />
          ) : null}
        </>
      )}
      {failed ? (
        <HomeServerError retry={list.refetch} />
      ) : empty ? (
        <FirstAgentEmpty />
      ) : list.loading ? (
        // While the list loads: the redesign's labels over quiet rows, never a count (a "0" read as nothing there).
        <>
          <CollapsibleSection
            title={t("mobile.chats.section.agents")}
            count={0}
            collapsed={false}
            onToggle={() => {}}
            panel
          >
            <SkeletonList rows={4} />
          </CollapsibleSection>
          {/* A personal workspace's person alone in it rarely has a group conversation: no rows stand in for one. */}
          {hideGeneral ? null : (
            <CollapsibleSection
              title={personal ? t("shell.channelsPersonal") : t("mobile.chats.section.channels")}
              count={0}
              collapsed={false}
              onToggle={() => {}}
              panel
            >
              <SkeletonList rows={2} />
            </CollapsibleSection>
          )}
        </>
      ) : summary ? (
        summaryRoster
      ) : (
        <KeptLists key={orgId} shown={chosenTab} kept={keptTabs} pressed={pressed}>
          {inboxView}
        </KeptLists>
      )}
      {!summary && others.length > 0 ? (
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
      {!summary && archived > 0 && !failed && !list.loading ? (
        <SeeAllRow
          label={t("channel.archivedCount", { count: archived })}
          onPress={() => router.push("/archived-channels")}
        />
      ) : null}
    </TabScreen>
  );

  const notesShown = Boolean(showHero && heroModel && notesOpen);
  return (
    <View style={styles.root}>
      <WhileOnShow orgId={orgId} summary={summary} />
      {/* Under the open release notes the page rests: its loops stop (its own reconnect banner too, one is enough) and
          a screen reader stays in the notes. */}
      <LivePause paused={notesShown}>
        <View
          style={styles.root}
          accessibilityElementsHidden={notesShown}
          importantForAccessibility={notesShown ? "no-hide-descendants" : "auto"}
        >
          {tabScreen}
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
function WhileOnShow({ orgId, summary }: { orgId: string; summary: boolean }) {
  const qc = useQueryClient();
  const focused = useIsFocused();
  useOpenStart(focused && !summary);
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
  summaryHead: { paddingHorizontal: SCREEN_X, paddingTop: 8, paddingBottom: 8, gap: 8 },
  summaryActs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  folderContents: { paddingLeft: 16 },
  folderEmpty: { paddingHorizontal: 22, paddingVertical: 8 },
  nothing: { paddingHorizontal: PLACE_X, paddingVertical: 32, textAlign: "center" },
  // The chips 16 under what waits on you and 8 over the first conversation.
  chips: { paddingHorizontal: PLACE_X - PAGE_X, paddingTop: 16, paddingBottom: 8 },
  // The widgets 8 under the top bar.
  widgets: { paddingTop: 8 },
});
