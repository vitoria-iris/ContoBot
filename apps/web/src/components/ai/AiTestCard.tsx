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
import { Button, Icon, type IconName, SettingNote, Spinner } from "@contobot/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { AddAccount } from "./AddAccountFlow";
import { CliMissing } from "./CliMissing";
import "./ai-test.css";

const MARKS: Record<Exclude<AiTestMark, "running">, IconName> = {
  done: "check",
  failed: "alert",
  waiting: "clock",
  untested: "dash",
};

/**
 * After a plan's sign-in: the computer, the program, the sign-in and one real, short answer (ADR 0059, addendum
 * 2026-12-29). "All set" only for that answer. A step that failed says why and is asked again from there, and the test
 * may be skipped, which never reads as tested. It asks as it shows and stops as it goes.
 */
export function AiTestCard({
  input,
  kind,
  account,
  machineId,
  computer = "",
  children,
}: {
  input: AiConnectionTestInput;
  kind: MachineAccountKind;
  /** The account signed in, to sign in to again. Null: the computer's own sign-in, made there. */
  account: Pick<MachineAccount, "id" | "email" | "provider"> | null;
  machineId: string | null | undefined;
  computer?: string;
  /** What was connected, in the place's own words ("Atlas now thinks with Claude"). Unsaid while it doesn't work. */
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const machines = useMachines(org.id);
  const machine = machines.data?.find((m) => m.id === machineId);
  const { state, run, skip } = useAiConnectionTest(org.id, input);
  const [signingIn, setSigningIn] = useState(false);
  const failed = state.at === "failed" ? state : null;
  const cli = installableCli(kind);
  const installs = machine !== undefined && machine.kind !== "managed" && cli !== null;
  const fix = failed && aiTestFix(failed, { account: account !== null && !!machineId, installs });
  const name = machine?.name ?? computer;
  const skipping = (
    <Button size="sm" variant="ghost" onClick={skip}>
      {t("connectAi.test.skip")}
    </Button>
  );
  return (
    <section className="ai-test" aria-label={aiTestTitle(t, state)} data-at={state.at}>
      <div className="ai-test__head">
        <div role="status">
          {state.at === "ok" ? (
            <SettingNote icon="check" success>
              <b>{aiTestTitle(t, state)}</b>
            </SettingNote>
          ) : (
            <p className="ai-test__title">{aiTestTitle(t, state)}</p>
          )}
        </div>
        {children && !failed && <p className="ai-test__line">{children}</p>}
      </div>
      <ol className="ai-test__steps">
        {AI_TEST_STEPS.map((step) => {
          const mark = aiTestMark(state, step);
          return (
            <li key={step} className="ai-test__step ac-iconline" data-mark={mark}>
              {mark === "running" ? <Spinner size={14} /> : <Icon name={MARKS[mark]} size={14} />}
              <span className="ai-test__name">{t(`connectAi.test.step.${step}`)}</span>
              <span className="ai-test__word">{aiTestWord(t, state, step)}</span>
            </li>
          );
        })}
      </ol>
      {state.at === "running" && (
        <>
          <p className="ai-test__line">{t("connectAi.test.cost")}</p>
          <div className="ac-acts">{skipping}</div>
        </>
      )}
      {state.at === "none" && (
        <div className="ac-acts">
          <Button size="sm" onClick={() => void run(state.until)}>
            {t("connectAi.test.now")}
          </Button>
        </div>
      )}
      {failed &&
        (signingIn && account && machineId ? (
          <AddAccount
            machineId={machineId}
            kind={kind}
            computer={name}
            again={account.id}
            email={account.email}
            {...(signInProviderOf(account.provider) ? { provider: signInProviderOf(account.provider) } : {})}
            onAdded={() => {
              setSigningIn(false);
              void run("login");
            }}
          />
        ) : fix === "install" ? (
          <>
            <CliMissing
              machine={machine}
              kind={kind}
              computer={name}
              reason={cli && machine?.cliErrors?.[cli] ? "cant_start" : "not_installed"}
              onReady={() => void run("program")}
            />
            <div className="ac-acts">{skipping}</div>
          </>
        ) : (
          <>
            <SettingNote icon="alert" live>
              {aiTestWhy(t, i18n.language, failed)}
            </SettingNote>
            <div className="ac-acts">
              <Button
                size="sm"
                variant="primary"
                onClick={() => (fix === "signIn" ? setSigningIn(true) : void run(failed.step))}
              >
                {fix === "signIn" ? t("aiAccounts.page.signInAgain") : aiTestAgain(t, failed.step)}
              </Button>
              {skipping}
            </div>
          </>
        ))}
    </section>
  );
}
