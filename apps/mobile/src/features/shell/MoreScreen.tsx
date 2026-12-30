import { useAuthConfig, useMe } from "@contobot/client";
import { showsAbout } from "@contobot/client/lib/about";
import { upperFirst } from "@contobot/client/lib/format";
import { howToAlert, latestLabel } from "@contobot/client/lib/server-outdated";
import { setSupportCameFrom, supportContactOf } from "@contobot/client/lib/support";
import { isPersonal, modeKey } from "@contobot/client/lib/workspace-mode";
import Constants from "expo-constants";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Text as RNText, StyleSheet, useWindowDimensions, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { signOut } from "@/features/account";
import { useAppLockSettings } from "@/features/app-lock";
import { openLink } from "@/lib/open-link";
import { useOrg } from "@/providers/org";
import { Count, EmptyState, Icon, type IconName, PersonAvatar, useTheme, WithPresence } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { SCREEN_X } from "@/ui/rhythm";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { openTool, type ToolShown } from "../chats/AllSheet";
import { SectionLabel } from "../home/SectionLabel";
import { usePushSwitch } from "../me/PreferencePages";
import { useWorkspacesAcross } from "../me/WorkspacesPages";
import { matches } from "../search/logic";
import { usePersonalView } from "../settings/hooks";
import { visibleSections } from "../settings/logic";
import { useAreaValues } from "../settings/SectionGroups";
import { firstName, genderOf } from "../shared/logic";
import { MentionCount } from "../shared/parts";
import { useMyFace } from "../shared/tabHeader";
import { useMyPerson } from "../status/hooks";
import { personLine } from "../status/logic";
import { openStatus } from "../status/StatusScreen";
import { useTightestPlan } from "../usage/usePlanNear";
import { type MoreGroupId, type MoreRow, type MoreRowId, moreColumns, moreGroups } from "./more-rows";
import { MORE_ROUTE } from "./places";
import { TabScreen } from "./TabScreen";
import { MORE_TILES } from "./tools";
import { usePlaceTools } from "./usePlaceTools";

/** Between two icons of a row. */
const ICON_GAP = 8;

/**
 * Mais, the fourth tab (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30): who you are, the tools as icons with
 * what waits in each, then every setting once, in three groups: yours, what all the agents share, and the company.
 * Its search finds a tool or a setting, by its name or by what its page holds. Nothing here changes what anyone may
 * open: a row shows for who opens its page.
 */
