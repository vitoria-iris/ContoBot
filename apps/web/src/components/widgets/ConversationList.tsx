import { subfoldersOf, useChannels, useDms, usePortalOverview, useWorkspaceFolders } from "@contobot/client";
import { canTalk, hiddenAgentIds } from "@contobot/client/lib/audience";
import { channelTitle } from "@contobot/client/lib/channel-name";
import { GROUP_MARK } from "@contobot/client/lib/group-faces";
import { previewBody } from "@contobot/client/lib/message-body";
import { clientRoomOf } from "@contobot/client/lib/portal";
import { isRightHand } from "@contobot/client/lib/right-hand";
import { shownName } from "@contobot/client/lib/shown-name";
import { badgeCount, looksUnread } from "@contobot/client/lib/unread";
import { Avatar } from "@contobot/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { ChannelPhoto } from "@/components/ProfilePhotoView";
import { ClientFaces } from "@/components/sidebar-helpers";
import { usePortalOn } from "@/components/sidebar-setup-hooks";
import { useDirectory } from "@/hooks/useDirectory";

type Kind = "agents" | "clients" | "groups" | "people";
const KINDS: readonly Kind[] = ["agents", "clients", "groups", "people"];
const FOLDER = "folder:";

interface Row {
  key: string;
  kind: Kind;
  name: string;
  line: string;
  at: string;
  unread: number;
  to: "/org/$orgId/dm/agent/$agentId" | "/org/$orgId/dm/person/$userId" | "/org/$orgId/c/$channelId";
  params: Record<string, string>;
  face: ReactNode;
}

/**
 * Conversas' one list at a phone's width (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-30), as the app's: every
 * conversation, the latest first, under chips that only narrow it (what is unread, the agents, the clients, the groups,
 * the people, and the workspace's folders with all they hold). Todas always has every one.
 */
