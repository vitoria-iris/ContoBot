# doug-0166: Novidades, a changelog for people under "…"

Status: accepted (2026-12-09), amended 2026-12-30 (decisions 2 to 4 replaced, below). This instance's own.

## Context

Every deploy of DougBot's own server posted a message in the workspace's #general with the commits it brought
("fix(opencode-go): …"). It was posted through the owner's session, so it read as the owner writing to their own team,
and it listed commit subjects that say nothing to the people who use the app.

## Decision

1. **No deploy writes into a conversation.** What changed is not a message from anyone.
2. **Novidades lives under the rail's "…"**, beside Ajuda: a side panel that slides in from the right (`SidePanel`), its rows coming in one after another, a quiet list grouped by day, each change one row: its icon
   and title on one line with its kind (Novo, Melhorou, Corrigido) at the end, one short sentence, and where it helps
   what the person would say to use it, plus "Abrir" when it has a page. Short by rule: a body of at most 90
   characters, a title of at most 48.
3. **Written by hand**, in Portuguese and English, in `CHANGELOG` (`packages/client/src/lib/changelog.ts`), newest
   first, when a change reaches people. Never a commit subject, a pull request's number or a hash
   (`packages/client/test/changelog.test.ts` holds it).
4. **Unseen is a dot on "…"** and a count on the item until the dialog is opened, remembered per browser (the last entry
   seen); a lost memory only shows the dot again.

## Consequences

- The deploy script stays quiet in the chat. Its log keeps the commits.
- A change worth telling people about gets an entry in the same pull request.

## Addendum 2026-12-30: a window, one version at a time

The panel was a long list by day, in two languages, that nobody met unless they looked under "…". On the Mac, a system
box listed commit subjects after an update.

1. **One window, on the web, the computer and the phone.** It shows one version at a time, newest first: its number and
   day, up to 5 changes marked Novo or Melhorado, "1 de 2" with arrows, "Próxima", and "Ver as notas completas", which
   lists every version, fixes included, in the same window. The web's is `NewsDialog`, the phone's the `/news` sheet.
2. **The source is still one file**, `packages/client/src/lib/changelog.ts` (`RELEASES`), written by hand. A version is
   named by its day, as the stable version is (docs/adr/doug-0242-stable-and-continuous.md), with `-2` for a second one
   on the same day. The words are strings in all 14 languages (`news.changes.<id>`), so an entry comes with them. A
   change only one app has says so (`only`).
3. **It starts at 2026.12.29**, the first version named this way. The earlier entries were in two languages, by day,
   some about screens that have changed since: they were dropped, not reworded.
4. **It opens by itself once per person and version**, when the app opens after an update that brought news. The last
   version met is kept with the person's own preferences (`chatPrefs.updatesSeen`), so meeting it on the phone counts on
   the web, and on the device too. It never opens on top of another window, a menu or a message being written, nor in the
   browser extension: then the menu's count stays, and the next opening tries again.
5. **A newcomer never meets it.** A version dated on or before the day the account was created is not news to them. A
   server too old to say when that was never opens it. Whoever joined between a version's day and the day their own
   server took it reads it from the menu.
6. **It is always in the menu**: "…" on a computer, and the menu behind the person's face in the phone's app and in a
   phone's or a tablet's browser (`/menu`, docs/adr/doug-0248-one-list-browser.md).
7. **The computer's own box after an update says only what the window can't**: the version installed, a failure, what
   macOS may ask. The box that offers an update keeps its list, since the new version's texts aren't there yet.

A version's entry is written before it is promoted. If it goes out on another day, its name and date in `RELEASES`
follow.