export function MoreScreen() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const me = useMe().data;
  const config = useAuthConfig().data;
  const { others } = usePersonalView();
  const outdated = me?.updateAvailable;
  const support = supportContactOf(config, me);
  const about = showsAbout(config);
  const groups = moreGroups({ org, others, outdated: Boolean(outdated), support: Boolean(support), about });
  const tools = usePlaceTools();
  const values = useRowValues();
  const version = Constants.expoConfig?.version ?? "";
  const [query, setQuery] = useState("");
  const asked = query.trim();

  const press = (row: MoreRow) => {
    if (row.id === "status") openStatus();
    else if (row.id === "support") {
      // Support's draft names the page the person came from.
      setSupportCameFrom(MORE_ROUTE);
      router.push("/me/support");
    } else if (row.id === "outdated" && outdated) {
      const how = howToAlert(t, outdated.howTo);
      const guide = how.guideUrl;
      Alert.alert(how.title, how.message, [
        ...(guide ? [{ text: t("serverOutdated.guide"), onPress: () => openLink(guide) }] : []),
        { text: t("common.close"), style: "cancel" as const },
      ]);
    } else if (row.href) router.push(row.href as never);
  };
  const confirmSignOut = () =>
    Alert.alert(t("mobile.me.signOutConfirm"), t("mobile.me.signOutConfirmText"), [
      { text: t("mobile.common.cancel"), style: "cancel" },
      { text: t("mobile.me.signOut"), style: "destructive", onPress: () => void signOut() },
    ]);
  const rowOf = (row: MoreRow) => (
    <GlassMenuRow
      key={row.id}
      icon={row.icon}
      label={t(row.label)}
      {...(row.id === "outdated" && outdated
        ? { sub: t("serverOutdated.title", { version: latestLabel(outdated, i18n.language) }), subLines: 3 }
        : {})}
      {...(values[row.id] ? { value: values[row.id] } : {})}
      onPress={() => press(row)}
    />
  );
  const title: Record<MoreGroupId, string | null> = {
    you: t("phoneNav.group.you"),
    agents: t("phoneNav.group.agents"),
    company: isPersonal(org) ? t("mobile.me.workspace") : t("phoneNav.group.company"),
    end: null,
  };

  const foundTools = asked ? tools.filter((x) => matches(asked, x.label, t(`mobile.vidro.toolLine.${x.key}`))) : [];
  const account = { label: t("mobile.vidro.sheet.account"), open: () => router.push("/me/account") };
  const foundAccount = asked ? matches(asked, account.label, me?.user.name) : false;
  const foundRows = asked
    ? groups.flatMap((g) => g.rows).filter((r) => matches(asked, t(r.label), ...(r.finds ?? []).map((k) => t(k))))
    : [];

  return (
    <TabScreen title={t("phoneNav.more")} find={{ query, onQuery: setQuery }}>
      {asked ? (
        foundTools.length + foundRows.length === 0 && !foundAccount ? (
          <EmptyState size="inline" title={t("mobile.find.nothing", { q: asked })} />
        ) : (
          <View style={styles.page}>
            <GlassMenu>
              {foundAccount ? (
                <GlassMenuRow key="account" icon="person" label={account.label} onPress={account.open} />
              ) : null}
              {foundTools.map((tool) => (
                <GlassMenuRow
                  key={`tool:${tool.key}`}
                  icon={toolIcon(tool)}
                  label={tool.label}
                  {...(tool.count > 0 ? { value: String(tool.count) } : {})}
                  onPress={() => openTool(tool)}
                />
              ))}
              {foundRows.map(rowOf)}
            </GlassMenu>
          </View>
        )
      ) : (
        <View style={styles.page}>
          <Identity onPress={account.open} />
          <ToolIcons tools={tools} />
          {groups.map((g) => (
            <View key={g.id} style={g.id === "end" ? styles.end : null}>
              {title[g.id] ? <SectionLabel text={title[g.id] ?? ""} flush /> : null}
              <GlassMenu>{g.rows.map(rowOf)}</GlassMenu>
            </View>
          ))}
          <View style={styles.end}>
            <GlassMenu>
              <GlassMenuRow key="signOut" label={t("mobile.me.signOut")} danger onPress={confirmSignOut} />
            </GlassMenu>
          </View>
          {/* Sobre says the version; before the server's config arrives, it stays here. */}
          {!about && version ? <Foot text={t("mobile.me.version", { version })} /> : null}
        </View>
      )}
    </TabScreen>
  );
}

/** One short value per row: a count or a state, never a sentence. */
function useRowValues(): Partial<Record<MoreRowId, string | undefined>> {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const areas = useMemo(() => visibleSections(org).filter((s) => VALUED.has(s.id)), [org]);
  const values = useAreaValues(areas);
  const person = useMyPerson();
  const push = usePushSwitch().on;
  const lock = useAppLockSettings();
  const { elsewhere } = useWorkspacesAcross();
  const plan = useTightestPlan();
  return {
    status: person?.status
      ? personLine(t, i18n.language || "en", person.status)
      : person?.presence
        ? t(`presence.${person.presence}`)
        : undefined,
    workspaces: elsewhere > 0 ? String(elsewhere) : undefined,
    notices: push === null ? undefined : t(push ? "phoneNav.row.noticesOn" : "phoneNav.row.noticesOff"),
    appLock: t(lock.enabled ? "phoneNav.row.lockOn" : "phoneNav.row.lockOff"),
    // The plan closest to its limit; a workspace on the API alone says its budget.
    usage: plan
      ? t("mobile.clean.limitsLeft", { percent: Math.max(0, Math.round(100 - plan.outerPercent)) })
      : values.usage,
    connectors: values.connectors,
    skills: values.skills,
    members: values.members,
    computers: values.computers,
  };
}
const VALUED: ReadonlySet<string> = new Set(["usage", "connectors", "skills", "members", "computers"]);

