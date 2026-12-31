import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { type ContobotUpdateAnswer, inDesktopApp, thisMac } from "./desktop-env";

/**
 * The desktop app's own new version, said in the window (apps/desktop `electron/main/github-update.ts`). The app is
 * asked what it found and how the update goes, and the note at the sidebar's foot (`AppUpdateCard`) and the button
 * beside it (`ContobotUpdate.tsx`) both read that answer here, so only one of them shows: the button stands in for
 * the note while the person has put it away. Outside the app nothing is asked.
 */

/** Why an update stopped, as the app names it; one this page doesn't know reads as "other". */
const PROBLEMS = ["download", "build", "backup", "applications", "other"] as const;
export type AppUpdateProblem = (typeof PROBLEMS)[number];

/** What the card shows now. */
export type AppUpdateStage =
  | { kind: "offer" }
  /** Prebuilt Mac bundle is already downloaded, verified and staged on disk: ready to restart. */
  | { kind: "ready" }
  /** Asked to update while an agent works on this computer (`unknown`: the app couldn't tell). */
  | { kind: "agents"; working: "yes" | "unknown" }
  /** `percent` null: still checking. */
  | { kind: "updating"; percent: number | null }
  /** Built, and waiting for the agents to finish before the app restarts. */
  | { kind: "waiting" }
  | { kind: "failed"; problem: AppUpdateProblem };

export interface AppUpdateCard {
  version: string;
  /** The newest changes, kept in full for the card's details. */
  notes: string[];
  stage: AppUpdateStage;
  /** False while the person has it put away: the sidebar's button shows instead. */
  shown: boolean;
}

/** "Depois" puts the card away this long; a newer version shows at once. */
export const LATER_MS = 24 * 60 * 60 * 1000;
const LATER_KEY = "contobot.appUpdate.later";
const LEGACY_LATER_KEY = "dougbot.appUpdate.later";

