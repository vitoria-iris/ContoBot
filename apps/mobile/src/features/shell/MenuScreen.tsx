import { usePlanUsage } from "@contobot/client";
import { groupUsageAccounts } from "@contobot/client/lib/plan-usage";
import { useTranslation } from "react-i18next";
import { Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { useOrg } from "@/providers/org";
import { Icon, type IconName, PersonAvatar, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { glassInk } from "@/ui/glass-look";
import { IconButton } from "@/ui/IconButton";
import { goBack, router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { PLACE_X } from "@/ui/rhythm";
import { planLimitBars } from "../chats/clean-list";
import { usePhoneNews } from "../news/usePhoneNews";
import { useOrgId } from "../shared/hooks";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { useMyFace } from "../shared/tabHeader";
import { HeaderUsageRing } from "./HeaderUsageRing";
import { NOTICES_ROUTE, tabRootEnd } from "./places";
import { initialsOf, TOP_GAP, tabHeaderHeight } from "./TabScreen";
import { useMenuPlaces, useNoticesButton } from "./useMenuPlaces";

/** The tools asked for most, straight from the menu; the rest are in Ferramentas. `tool` is what hides it. */
const SHORTCUTS: readonly { href: string; icon: IconName; label: string; tool?: string }[] = [
  { href: "/issues", icon: "checkc", label: "mobile.me.issues", tool: "issues" },
  { href: "/routines", icon: "repeat", label: "routines.title", tool: "routines" },
  { href: "/calendar", icon: "calendar", label: "mobile.homeTools.calendar", tool: "calendar" },
  { href: "/drive", icon: "drive", label: "places.tiles.drive", tool: "drive" },
  { href: "/settings/devices", icon: "laptop", label: "mobile.homeTools.computer" },
];

/**
 * The menu behind the person's face (docs/adr/doug-0247-one-list-home.md): everything that isn't a conversation. Who
 * they are and the workspace open now (a press switches it), then the places that used to be tabs with what waits in
 * each, the tools asked for most, and the plan's limits with the settings. Each row opens over the menu, so the way
 * back is the menu.
 */
export function MenuScreen() {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const safe = useSafeAreaInsets();
  const me = useMyFace();
  const { org } = useOrg();
  const usage = usePlanUsage(useOrgId());
  const places = useMenuPlaces();
  const notices = useNoticesButton();
  const news = usePhoneNews();
  const left = planLimitBars(usage.data ? groupUsageAccounts(usage.data.accounts, undefined) : [])
    .flatMap((b) => (b.remaining === null ? [] : [b.remaining]))
    .sort((a, b) => a - b)[0];
  const shortcuts = SHORTCUTS.filter((s) => !s.tool || !(org?.hiddenTools ?? []).includes(s.tool as never));
  const open = (href: string) => router.push(href as never);
  return (
    <View style={styles.root}>
      <ScrollView
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[
          styles.page,
          { paddingTop: tabHeaderHeight(safe.top) + 12, paddingBottom: tabRootEnd(safe.bottom) },
        ]}
      >
        <PressScale
          fill={false}
          onPress={() => open("/workspaces-sheet")}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.vidro.workspaces.switch", { name: org?.name ?? "" })}
        >
          <View style={styles.who}>
            {me.photo ? (
              <PersonAvatar name={me.name} size={FACE} radius={FACE / 2} photo={me.photo} />
            ) : (
              <GlassCard kind="clear" radius={FACE / 2} style={styles.face}>
                <RNText style={[styles.initials, { color: ink.ink }]}>{initialsOf(me.name)}</RNText>
              </GlassCard>
            )}
            <View style={styles.names}>
              <RNText accessibilityRole="header" style={[styles.name, { color: ink.ink }]}>
                {me.name}
              </RNText>
              <View style={styles.org}>
                <RNText style={[styles.orgName, { color: ink.ink2 }]}>{org?.name ?? ""}</RNText>
                <Icon name="chev" size={14} color={ink.ink2} />
              </View>
            </View>
          </View>
        </PressScale>
        <GlassMenu>
          {places.map((p) => (
            <GlassMenuRow
              key={p.place}
              icon={p.icon}
              label={p.label}
              {...(p.badge ? { value: p.badge } : {})}
              onPress={() => open(p.href)}
            />
          ))}
        </GlassMenu>
        <GlassMenu>
          <GlassMenuRow
            key="notices"
            icon={notices.icon}
            label={notices.word}
            {...(notices.badge ? { value: notices.badge } : {})}
            onPress={() => open(NOTICES_ROUTE)}
          />
          {shortcuts.map((s) => (
            <GlassMenuRow key={s.href} icon={s.icon} label={t(s.label)} onPress={() => open(s.href)} />
          ))}
        </GlassMenu>
        <GlassMenu>
          <GlassMenuRow
            key="limits"
            icon="gauge"
            label={t("mobile.clean.limitsTitle")}
            {...(left === undefined ? {} : { value: t("mobile.clean.limitsLeft", { percent: Math.round(left) }) })}
            onPress={() => open("/plan-limits")}
          />
          <GlassMenuRow
            key="settings"
            icon="sliders"
            label={t("shell.settings")}
            onPress={() => open("/settings-sheet")}
          />
          <GlassMenuRow
            key="news"
            icon="spark"
            label={t("shell.news")}
            {...(news.unseen > 0 ? { value: String(news.unseen) } : {})}
            onPress={() => open("/news")}
          />
        </GlassMenu>
      </ScrollView>
      <View pointerEvents="box-none" style={[styles.top, { paddingTop: safe.top + TOP_GAP }]}>
        <IconButton plate icon="x" label={t("mobile.common.close")} onPress={() => goBack()} />
        <SectionErrorBoundary component="HeaderUsageRing" silent>
          <HeaderUsageRing />
        </SectionErrorBoundary>
      </View>
    </View>
  );
}

const FACE = 60;

const styles = StyleSheet.create({
  root: { flex: 1 },
  top: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: PLACE_X,
  },
  page: { paddingHorizontal: PLACE_X, gap: 20 },
  who: { flexDirection: "row", alignItems: "center", gap: 16, paddingBottom: 4 },
  face: { width: FACE, height: FACE, alignItems: "center", justifyContent: "center" },
  initials: { fontFamily: DB_FONTES.titulo700, fontSize: 20 },
  names: { flex: 1, minWidth: 0, gap: 2 },
  name: { fontFamily: DB_FONTES.titulo800, fontSize: 24, lineHeight: 30, letterSpacing: -0.5 },
  org: { flexDirection: "row", alignItems: "center", gap: 6 },
  orgName: { flexShrink: 1, fontFamily: DB_FONTES.texto400, fontSize: 16, lineHeight: 22 },
});
