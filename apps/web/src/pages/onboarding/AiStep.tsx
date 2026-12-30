import { type Agent, type Me, type OrgSummary, useAccountMachines, useComputerSetup } from "@contobot/client";
import { canChooseAgentComputer, type SetupView } from "@contobot/client/lib/computer";
import { type AiChoice, planLabel, planMark } from "@contobot/client/lib/no-ai";
import { can } from "@contobot/client/lib/permissions";
import { isRightHand } from "@contobot/client/lib/right-hand";
import { Button, Icon, ProviderLogo } from "@contobot/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { usePlanGates } from "@/components/ai/ConnectAiSteps";
import { ConnectChoices } from "@/components/arrival/ConnectChoices";
import { ConnectAiProvider, type ConnectAiRequest, useConnectAi } from "@/components/ConnectAi";
import { KnownComputers } from "@/components/devices/KnownComputers";
import { OrgProvider, useOrg } from "@/components/org-context";
import { SetupWait, useComputerEdition, useWaitReader } from "@/components/WorkspaceComputer";
import "./ai-step.css";

/*
 * The rail's Connect an AI step (ADR 0162, amended), the last but a team's people: the arrival's choices as cards
 * (ADR 0160), each opening the same Connect dialog as anywhere in the app for the right hand and the whole team, and
 * the team asleep on its stage beside them until it thinks. The step is answered by the data (every agent ready or
 * waiting), never by the dialog closing, so a connect made in another tab moves it on too.
 */

/** Asked again this often while the choices show: this page opens no socket, so no event says a plan can sign in. */
export const GATES_POLL_MS = 5000;

/**
 * What the step and the column beside it need from the workspace's shell, which this page is outside of: the
 * workspace and the person (`useOrg`), and the Connect dialog. Mounted only on this step.
 */
export function AiHost({
  org,
  me,
  onConnecting,
  children,
}: {
  org: OrgSummary;
  me: Me;
  /** The Connect dialog is open: its test of the AI just connected ends there, so the step stays under it. */
  onConnecting?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <OrgProvider org={org} me={me}>
      {/* No socket here: the dialog reads its status, computers and plans again as the step does. The workspace's
          pages open only after this step, so the dialog never leaves for one. */}
      <ConnectAiProvider poll={GATES_POLL_MS} settingUp onShown={onConnecting}>
        {children}
      </ConnectAiProvider>
    </OrgProvider>
  );
}

/**
 * The dialog a pick opens. For the team (the right hand and the others), Connect for the whole team on the card picked
 * (`start`), the key's included (ADR 0160 addendum, ADR 0162). The right hand alone is its own dialog, on the card
 * picked too.
 */
export function connectRequest(choice: AiChoice, agentIds: readonly string[]): ConnectAiRequest {
  const [first, ...rest] = agentIds;
  if (first === undefined || rest.length > 0) return { agentIds: [...agentIds], start: choice };
  return { agentId: first, start: choice };
}

/** Their computers from other workspaces, a tap away; not where the workspace has one of its own coming. */
export function FirstComputer() {
  const connect = useConnectAi();
  const { org } = useOrg();
  if (useComputerEdition(org.id) !== "selfhost") return null;
  return <KnownComputers first onPick={(existing) => connect?.pair({ step: "computer", existing })} />;
}

/**
 * Before the choices, where a provisioner makes the workspace's computer: a plan signs in on it, so nothing can be
 * connected until it is there. The wait as every other screen says it; this page opens no socket, so it is asked again.
 * Connect later stays, for whoever would rather look around, or when the computer is in line or got stuck.
 */
export function ComputerWait({ view, leaving, onLater }: { view: SetupView; leaving: boolean; onLater: () => void }) {
  const { t } = useTranslation();
  const reader = useWaitReader();
  return (
    <>
      <div className="frun__wait">
        <SetupWait view={view} reader={reader} />
      </div>
      <div className="frun__actions">
        <Button variant="ghost" block disabled={leaving} onClick={onLater}>
          {t("onboarding.flow.ai.later")}
        </Button>
      </div>
    </>
  );
}

