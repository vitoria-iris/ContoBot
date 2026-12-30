import type { BotKitState } from "@contobot/client/lib/bot-state";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import type { AgentLookInput } from "@/agent/looks";
import { DB_FONTES } from "@/brand/tokens";
import { AgentAvatar, type AgentMode } from "@/ui";
import { SCREEN_X } from "@/ui/rhythm";
import { SectionLabel } from "../home/SectionLabel";
import { useColors } from "../shared/hooks";
import { card } from "./ProfileView";

/*
 * Agentes' content: the main agent on top with how many it coordinates, then the others in groups, each with its face,
 * its name, what it does, and what it is on now and how far (a bar when its work has a plan), or that it waits on you
 * or is stopped. Drawn from plain values (the screen reads them).
 */

export interface TeamNowRow {
  key: string;
  look: AgentLookInput;
  mode: AgentMode;
  estado?: BotKitState | undefined;
  name: string;
  /** What it does ("Design dos posts"). */
  trade: string | null;
  /** What it is on, or its state ("Parada"). */
  line: string;
  /** Beside it: since when, "espera você" (amber) or why it stopped. */
  sub: string | null;
  waiting: boolean;
  /** 0–1: its work's plan done. Null: no bar. */
  progress: number | null;
  onPress: () => void;
}

export interface TeamNowViewProps {
  lead: { look: AgentLookInput; title: string; sub: string | null; onPress?: () => void } | null;
  groups: { key: string; title: string; rows: TeamNowRow[] }[];
}

export function TeamNowView({ lead, groups }: TeamNowViewProps) {
  const c = useColors();
  return (
    <View style={styles.page}>
      {lead ? (
        <Pressable
          onPress={lead.onPress}
          disabled={!lead.onPress}
          accessibilityRole={lead.onPress ? "button" : undefined}
          style={({ pressed }) => [styles.lead, card(c), pressed ? styles.pressed : null]}
        >
          <AgentAvatar agent={lead.look} size={46} name={lead.look.name} />
          <View style={styles.grow}>
            <RNText style={[styles.leadTitle, { color: c.ink }]}>{lead.title}</RNText>
            {lead.sub ? <RNText style={[styles.leadSub, { color: c.muted }]}>{lead.sub}</RNText> : null}
          </View>
        </Pressable>
      ) : null}
      {groups.map((g) => (
        <View key={g.key}>
          <SectionLabel text={`${g.title} · ${g.rows.length}`} flush />
          <View style={[styles.list, card(c)]}>
            {g.rows.map((r, i) => (
              <Pressable
                key={r.key}
                onPress={r.onPress}
                accessibilityRole="button"
                accessibilityLabel={[r.name, r.trade, r.line, r.sub].filter(Boolean).join(", ")}
                style={({ pressed }) => [
                  styles.row,
                  i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth * 2, borderTopColor: c.line } : null,
                  pressed ? styles.pressed : null,
                ]}
              >
                <AgentAvatar agent={r.look} size={42} mode={r.mode} estado={r.estado} name={r.name} />
                <View style={styles.grow}>
                  <RNText style={[styles.name, { color: c.ink }]}>{r.name}</RNText>
                  {r.trade ? (
                    <RNText numberOfLines={2} style={[styles.line, { color: c.muted }]}>
                      {r.trade}
                    </RNText>
                  ) : null}
                  <RNText numberOfLines={2} style={[styles.line, { color: c.ink }]}>
                    {r.line}
                    {r.sub ? (
                      <RNText style={{ color: r.waiting ? c.amberInk : c.muted }}>{` · ${r.sub}`}</RNText>
                    ) : null}
                  </RNText>
                  {r.progress !== null ? (
                    <View style={[styles.bar, { backgroundColor: c.plate }]}>
                      <View
                        style={[styles.done, { width: `${Math.round(r.progress * 100)}%`, backgroundColor: c.ink }]}
                      />
                    </View>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: SCREEN_X, paddingTop: 4 },
  grow: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.6 },
  lead: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 22 },
  leadTitle: { fontFamily: DB_FONTES.titulo700, fontSize: 16, lineHeight: 22 },
  leadSub: { fontFamily: DB_FONTES.texto400, fontSize: 13, lineHeight: 18 },
  list: { borderRadius: 22, paddingHorizontal: 14, paddingVertical: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11, minHeight: 60 },
  name: { fontFamily: DB_FONTES.titulo700, fontSize: 15, lineHeight: 20 },
  line: { fontFamily: DB_FONTES.texto400, fontSize: 13.5, lineHeight: 18, marginTop: 1 },
  bar: { height: 4, borderRadius: 2, marginTop: 6, overflow: "hidden" },
  done: { height: "100%", borderRadius: 2 },
});
