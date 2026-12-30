/**
 * Files on their way to a conversation's composer: dropped on its row in the sidebar, taken by the conversation when it
 * is on screen (`ChannelPage`), as `@contobot/client/lib/drafts` does for text. In memory alone, and nothing is sent.
 */

/** The conversation a sidebar row opens, as its link names it. */
export type ConversationTarget = { kind: "channel" | "agent" | "person"; id: string };

/** One person's conversation in one workspace: the same colleague is in several. */
export const handoffKey = (userId: string, orgId: string, to: ConversationTarget) =>
  `${userId}:${orgId}:${to.kind}:${to.id}`;

const waiting = new Map<string, File[]>();
const listeners = new Map<string, Set<() => void>>();

/** Leaves the files for that conversation, telling it when it is already open. */
export function handFiles(key: string, files: File[]) {
  if (files.length === 0) return;
  waiting.set(key, [...(waiting.get(key) ?? []), ...files]);
  for (const fn of [...(listeners.get(key) ?? [])]) fn();
}

/** What waits for that conversation, once. */
export function takeFiles(key: string): File[] {
  const files = waiting.get(key) ?? [];
  waiting.delete(key);
  return files;
}

/** Runs each time files are handed to that conversation. */
export function onFilesHanded(key: string, fn: () => void) {
  const set = listeners.get(key) ?? new Set();
  set.add(fn);
  listeners.set(key, set);
  return () => {
    set.delete(fn);
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key);
  };
}

/** The conversation at this path, or null for any other page. */
export function conversationAt(pathname: string, orgId: string): ConversationTarget | null {
  const [, org, dmKind, id] = /^\/org\/([^/]+)\/(?:c|dm\/(agent|person))\/([^/]+)\/?$/.exec(pathname) ?? [];
  if (org !== orgId || !id) return null;
  return { kind: dmKind === "agent" || dmKind === "person" ? dmKind : "channel", id };
}
