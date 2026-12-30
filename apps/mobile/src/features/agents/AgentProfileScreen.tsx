import {
  useAgentAccess,
  useAgentBrain,
  useAgentDetail,
  useAgentForYou,
  useAgentSkills,
  useAiStatus,
  useApi,
  useLiveVoice,
  useMemory,
  useModels,
  useNoticePrefs,
  usePlatformKey,
  useSetAgentNotices,
  useTeam,
  useUsage,
} from "@contobot/client";
import { agentNoticesOf } from "@contobot/client/lib/agent-notices";
import { editsAgent, listsAgent, managesAgent, seesDetails } from "@contobot/client/lib/audience";
import { resolveBotState } from "@contobot/client/lib/bot-state";
import { formatPercent } from "@contobot/client/lib/format";
import { agentGrammar } from "@contobot/client/lib/grammar";
import { agentPlan, aiStateOf } from "@contobot/client/lib/no-ai";
import { can } from "@contobot/client/lib/permissions";
import { planMeterText, usageShown } from "@contobot/client/lib/plan-usage";
import { isRightHand, rightHandOf } from "@contobot/client/lib/right-hand";
import { exactAi, showsAdvanced } from "@contobot/client/lib/simple-mode";
import { supervisorOf } from "@contobot/client/lib/team-views";
import { planLine } from "@contobot/ui/plan-state";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAgentLiveBotState } from "@/agent/bot-live-state";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, IconButton, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { openChangeAi } from "../ai/ChangeAiSheet";
import { openConnectAi } from "../ai/NoAiCard";
import { usePlanHold } from "../ai/parts";
import { useCalls } from "../call/CallProvider";
import { rightHandRole } from "../chat/header-line";
import { LetMeTalkButton } from "../chat/ReachLines";
import { SessionsSheet } from "../chat/SessionsSheet";
import { useOpenDm } from "../new/useOpenDm";
import { openRightHandSettings } from "../right-hand/SettingsScreen";
import { useColors, useDirectory, useErrorToast, useMeId, useNow, useOrgId, useWhen } from "../shared/hooks";
import { agentLook, genderOf } from "../shared/logic";
import { showActionSheet } from "../shared/PickerSheet";
import { PushedHeader } from "../shared/parts";
import { useConversations, useWorkingNow } from "../shared/queries";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { useAgentProfileStatus } from "../status/hooks";
import { agentTasksHref } from "../task-manager/logic";
import { openAgentUsage } from "../usage/UsageScreen";
import { openAgentLook } from "./AgentLookScreen";
import { openAgentMail, useAgentMailRow } from "./AgentMailScreen";
import { AgentRoutines } from "./AgentRoutines";
import { openAgentPermissions, openAgentSettings, openAgentSkills, useAskRightHand, useRemoveAgent } from "./elsewhere";
import { HouseAwayNote, useHouseRow } from "./HouseTexts";
import { openAgentAccess, openAgentInstructions } from "./InstructionsScreen";
import { monthShare, todayRows } from "./lite";
import {
  aiValue,
  canUse,
  didLines,
  enabledSkillsCount,
  permissionsSummary,
  plainRole,
  rightHandAiLabel,
  spendOf,
  spendWords,
} from "./logic";
import { type ProfileMenuSection, type ProfileToday, ProfileView } from "./ProfileView";
import { workTitle } from "./work";

/**
 * An agent's page (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): its face, name, what it does and what it is
 * on now, Conversar and Ligar; its routines, each with its switch; "Como trabalha", every row saying in one sentence
 * what it opens; its notices on this person's devices; and its settings, one way in. Someone it doesn't answer sees what
 * it is on and can ask for access. With Modo Dev, who it answers to and its day follow.
 */
export function AgentProfileScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const agent = useDirectory().anyAgent(id);
  // No longer in the team (archived or deleted): its messages name it, it has no profile.
  if (agent?.former) {
    return (
      <View style={[styles.screen, { backgroundColor: c.bg }]}>
        <PushedHeader title={agent.name} solid={false} />
        <EmptyState icon="agent" title={t("profile.former")} />
      </View>
    );
  }
  return (
    // Its earlier sessions open in a sheet over the page.
    <SheetHostProvider>
      <Profile id={id} />
    </SheetHostProvider>
  );
}

