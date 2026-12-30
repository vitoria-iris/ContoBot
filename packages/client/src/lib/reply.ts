import { clipWhole } from "@contobot/ui/clip";
import type { ArtifactRef, Message, ReplyRef } from "../api/types";
import { artifactRefs } from "./artifacts";
import { ownLine, plainLine } from "./markdown";
import { mediaKindOf, messageMediaOf } from "./media";
import { listedText, voiceOf } from "./voice";

/** Same rule as the server (`replyExcerpt`): one line of plain words, ~200 characters. */
export function quoteExcerpt(body: string, max = 200): string {
  // ContoBot: cut on a whole character, never half of an emoji.
  return clipWhole(plainLine(body), max);
}

/** What a reply shows of the message it answers, as the server writes it: its author's own words (`ownLine`). */
export function replyLine(body: string): string {
  return clipWhole(ownLine(body), 200);
}

/** `meta.replyTo` when it is well formed. */
export function replyOf(meta: Record<string, unknown> | undefined): ReplyRef | null {
  const r = meta?.replyTo;
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  if (typeof o.messageId !== "string" || typeof o.excerpt !== "string") return null;
  const author = o.author as ReplyRef["author"] | undefined;
  // A quoted GIF or sticker (ADR 0091): its kind, however the server wrote it ("gif", { kind }, `mediaKind`).
  const media = mediaKindOf(o.media) ?? mediaKindOf(o.mediaKind);
  return {
    messageId: o.messageId,
    threadId: typeof o.threadId === "string" ? o.threadId : null,
    author:
      author && (author.type === "person" || author.type === "agent" || author.type === "app")
        ? { type: author.type, id: typeof author.id === "string" ? author.id : null }
        : { type: "person", id: null },
    authorName: typeof o.authorName === "string" ? o.authorName : "",
    excerpt: o.excerpt,
    ...(media ? { media } : {}),
    ...(o.deleted === true ? { deleted: true } : {}),
  };
}

/**
 * Whether a message answering `ref` may go into `threadId` (null = the main timeline): inside a thread the server takes
 * only an answer to a message of that thread.
 */
export const replyGoesInto = (ref: ReplyRef, threadId: string | null): boolean =>
  !threadId || ref.messageId === threadId || ref.threadId === threadId;

/** The optimistic `meta` of a message being sent (the server writes the real one). */
export function localMeta(quote: Message | null, authorName: string, files: ArtifactRef[]): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  if (quote) {
    // Quoting a GIF or a sticker: the quote names it until the server's copy comes (ADR 0091).
    // A voice message with typed text is quoted by that text, as the server does.
    const voice = voiceOf(quote.meta);
    const bare = voice !== null && !voice.text;
    const media = voice ? (bare ? ("voice" as const) : undefined) : messageMediaOf(quote.meta)?.kind;
    meta.replyTo = {
      messageId: quote.id,
      threadId: quote.threadId,
      author: quote.author,
      authorName,
      // A quote of a voice message names it: its words never travel.
      excerpt: bare ? "" : replyLine(listedText(quote.body, quote.meta) || (artifactRefs(quote.meta)[0]?.title ?? "")),
      ...(media ? { media } : {}),
    } satisfies ReplyRef;
  }
  if (files.length > 0) meta.artifacts = files;
  return meta;
}
