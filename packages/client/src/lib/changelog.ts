/**
 * Novidades: what changed in ContoBot, version by version, in the words of the people who use it
 * (docs/adr/doug-0166-novidades.md). This file is the list alone; the words are `news.changes.<id>` in
 * `@contobot/i18n`, in every language. Written by hand when a version goes out: a commit's subject, a pull request's
 * number or a hash never goes there (`packages/client/test/changelog.test.ts` holds it).
 */

/** What kind of change: something new, something that works better, something that was broken and now isn't. */
export type ChangeKind = "new" | "better" | "fixed";

/** Where the reader is: the site and the computer's app draw the same screens, the phone has its own. */
export type NewsPlace = "web" | "phone";

export interface Change {
  /** Its words: `news.changes.<id>.title` and `.body`. */
  id: string;
  kind: ChangeKind;
  /** Only told where it exists; absent, everywhere. */
  only?: NewsPlace;
  /** Where to see it on the web (a path under the workspace, `/org/<org>` added by the app). */
  where?: string;
}

export interface Release {
  /**
   * The day it was closed, as servers and the stable version are named (`2026.12.30`), with `-2` for a second one on
   * the same day. Versions compare as text, so the newest is the greatest.
   */
  version: string;
  /** The same day, `YYYY-MM-DD`. */
  date: string;
  /** What matters most first: the window shows the start of this list, the full notes all of it. */
  changes: readonly Change[];
}

/** How many changes of a version the window shows. The rest, and every fix, are in the full notes. */
export const HIGHLIGHTS = 5;

/** Newest first. A new version goes on top. */
export const RELEASES = [
  {
    version: "2026.12.30",
    date: "2026-12-30",
    changes: [
      { id: "dontUnderstand", kind: "new" },
      { id: "accessLevel", kind: "new" },
      { id: "quickSearch", kind: "new", only: "web" },
      { id: "oneList", kind: "better", only: "phone" },
      { id: "choiceNotes", kind: "better" },
      { id: "monthlyPace", kind: "better", where: "/settings/usage" },
      { id: "noAi", kind: "new" },
      { id: "slowForms", kind: "fixed" },
      { id: "callMic", kind: "fixed" },
      { id: "macSidebar", kind: "fixed", only: "web" },
    ],
  },
  {
    version: "2026.12.29",
    date: "2026-12-29",
    changes: [
      { id: "accent", kind: "new", where: "/settings/account" },
      { id: "workPlace", kind: "new", where: "/team" },
      { id: "muteAgent", kind: "new", where: "/settings/notifications" },
      { id: "imagePins", kind: "new", only: "web" },
      { id: "longWork", kind: "better" },
      { id: "quote", kind: "new", only: "web" },
      { id: "dropFile", kind: "better", only: "web" },
      { id: "exportChoice", kind: "better" },
    ],
  },
] as const satisfies readonly Release[];

export type ChangeId = (typeof RELEASES)[number]["changes"][number]["id"];
/** A change as the screens draw it: its id is one the strings have. */
export type NewsChange = Change & { id: ChangeId };
export interface NewsRelease extends Release {
  changes: readonly NewsChange[];
}

/** Each version with what is told in this place; a version with nothing for it is left out. */
export function releasesFor(place: NewsPlace, releases: readonly NewsRelease[] = RELEASES): NewsRelease[] {
  return releases
    .map((r) => ({ ...r, changes: r.changes.filter((c) => !c.only || c.only === place) }))
    .filter((r) => r.changes.length > 0);
}

/** The window's short list: what is new or better, the first few. A version of fixes alone shows its fixes. */
export function highlightsOf(release: NewsRelease): readonly NewsChange[] {
  const told = release.changes.filter((c) => c.kind !== "fixed");
  return (told.length ? told : release.changes).slice(0, HIGHLIGHTS);
}

/** The later of two versions seen (this device's note and the person's own). */
export const laterSeen = (...seen: (string | null | undefined)[]): string | null =>
  seen.reduce<string | null>((best, v) => (v && (!best || v > best) ? v : best), null);

/**
 * What a person hasn't seen: how many versions, and whether the window may open by itself. A version from before their
 * account is no news to them, so someone who just arrived is never met by it. `joinedAt` is absent on a server older
 * than this rule: nothing opens by itself there, since a newcomer can't be told apart.
 */
export function newsFor(
  releases: readonly Pick<Release, "version" | "date">[],
  { seen, joinedAt }: { seen: string | null; joinedAt?: string | null },
): { unseen: number; opens: boolean } {
  const joined = joinedAt?.slice(0, 10);
  const unseen = releases.filter((r) => (!seen || r.version > seen) && (!joined || r.date > joined)).length;
  return { unseen, opens: Boolean(joined) && unseen > 0 };
}

/** A version's day in the reader's language ("30 de dezembro de 2026"). */
export const releaseDay = (date: string, language: string): string =>
  new Intl.DateTimeFormat(language, { day: "numeric", month: "short", year: "numeric" }).format(
    new Date(`${date}T12:00:00`),
  );
