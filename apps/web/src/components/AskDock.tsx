import { choiceSpoken } from "@contobot/client/lib/agent-questions";
import { askKindWords } from "@contobot/client/lib/approval-words";
import { DOCK_KEYS, dockedAsk, dockKeyAction } from "@contobot/client/lib/composer-dock";
import { Button } from "@contobot/ui";
import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { COMPACT_QUERY, useMediaQuery } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { AskPeek } from "./AskPeek";
import { ASK_BAND_BOTTOM_PX, ASK_BAND_TOP_PX, cardVisibleInBand } from "./AskStrip";
import { type DockOption, sameOptions, touchesOptions } from "./ask-dock-options";
import { ChoiceConsequence, ChoiceWords, choiceOnButton } from "./ChoiceWords";
import type { AskRegistry, PendingAsk } from "./RequestCard";
import "./ask-dock.css";

/**
 * A card's own buttons, as the dock offers them: a question's choices, then the footer's actions (approve, refuse, open
 * the browser). The dock never answers by itself: each option presses the card's button, so the card's rules (a refusal
 * that asks why, an approval already decided) hold as they do on a click.
 */
const OPTIONS = "[data-choice]:not(:disabled), .rq__foot button.ac-btn:not(:disabled):not(.ac-btn--icon)";

function readOptions(card: HTMLElement): DockOption[] {
  return [...card.querySelectorAll<HTMLButtonElement>(OPTIONS)]
    .map((button, place) => {
      const words = button.querySelector(".rq__choice-text, .q-card__choice-text, .ac-btn__label") ?? button;
      const row = choiceOnButton(button, words);
      return { key: `${place}:${JSON.stringify(row)}`, row, button, press: () => button.click() };
    })
    .filter((o) => o.row.label)
    .slice(0, DOCK_KEYS);
}

/** How long the mouse rests on the request before its card shows, and lingers after it leaves the dock. */
const PEEK_OPEN_MS = 250;
const PEEK_LEAVE_MS = 200;

function cardOf(registry: AskRegistry, id: string): HTMLElement | null {
  for (const [el, ask] of registry.cards) if (ask.id === id) return el;
  return null;
}

/**
 * Above the composer, in one line, who asks and the request an agent waits on (an approval, a question, a browser or desktop
 * handoff) with its options numbered: ↑ from an empty composer comes here, 1–9 pick, Enter answers, Esc goes back to the
 * composer (the keys said in its tooltip, never a line of their own). Who asks and what open the card ("Ver cartão",
 * its tooltip); a mouse resting on them shows the card whole above the dock and answers it there (`AskPeek`). Its ×
 * puts the request away: a question or a handoff through the card's own way (`AskDismiss`), so the agent goes on
 * without the person; an approval only from here, still waiting in its card, never refused by a close. Rules in
 * `@contobot/client/lib/composer-dock`.
 * `onShown`: the request it shows, or null, so the bar above doesn't say the same request again.
 */
