/*
 * A workspace's conversations as rows, and a row's face: what the lab's sidebar (`LabShell.tsx`) and the one list of a
 * phone's or a tablet's browser (`components/inbox`, docs/adr/doug-0248-one-list-browser.md) draw alike. Apart from
 * both, so a phone never downloads the sidebar for its rows.
 */
import type { Agent, Channel, DirectMessage, Member } from "@contobot/client";
import { canTalk } from "@contobot/client/lib/audience";
import { channelTitle } from "@contobot/client/lib/channel-name";
import { formatTime } from "@contobot/client/lib/format";
import { GROUP_MARK } from "@contobot/client/lib/group-faces";
import type { Listed } from "@contobot/client/lib/lab-list";
import { previewBody } from "@contobot/client/lib/message-body";
import { sidebarPeople } from "@contobot/client/lib/recent";
import { isRightHand } from "@contobot/client/lib/right-hand";
import { shownName } from "@contobot/client/lib/shown-name";
import { looksUnread } from "@contobot/client/lib/unread";
import { Avatar } from "@contobot/ui";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import type { PersonPresence } from "@/hooks/usePresence";
import { AgentAvatar } from "../AgentAvatar";
import { ChannelPhoto } from "../ProfilePhotoView";

/** One conversation of the list: an agent, a person or a group, with where it opens and what it last said. */
export interface Row extends Listed {
  kind: "agent" | "person" | "group";
  line: string | null;
  unread: number;
  /** Mentions of me (a group's): the red count. A DM's unread messages are all for me. */
  calls: boolean;
  channelId: string | null;
  agent?: Agent;
  member?: Member;
  channel?: Channel;
  /** The Doug (the right hand, ADR 0137): alone and large on top of the list. */
  doug?: boolean;
}

/** "14:32" today, "26 nov" before. */
export function when(language: string, iso: string) {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return formatTime(language, iso);
  return d.toLocaleDateString(language, { day: "numeric", month: "short" }).replace(".", "");
}

/**
 * Whether two rows draw the same. The list's rows are made again on every render of the sidebar (a keystroke in its
 * search, a presence, a new message elsewhere): a row whose words, counts and people are the same is not drawn again.
 */
export function sameRowLook(a: Row, b: Row): boolean {
  return (
    a.key === b.key &&
    a.kind === b.kind &&
    a.name === b.name &&
    a.at === b.at &&
    a.line === b.line &&
    a.unread === b.unread &&
    a.calls === b.calls &&
    a.channelId === b.channelId &&
    a.doug === b.doug &&
    a.agent === b.agent &&
    a.member === b.member &&
    a.channel === b.channel
  );
}

/**
 * A row's face: the agent's, the person's, or the group's photo or a round "#". A dot only where it tells what the
 * face doesn't (the owner, 8 December 2026): an agent's bot shows its own state, so it carries none, and a person's
 * shows while they are around (online, away, busy, out of office), never a hollow ring for being offline.
 */
export function rowFace(r: Row, person: PersonPresence["presence"] | null): ReactNode {
  return r.agent ? (
    <AgentAvatar agentId={r.agent.id} name={r.name} size="md" />
  ) : r.member ? (
    <Avatar
      name={r.name}
      size="md"
      imageUrl={r.member.image}
      presence={person === "offline" || person === "hidden" ? null : person}
    />
  ) : r.channel?.icon ? (
    <ChannelPhoto icon={r.channel.icon} size={44} className="lab-side__group-face" />
  ) : (
    // A group with no photo of its own: a round "#", never a boxed icon nor its name's first letter, which reads as a
    // person's (`GROUP_MARK`).
    <Avatar name={r.name} initials={GROUP_MARK} size="md" className="lab-side__group-face" />
  );
}

/** Every conversation the person can see here, by kind: the agents, the people, the groups. */
export function conversationRows({
  t,
  meId,
  agents,
  members,
  dms,
  channels,
  hidden,
}: {
  t: TFunction;
  meId: string;
  agents: readonly Agent[];
  members: Member[];
  /** Undefined until they load: nobody is listed as a person before that. */
  dms: DirectMessage[] | undefined;
  channels: readonly Channel[];
  hidden: ReadonlySet<string>;
}): { agentRows: Row[]; personRows: Row[]; groupRows: Row[] } {
  const dmOf = new Map((dms ?? []).map((d) => [d.with.id, d]));
  const dmChannels = new Set((dms ?? []).map((d) => d.channelId));
  const rightHand = agents.find((a) => isRightHand(a) && a.canTalk !== false);
  const dmLine = (d: DirectMessage | undefined) =>
    d?.lastMessage ? previewBody(t, d.lastMessage.body, d.lastMessage.meta ?? null, d.lastMessage.mediaKind) : null;

  const agentRows: Row[] = agents
    .filter((a) => canTalk(a) && !hidden.has(a.id))
    .map((a) => {
      const d = dmOf.get(a.id);
      return {
        key: `a:${a.id}` as const,
        kind: "agent",
        // A team's names in capitals ("SONY") read as names here, as everywhere (`shownName`).
        name: shownName(a.name),
        at: d?.lastMessage?.createdAt ?? null,
        // With nothing said yet, the line is its role (`ConversationRow`): no tag beside the name.
        line: dmLine(d),
        unread: d?.unread ?? 0,
        calls: true,
        channelId: d?.channelId ?? null,
        agent: a,
        doug: a === rightHand,
      };
    });
  // The workspace's other people, whether or not we ever talked: someone who joins is here at once. Opened with nothing
  // said yet, a conversation has no time: it stays among the ones by name, after everything that spoke.
  const people = dms ? sidebarPeople(members, dms, meId) : [];
  const personRows: Row[] = people.map(({ member, dm }) => ({
    key: `p:${member.userId}` as const,
    kind: "person",
    name: member.name,
    at: dm?.lastMessage?.createdAt ?? null,
    line: dmLine(dm ?? undefined),
    unread: dm?.unread ?? 0,
    calls: true,
    channelId: dm?.channelId ?? null,
    member,
  }));
  const groupRows: Row[] = channels
    .filter((c) => c.isMember && !dmChannels.has(c.id))
    .map((c) => ({
      key: `c:${c.id}` as const,
      kind: "group",
      name: channelTitle(c),
      at: c.lastMessage?.createdAt ?? null,
      line: c.lastMessage
        ? [
            c.lastMessage.authorName,
            previewBody(t, c.lastMessage.preview, c.lastMessage.meta ?? null, c.lastMessage.mediaKind),
          ]
            .filter(Boolean)
            .join(": ")
        : c.topic || null,
      unread: looksUnread(c) ? (c.unreadCount ?? 0) : 0,
      calls: (c.mentionCount ?? 0) > 0,
      channelId: c.id,
      channel: c,
    }));
  return { agentRows, personRows, groupRows };
}
