import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Count, PersonAvatar, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { useSplit } from "@/ui/pane";
import { PLACE_X } from "@/ui/rhythm";
import { chatHref } from "../links/logic";
import { AgentFace, Face } from "../shared/Face";
import { rowName } from "./clean-list";
import type { ConversationRow } from "./logic";
import { ChannelFace } from "./RowFace";

const FACE = 64;

/**
 * What the person pinned, as large faces over the list, the ContoBot first (docs/adr/doug-0247-one-list-home.md): a
 * press opens the conversation, a long press its menu (where it is moved and unpinned).
 */
export function FavoritesStrip({
  rows,
  onStart,
  onHold,
  holdLabel,
}: {
  rows: readonly ConversationRow[];
  onStart?: (agentId: string) => void;
  onHold?: (row: ConversationRow) => void;
  holdLabel?: string;
}) {
  const { t } = useTranslation();
  const split = useSplit();
  if (rows.length === 0) return null;
  return (
    <View style={styles.wrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        accessibilityRole="list"
        accessibilityLabel={t("mobile.clean.favorites")}
      >
        {rows.map((r) => {
          const name = rowName(r);
          const open = () => {
            if (r.kind === "dm" && !r.channelId && r.with.type === "agent") {
              onStart?.(r.with.id);
              return;
            }
            // Beside its conversation (two panes), it takes the open one's place, as a row does.
            if (r.channelId) (split ? router.replace : router.push)(chatHref(r.channelId));
          };
          return (
            <Pressable
              key={r.key}
              onPress={open}
              {...(onHold ? { onLongPress: () => onHold(r) } : {})}
              accessibilityRole="button"
              {...(onHold && holdLabel ? { accessibilityHint: holdLabel } : {})}
              accessibilityLabel={
                r.unread > 0 ? `${name}, ${t("mobile.chats.unreadLabel", { count: r.unread })}` : name
              }
              style={styles.item}
            >
              <View style={styles.face}>
                {r.kind === "dm" && r.with.type === "agent" ? (
                  <AgentFace agentId={r.with.id} size={FACE} live={false} framed={false} />
                ) : r.kind === "channel" ? (
                  <ChannelFace channelId={r.channelId} icon={r.icon} size={FACE} />
                ) : r.kind === "dm" ? (
                  <Face who={{ type: r.with.type, id: r.with.id }} size={FACE} live={false} />
                ) : (
                  <PersonAvatar name={name} size={FACE} />
                )}
                {r.unread > 0 ? (
                  <View style={styles.badge}>
                    <Count value={r.unread} inverted />
                  </View>
                ) : null}
              </View>
              <Text variant="caption" numberOfLines={1} style={styles.name}>
                {name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingTop: 12, paddingBottom: 4 },
  row: { paddingTop: 8, paddingHorizontal: PLACE_X - 4, gap: 4, alignItems: "flex-start" },
  item: { width: 72, alignItems: "center", gap: 6 },
  face: { width: FACE, height: FACE },
  name: { width: 72, textAlign: "center" },
  badge: { position: "absolute", top: -2, right: -4 },
});
