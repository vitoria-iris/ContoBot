import { highlightsOf, type NewsChange, type NewsRelease, releaseDay } from "@contobot/client/lib/changelog";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Mascote } from "@/agent/Mascote";
import { Button, Chip, SheetScreen, Text } from "@/ui";
import { IconButton } from "@/ui/IconButton";
import { goBack } from "@/ui/navigation";
import { usePhoneNews } from "./usePhoneNews";

/**
 * Novidades on the phone (docs/adr/doug-0166-novidades.md): the web's window as a sheet. One version at a time, newest
 * first, and the full notes of every version in the same sheet. Open, it counts as seen.
 */
export function NewsSheet() {
  const { t, i18n } = useTranslation();
  const { releases, markSeen } = usePhoneNews();
  const [at, setAt] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => markSeen(), [markSeen]);
  const last = releases.length - 1;
  const release = releases[at];
  if (!release) return null;
  const named = (r: NewsRelease) =>
    `${t("news.version", { version: r.version })} · ${releaseDay(r.date, i18n.language)}`;
  return (
    // Each version, and the full notes, start at their top.
    <SheetScreen key={all ? "all" : release.version}>
      <View style={[styles.head, all && styles.headAlone]}>
        <Mascote forma="arco-iris" size={40} />
        <View style={styles.titles}>
          <Text variant="title2" accessibilityRole="header">
            {all ? t("news.allTitle") : t("news.title")}
          </Text>
          {all ? null : (
            <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
              {named(release)}
            </Text>
          )}
        </View>
        <IconButton icon="x" label={t("common.close")} onPress={() => goBack()} />
      </View>
      {all ? (
        <>
          {releases.map((r) => (
            <View key={r.version} style={styles.release}>
              <Text variant="small" tone="muted" accessibilityRole="header">
                {named(r)}
              </Text>
              <Changes changes={r.changes} />
            </View>
          ))}
          <Button variant="secondary" wide label={t("common.back")} onPress={() => setAll(false)} />
        </>
      ) : (
        <>
          <Changes changes={highlightsOf(release)} />
          {last > 0 ? (
            <View style={styles.pages}>
              <View style={at === 0 && styles.off}>
                <IconButton
                  icon="left"
                  label={t("news.newer")}
                  disabled={at === 0}
                  onPress={() => setAt((n) => Math.max(n - 1, 0))}
                />
              </View>
              <Text variant="small" tone="muted">
                {t("news.page", { page: at + 1, total: releases.length })}
              </Text>
              <View style={at === last && styles.off}>
                <IconButton
                  icon="right"
                  label={t("news.older")}
                  disabled={at === last}
                  onPress={() => setAt((n) => Math.min(n + 1, last))}
                />
              </View>
            </View>
          ) : null}
          <Button
            variant="primary"
            wide
            label={at < last ? t("news.next") : t("news.done")}
            onPress={() => (at < last ? setAt(at + 1) : goBack())}
          />
          <Button variant="ghost" wide label={t("news.all")} onPress={() => setAll(true)} />
        </>
      )}
    </SheetScreen>
  );
}

function Changes({ changes }: { changes: readonly NewsChange[] }) {
  const { t } = useTranslation();
  return (
    <View style={styles.list}>
      {changes.map(({ id, kind }) => (
        // Read as one: the kind, the title, then its sentence.
        <View key={id} accessible style={styles.change}>
          <View style={styles.kind}>
            <Chip label={t(`news.kinds.${kind}`)} tone={kind === "new" ? "wait" : "neutral"} />
            <Text variant="title" style={styles.title}>
              {t(`news.changes.${id}.title`)}
            </Text>
          </View>
          <Text variant="subhead" tone="muted">
            {t(`news.changes.${id}.body`)}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  headAlone: { alignItems: "center" },
  titles: { flex: 1, minWidth: 0, gap: 2 },
  list: { gap: 16, paddingVertical: 8 },
  change: { gap: 4 },
  kind: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1, minWidth: 0 },
  release: { gap: 8, paddingBottom: 12 },
  pages: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12 },
  off: { opacity: 0.4 },
});
