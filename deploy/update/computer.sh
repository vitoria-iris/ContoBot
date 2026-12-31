# shellcheck shell=sh
# This server as the agents' computer, for doug-update.sh, which reads this file
# (docs/adr/doug-0248-this-server-as-the-agents-computer.md): the question of `install`, the `computer` command and the
# timer's upkeep of the program that runs the agents here. What people read is in computer-words.sh.
#
# The choice is made in a terminal, by who is already root on this server; nothing the site asks for ever starts this.
# What root runs here comes from the image of the running container, never from what the app answers: the computers'
# installer is printed by a container of that image with no network, and the program the app serves is installed only
# with the SHA-256 of the image's own copy.
#
# In order, so a failure at any step leaves ContoBot as it was: the program installed and isolated (or refused), then
# HOST_COMPUTER_TOKEN in .env and the app started again with it, both undone if the app doesn't come back healthy.

COMPUTER_MARK="$DIR/.doug-update-computer"      # `pending`, or the image the program here was last checked against
COMPUTER_TRIED="$DIR/.doug-update-computer-try" # the image an upkeep failed for, and when
COMPUTER_TOKEN="$DIR/host-computer-token"
COMPUTER_WAIT=180      # seconds for the program to answer the server
COMPUTER_RETRY=3600    # seconds between tries of an upkeep that failed
COMPUTER_NO_BOX=3      # NO_BOX_EXIT of apps/server/runner/install-script.ts
UNITS=${DOUG_UNITS:-/etc/systemd/system}
HOMES=${DOUG_HOMES:-/home}
SYSTEMD_RUN=${DOUG_SYSTEMD_RUN:-/run/systemd/system}
CLIENTS=${DOUG_CLIENTES_DIR:-/opt/doug-clientes} # deploy/swas: a machine of several clients

# How the agents are kept apart here: each one a user of its own where systemd can do it (Debian 13), else one ordinary
# user, in a box that is required. Sets C_MODE, C_UNIT and, for the second, C_USER; C_FILE is the service's file.
computer_mode() {
  C_USER=
  if systemctl --version 2>/dev/null | grep -q '+BPF_FRAMEWORK'; then
    C_MODE=system C_UNIT=agentes-runner C_FILE="$UNITS/agentes-runner.service" C_PROGRAM=/opt/agentes-runner/agentes-runner.mjs
    return 0
  fi
  C_MODE=user C_USER=dougbot C_UNIT=dougbot-runner
  # A server set up before the ContoBot name keeps its user and names.
  if [ -d "$HOMES/agentes/.agentes-runner" ]; then C_USER=agentes; fi
  if [ -d "$HOMES/$C_USER/.agentes-runner" ]; then C_UNIT=agentes-runner; fi
  C_FILE="$HOMES/$C_USER/.config/systemd/user/$C_UNIT.service"
  C_PROGRAM="$HOMES/$C_USER/.$C_UNIT/$C_UNIT.mjs"
}

# Whether the service here is this server's own computer.
computer_installed() { grep -Eq '^ExecStart=.* host( |$)' "$C_FILE" 2>/dev/null; }

# systemctl on the program's service: root's, or the agents' user's own.
computer_ctl() {
  if [ "$C_MODE" = system ]; then systemctl "$@"; return; fi
  c_uid=$(id -u "$C_USER" 2>/dev/null) || return 1
  runuser -u "$C_USER" -- env HOME="$HOMES/$C_USER" XDG_RUNTIME_DIR="/run/user/$c_uid" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$c_uid/bus" systemctl --user "$@"
}
computer_log() { # computer_log <since, in seconds>
  if [ "$C_MODE" = system ]; then set -- "$1" -u "$C_UNIT"; else set -- "$1" "_SYSTEMD_USER_UNIT=$C_UNIT.service"; fi
  c_since=$1; shift
  journalctl "$@" -o cat --no-pager --since "@$c_since" 2>/dev/null
}

# Whether the last thing the program said of the server is that it answers (`hostState`, packages/setup/src/lib.ts).
computer_answered() {
  computer_log "$1" |
    grep -E "serving [0-9]+ organization|has this computer turned off|refused this computer's token|can't reach |no HOST_COMPUTER_TOKEN" |
    tail -n1 | grep -q 'serving '
}

# A setting as the running app has it.
app_has() { in_app "printf %s \"\${$1:-}\"" 2>/dev/null </dev/null; }

# Why this server can't be the agents' computer, in C_WHY; nothing where it can. The server refuses to start with the
# token in these settings (packages/config), and a machine that hosts several clients is nobody's computer.
computer_refused() {
  C_WHY=
  if [ -e "$CLIENTS/clientes.tsv" ]; then C_WHY=$W_MANAGED; return 0; fi
  case $(app_has MACHINE_PROVISIONING) in '' | off) ;; *) C_WHY=$W_MANAGED; return 0 ;; esac
  case $(app_has ALLOW_SIGNUP | tr '[:upper:]' '[:lower:]') in
    true | 1 | yes | on | y | enabled) C_WHY=$W_SIGNUP; return 0 ;;
  esac
  return 1
}

