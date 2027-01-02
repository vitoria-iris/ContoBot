import type { AgentQuestion, Approval, Message } from "@contobot/client";
import { questionWaitsOn } from "@contobot/client/lib/agent-questions";
import { approvalLead } from "@contobot/client/lib/approval-lead";
import { approvalTitle } from "@contobot/client/lib/approval-words";
import type { TFunction } from "i18next";
import { Trans, useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import type { PendingAsk } from "@/components/RequestCard";
import { TYPED_VALUES } from "@/i18n";
import "./ask-strip.css";

/** The scroller's visibility band margins, matching `useAsksOutOfView`. */
export const ASK_BAND_TOP_PX = 40;
export const ASK_BAND_BOTTOM_PX = 60;

/**
 * Whether a laid-out request card overlaps the visible band of its scroller (below the top margin and above the
 * composer's bottom fade). Used alongside `IntersectionObserver` to prevent a 1-frame flash when a card opens in view.
 */
export function cardVisibleInBand(
  card: { top: number; bottom: number; height: number },
  scroller: { top: number; bottom: number; height: number },
): boolean {
  if (!(card.height > 0) || !(scroller.height > 0)) return false;
  const topInset = Math.min(ASK_BAND_TOP_PX, scroller.height * 0.2);
  const bottomInset = Math.min(ASK_BAND_BOTTOM_PX, scroller.height * 0.25);
  const bandTop = scroller.top + topInset;
  const bandBottom = scroller.bottom - bottomInset;
  return card.bottom > bandTop && card.top < bandBottom;
}

function isQuestionMeta(v: unknown): v is AgentQuestion {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === "string" && typeof o.text === "string" && typeof o.agentId === "string";
}

/**
 * Pending questions and approvals whose messages are loaded in the conversation but currently unmounted above the
 * timeline's progressive window. Because unmounted cards cannot register with `AskRegistry`, scanning the unmounted
 * prefix keeps the strip above the composer accurate even in long conversations.
 */
export function unmountedPendingAsks({
  messages,
  meId,
  liveQuestions,
  approvals,
  registeredIds,
  t,
  now = Date.now(),
}: {
  messages: readonly Message[];
  meId: string;
  liveQuestions: Readonly<Record<string, AgentQuestion | undefined>>;
  approvals: readonly Approval[] | undefined;
  registeredIds: ReadonlySet<string>;
  t: TFunction;
  now?: number;
}): PendingAsk[] {
  const out: PendingAsk[] = [];
  const seen = new Set<string>(registeredIds);
  for (const m of messages) {
    if (m.author.type !== "agent" || !m.meta) continue;
    const rawQ = m.meta.question;
    if (isQuestionMeta(rawQ)) {
      const fresh = liveQuestions[rawQ.id];
      const current = fresh?.status === "open" && rawQ.status !== "open" ? rawQ : (fresh ?? rawQ);
      if (current.status === "open" && questionWaitsOn(current, meId) && !seen.has(current.id)) {
        seen.add(current.id);
        out.push({
          id: current.id,
          kind: "question",
          agentId: current.agentId,
          runId: current.runId ?? m.agentRunId ?? null,
          what: current.text,
          messageId: m.id,
        });
      }
    }
    const approvalId = typeof m.meta.approvalId === "string" ? m.meta.approvalId : null;
    if (approvalId && approvals && approvals.length > 0) {
      for (const a of approvals) {
        if (a.id !== approvalId && a.messageId !== m.id) continue;
        if (a.status !== "pending" || !a.canDecide || seen.has(a.id)) continue;
        const expires = Date.parse(a.expiresAt);
        if (Number.isFinite(expires) && expires <= now) continue;
        seen.add(a.id);
        out.push({
          id: a.id,
          kind: "approval",
          agentId: a.agentId,
          runId: a.runId ?? m.agentRunId ?? null,
          what: approvalLead(a)?.title ?? approvalTitle(t, a),
          messageId: m.id,
        });
      }
    }
  }
  return out;
}

/**
 * Single-line clickable strip right above the composer when a pending agent request (question, approval, or other
 * blocking ask) has scrolled out of view. Clicking anywhere on the strip scrolls directly to the corresponding card,
 * and the strip disappears once the card is visible again.
 */
export function AskStrip({
  ask,
  agentName,
  moreCount = 0,
  waitingCount = 0,
  onSee,
}: {
  ask?: PendingAsk | undefined;
  agentName?: string;
  moreCount?: number;
  waitingCount?: number;
  onSee: () => void;
}) {
  const { t } = useTranslation();
  if (!ask && waitingCount <= 0) return null;
  const who = agentName ?? t("channel.unknownAgent");
  const what = ask ? ask.what.replace(/\s+/g, " ").trim() : "";
  const fullTitle = ask
    ? t(`ask.bar.${ask.kind}` as const, { name: who, what }).replace(/<\/?b>/g, "")
    : t("ask.bar.here", { count: waitingCount });
  return (
    <div className="vd-inl-list vd-inl-list--ask">
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the "Ver" button inside is the keyboard control; clicking anywhere on the strip jumps to the card */}
      <div
        className="vd-inl vd-inl--ask ask-strip"
        role="status"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          onSee();
        }}
      >
        <span className="vd-inl__dot ask-strip__dot" aria-hidden="true" />
        {ask && (
          <span className="ask-strip__avatar" aria-hidden="true">
            <AgentAvatar agentId={ask.agentId} size="xs" name={who} state="waiting" />
          </span>
        )}
        <span className="vd-inl__text ask-strip__text" title={fullTitle}>
          {ask ? (
            // What it asks is the agent's or a person's own text: shown as written, never read as markup.
            <Trans
              i18nKey={`ask.bar.${ask.kind}` as const}
              values={{ name: who, what }}
              components={{ b: <b /> }}
              {...TYPED_VALUES}
            />
          ) : (
            t("ask.bar.here", { count: waitingCount })
          )}
        </span>
        {ask && moreCount > 0 && <span className="ask-strip__more">{t("ask.bar.more", { count: moreCount })}</span>}
        <span aria-hidden="true">·</span>
        <button type="button" className="vd-inl__see ask-strip__see" onClick={onSee}>
          {t("ask.bar.see")}
        </button>
      </div>
    </div>
  );
}
