import { isRightHand } from "@contobot/client/lib/right-hand";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Button, EmptyState } from "@/ui";
import { router } from "@/ui/navigation";
import { useWaitingItems } from "../chats/useWaitingItems";
import { mayCreate } from "../new/logic";
import { matches } from "../search/logic";
import { useDirectory, useNow } from "../shared/hooks";
import { agentLook, genderOf } from "../shared/logic";
import { showActionSheet } from "../shared/PickerSheet";
import { useActiveWork, useHiddenAgents } from "../shared/queries";
import { SheetHostProvider } from "../shared/SheetHost";
import { TabScreen } from "../shell/TabScreen";
import { usePresenceOf } from "../status/hooks";
import { useCreateAgent } from "./elsewhere";
import { heldWords, TEAM_GROUP, TEAM_GROUPS, type TeamGroup, type TeamNow, teamNowOf } from "./lite";
import { agoOf } from "./logic";
import { type TeamNowRow, TeamNowView } from "./TeamNowView";
import { agoText, workTitle } from "./work";

/**
 * Agentes, the second tab (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): the main agent and how many it
 * coordinates, then every agent the person sees, in the groups that say what they are on: waiting on the person,
 * working, stopped, free. Each row says what the agent does, then what it is on now, and opens its page. "+" makes one,
 * for who may; the "…" has the team's organization; the search finds one by its name or what it does.
 */
export function TeamNowScreen() {
  return (
    // "+" opens its choice in a sheet over the page.
    <SheetHostProvider>
      <TeamNowBody />
    </SheetHostProvider>
  );
}

function TeamNowBody() {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const { hidden } = useHiddenAgents();
  const work = useActiveWork();
  const waiting = useWaitingItems().items;
  const presenceOf = usePresenceOf();
  const now = useNow();
  const { org } = useOrg();
  const createAgent = useCreateAgent();
  const creates = mayCreate(org, "agent");
  const [query, setQuery] = useState("");
  const doug = dir.agents.find(isRightHand);
  const team = useMemo(() => dir.agents.filter((a) => !isRightHand(a) && !hidden.has(a.id)), [dir.agents, hidden]);

  const rows = useMemo(() => {
    const out: (TeamNowRow & { order: number; group: TeamGroup })[] = team.map((a, i) => {
      const shown = presenceOf.agent(a.id);
      const state: TeamNow = teamNowOf({
        presence: shown?.presence ?? null,
        work: work.filter((w) => w.agentId === a.id),
        waiting: waiting.filter((w) => w.agentId === a.id),
        // What the server says it waits on; undefined only where an older server says nothing of it.
        theirs: shown?.status ? shown.status.work : null,
      });
      const g = genderOf(a.name);
      const base = {
        key: a.id,
        look: agentLook(a),
        name: a.name,
        trade: a.role?.trim() || null,
        onPress: () => router.push(`/agent/${a.id}`),
      };
      const order = i;
      const group = TEAM_GROUP[state.kind];
      switch (state.kind) {
        case "working":
          return {
            ...base,
            order,
            group,
            mode: "run" as const,
            line: workTitle(t, state.work),
            sub: t("mobile.teamNow.since", { ago: agoText(t, agoOf(state.work.since, now)) }),
            waiting: false,
            progress: state.progress,
          };
        case "waiting":
          return {
            ...base,
            order,
            group,
            mode: "think" as const,
            estado: "pedindo" as const,
            line: state.what ?? t("mobile.teamNow.asks"),
            sub: t("mobile.teamNow.waitsYou"),
            waiting: true,
            progress: null,
          };
        case "held": {
          const words = heldWords(t, i18n.language, state.work, shown?.line?.text, now);
          return { ...base, order, group, mode: "idle" as const, ...words, waiting: false, progress: null };
        }
        case "stopped":
          return {
            ...base,
            order,
            group,
            mode: "sleep" as const,
            line: t(`mobile.teamNow.stopped${g}`),
            sub: shown?.line?.text ?? t(`presence.agentWhy.${shown?.noAi ? "noAi" : state.why}`),
            waiting: false,
            progress: null,
          };
        default:
          return {
            ...base,
            order,
            group,
            mode: "idle" as const,
            line: t(`mobile.teamNow.free${g}`),
            sub: shown?.line?.text ?? null,
            waiting: false,
            progress: null,
          };
      }
    });
    return out.sort((a, b) => a.order - b.order);
  }, [team, presenceOf, work, waiting, now, t, i18n.language]);

  const working = rows.filter((r) => r.group === "working").length;
  const asking = rows.filter((r) => r.group === "waiting").length;
  const sub = [
    working > 0 ? t("mobile.teamNow.working", { count: working }) : null,
    asking > 0 ? t("mobile.teamNow.asking", { count: asking }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const found = rows.filter((r) => matches(query, r.name, r.trade));
  const lead = doug && matches(query, doug.name, doug.role) ? doug : null;
  const groups = TEAM_GROUPS.map((key) => ({
    key,
    title: t(`phoneNav.team.${key}`),
    rows: found.filter((r) => r.group === key),
  })).filter((g) => g.rows.length > 0);
  const openMore = () =>
    showActionSheet(t("mobile.clean.more"), [
      { label: t("phoneNav.team.structure"), icon: "members", onPress: () => router.push("/team") },
    ]);
  const nothingFound = query.trim() && !lead && groups.length === 0;
  return (
    <TabScreen
      title={t("phoneNav.agents")}
      find={{ query, onQuery: setQuery }}
      actions={[
        ...(creates
          ? [
              {
                icon: "plus" as const,
                sf: "plus" as const,
                label: t("shell.createAgent"),
                onPress: () => createAgent(),
              },
            ]
          : []),
        { icon: "more", sf: "ellipsis", label: t("mobile.clean.more"), onPress: openMore },
      ]}
    >
      {nothingFound ? (
        <EmptyState size="inline" title={t("mobile.find.nothing", { q: query.trim() })} />
      ) : (
        <TeamNowView
          lead={
            lead
              ? {
                  look: agentLook(lead),
                  title:
                    rows.length > 0 ? t("mobile.teamNow.lead", { name: lead.name, count: rows.length }) : lead.name,
                  sub: rows.length > 0 ? sub || t("mobile.teamNow.quiet") : (lead.role ?? null),
                  onPress: () => router.push(`/agent/${lead.id}`),
                }
              : null
          }
          groups={groups}
        />
      )}
      {rows.length === 0 && !dir.loading && !query.trim() ? (
        <EmptyState
          size="inline"
          title={creates ? t("phoneNav.team.none") : t("mobile.teamNow.empty")}
          action={
            creates ? (
              <Button variant="secondary" size="sm" label={t("shell.createAgent")} onPress={() => createAgent()} />
            ) : undefined
          }
        />
      ) : null}
    </TabScreen>
  );
}
