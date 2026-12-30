import { type Routine, useRoutines } from "@contobot/client";
import { createsRoutinesFor } from "@contobot/client/lib/audience";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { useOrg } from "@/providers/org";
import { useTheme } from "@/ui";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { glassInk } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { mayCreate } from "../new/logic";
import { useRoutineControls, useWhenText } from "../routines/hooks";
import { routineTitle } from "../routines/logic";
import { useDirectory, useOrgId } from "../shared/hooks";
import { routineSwitch, routinesOf } from "./logic";

/**
 * An agent's routines on its page: each with when it runs and its switch, for who sets them up. A press on the row
 * turns it on or off; "Ver detalhes das rotinas" opens the agent's routines, where each has its runs and its form.
 */
export function AgentRoutines({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const list = useRoutines(useOrgId()).data;
  const agent = useDirectory().agentById.get(agentId);
  const mine = useMemo(() => routinesOf(list, agentId), [list, agentId]);
  const { org } = useOrg();
  const creates = agent ? mayCreate(org, "routine", { createsRoutines: createsRoutinesFor(agent) }) : false;
  if (!list || (mine.length === 0 && !creates)) return null;
  return (
    <View style={styles.group}>
      <RNText accessibilityRole="header" style={[styles.label, { color: glassInk(scheme).ink3 }]}>
        {t("routines.title")}
      </RNText>
      <GlassMenu>
        {mine.length === 0 ? (
          <GlassMenuRow key="none" icon="repeat" label={t("phoneNav.agent.routinesSub")} />
        ) : (
          mine.map((r) => <RoutineRow key={r.id} routine={r} />)
        )}
        {creates ? (
          <GlassMenuRow
            key="new"
            icon="plus"
            label={t("phoneNav.agent.newRoutine")}
            onPress={() => router.push({ pathname: "/routines/new", params: { agent: agentId } })}
          />
        ) : null}
        {mine.length > 0 ? (
          <GlassMenuRow
            key="all"
            icon="list"
            label={t("phoneNav.agent.seeRoutines")}
            onPress={() => router.push({ pathname: "/routines", params: { agent: agentId } })}
          />
        ) : null}
      </GlassMenu>
    </View>
  );
}

function RoutineRow({ routine: r }: { routine: Routine }) {
  const whenText = useWhenText();
  const { setActive, action } = useRoutineControls(r);
  const now = routineSwitch(r);
  // What was chosen stays on the switch until the server's answer is read back.
  const [held, setHeld] = useState<boolean | null>(null);
  if (held !== null && held === now.on) setHeld(null);
  const on = held ?? now.on;
  return (
    <GlassMenuRow
      strong
      icon="repeat"
      label={routineTitle(r)}
      sub={whenText(r)}
      subLines={2}
      {...(now.shown
        ? {
            toggle: on,
            disabled: action.isPending,
            onPress: () => {
              setHeld(!on);
              setActive(!on, () => setHeld(null));
            },
          }
        : { onPress: () => router.push(`/routines/${r.id}`) })}
    />
  );
}

const styles = StyleSheet.create({
  group: { gap: 8 },
  label: { fontFamily: DB_FONTES.texto500, fontSize: 13, lineHeight: 18, paddingHorizontal: 6, paddingTop: 6 },
});
