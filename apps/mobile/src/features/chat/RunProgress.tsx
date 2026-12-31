import { type LiveRun, useRun } from "@contobot/client";
import { replyCardDone } from "@contobot/client/lib/reply-details";
import { liveStepLines, STEPS_SHOWN, savedStages, stepsCounted } from "@contobot/client/lib/run-steps";
import { barStep, formatDuration } from "@contobot/client/lib/work";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Text, useTheme } from "@/ui";
import { AgentFace } from "../shared/Face";
import { useNow, useOrgId } from "../shared/hooks";
import { StepsSheet } from "./StepsSheet";
import { SavedTools } from "./ToolCalls";

export function RunProgress({
  run,
  name,
  stop,
  steer,
}: {
  run: LiveRun;
  name: string;
  stop: (() => void) | undefined;
  steer: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const now = useNow(1000);
  const [open, setOpen] = useState(false);
  const lines = liveStepLines(t, run, false, i18n.language);
  const since = run.workingSince ?? run.startedAt;
  return (
    <View accessibilityLiveRegion="none" style={{ gap: 4, paddingVertical: 8 }}>
      <Text>{name}</Text>
      <Text variant="caption" tone="muted">
        {run.stopping ? t("run.stopping") : barStep(t, run, i18n.language, now, true)}{" "}
        {since !== undefined ? formatDuration(t, Math.max(0, now - since)) : null}
      </Text>
      {run.words ? <Text>{run.words}</Text> : null}
      {lines.slice(-STEPS_SHOWN).map((l) => (
        <Text key={l.key} variant="caption" tone="muted">
          {l.state === "done" ? "✓" : l.state === "fail" ? "⚠" : "Ⅱ"} {l.text}{" "}
          {l.count > 1 ? t("chat.work.times", { count: l.count }) : null}
        </Text>
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {lines.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            style={{ justifyContent: "center", minHeight: 44 }}
          >
            <Text variant="caption">
              {open ? t("chat.steps.fewer") : t("chat.steps.all", { count: stepsCounted(lines) })}
            </Text>
          </Pressable>
        ) : null}
        {!run.stopping && !run.provisional && steer ? (
          <Pressable accessibilityRole="button" onPress={steer} style={{ justifyContent: "center", minHeight: 44 }}>
            <Text variant="caption">{t("work.progress.steer")}</Text>
          </Pressable>
        ) : null}
        {!run.stopping && stop ? (
          <Pressable accessibilityRole="button" onPress={stop} style={{ justifyContent: "center", minHeight: 44 }}>
            <Text variant="caption">{t("work.stop")}</Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <StepsSheet
          run={run}
          agentId={run.agentId}
          agentName={name}
          open
          onClose={() => setOpen(false)}
          onIdea={steer}
          {...(stop ? { onStop: stop } : {})}
        />
      ) : null}
    </View>
  );
}

export function HowWork({
  color,
  agentId,
  runId,
  accent,
  name,
  ms,
  meta,
}: {
  color: import("react").ComponentProps<typeof SavedTools>["color"];
  agentId: string;
  runId: string;
  accent: string;
  name: string;
  ms: number | null;
  meta: Record<string, unknown> | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const orgId = useOrgId();
  const run = useRun(orgId, open ? runId : null);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() => setOpen(true)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: 44,
          paddingHorizontal: 10,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: c.bubbleEdge,
        }}
      >
        <AgentFace agentId={agentId} size={20} live={false} />
        <Text variant="caption" style={{ flexShrink: 1 }}>
          {t("chat.steps.how")}
        </Text>
        <View style={{ flex: 1, height: 4, backgroundColor: accent, borderRadius: 2 }} />
        {ms !== null ? <Text variant="caption">{formatDuration(t, ms)}</Text> : null}
      </Pressable>
      {open ? (
        <Modal onRequestClose={() => setOpen(false)}>
          <SafeAreaView style={{ flex: 1, backgroundColor: c.bubble }}>
            <ScrollView contentContainerStyle={{ padding: 18, gap: 12 }}>
              <Pressable accessibilityRole="button" onPress={() => setOpen(false)} style={{ minHeight: 44 }}>
                <Text>{t("common.close")}</Text>
              </Pressable>
              <Text>
                {name} · {t("chat.steps.how")}
              </Text>
              <Text>{replyCardDone(t, ms)}</Text>
              {run.data
                ? savedStages(t, run.data.steps, i18n.language).map((s) => (
                    <Pressable
                      accessibilityRole="button"
                      key={s.key}
                      onPress={() => select(selected === s.key ? null : s.key)}
                      style={{
                        padding: 10,
                        borderLeftWidth: 3,
                        borderColor: selected === s.key ? accent : c.bubbleEdge,
                      }}
                    >
                      <Text>
                        {s.state === "fail" ? "⚠ " : ""}
                        {s.text}
                      </Text>
                      <Text variant="caption">
                        {[s.start, s.end].filter(Boolean).join(" – ")} {s.ms !== null ? formatDuration(t, s.ms) : null}
                      </Text>
                      {selected === s.key ? <Text>{t("work.card.stepsAll", { count: s.count })}</Text> : null}
                    </Pressable>
                  ))
                : null}
              <SavedTools
                color={color}
                runId={runId}
                meta={meta}
                agentName={name}
                keep={`summary:${runId}`}
                inDetails
              />
            </ScrollView>
          </SafeAreaView>
        </Modal>
      ) : null}
    </>
  );
}
