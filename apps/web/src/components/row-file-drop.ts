import { useChannels } from "@contobot/client";
import { canTalk } from "@contobot/client/lib/audience";
import { type DragEvent, useRef } from "react";
import { useDirectory } from "@/hooks/useDirectory";
import { type ConversationTarget, conversationAt, handFiles, handoffKey } from "@/lib/file-handoff";
import { useOrg } from "./org-context";

/** A row with buttons beside its link: over them the file is still over the row. */
const ROWS = ".lab-side__item, .sidebar__row, .qg__item";

/** Files from outside the page, never one of its own drags (a row being reordered or pinned). */
function carriesFiles(e: DragEvent) {
  const types = Array.from(e.dataTransfer?.types ?? []);
  return types.includes("Files") && !types.some((x) => /^application\/x-(agentes|dougbot)-/.test(x));
}

export type RowFileDrop = ReturnType<typeof useRowFileDrop>;

/**
 * What a conversations sidebar's `nav` takes so that a file let go on a row opens that conversation with the file in its
 * draft (`file-handoff.ts`), whichever part of the sidebar drew the row: the list, the pinned, a folder, the rail. The
 * row lights while it would take it. One the person can't write to refuses it, and it goes nowhere else. Off the rows
 * nothing changes: the open conversation takes the file (`ChannelPage`).
 */
export function useRowFileDrop() {
  const { org, me } = useOrg();
  const channels = useChannels(org.id);
  const dir = useDirectory(org.id);
  const lit = useRef<HTMLElement | null>(null);
  const light = (row: HTMLElement | null) => {
    if (lit.current === row) return;
    lit.current?.removeAttribute("data-file-drop");
    row?.setAttribute("data-file-drop", "");
    lit.current = row;
  };

  const rowAt = (e: DragEvent<HTMLElement>): { link: HTMLAnchorElement; to: ConversationTarget } | null => {
    if (!(e.target instanceof Element)) return null;
    const link =
      e.target.closest<HTMLAnchorElement>("a[href]") ??
      e.target.closest(ROWS)?.querySelector<HTMLAnchorElement>("a[href]");
    // A dialog opened from the sidebar sends its events through it too, from outside its box.
    if (!link || !e.currentTarget.contains(link)) return null;
    const to = conversationAt(new URL(link.href, window.location.href).pathname, org.id);
    return to && { link, to };
  };
  /** Whether that conversation's composer would take it, as the page itself decides (`takesDrop`). */
  const takes = (to: ConversationTarget) => {
    if (org.deletion) return false;
    if (to.kind === "person") return true;
    if (to.kind === "agent") return canTalk(dir.agentById.get(to.id));
    const channel = channels.data?.find((c) => c.id === to.id);
    return Boolean(channel?.isMember) && channel?.can?.post !== false;
  };

  return {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      const row = carriesFiles(e) ? rowAt(e) : null;
      if (!row) return light(null);
      const open = takes(row.to);
      // Handled either way, so the open conversation doesn't take what is over another one's row.
      e.preventDefault();
      e.dataTransfer.dropEffect = open ? "copy" : "none";
      light(open ? row.link : null);
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      const to = e.relatedTarget;
      if (!(to instanceof Node && e.currentTarget.contains(to))) light(null);
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      light(null);
      const row = carriesFiles(e) ? rowAt(e) : null;
      if (!row) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0 || !takes(row.to)) return;
      // The row's own click opens it, with all a click does; the files wait for the conversation to be there.
      row.link.click();
      handFiles(handoffKey(me.user.id, org.id, row.to), files);
    },
  };
}
