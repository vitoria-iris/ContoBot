import type { AiConnectionTestInput, MachineAccount, MachineAccountKind } from "@contobot/client";
import { useMachines } from "@contobot/client";
import {
  AI_TEST_STEPS,
  type AiTestMark,
  aiTestAgain,
  aiTestFix,
  aiTestMark,
  aiTestTitle,
  aiTestWhy,
  aiTestWord,
  useAiConnectionTest,
} from "@contobot/client/lib/connection-test";
import { installableCli } from "@contobot/client/lib/machines";
import { signInProviderOf } from "@contobot/client/lib/plans";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Button, type IconName, LineIcon, Text, useTheme } from "@/ui";
import { AddAccount } from "./AddAccount";
import { CliMissingCard } from "./CliMissingCard";
import { useAiOrg } from "./org";
import { Note } from "./parts";

const MARKS: Record<Exclude<AiTestMark, "running">, IconName> = {
  done: "check",
  failed: "x",
  waiting: "clock",
  untested: "circle",
};

/**
 * The web's `AiTestCard` (ADR 0059, addendum 2026-12-29): the computer, the program, the sign-in and one real, short
 * answer. "All set" only for that answer, each failed step asked again from there, and a skipped test said as such.
 */
export function AiTestCard({
  input,
  kind,
  account,
  machineId,
  computer = "",
  children,
  onAnswered,
}: {
  input: AiConnectionTestInput;
  kind: MachineAccountKind;
  /** The account signed in, to sign in to again. Null: the computer's own sign-in, made there. */
  account: Pick<MachineAccount, "id" | "email" | "provider"> | null;
  machineId: string | null | undefined;
  computer?: string;
  /** What was connected, in the place's own words. Unsaid while it doesn't work. */
  children?: ReactNode;
  /** The AI answered: "All set" shows. */
  onAnswered?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { orgId } = useAiOrg();
  const { colors: c, shadows } = useTheme();
  const machines = useMachines(orgId);
  const machine = machines.data?.find((m) => m.id === machineId);
  const { state, run, skip } = useAiConnectionTest(orgId, input);
  const [signingIn, setSigningIn] = useState(false);
  const answered = state.at === "ok";
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per answer, whatever the caller's closure
  useEffect(() => {
    if (answered) onAnswered?.();
  }, [answered]);
  const failed = state.at === "failed" ? state : null;
  const cli = installableCli(kind);
  const installs = machine !== undefined && machine.kind !== "managed" && cli !== null;
  const fix = failed && aiTestFix(failed, { account: account !== null && !!machineId, installs });
  const name = machine?.name ?? computer;
  const provider = signInProviderOf(account?.provider);
  const skipping = <Button variant="ghost" wide label={t("connectAi.test.skip")} onPress={skip} />;
  return (
    <View style={[styles.card, { backgroundColor: c.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}>
      <View style={styles.head} accessibilityLiveRegion="polite">
        <Text variant="title" tone="ink" accessibilityRole="header">
          {aiTestTitle(t, state)}
        </Text>
        {children && !failed ? (
          <Text variant="small" tone="muted">
            {children}
          </Text>
        ) : null}
      </View>
      {AI_TEST_STEPS.map((step) => {
        const mark = aiTestMark(state, step);
        const color = mark === "done" ? c.ok : mark === "failed" ? c.danger : c.muted;
        return (
          <View key={step} style={styles.step} accessible>
            {mark === "running" ? (
              <LineIcon variant="subhead" size={16} mark>
                <ActivityIndicator size="small" color={c.muted} style={styles.spinner} />
              </LineIcon>
            ) : (
              <LineIcon name={MARKS[mark]} variant="subhead" size={16} color={color} />
            )}
            <Text variant="subhead" tone="ink">
              {t(`connectAi.test.step.${step}`)}
            </Text>
            <Text variant="subhead" tone={mark === "failed" ? "danger" : "muted"} style={styles.word}>
              {aiTestWord(t, state, step)}
            </Text>
          </View>
        );
      })}
      {state.at === "running" ? (
        <>
          <Text variant="small" tone="muted">
            {t("connectAi.test.cost")}
          </Text>
          {skipping}
        </>
      ) : null}
      {state.at === "none" ? (
        <Button variant="secondary" wide label={t("connectAi.test.now")} onPress={() => void run(state.until)} />
      ) : null}
      {!failed ? null : signingIn && account && machineId ? (
        <AddAccount
          machineId={machineId}
          kind={kind}
          computer={name}
          again={account.id}
          email={account.email}
          {...(provider ? { provider } : {})}
          onAdded={() => {
            setSigningIn(false);
            void run("login");
          }}
        />
      ) : fix === "install" && machine ? (
        <>
          <CliMissingCard
            machine={machine}
            kind={kind}
            computer={name}
            reason={cli && machine.cliErrors?.[cli] ? "cant_start" : "not_installed"}
            onReady={() => void run("program")}
          />
          {skipping}
        </>
      ) : (
        <>
          <Note icon="info" live>
            {aiTestWhy(t, i18n.language, failed)}
          </Note>
          <View style={styles.acts}>
            <Button
              variant="primary"
              wide
              label={fix === "signIn" ? t("aiAccounts.page.signInAgain") : aiTestAgain(t, failed.step)}
              onPress={() => (fix === "signIn" ? setSigningIn(true) : void run(failed.step))}
            />
            {skipping}
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignSelf: "stretch", borderRadius: 14, padding: 16, gap: 12 },
  head: { gap: 2 },
  step: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  // At the row's end, wrapped there when a language needs a second line.
  word: { flex: 1, minWidth: 0, textAlign: "right" },
  spinner: { width: 16, height: 16, transform: [{ scale: 0.8 }] },
  acts: { gap: 8 },
});