/**
 * The step's body: the choices, with what not connecting means and Connect later beside it; once every agent thinks,
 * the AI picked here (when one was) and Go to the workspace, or Continue where a step comes after it (`next`: a team's
 * people, ADR 0162 amended 2026-11-11). `agents`: the right hand first, then the team.
 */
export function AiStep({
  orgId,
  agents,
  done,
  leaving,
  picked,
  next = false,
  onConnected,
  onLater,
  onEnter,
}: {
  orgId: string;
  agents: readonly Agent[];
  /** Every agent thinks: the connected screen. */
  done: boolean;
  /** The workspace is opening: both ways out wait. */
  leaving: boolean;
  /** What was connected, as the page names it (the connected screen's tile), when it can. */
  picked: AiChoice | null;
  /** A step comes after this one: the connected screen goes on to it instead of into the workspace. */
  next?: boolean;
  /**
   * What the dialog connected ("Claude"): the page names it on the rail and in the heading. Not the card picked, since
   * the dialog's Back leads to every other choice.
   */
  onConnected?: (choice: AiChoice) => void;
  /** Connect later: on to the next step, else the onboarding finishes as it is. */
  onLater: () => void;
  onEnter: () => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const connect = useConnectAi();
  const mayPair = can(org, "pair_computers");
  const account = useAccountMachines(orgId, !done && mayPair);
  const ids = agents.map((a) => a.id);
  // Read for the first agent other than the right hand, which never has a computer (ADR 0160 addendum), as the
  // dialog reads it; the right hand alone reads its own.
  const reader = agents.find((a) => !isRightHand(a)) ?? agents[0];
  const poll = done ? false : GATES_POLL_MS;
  const gates = usePlanGates(orgId, reader?.id, poll);
  useComputerSetup(orgId, true, poll);
  if (done)
    return (
      <>
        {picked && (
          <div className="arrival-opts">
            <div className="ac-option onb-ai__connected">
              {picked === "key" ? (
                <span className="arrival-opts__tile" aria-hidden="true">
                  <Icon name="key" />
                </span>
              ) : (
                <ProviderLogo id={planMark(picked)} size="tile" />
              )}
              <span className="ac-option__text">
                <span className="ac-option__title">
                  {picked === "key" ? t("connectAi.key.title") : planLabel(t, picked)}
                </span>
                <span className="ac-option__desc">
                  {picked === "key" ? t("connectAi.key.sub") : t(`connectAi.plan.${picked}.tiers`)}
                </span>
              </span>
              <span className="arrival-opts__tag">{t("onboarding.flow.ai.connected")}</span>
            </div>
          </div>
        )}
        <div className="onb__actions">
          <Button
            variant="primary"
            block
            kbd={["↵"]}
            data-enter=""
            onClick={onEnter}
            disabled={leaving}
            loading={leaving}
          >
            {t(next ? "onboarding.actions.continue" : "onboarding.flow.ai.enter")}
          </Button>
        </div>
      </>
    );
  const needsComputer = reader !== undefined && gates.gateOf("claude").state === "missing";
  const assign =
    mayPair &&
    account.data?.some((machine) => machine.state === "native") &&
    agents.some((agent) => canChooseAgentComputer(agent, me.user.id));
  const openComputers = () => connect?.pair(assign ? { step: "agents" } : { step: "choose", assign: true });
  return (
    <>
      <div className="onb__answer">
        {assign ? (
          !needsComputer && (
            <Button icon="computer" onClick={openComputers}>
              {t("computers.agents.title")}
            </Button>
          )
        ) : (
          <FirstComputer />
        )}
        <ConnectChoices
          mayAddKey={can(org, "manage_credentials")}
          needsComputer={needsComputer}
          assignComputer={assign}
          onComputer={mayPair ? openComputers : undefined}
          onPick={(choice) =>
            connect?.open({ ...connectRequest(choice, ids), ...(onConnected ? { onConnected } : {}) })
          }
        />
      </div>
      <p className="onb__skip">
        <span className="muted">{t("arrival.connect.without")}</span>
        <button type="button" className="ac-link" disabled={leaving} onClick={onLater}>
          {t("onboarding.flow.ai.later")}
        </button>
      </p>
    </>
  );
}