/** The notes as lines: one per non-empty line, without a leading "-", "*" or "•", headings left out. */
export function noteLines(notes: string): string[] {
  return notes
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

interface Later {
  version: string;
  until: number;
}

function readLater(): Later | null {
  try {
    const raw = JSON.parse(
      localStorage.getItem(LATER_KEY) ?? localStorage.getItem(LEGACY_LATER_KEY) ?? "null",
    ) as unknown;
    if (raw && typeof raw === "object" && typeof (raw as Later).version === "string") return raw as Later;
  } catch {
    // Storage blocked or unreadable: the card shows.
  }
  return null;
}

function writeLater(later: Later | null): void {
  try {
    localStorage.removeItem(LEGACY_LATER_KEY);
    if (later) localStorage.setItem(LATER_KEY, JSON.stringify(later));
    else localStorage.removeItem(LATER_KEY);
  } catch {
    // Storage blocked: "Depois" lasts until the page reloads.
  }
}

/** What the person did with the card in this window; what the app does comes in its answer. */
export interface AppUpdateChoices {
  later: Later | null;
  /** The step put away with "Esconder": the next one shows again. */
  hidden: string | null;
  /** The version they asked for while an agent works here, waiting for their yes. */
  asked: { version: string; working: "yes" | "unknown" } | null;
}

const stepOf = (version: string, stage: AppUpdateStage) => `${version} ${stage.kind}`;

/** The card for the app's answer and the person's choices; null when there is none, or the app is older than it. */
export function cardOf(
  answer: ContobotUpdateAnswer | undefined,
  choices: AppUpdateChoices,
  now: number,
): AppUpdateCard | null {
  if (!answer?.update || !answer.card) return null;
  const { version } = answer.update;
  const { notes, waiting, problem, ready } = answer.card;
  const { later, hidden, asked } = choices;
  const stage: AppUpdateStage = waiting
    ? { kind: "waiting" }
    : answer.busy
      ? { kind: "updating", percent: typeof answer.progress === "number" ? answer.progress : null }
      : asked?.version === version
        ? { kind: "agents", working: asked.working }
        : problem
          ? { kind: "failed", problem: PROBLEMS.find((known) => known === problem) ?? "other" }
          : ready
            ? { kind: "ready" }
            : { kind: "offer" };
  const away =
    stage.kind === "offer" || stage.kind === "ready"
      ? later?.version === version && later.until > now
      : hidden === stepOf(version, stage);
  return { version, notes: noteLines(notes), stage, shown: !away };
}

export function createAppUpdateChoices(now: () => number = Date.now) {
  let choices: AppUpdateChoices = { later: readLater(), hidden: null, asked: null };
  const listeners = new Set<() => void>();
  const put = (next: Partial<AppUpdateChoices>) => {
    choices = { ...choices, ...next };
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => choices,
    ask: (asked: AppUpdateChoices["asked"]) => put({ asked }),
    /** "Esconder": this step goes to the sidebar's button. */
    hide: (card: AppUpdateCard) => put({ hidden: stepOf(card.version, card.stage) }),
    /** "Depois": away for a day, then back. */
    later(version: string): void {
      const later = { version, until: now() + LATER_MS };
      writeLater(later);
      put({ later, asked: null });
      setTimeout(() => put({}), LATER_MS);
    },
    /** The sidebar's button brings the card back. */
    show(): void {
      writeLater(null);
      put({ later: null, hidden: null });
    },
  };
}

export type AppUpdateChoicesStore = ReturnType<typeof createAppUpdateChoices>;
export const appUpdateChoices = createAppUpdateChoices();

/**
 * How often the page asks the app. The app looks at GitHub at most every four hours and answers from that look
 * between (github-update.ts), so asking is cheap; while it updates, it is asked often so the percent moves and ends
 * with it.
 */
const ASK_EVERY_MS = 30 * 60_000;
const ASK_WHILE_UPDATING_MS = 5_000;
export const APP_UPDATE_KEY = ["desktop", "contobotUpdate"] as const;

/** The app's answer about its update, asked once for whoever reads it. */
export const useContobotUpdate = () =>
  useQuery({
    queryKey: APP_UPDATE_KEY,
    queryFn: () => thisMac.contobotUpdate(),
    enabled: inDesktopApp(),
    refetchInterval: (q) => (q.state.data?.busy ? ASK_WHILE_UPDATING_MS : ASK_EVERY_MS),
    retry: false,
  }).data;

/** The card as it is now, and what its buttons do. */
export function useAppUpdate(store: AppUpdateChoicesStore = appUpdateChoices) {
  const queries = useQueryClient();
  const answer = useContobotUpdate();
  const choices = useSyncExternalStore(store.subscribe, store.get, store.get);
  const card = cardOf(answer, choices, Date.now());
  const again = () => queries.invalidateQueries({ queryKey: APP_UPDATE_KEY });
  return {
    card,
    /** "Atualizar agora"; `anyway`: the person was told an agent works here and goes on. */
    async install(anyway = false): Promise<void> {
      if (!card) return;
      try {
        const { started, working } = await thisMac.updateFromCard(anyway);
        store.ask(started || !working ? null : { version: card.version, working });
      } catch {
        store.ask(null);
      }
      await again();
    },
    async later(): Promise<void> {
      if (!card) return;
      store.later(card.version);
      await thisMac.putUpdateAway().catch(() => {});
      await again();
    },
    async restart(): Promise<void> {
      await thisMac.restartForUpdate().catch(() => {});
      await again();
    },
    hide: () => card && store.hide(card),
    show: () => store.show(),
  };
}

/** The name the app calls when the update takes a step, so the page asks again at once: true, this page shows it. */
export function listenForAppUpdates(ask: () => void): void {
  if (!inDesktopApp()) return;
  (window as unknown as Record<string, unknown>).__contobotUpdateChanged = () => {
    ask();
    return true;
  };
}