export function AskDock({
  registry,
  asks,
  scroller,
  onSee,
  onShown,
}: {
  registry: AskRegistry;
  asks: readonly PendingAsk[];
  /** The conversation's scroll container: hides the dock while the card is visible in it. */
  scroller?: RefObject<HTMLElement | null>;
  onSee: (id: string, messageId?: string) => void;
  onShown?: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  // Closed here, while its card hears it: none of them shows again (a request closed only here stays in its card).
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const ask = dockedAsk(asks.filter((a) => !closed.has(a.id)));
  const root = useRef<HTMLFieldSetElement>(null);
  const [options, setOptions] = useState<DockOption[]>([]);
  // The option chosen, for this request only: another one starts with none.
  const [chosen, setChosen] = useState<{ id: string; index: number } | null>(null);
  const selected = ask && chosen?.id === ask.id ? chosen.index : -1;
  const setSelected = (index: number) => setChosen(ask && index >= 0 ? { id: ask.id, index } : null);

  // The card's buttons change as it is answered (a refusal opens its box, a choice is taken): read them again then.
  useEffect(() => {
    const card = ask ? cardOf(registry, ask.id) : null;
    if (!card) {
      setOptions([]);
      return;
    }
    // Read again only when it can matter (not the Doug redrawing on the card's edge), and kept when it is the same.
    const read = () =>
      setOptions((before) => {
        const now = readOptions(card);
        return sameOptions(before, now) ? before : now;
      });
    read();
    const watch = new MutationObserver((records) => {
      if (touchesOptions(records)) read();
    });
    watch.observe(card, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    return () => watch.disconnect();
  }, [registry, ask]);

  // The card whole over the dock while a mouse rests on the request (`AskPeek`): opened after a beat, so passing over
  // the line opens nothing, and kept while the pointer is anywhere on the dock or on the card above it.
  const [peeking, setPeeking] = useState<string | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const peekLater = (id: string | null, ms: number) => {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => setPeeking(id), ms);
  };
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const peekCard = ask && peeking === ask.id ? cardOf(registry, ask.id) : null;

  const count = options.length;
  const buttons = () => [...(root.current?.querySelectorAll<HTMLButtonElement>(".ask-dock__option") ?? [])];
  const composer = () =>
    root.current?.parentElement?.querySelector<HTMLTextAreaElement>(".ac-composer textarea") ?? null;
  const choose = (index: number) => {
    setSelected(index);
    buttons()[index]?.focus();
  };

  // ↑ from the empty composer beside it comes to the dock. One listener while it has options, reading this draw's
  // state through a ref: not one taken off and put back on the document at every draw.
  const keyState = useRef({ count, selected, composer, choose });
  keyState.current = { count, selected, composer, choose };
  const listening = count > 0;
  useEffect(() => {
    if (!listening) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const now = keyState.current;
      const box = now.composer();
      if (!box || e.target !== box || e.isComposing) return;
      const action = dockKeyAction({
        key: e.key,
        composerEmpty: box.value.trim() === "",
        inDock: false,
        count: now.count,
        selected: now.selected,
        mods: { alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey },
      });
      if (action?.type !== "focus") return;
      e.preventDefault();
      e.stopPropagation();
      now.choose(Math.max(0, now.selected));
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [listening]);

  // Compact screens use the single-line AskStrip instead of the multi-button keyboard dock.
  const phone = useMediaQuery(COMPACT_QUERY);
  // Hide the dock whenever the card is visible inside the conversation's scroller, and bring it back if the card
  // scrolls out of view while the request is still pending.
  const [cardSeen, setCardSeen] = useState(false);
  useLayoutEffect(() => {
    const card = !phone && ask ? cardOf(registry, ask.id) : null;
    const rootEl = scroller?.current ?? null;
    if (!card || !rootEl || !(rootEl.clientHeight > 0)) return;
    const cardRect = card.getBoundingClientRect();
    if (!(cardRect.height > 0)) return;
    setCardSeen(cardVisibleInBand(cardRect, rootEl.getBoundingClientRect()));
  }, [phone, registry, ask, scroller]);
  useEffect(() => {
    const card = !phone && ask ? cardOf(registry, ask.id) : null;
    if (!card || typeof IntersectionObserver === "undefined") {
      setCardSeen(false);
      return;
    }
    const rootEl = scroller?.current ?? null;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (entry) setCardSeen(entry.isIntersecting);
      },
      rootEl
        ? { root: rootEl, rootMargin: `-${ASK_BAND_TOP_PX}px 0px -${ASK_BAND_BOTTOM_PX}px 0px`, threshold: 0 }
        : { threshold: 0.6 },
    );
    watch.observe(card);
    return () => watch.disconnect();
  }, [phone, registry, ask, scroller]);

  const shown = !phone && ask && count && !cardSeen ? ask.id : null;
  useEffect(() => onShown?.(shown), [onShown, shown]);

  if (phone || !ask || !count || cardSeen) return null;

  const close = () => {
    const id = ask.id;
    setPeeking(null);
    setClosed((before) => new Set(before).add(id));
    const dismiss = registry.dismissOf(id);
    if (!dismiss) return;
    Promise.resolve()
      .then(dismiss)
      .catch(() => {
        setClosed((before) => {
          const next = new Set(before);
          next.delete(id);
          return next;
        });
        toast.show(t("common.unknownError"), "error");
      });
    composer()?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFieldSetElement>) => {
    const action = dockKeyAction({
      key: e.key,
      composerEmpty: true,
      inDock: true,
      count,
      selected,
      mods: { alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey },
    });
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    if (action.type === "composer") setPeeking(null);
    if (action.type === "select") choose(action.index);
    else if (action.type === "confirm") options[action.index]?.press();
    else if (action.type === "composer") {
      setSelected(-1);
      composer()?.focus();
    }
  };

  return (
    <fieldset
      ref={root}
      className="ask-dock"
      aria-label={askKindWords(t, ask.kind, true)}
      onKeyDown={onKeyDown}
      onPointerEnter={() => peekCard && clearTimeout(peekTimer.current)}
      onPointerLeave={(e) => e.pointerType === "mouse" && peekLater(null, PEEK_LEAVE_MS)}
    >
      {peekCard && (
        <AskPeek
          card={peekCard}
          onField={() => {
            setPeeking(null);
            onSee(ask.id);
          }}
          onClose={close}
          closeLabel={t("common.close")}
        />
      )}
      <button
        type="button"
        className="ask-dock__head"
        title={peekCard ? undefined : `${t("channel.askDock.see")} · ${ask.what}`}
        onPointerEnter={(e) => e.pointerType === "mouse" && peekLater(ask.id, PEEK_OPEN_MS)}
        onClick={() => {
          setPeeking(null);
          onSee(ask.id, ask.messageId);
        }}
      >
        <span className="ask-dock__dot" aria-hidden="true" />
        <b className="ask-dock__who">{dir.anyAgent(ask.agentId)?.name ?? t("channel.unknownAgent")}</b>
        <span className="ask-dock__kind">{askKindWords(t, ask.kind, true)}</span>
        <span className="ask-dock__what">{ask.what}</span>
      </button>
      <span className="ask-dock__options" title={t("channel.askDock.hint")}>
        {options.map((o, i) => (
          <Button
            key={o.key}
            size="sm"
            className="ask-dock__option"
            kbd={[String(i + 1)]}
            data-noted={o.row.consequence ? "" : undefined}
            aria-label={choiceSpoken(o.row, t("question.recommended"))}
            aria-pressed={i === selected || undefined}
            onFocus={() => setSelected(i)}
            onClick={o.press}
          >
            {o.row.consequence ? (
              <span className="ask-dock__choice">
                <ChoiceWords row={o.row} />
                <ChoiceConsequence row={o.row} />
              </span>
            ) : (
              <ChoiceWords row={o.row} />
            )}
          </Button>
        ))}
      </span>
      <Button
        variant="ghost"
        size="sm"
        icon="close"
        iconOnly
        className="ask-dock__close"
        aria-label={t("common.close")}
        title={t("common.close")}
        onClick={close}
      />
    </fieldset>
  );
}