function Profile({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const api = useApi();
  const dir = useDirectory();
  const org = useOrg().org;
  const now = useNow();
  const when = useWhen();
  const failed = useErrorToast();
  const openDm = useOpenDm();
  const askDoug = useAskRightHand();
  const calls = useCalls();
  const voice = useLiveVoice(orgId);
  const insets = useSafeAreaInsets();
  const agent = dir.agentById.get(id);
  const houseRow = useHouseRow(agent?.houseInstructions);
  const silenced = useNoticePrefs(orgId).data?.agents;
  const notices = silenced && agentNoticesOf(silenced, id);
  const setNotices = useSetAgentNotices(orgId);
  const mailRow = useAgentMailRow(id, Boolean(agent) && managesAgent(agent));
  // Someone it doesn't answer (not its owner, not an admin) sees only its public card: no tools or month.
  const details = seesDetails(agent);
  const rightHand = isRightHand(agent);
  const doug = rightHandOf(dir.agents);
  const dougName = doug?.name ?? "ContoBot";
  const detail = useAgentDetail(orgId, id);
  const access = useAgentAccess(orgId, id, details);
  const skills = useAgentSkills(orgId, id, details && !rightHand);
  const sheet = useSheet();
  const conversations = useConversations().rows;
  const usage = useUsage(orgId);
  const forYou = useAgentForYou(orgId, id);
  const team = useTeam(orgId).data?.agents ?? [];
  const work = useWorkingNow().filter((w) => w.agentId === id);
  const status = useAgentProfileStatus(id, agent?.name ?? "");
  const held = usePlanHold(org) !== null;
  const aiStatus = useAiStatus(orgId).data;
  const noAi = !held && aiStateOf(aiStatus, id) === "no_ai";
  const meId = useMeId();
  const simpleMode = !showsAdvanced(org);
  // Who may change it, as on the web: its instructions and access for who manages agents, its AI also for its owner.
  const manages = can(org, "manage_agents");
  const picksAi = manages || Boolean(meId && agent?.ownerUserId === meId);
  const models = useModels().data?.models;
  // The effort is in "Quem pensa", which only its owner and admins load; for the right hand every viewer loads their own AI.
  const brainSetting = useAgentBrain(orgId, id, details && (picksAi || rightHand)).data;
  const platform = usePlatformKey(orgId).data === true;
  const memory = useMemory(orgId, id);

  const look = agentLook(agent);
  const name = agent?.name ?? detail.data?.name ?? "";
  const { removing, chooseRemove } = useRemoveAgent(id, name);
  const ownerId = agent?.ownerUserId ?? null;
  const roleName = (agent?.role || detail.data?.role || "").trim();
  const plain = plainRole(agent?.instructions || detail.data?.instructions);
  // One line under the name (the mockup's "Faz as capas e posts do estúdio"): what it does in plain words, else its
  // role's name; the right hand's one role word, as its conversation's header and its "···" sheet say it.
  const role = rightHand ? (rightHandRole(roleName, t("rightHand.label")) ?? null) : plain || roleName || null;

  // "Este mês": on a plan its busiest window, else the budget (ADR 0063 §5); the usage page has the rest.
  const shown = usageShown(agent?.brain, detail.data?.budgetUsedPercent ?? 0);
  const planNow = shown.plan ? planLine(shown.plan.usage, planMeterText(t, i18n.language), now) : null;
  const spend =
    detail.data && shown.budget
      ? spendOf({
          budgetUsedPercent: detail.data.budgetUsedPercent,
          monthlyBudgetUsd: detail.data.monthlyBudgetUsd ?? null,
          ...(detail.data.defaultBudgetUsd !== undefined ? { defaultBudgetUsd: detail.data.defaultBudgetUsd } : {}),
          usage: usage.data?.find((u) => u.agentId === id) ?? null,
        })
      : null;
  const spent = spendWords(t, i18n.language, {
    plan: shown.plan && planNow ? { account: shown.plan.account, line: planNow.line } : null,
    budget: shown.budget,
    spend,
    usesDefault: detail.data?.monthlyBudgetUsd === null,
    admin: manages,
  });
  const share = monthShare({ planUsed: planNow?.top?.used ?? null, spend });

  const teamAgent = team.find((a) => a.id === id);
  const boss = teamAgent ? supervisorOf(teamAgent, team) : null;
  const bossAgent = boss ? dir.agentById.get(boss.id) : undefined;

  const did = didLines(forYou.data?.items);
  const openDid = (href: (typeof did)[number]["href"]) => {
    if (!href) return;
    if (href.kind === "issue") router.push(`/issues/${href.number}`);
    else if (href.kind === "chat")
      router.push({
        pathname: "/chat/[channelId]",
        params: { channelId: href.channelId, ...(href.threadId ? { thread: href.threadId } : {}) },
      });
    else if (href.kind === "file") router.push({ pathname: "/file/[id]", params: { id: href.id } });
    else router.push(`/approval/${href.id}`);
  };
  const today: ProfileToday[] = todayRows(work, did, now).map((r) =>
    r.kind === "work"
      ? {
          key: r.key,
          icon: "clock",
          title: workTitle(t, r.work),
          sub: t("mobile.agentLite.inProgress"),
          onPress: () =>
            r.work.missionId
              ? router.push(`/mission/${r.work.missionId}`)
              : router.push({
                  pathname: "/chat/[channelId]",
                  params: { channelId: r.work.channelId, ...(r.work.threadId ? { thread: r.work.threadId } : {}) },
                }),
        }
      : {
          key: r.key,
          icon: r.did.waiting ? "wait" : r.did.icon === "x" ? "x" : "checkc",
          title: t(`mobile.intentAgents.did.${r.did.title.key}`, r.did.title.values),
          sub: r.did.waiting
            ? t("mobile.agentLite.waitsYou")
            : t("mobile.agentLite.doneAt", { time: when.time(r.did.at) }),
          waiting: r.did.waiting,
          ...(r.did.href ? { onPress: () => openDid(r.did.href) } : {}),
        },
  );

  // Ligar: the call in its conversation (the conversation's own phone, `CallButton`), once live voice is on.
  const call = () => {
    if (!calls) return;
    if (voice.data && voice.data.state !== "ok") {
      Alert.alert(t("liveVoice.call.needsKeyTitle", { name }), t("liveVoice.call.keyWhere"));
      return;
    }
    void api.dms
      .open(orgId, { agentId: id })
      .then(({ channelId }) => calls.callAgent(id, channelId, name))
      .catch(failed);
  };

  // Ligar (docs/adr/doug-0057-redesign-vidro-celular.md): live voice with this agent, or a phone call, which always goes through
  // ContoBot (the right hand's `phone_call`, docs/adr/doug-0035-phone-calls.md), whatever profile it is asked from.
  const dougId = rightHandOf(dir.agents)?.id ?? null;
  const chooseCall = () => {
    if (!dougId) {
      call();
      return;
    }
    showActionSheet(t("mobile.vidro.places.callTitle", { name }), [
      { label: t("mobile.vidro.places.callVoice"), onPress: call },
      {
        label: t("mobile.vidro.places.callPhone"),
        onPress: () => router.push({ pathname: "/phone-call" as never, params: { mode: "me", agentId: dougId } }),
      },
    ]);
  };

  const known = memory.data?.length;
  const perms = permissionsSummary(access.data);
  const enabledSkills = enabledSkillsCount(skills.data);
  const fallbackModelSub = agent
    ? aiValue(
        t,
        exactAi(agent, {
          t,
          ...(models ? { models } : {}),
          ...(aiStatus ? { status: aiStatus } : {}),
          effort: brainSetting?.effort ?? null,
        }),
      )
    : "";
  const modelSub =
    agent && rightHand
      ? (rightHandAiLabel(t, brainSetting, meId ?? "", platform, agent) ??
        (agent.brain && agent.brain.kind !== "model" ? fallbackModelSub : ""))
      : fallbackModelSub;

  // The apps it may use: for who changes that its access, for who connects apps the gallery, else only how many.
  const apps = access.data ? canUse(access.data).filter((u) => u.app).length : null;
  const openApps = manages
    ? () => openAgentAccess(id)
    : can(org, "manage_connectors")
      ? () => router.push("/connectors")
      : null;
  // Its conversation, for the sessions kept in it.
  const dmChannel = conversations.find(
    (r) => r.kind === "dm" && r.with.type === "agent" && r.with.id === id,
  )?.channelId;
  const menu: ProfileMenuSection[] | undefined =
    details && agent
      ? [
          {
            key: "works",
            label: t("phoneNav.agent.works"),
            rows: [
              {
                key: "tasks",
                icon: "checkc",
                label: t("mobile.agentLite.tasks"),
                sub: t("phoneNav.agent.tasksSub"),
                onPress: () => router.push(agentTasksHref(id, null)),
              },
              {
                key: "model",
                icon: "cpu",
                label: t("phoneNav.agent.ai"),
                sub: [t("phoneNav.agent.aiSub"), modelSub].filter(Boolean).join(" "),
                ...(rightHand || picksAi
                  ? { onPress: () => (rightHand ? openRightHandSettings() : openChangeAi(id)) }
                  : {}),
              },
              // A ContoBot team agent's instructions are protected (doug-0063): the profile says whose they are, or that
              // they are away, in a row of this menu, which it draws in simple mode and with every option alike.
              ...(houseRow
                ? [
                    {
                      key: "instructions",
                      icon: "doc" as const,
                      label: t("lab.agent.instructions"),
                      sub: houseRow,
                      ...(manages && !rightHand ? { onPress: () => openAgentInstructions(id) } : {}),
                    },
                  ]
                : []),
              {
                key: "memories",
                icon: "brain",
                label: t("phoneNav.row.memory"),
                sub: t("phoneNav.agent.memorySub"),
                ...(known !== undefined && known > 0 ? { value: String(known) } : {}),
                onPress: () => router.push(`/memory?agent=${id}`),
              },
              {
                key: "skills",
                icon: "bolt",
                label: t("phoneNav.row.skills"),
                sub: t("phoneNav.agent.skillsSub"),
                ...(enabledSkills > 0 ? { value: String(enabledSkills) } : {}),
                onPress: () => openAgentSkills(id),
              },
              ...(apps !== null
                ? [
                    {
                      key: "apps",
                      icon: "link" as const,
                      label: t("phoneNav.agent.apps"),
                      sub: apps > 0 ? t("phoneNav.agent.appsSub") : t("agentPage.overview.noConnectors"),
                      ...(apps > 0 ? { value: String(apps) } : {}),
                      ...(openApps ? { onPress: openApps } : {}),
                    },
                  ]
                : []),
              {
                key: "files",
                icon: "drive",
                label: t("agentPage.tabs.files"),
                sub: t("phoneNav.agent.filesSub"),
                onPress: () => router.push({ pathname: "/drive", params: { agent: id } }),
              },
              ...(mailRow.shown
                ? [
                    {
                      key: "mail",
                      icon: "mail" as const,
                      label: t("agentPage.ficha.mail"),
                      sub: [t("phoneNav.agent.mailSub"), mailRow.address ?? t("mail.inbox.noAddress")].join(" "),
                      ...(mailRow.unread > 0 ? { value: String(mailRow.unread) } : {}),
                      onPress: () => openAgentMail(id),
                    },
                  ]
                : []),
              {
                key: "usage",
                icon: "gauge",
                label: t("agentPage.tabs.usage"),
                sub: [t("phoneNav.agent.usageSub"), spent].filter(Boolean).join(" "),
                ...(share !== null ? { value: formatPercent(i18n.language, share) } : {}),
                onPress: () => openAgentUsage(id),
              },
              {
                key: "permissions",
                icon: "shield",
                label: t("mobile.vidro.places.permissions"),
                sub: t("phoneNav.agent.permissionsSub"),
                ...(perms.total > 0 ? { value: String(perms.total) } : {}),
                onPress: () => openAgentPermissions(id),
              },
              ...(dmChannel
                ? [
                    {
                      key: "sessions",
                      icon: "clock" as const,
                      label: t("phoneNav.agent.sessions"),
                      sub: t("phoneNav.agent.sessionsSub"),
                      onPress: () => sheet.open(<SessionsSheet orgId={orgId} channelId={dmChannel} />),
                    },
                  ]
                : []),
            ],
          },
          // Its notifications on my devices (doug-0232), once my choices are read.
          ...(notices
            ? [
                {
                  key: "notices",
                  rows: [
                    {
                      key: "messages",
                      icon: "bell" as const,
                      label: t("noticePrefs.agents.messagesRow"),
                      toggle: notices.messages,
                      onPress: () =>
                        setNotices.mutate({ agentId: id, messages: !notices.messages }, { onError: failed }),
                    },
                    {
                      key: "approvals",
                      icon: "shield" as const,
                      label: t("noticePrefs.agents.approvalsRow"),
                      toggle: notices.approvals,
                      onPress: () =>
                        setNotices.mutate({ agentId: id, approvals: !notices.approvals }, { onError: failed }),
                    },
                  ],
                },
              ]
            : []),
          // Everything about how it is set up, one way in.
          {
            key: "settings",
            rows: [
              {
                key: "settings",
                icon: "sliders",
                label: t("mobile.agentLite.settings"),
                sub: t("phoneNav.agent.settingsSub"),
                onPress: () => (rightHand ? openRightHandSettings() : openAgentSettings(id)),
              },
            ],
          },
          ...(!rightHand && managesAgent(agent)
            ? [
                {
                  key: "danger",
                  rows: [
                    {
                      key: "delete",
                      icon: "trash" as const,
                      label: t("mobile.vidro.places.deleteAgent"),
                      danger: true,
                      disabled: removing,
                      onPress: chooseRemove,
                    },
                  ],
                },
              ]
            : []),
        ]
      : undefined;

  const presence = status?.presence;
  const liveState = useAgentLiveBotState(id);
  const runState =
    liveState === "pensando" || liveState === "trabalhando" || liveState === "pedindo" ? liveState : null;
  const profileEstado = resolveBotState({
    runState,
    finished: liveState === "terminou",
    mode: work.length > 0 ? "run" : "idle",
    presence,
  });
  // The face just under the bar's back button, as in the mockup.
  const top = insets.top + 40;
  const talkable = details || !ownerId;
  const canEditLook = Boolean(meId && agent?.ownerUserId === meId) || managesAgent(agent) || editsAgent(agent);
  const menuActions = [
    ...(canEditLook
      ? [{ label: t("agentPage.settings.identity"), icon: "pen" as const, onPress: () => openAgentLook(id) }]
      : []),
    ...(doug
      ? [
          {
            label: t("mobile.agentLite.askDoug", { name: dougName }),
            icon: "chat" as const,
            onPress: () => askDoug(t("mobile.agentLite.askDougAbout", { name })),
          },
        ]
      : []),
  ];
  return (
    <>
      <PushedHeader
        plate
        solid={false}
        {...(details && !rightHand && !simpleMode && menuActions.length > 0
          ? {
              right: (
                <IconButton
                  icon="more"
                  label={t("mobile.agentLite.menu")}
                  onPress={() => showActionSheet(name, menuActions)}
                />
              ),
            }
          : {})}
      />
      <ProfileView
        face={{ look, mode: work.length > 0 ? "run" : "idle", estado: profileEstado }}
        top={top}
        name={name}
        what={role}
        state={
          // "Disponível" says nothing the face doesn't: the line shows only while it works, waits or can't.
          status && presence !== "online"
            ? {
                text: status.line,
                tone: presence === "working" ? "working" : presence === "waiting" ? "waiting" : "idle",
              }
            : null
        }
        actions={[
          {
            key: "call",
            icon: "handset",
            label: t("mobile.agentLite.call"),
            onPress: chooseCall,
            disabled: !calls || !talkable || agent?.canTalk === false,
          },
          {
            key: "tasks",
            icon: "checkc",
            label: t("mobile.agentLite.tasks"),
            onPress: () => router.push(agentTasksHref(id, null)),
          },
          {
            key: "settings",
            icon: "sun",
            label: t("mobile.agentLite.settings"),
            onPress: () => (rightHand ? openRightHandSettings() : openAgentSettings(id)),
          },
        ]}
        // Its apps and its month are rows of the menu.
        uses={null}
        month={null}
        reportsTo={
          rightHand || !teamAgent
            ? null
            : boss
              ? { look: bossAgent ? agentLook(bossAgent) : look, name: boss.name }
              : { none: t("team.reportsTo.none") }
        }
        simple={simpleMode}
        doug={rightHand}
        {...(menu ? { menu, routines: <AgentRoutines agentId={id} /> } : {})}
        today={today}
        todayEmpty={t(`mobile.agentLite.todayEmpty${genderOf(name)}`, { name })}
        talk={
          talkable
            ? {
                label: t("mobile.agentLite.talk"),
                disabled: !listsAgent(org, agent),
                onPress: () => void openDm({ agentId: id }),
              }
            : ownerId
              ? { label: t("profile.askAccess"), onPress: () => void openDm({ userId: ownerId }) }
              : null
        }
        note={
          <>
            {noAi ? (
              <View style={styles.note}>
                <Button
                  variant="secondary"
                  wide
                  label={t("noAi.agent", agentGrammar(name))}
                  onPress={() => openConnectAi({ agentId: id, plan: agentPlan(agent) ?? undefined })}
                />
              </View>
            ) : null}
            {agent?.canTalk === false ? (
              <Text variant="small" tone="muted" style={styles.noteText}>
                {details ? t("mobile.agent.cantTalk") : t("profile.detailsHidden", agentGrammar(name))}
              </Text>
            ) : null}
            {agent ? <LetMeTalkButton agent={agent} /> : null}
            <HouseAwayNote house={agent?.houseInstructions} />
          </>
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  note: { alignSelf: "stretch", marginTop: 12 },
  noteText: { textAlign: "center", marginTop: 12 },
});