# Where this machine reaches the app: the address Docker publishes it on.
computer_server() {
  at=$(docker port "$(container)" 3000/tcp 2>/dev/null | head -n1)
  case $at in
    '') return 1 ;;
    0.0.0.0:* | '[::]:'*) printf 'http://127.0.0.1:%s' "${at##*:}" ;;
    *) printf 'http://%s' "$at" ;;
  esac
}

app_image_id() { docker inspect --format '{{.Image}}' "$(container)" 2>/dev/null; }
from_image() { docker run --rm --network none --cap-drop ALL "$@" 2>>"$LOG" </dev/null; }
# The program's SHA-256 in <image>.
program_in() {
  from_image --entrypoint sha256sum "$1" /app/apps/web/dist/runner/agentes-runner.mjs | cut -d ' ' -f 1 | grep -Ex '[0-9a-f]{64}'
}

# The token kept from .env, else from its file, else a new one, in $C_SECRET; and its file, root's alone.
computer_token() {
  C_SECRET=$(setting HOST_COMPUTER_TOKEN)
  [ "${#C_SECRET}" -ge 32 ] || C_SECRET=$(cat "$COMPUTER_TOKEN" 2>/dev/null)
  [ "${#C_SECRET}" -ge 32 ] || C_SECRET=$(head -c 48 /dev/urandom | base64 | tr -d '\n')
  [ "${#C_SECRET}" -ge 32 ] || return 1
  c_new=$(mktemp "$DIR/.host-computer-token.XXXXXX") || return 1
  printf %s "$C_SECRET" >"$c_new" && chmod 600 "$c_new" && mv -f "$c_new" "$COMPUTER_TOKEN"
}

# .env with HOST_COMPUTER_TOKEN set to $1, or without it: written whole beside it, with its owner and mode, then moved
# in place, so a run cut short never leaves half a file.
env_token() {
  c_env=$(readlink -f "$DIR/.env") || return 1
  c_new=$(mktemp "$c_env.XXXXXX") || return 1
  # Every other line as it was, the last one ended (grep's 1: there was no other).
  if cp -p "$c_env" "$c_new" && { grep -v '^HOST_COMPUTER_TOKEN=' "$c_env" >"$c_new" || [ $? -eq 1 ]; } &&
    { [ -z "$1" ] || printf 'HOST_COMPUTER_TOKEN=%s\n' "$1" >>"$c_new"; } && mv -f "$c_new" "$c_env"; then return 0; fi
  rm -f "$c_new"
  return 1
}

# The computers' installer from $C_IMAGE, for this server, in $C_WORK/install.sh, and the program's SHA-256 in $C_SHA.
computer_installer() {
  # shellcheck disable=SC2016 # JavaScript, run in the container
  from_image -e AT="$C_SERVER" --entrypoint bun "$C_IMAGE" -e \
    'const { installScript } = await import("/app/apps/server/runner/install-script.ts"); process.stdout.write(installScript(process.env.AT))' \
    >"$C_WORK/install.sh" && [ -s "$C_WORK/install.sh" ] && C_SHA=$(program_in "$C_IMAGE")
}
# Runs it, its own words kept for a failure (and in the log).
computer_run() {
  sh "$C_WORK/install.sh" "$@" >"$C_WORK/out" 2>&1 </dev/null
  c_code=$?
  cat "$C_WORK/out" >>"$LOG"
  return $c_code
}
# The program installed here, isolated, with its service: the installer refuses where the agents can't be kept apart.
computer_program() { # computer_program [--when-idle]
  set -- --server "$C_SERVER" --host-token-file "$COMPUTER_TOKEN" --runner-sha256 "$C_SHA" "$@"
  # Someone who set this computer up by hand without commands keeps it so.
  if computer_installed && grep -q '^ExecStart=.*--no-exec' "$C_FILE"; then set -- "$@" --no-exec; fi
  if [ "$C_MODE" = system ]; then set -- --system --desktop "$@"; fi
  computer_run "$@"
}

# The words of a failure, what the last step said, and how to try again. ContoBot is as it was.
computer_failed() {
  say "this server as the agents' computer: ${1:-failed}"
  printf '\n%s\n' "$W_FAILED"
  if [ -s "$C_WORK/out" ]; then tail -n 6 "$C_WORK/out" | sed 's/^/    /'; fi
  printf '%s\n' "$W_LOG $LOG"
  computer_command
}
computer_command() { printf '%s\n\n    cd %s && sudo sh deploy/update/doug-update.sh computer\n\n' "$W_COMMAND" "$DIR"; }

