# doug-0246: The installer sets this server up as the agents' computer

Status: accepted, 30 December 2026. This instance's own. Builds on ADR 0153 (the server's own computer and the setup's
simple mode), docs/adr/doug-0063-update-from-the-app.md (the machine's updater) and
docs/adr/doug-0108-contained-runner-everywhere.md, whose addendum of 29 December 2026 it applies to this computer.

## Context

ContoBot is installed with `deploy/update/doug-update.sh install`. To have agents work on that same server, the person
went back to the terminal afterwards: made a token, wrote it in `.env`, restarted the app and pasted a longer command,
with a different way for each system. Whoever installs is already at a terminal and already root there, so that is the
moment to ask once.

## Decision

1. **One question, at the end of the install.** Once ContoBot is up, `install` asks whether this server is the agents'
   computer. It says that agents will run on the machine that holds ContoBot's data and how they are kept apart there. It
   has no default answer. Without a terminal, or at the end of the input, nothing changes and the command for later is
   printed. That command, `doug-update.sh computer`, asks the same question on an install that exists.
2. **The most isolated way the server has, or none.** Where systemd is built with `BPF_FRAMEWORK` (Debian 13), each agent
   is a user of its own (`--system --desktop`). Elsewhere agents share one ordinary user, in the box, which is required:
   the installer checks it before anything is connected and ends with an exit of its own (`NO_BOX_EXIT`) where it does
   not work. The person reads that agents share the user before answering. No agent runs as an administrator, and
   `ADMIN_COMMAND_KEY` is not touched.
3. **What root runs comes from the image.** The computers' installer is printed by a container of the running
   container's image, with no network, and the program the app serves is installed only when its SHA-256 is the one of
   the image's own copy (`--runner-sha256`). The same holds for updates.
4. **ContoBot is never at stake.** The program is installed and isolated first. Only then does `HOST_COMPUTER_TOKEN` go
   into `.env`, written whole beside it and moved in place, and the app starts again at a stopping point. An app that
   doesn't come back healthy gets its `.env` back and the program is stopped. The token is made on the server, kept in
   files only their owner reads, and never printed or logged.
5. **Again is the same.** The token, the user and the service that are there are used. A computer that is up with the
   right program is left alone. A yes cut short goes on where it stopped (`.doug-update-computer`).
6. **Kept up to date.** The updater's timer sees that the app's image changed and installs that image's program when no
   agent is working (`--when-idle`). One that fails leaves the earlier program running and is tried again in an hour.
   Taking the token out of `.env` ends it.
7. **Not everywhere.** Refused, before the question: open sign-up and `MACHINE_PROVISIONING` (the server refuses the
   token with them), and a machine that hosts several clients (`deploy/swas`), where each client has a computer apart.

The words are in the 14 languages of the apps (`deploy/update/computer-words.sh`), by the server's locale; Portuguese
where it names none, as the setup chooses.

## Consequences

- A new install on Debian 13 or Ubuntu 24.04 reaches an agent's first command with no return to the terminal.
- An install made before this updates its checkout once to get the command: updating the app doesn't change the updater's
  files.
- On Ubuntu, agents see each other's files. For confidential data the question suggests Debian 13 or another machine.
- A computer someone set up by hand is left as it is by `install`; `computer` takes it over, and keeps `--no-exec`.
- EasyPanel and other hosts that run only the container have no updater, so no question: they connect another machine.