export function ConversationList({ sort, filter }: { sort: "latest" | "name"; filter: string }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id).data ?? [];
  const dms = useDms(org.id).data ?? [];
  const portalOn = usePortalOn();
  const clients = usePortalOverview(org.id, portalOn).data?.clients;
  const tree = useWorkspaceFolders(org.id).data;
  const [chosen, setChosen] = useState("all");

  const dmOf = new Map(dms.map((d) => [d.with.id, d]));
  const hidden = hiddenAgentIds(org, dir.agents);
  const doug = dir.agents.find(isRightHand);
  const said = (d: (typeof dms)[number] | undefined) =>
    d?.lastMessage ? previewBody(t, d.lastMessage.body, d.lastMessage.meta ?? null, d.lastMessage.mediaKind) : "";
  const rows: Row[] = [
    ...dir.agents
      .filter((a) => canTalk(a) && !hidden.has(a.id))
      .map((a): Row => {
        const dm = dmOf.get(a.id);
        const name = shownName(a.name);
        return {
          key: `a:${a.id}`,
          kind: "agents",
          name,
          line: said(dm) || a.role || "",
          at: dm?.lastMessage?.createdAt ?? "",
          unread: dm?.unread ?? 0,
          to: "/org/$orgId/dm/agent/$agentId",
          params: { agentId: a.id },
          face: <AgentAvatar agentId={a.id} name={name} size="md" />,
        };
      }),
    ...dms
      .filter((d) => d.with.type === "person")
      .map((d): Row => {
        const person = dir.memberById.get(d.with.id);
        const name = person?.name ?? d.with.name;
        return {
          key: `p:${d.with.id}`,
          kind: "people",
          name,
          line: said(d),
          at: d.lastMessage?.createdAt ?? d.openedAt ?? "",
          unread: d.unread,
          to: "/org/$orgId/dm/person/$userId",
          params: { userId: d.with.id },
          face: <Avatar name={name} imageUrl={person?.image} size="md" />,
        };
      }),
    ...channels
      .filter((c) => c.isMember)
      .map((c): Row => {
        const last = c.lastMessage;
        const body = last ? previewBody(t, last.preview, last.meta ?? null, last.mediaKind) : "";
        const who =
          last?.authorType === "person" && last.authorId === me.user.id
            ? t("shell.you")
            : last?.authorName
              ? shownName(last.authorName)
              : "";
        const client = Boolean(clients && clientRoomOf(c, clients));
        const name = channelTitle(c);
        return {
          key: `c:${c.id}`,
          kind: client ? "clients" : "groups",
          name,
          line: body ? (who ? `${who}: ${body}` : body) : (c.topic ?? ""),
          at: last?.createdAt ?? "",
          unread: looksUnread(c) ? (c.unreadCount ?? 0) : 0,
          to: "/org/$orgId/c/$channelId",
          params: { channelId: c.id },
          face:
            last && client ? (
              <ClientFaces last={last} rightHandId={doug?.id ?? null} />
            ) : c.icon ? (
              <ChannelPhoto icon={c.icon} size={36} />
            ) : (
              <Avatar name={name} initials={GROUP_MARK} size="md" />
            ),
        };
      }),
  ];

  const inFolder = (folderId: string): Set<string> => {
    const keys = new Set(
      (tree?.items ?? [])
        .filter((i) => i.folderId === folderId)
        .map((i) => `${i.kind === "agent" ? "a" : "c"}:${i.itemId}`),
    );
    if (tree) for (const f of subfoldersOf(tree, folderId)) for (const key of inFolder(f.id)) keys.add(key);
    return keys;
  };
  const folders = (tree ? subfoldersOf(tree, null) : [])
    .map((f) => ({ id: `${FOLDER}${f.id}`, label: f.name, keys: inFolder(f.id) }))
    .filter((f) => rows.some((r) => f.keys.has(r.key)));
  const kinds = KINDS.filter((k) => rows.some((r) => r.kind === k));
  const words: Record<Kind, string> = {
    agents: t("phoneNav.agents"),
    clients: t("places.clients"),
    groups: t("shell.channels"),
    people: t("lab.kinds.people"),
  };
  const unread = rows.filter((r) => r.unread > 0).length;
  const chips: { id: string; label: string; count?: number }[] = [
    { id: "all", label: t("lab.all") },
    { id: "unread", label: t("lab.unread"), count: unread },
    ...(kinds.length > 1 ? kinds.map((k) => ({ id: k, label: words[k] })) : []),
    ...folders,
  ];
  // A chip whose conversations are gone (a folder taken away) goes back to Todas.
  const chip = chips.some((c) => c.id === chosen) ? chosen : "all";
  const folder = folders.find((f) => f.id === chip);
  const q = filter.trim().toLocaleLowerCase();
  const shown = rows
    .filter((r) =>
      chip === "all" ? true : chip === "unread" ? r.unread > 0 : folder ? folder.keys.has(r.key) : r.kind === chip,
    )
    .filter((r) => !q || r.name.toLocaleLowerCase().includes(q))
    .sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name) : b.at.localeCompare(a.at) || a.name.localeCompare(b.name),
    );
  const today = new Date().toDateString();
  const when = (iso: string) => {
    const at = new Date(iso);
    const how: Intl.DateTimeFormatOptions =
      at.toDateString() === today ? { hour: "2-digit", minute: "2-digit" } : { day: "2-digit", month: "2-digit" };
    return new Intl.DateTimeFormat(i18n.language, how).format(at);
  };
  return (
    <section className="vd-list" aria-label={t("places.conversations")}>
      {/* biome-ignore lint/a11y/useSemanticElements: a row of filters, not a fieldset */}
      <div className="vd-list__chips" role="group" aria-label={t("notifications.filters")}>
        {chips.map((c) => (
          <button
            key={c.id}
            type="button"
            className="vd-list__chip"
            aria-pressed={c.id === chip}
            onClick={() => setChosen(c.id)}
          >
            {c.label}
            {c.count ? <span className="vd-list__chip-count">{badgeCount(c.count)}</span> : null}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="vd-list__none">{chip === "unread" && !q ? t("lab.noUnread") : t("lab.noMatch")}</p>
      ) : (
        <div>
          {shown.map((r) => (
            <Link
              key={r.key}
              to={r.to}
              params={{ orgId: org.id, ...r.params } as never}
              className="vd-roster__row"
              data-row-key={r.key}
            >
              {r.face}
              <span className="vd-roster__text">
                <b>{r.name}</b>
                {r.line ? <small>{r.line}</small> : null}
              </span>
              <span className="vd-roster__end">
                {r.at ? <small>{when(r.at)}</small> : null}
                {r.unread > 0 ? <span className="vd-roster__count">{badgeCount(r.unread)}</span> : null}
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