app_healthy() { # app_healthy: waits for it
  waited=0
  while [ "$waited" -lt "$HEALTH_WAIT" ]; do
    [ "$(health "$(container)")" = healthy ] && return 0
    sleep 5; waited=$((waited + 5))
  done
  return 1
}

# .env and the app as they were, and a program that had no part in it before stopped: what a yes that failed leaves.
computer_undo() {
  C_UNDO=
  env_token "$C_BEFORE"
  compose up -d "$SERVICE" >>"$LOG" 2>&1
  if [ -z "$C_BEFORE" ]; then
    if computer_installed; then computer_ctl disable --now "$C_UNIT" >>"$LOG" 2>&1; fi
    rm -f "$COMPUTER_MARK"
  fi
  app_healthy
}

# Sets this server up, or again: what is there is kept, and the same token, user and service are used.
computer_set_up() {
  C_WORK=$(mktemp -d) || return 1
  C_UNDO='' C_KEPT=''
  C_BEFORE=$(setting HOST_COMPUTER_TOKEN)
  trap 'rm -rf "$C_WORK"' EXIT
  trap '[ -z "$C_UNDO" ] || computer_undo; exit 130' INT TERM HUP
  printf '\n%s\n' "$W_WAIT"
  C_IMAGE=$(app_image_id)
  C_SERVER=$(computer_server) || { computer_failed "the app's address on this machine wasn't found"; return 1; }
  computer_installer || { computer_failed "the installer couldn't be read from the image"; return 1; }
  # An image from before this choice has no isolated way for a server like this one.
  if [ "$C_MODE" = user ] && ! grep -q 'host-computer-token.new' "$C_WORK/install.sh"; then
    printf '\n%s\n' "$W_OLD"; computer_command
    return 1
  fi
  computer_token || { computer_failed "the token couldn't be written"; return 1; }
  [ -s "$COMPUTER_MARK" ] || echo pending >"$COMPUTER_MARK"

  if computer_installed && [ "$(sha256sum "$C_PROGRAM" 2>/dev/null | cut -d ' ' -f 1)" = "$C_SHA" ] &&
    [ "$C_BEFORE" = "$C_SECRET" ] && computer_ctl is-active --quiet "$C_UNIT"; then
    C_KEPT=1 # as it should be: nothing to install, and nothing the agents do is interrupted
  else
    computer_program
    c_code=$?
    if [ "$c_code" -ne 0 ]; then
      [ -n "$C_BEFORE" ] || rm -f "$COMPUTER_MARK"
      if [ "$c_code" -eq "$COMPUTER_NO_BOX" ]; then
        say "this server as the agents' computer: refused, the agents can't be isolated here"
        printf '\n%s\n' "$W_NO_BOX"
        tail -n 6 "$C_WORK/out" | sed 's/^/    /'
      else
        computer_failed "the program couldn't be installed"
      fi
      return 1
    fi
    # What agents think and browse with. Missing, the computer still works: a warning.
    c_wants=claude,codex
    [ "$C_MODE" = system ] || c_wants=$c_wants,browser
    computer_run --requirements "$c_wants" && ! grep -q 'failed: run this again' "$C_WORK/out" || printf '\n%s\n' "$W_TOOLS"
  fi

  if [ "$(app_has HOST_COMPUTER_TOKEN)" != "$C_SECRET" ]; then
    C_UNDO=1 C_KEPT=''
    if ! env_token "$C_SECRET"; then computer_undo; computer_failed ".env couldn't be written"; return 1; fi
    stopping_point
    compose up -d "$SERVICE" >>"$LOG" 2>&1
    if ! app_healthy || [ "$(app_has HOST_COMPUTER_TOKEN)" != "$C_SECRET" ]; then
      computer_undo
      computer_failed "the app didn't come back healthy with it: undone"
      return 1
    fi
    C_UNDO=
  fi
  printf '%s\n' "$C_IMAGE" >"$COMPUTER_MARK"
  rm -f "$COMPUTER_TRIED"

  since=0 # left running, what it said before counts
  if [ -z "$C_KEPT" ]; then
    since=$(date +%s)
    computer_ctl restart "$C_UNIT" >>"$LOG" 2>&1
  fi
  waited=0
  while [ "$waited" -lt "$COMPUTER_WAIT" ]; do
    if computer_ctl is-active --quiet "$C_UNIT" && computer_answered "$since"; then
      say "this server is the agents' computer ($C_MODE)"
      printf '\n%s\n' "$W_DONE"
      if [ "$C_MODE" = system ]; then printf '%s\n' "$W_SYSTEM"; else printf '%s\n' "$W_USER"; fi
      return 0
    fi
    sleep 3; waited=$((waited + 3))
  done
  say "this server as the agents' computer: installed, no answer in ${COMPUTER_WAIT}s"
  printf '\n%s\n' "$W_SILENT"
  if [ "$C_MODE" = system ]; then printf '\n    sudo journalctl -u %s\n\n' "$C_UNIT"
  else printf '\n    sudo journalctl _SYSTEMD_USER_UNIT=%s.service\n\n' "$C_UNIT"; fi
  return 1
}

