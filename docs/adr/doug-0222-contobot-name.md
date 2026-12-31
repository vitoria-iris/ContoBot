# The product's name is ContoBot

Status: accepted (2026-12-23)

## Context

The fork was written "ContBot" in the apps, the desktop identifiers and the folders a computer keeps. The name is
ContoBot. The app is not released, so the identifiers can still change, but computers that already run it hold a
database, files, keys and backups under the old spelling.

## Decision

- Everything a person reads, the desktop's `appId` (`app.contobot.desktop`), its product name, its link scheme and the
  data folders (`~/contobot`, `~/.contobot-runner`) say ContoBot. The apps' own server is `app.contobot.com.br`.
  Help pages, downloads and the relays stay at their current addresses until ContoBot has its own.
- What the old spelling wrote is still read: the server key's `CONTBOT_SECRET`, `contbot://` links, `-contbot.`
  versions, the "ContBot Local" signing certificate, desktop launchers, clone folders, `contbot:local` and
  `CONTBOT_BRANCH`.
- At its first start the desktop app takes the old folders over (`apps/desktop/electron/main/adopt-contbot.ts`):
  renamed, never copied or deleted, with a link left at the old path. Nothing moves while the old app, its server or a
  runner runs, or where both folders hold something. The server's `.env` is not rewritten.
- The `agentes`, `dougbot` and `Doug*` names inside the code, the stored data and the protocols stay, as before. A later
  change to any of them reads the old value and writes the new one.
- Licence and attribution (`NOTICE`, "Based on agentes.chat", copyright) do not change.

## Consequences

- The updater of an installation built before this refuses the new identifiers, so the first ContoBot is built and
  installed by hand, once.
- macOS treats it as another app: it asks for its permissions and the sign-in again.
- The old app stays in Applications until the person removes it. Opened again, it finds its data through the links.
- A backup is `contobot-<date>.tar.gz`; `agentes-<date>.tar.gz` ones are still listed and restored.
- Code taken from the upstream project needs its names adapted by hand.

## Addendum, 30 December 2026: the Linux package

The Linux and Windows installers of v1.0.0 were built on 20 and 21 December, before this decision, so they say "ContBot".

- The `.deb` keeps the package name `contbot` (`deb.packageName` in `apps/desktop/electron-builder.yml`), the one v1.0.0
  has in apt. electron-builder would otherwise name it after the product, and `contobot` is another package: apt keeps
  both, and the second fails on `/usr/share/applications/contobot.desktop`, which the first one owns. Everything a person
  sees in the menu and in the app says ContoBot.
- Linux installers are built with `bun run package:linux:local` (`apps/desktop`), which numbers them like the Mac's and
  refuses to finish when the name or the version inside a finished file is not the app's (`scripts/linux-package.ts`).
- The app's version is 1.0.0 (`version` in `apps/desktop/package.json`), the one of the download page, followed by the
  build's number: `1.0.0-contobot.<commits>`, read as "1.0.0.<commits>". It was 0.8.26, brought from DougBot. apt takes
  1.0.0 as newer than any 0.8.26; the Mac's update compares commits, not this number. Going back to 0.8.x would be a
  downgrade on Linux, so a version line that comes with the original project's work is not taken.

## Addendum, 30 December 2026: the Windows installer

Windows knows an installed app by a GUID, which electron-builder makes from the `appId`. The new `appId` made a new one, so
the next installer would have added a second app beside the ContBot of v1.0.0, with a second entry in Installed apps.

- `nsis.guid` (`apps/desktop/electron-builder.yml`) is the GUID of v1.0.0, `de68a6e1-74a7-5e90-a65e-a73e431ece1d`. The
  `appId` and the name stay the new ones. electron-builder advises against setting it, for the reason that applies here:
  the identity of an app in use must not change. A test holds it, and it never changes again.
- The new app installs in the old one's folder, `%LOCALAPPDATA%\Programs\ContBot`. Nothing a person sees names it.
- `build/installer/installer.nsh` closes ContBot.exe, opens `contbot://` links with the new exe, and moves the login item
  to the new identifier together with what the person chose in Task Manager: turned off stays off. The app also reads that
  choice now (`autostart.ts`); before, each start wrote the item again and turned it back on.
- The installer touches no data. The app takes the old folders over at its first start, as above, and on Windows it now
  sees an old app that is still open (Electron's `lockfile`) and moves nothing until it is closed.
- An installer someone built by hand between 23 December and this change has the other GUID: that copy has to be
  uninstalled by the person. None was published.
- Not taken: detecting and removing the old app from an installer with the new GUID (more code of our own, and two apps
  if it fails), and going back to the old `appId` (the Mac's update requires the new one).