/** Who you are and the way to your account: your photo with your presence, your name, your role and the workspace. */
function Identity({ onPress }: { onPress: () => void }) {
  const { t, i18n } = useTranslation();
  const { colors, scheme } = useTheme();
  const ink = glassInk(scheme);
  const { org } = useOrg();
  const me = useMyFace();
  const presence = useMyPerson()?.presence;
  // The role in the person's own grammar ("Dona" for Ana), as the words for agents are.
  const female = genderOf(firstName(me.name)) === "F";
  const role = org
    ? upperFirst(t(modeKey(org, `mobile.me.role.${org.role}`), female ? { context: "female" } : {}), i18n.language)
    : "";
  const sub = [role, isPersonal(org) ? "" : org?.name].filter(Boolean).join(" · ");
  return (
    <PressScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[me.name, sub, t("mobile.vidro.sheet.account")].filter(Boolean).join(", ")}
    >
      <GlassCard style={styles.who}>
        <WithPresence size={50} presence={presence} ring={colors.raised}>
          <PersonAvatar name={me.name || "?"} size={50} radius={25} photo={me.photo} />
        </WithPresence>
        <View style={styles.whoWords}>
          <RNText style={[styles.name, { color: ink.ink }]}>{me.name}</RNText>
          {sub ? <RNText style={[styles.sub, { color: ink.ink3 }]}>{sub}</RNText> : null}
        </View>
        <Icon name="right" size={16} color={ink.ink3} />
      </GlassCard>
    </PressScale>
  );
}

const toolIcon = (tool: ToolShown): IconName => (tool.icon === "whatsapp" ? "bubble" : tool.icon);

/** The tools as icons, their names under them, a count where something waits; "Ver todas" leads to every one. */
function ToolIcons({ tools }: { tools: readonly ToolShown[] }) {
  const { t } = useTranslation();
  const { width, fontScale } = useWindowDimensions();
  const columns = moreColumns(width - 2 * SCREEN_X, fontScale);
  const cell = Math.floor((width - 2 * SCREEN_X - (columns - 1) * ICON_GAP) / columns);
  // Only one left over shows itself: "Ver todas" never stands for a single tool.
  const shown = tools.length <= MORE_TILES + 1 ? tools : tools.slice(0, MORE_TILES);
  return (
    <View style={styles.icons}>
      {shown.map((tool) => (
        <ToolIcon
          key={tool.key}
          width={cell}
          icon={toolIcon(tool)}
          label={tool.label}
          count={tool.count}
          mentions={tool.mentions ?? 0}
          onPress={() => openTool(tool)}
        />
      ))}
      <ToolIcon
        width={cell}
        icon="grid"
        label={t("phoneNav.allTools")}
        count={0}
        onPress={() => router.push("/all-tools" as never)}
      />
    </View>
  );
}

const ToolIcon = memo(function ToolIcon({
  width,
  icon,
  label,
  count,
  mentions = 0,
  onPress,
}: {
  width: number;
  icon: IconName;
  label: string;
  count: number;
  mentions?: number;
  onPress: () => void;
}) {
  const { colors, scheme } = useTheme();
  const ink = glassInk(scheme);
  return (
    <PressScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={mentions || count ? `${label}, ${mentions || count}` : label}
      style={{ width }}
      contentStyle={styles.icon}
    >
      <View>
        <GlassCard radius={16} style={styles.glyph}>
          <Icon name={icon} size={22} color={ink.ink} />
        </GlassCard>
        {mentions > 0 ? (
          <View style={styles.badge}>
            <MentionCount count={mentions} />
          </View>
        ) : count > 0 ? (
          <View style={styles.badge}>
            <Count value={count} max={99} inverted fill={colors.amber} color={colors.onAttention} />
          </View>
        ) : null}
      </View>
      <RNText numberOfLines={2} maxFontSizeMultiplier={1.6} style={[styles.iconLabel, { color: ink.ink2 }]}>
        {label}
      </RNText>
    </PressScale>
  );
});

function Foot({ text }: { text: string }) {
  const { scheme } = useTheme();
  return (
    <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.foot, { color: glassInk(scheme).ink3 }]}>
      {text}
    </RNText>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SCREEN_X, paddingTop: 4 },
  who: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  whoWords: { flex: 1, minWidth: 0 },
  name: { fontFamily: DB_FONTES.titulo800, fontSize: 18, lineHeight: 24, letterSpacing: -0.4 },
  sub: { fontFamily: DB_FONTES.texto400, fontSize: 13, lineHeight: 19 },
  icons: { flexDirection: "row", flexWrap: "wrap", columnGap: ICON_GAP, rowGap: 14, paddingTop: 18, paddingBottom: 6 },
  icon: { alignItems: "center", gap: 6 },
  glyph: { width: 54, height: 54, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: -5, right: -7 },
  iconLabel: { fontFamily: DB_FONTES.texto500, fontSize: 12, lineHeight: 16, textAlign: "center" },
  end: { marginTop: 18 },
  foot: { fontFamily: DB_FONTES.texto400, fontSize: 12, lineHeight: 16, textAlign: "center", paddingTop: 14 },
});