# The question. No answer is taken for one: without a terminal, or at the end of the input, nothing changes.
computer_ask() {
  printf '\n%s\n\n%s\n' "$W_TITLE" "$W_WHAT"
  if [ "$C_MODE" = system ]; then printf '%s\n' "$W_SYSTEM"; else printf '%s\n' "$W_USER"; fi
  while :; do
    printf '\n%s ' "$W_ASK"
    IFS= read -r answer || { echo; return 1; }
    answer=$(printf %s "$answer" | tr -d '[:space:].' | tr '[:upper:]' '[:lower:]')
    for w in $W_YES yes y; do [ "$answer" != "$w" ] || return 0; done
    for w in $W_NO no n; do [ "$answer" != "$w" ] || return 1; done
    printf '%s\n' "$W_AGAIN"
  done
}

# computer install: the question at the end of doug-update.sh's install. Never fails it: ContoBot is up either way.
# computer: the same for an install that exists, by its own command.
computer() {
  computer_words
  if [ "$(id -u)" != 0 ]; then echo "$W_ROOT" >&2; return 1; fi
  computer_mode
  # A yes given before, finished or cut short, isn't asked again. Taken out of .env by hand, it is a new question.
  mark=$(cat "$COMPUTER_MARK" 2>/dev/null)
  c_said=
  if [ "$mark" = pending ] || { [ -n "$mark" ] && [ -n "$(setting HOST_COMPUTER_TOKEN)" ]; }; then c_said=1; fi
  # Set up by hand before: it is this server's computer already, and only its own command takes it over.
  if [ -z "$c_said" ] && [ "${1:-}" = install ] && computer_installed && [ -n "$(setting HOST_COMPUTER_TOKEN)" ]; then
    return 0
  fi
  if [ -z "$c_said" ] && ! { [ -t 0 ] && [ -t 1 ]; }; then
    printf '\n%s\n' "$W_NOBODY"; computer_command
    return 1
  fi
  if [ ! -d "$SYSTEMD_RUN" ]; then printf '\n%s\n' "$W_SYSTEMD"; return 1; fi
  if [ "$(health "$(container)")" != healthy ]; then
    printf '\n%s\n' "$W_STARTING"
    if ! app_healthy; then printf '%s\n' "$W_DOWN"; computer_command; return 1; fi
  fi
  if computer_refused; then printf '\n%s\n' "$C_WHY"; return 1; fi
  if [ -z "$c_said" ] && ! computer_ask; then
    printf '\n%s\n' "$W_NOTHING"; computer_command
    return 0
  fi
  # The timer's pass waits for this, and this for an update in progress.
  exec 9>"$DIR/.doug-update.lock" && flock 9
  computer_set_up
}

# Each pass of the timer: after the app changed its image, the program here becomes that image's, at a moment no agent
# is working. Only where the person said yes, and turned off by taking the token out of .env.
computer_keep() {
  C_IMAGE=$(app_image_id)
  [ -n "$C_IMAGE" ] && [ -s "$COMPUTER_MARK" ] || return 0
  case $(cat "$COMPUTER_MARK") in pending | "$C_IMAGE") return 0 ;; esac
  C_BEFORE=$(setting HOST_COMPUTER_TOKEN)
  [ -n "$C_BEFORE" ] && [ "$(health "$(container)")" = healthy ] || return 0
  if [ "$(sed -n 1p "$COMPUTER_TRIED" 2>/dev/null)" = "$C_IMAGE" ] &&
    [ $(($(date +%s) - $(sed -n 2p "$COMPUTER_TRIED"))) -lt "$COMPUTER_RETRY" ]; then return 0; fi
  computer_mode
  computer_installed || return 0
  C_WORK=$(mktemp -d) || return 0
  if C_SERVER=$(computer_server) && computer_installer && computer_token && {
    [ "$(sha256sum "$C_PROGRAM" 2>/dev/null | cut -d ' ' -f 1)" = "$C_SHA" ] || computer_program --when-idle
  }; then
    printf '%s\n' "$C_IMAGE" >"$COMPUTER_MARK"
    rm -f "$COMPUTER_TRIED"
    say "the program of the agents' computer here is the one of $(commit_of "$C_IMAGE")"
  else
    printf '%s\n%s\n' "$C_IMAGE" "$(date +%s)" >"$COMPUTER_TRIED"
    say "the program of the agents' computer here wasn't updated: the one before goes on, tried again in an hour"
  fi
  rm -rf "$C_WORK"
}
