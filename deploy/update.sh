#!/usr/bin/env bash
# Updates Slandr: backs up, gets the new version and restarts, with its
# ready-made images or built here (lib.sh, start_slandr). The server applies
# any new migrations as it starts.
#   deploy/update.sh                   back up, update, restart
#   deploy/update.sh --no-pull         restart what's checked out (after editing
#                                      deploy/.env; changed code is built here)
#   deploy/update.sh --helper-job <id> what the host helper runs for Instance
#                                      admin's Update now (0.9.18): the same,
#                                      writing how far it has got for the page
# On a release (a v* tag, as the guide sets up) it moves to the newest
# release; on a branch (main) it pulls that branch. After the checkout it
# runs the new version's own copy of itself (0.9.1), so the update is done
# by the scripts that came with it, not the ones it replaced.
#
# When the new version won't start (0.9.18): its server is given until
# SLANDR_UP_TIMEOUT to become healthy (its migrations can take minutes), then
# stopped, so the database is as it will stay, and the migrations applied are
# read again. If none was (the server applies a release's in one transaction,
# so a failed one leaves nothing), it goes back to the version before by itself
# and starts that again; if the database was changed, it never restores
# anything by itself (a restore stops everything and loses what was written
# since the backup) and prints the commands for going back instead. Its steps go to the web server's page for
# while Slandr restarts (helper/public/update-status.json: versions and the
# step, nothing else), and, run by the helper, to Instance admin.
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
source "$(dirname "$0")/lib.sh"

mode=pull before=
case ${1:-} in
  '') ;;
  --no-pull) mode=no-pull ;;
  # From the release before, which checked this one out (0.9.1): it says which version it was
  --after-checkout) mode=after; before=${2:-} ;;
  --helper-job) export SLANDR_HELPER_JOB=${2:-} ;;
  *) die "deploy/update.sh [--no-pull]" ;;
esac
before=${before:-$SLANDR_TAG}

require_docker
require_env

# ---- How far it has got (0.9.18). Run by the host helper (SLANDR_HELPER_JOB, the request's id), each step goes to
# its answer for the server (helper/outbox/<id>.status), and the end to the helper (helper/state/update-<id>.final),
# which hands it over with the log; on the command line, only to the web server's page. These carry over the exec
# into the new version's copy of this script.
JOB=${SLANDR_HELPER_JOB:-}
[[ $JOB =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || JOB=
export SLANDR_UPDATE_STARTED=${SLANDR_UPDATE_STARTED:-$(date +%s)}
FROM=$before
TO=${SLANDR_UPDATE_TO:-}
BACKUP=${SLANDR_UPDATE_BACKUP:-}
STEP='' STEP_N=0
# The steps Instance admin lists: a backup first, fetching, switching to it, its images, restarting, checking it
# answers; going back, when it must, takes the last place (6 of 6)
STEPS=6
VERSION_RE='^[0-9]{1,6}(\.[0-9]{1,6}){2}$'
# How long starting a version may take before it counts as not starting (fifteen minutes; SLANDR_UP_TIMEOUT in seconds)
UP_TIMEOUT=${SLANDR_UP_TIMEOUT:-900}
[[ $UP_TIMEOUT =~ ^[1-9][0-9]{1,4}$ ]] || UP_TIMEOUT=900

# A key=value file, written whole under a temporary name, then renamed (the helper's answers are read as they change).
kv_write() { # file, key=value…
  local file=$1 tmp line; shift
  tmp="$(dirname "$file")/.$(basename "$file").tmp"
  {
    printf 'v=1\n'
    for line in "$@"; do line=${line//[$'\r\n']/ }; printf '%s\n' "${line:0:600}"; done
    printf 'at=%s\n' "$(date +%s)"
  } > "$tmp" && mv -f -- "$tmp" "$file"
}

# helper/public/update-status.json, for the web server's page while the server is down: the step, the two versions,
# and how it ended. Nothing else (anyone can read it, and the version is public already).
public_status() { # state: running, done, rolled-back, failed
  local tmp=helper/public/.update-status.json.tmp from=$FROM to=$TO
  [[ $from =~ $VERSION_RE ]] || from=
  [[ $to =~ $VERSION_RE ]] || to=
  { mkdir -p helper/public && chmod 0755 helper/public; } 2>/dev/null || return 0
  printf '{"v":1,"state":"%s","step":%d,"steps":%d,"name":"%s","from":"%s","to":"%s","at":%d}\n' \
    "$1" "$STEP_N" "$STEPS" "$STEP" "$from" "$to" "$(date +%s)" > "$tmp" 2>/dev/null \
    && chmod 0644 "$tmp" && mv -f -- "$tmp" helper/public/update-status.json || true
}

# The next step: for the page while the server is down, and for Instance admin when the helper runs it. A no-op on the
# command line otherwise.
step() { # n, name
  STEP_N=$1 STEP=$2
  # Restarting what's here (--no-pull) isn't an update: nothing to show
  [ "$mode" != no-pull ] || return 0
  public_status running
  [ -n "$JOB" ] || return 0
  kv_write "helper/outbox/$JOB.status" state=running op=update "step=$STEP" "step_n=$STEP_N" "steps=$STEPS" "from=$FROM" "to=$TO" "backup=$BACKUP" || true
}

# How it ended: said here, and for the helper to hand over (state done or failed; outcome updated, unchanged,
# rolled-back or stuck), with the steps it got through. Exits.
FINISHED='' QUIET=''
finish() { # state, outcome, message, key=value…
  local state=$1 outcome=$2 message=$3 seconds; shift 3
  FINISHED=1
  seconds=$(( $(date +%s) - SLANDR_UPDATE_STARTED ))
  if [ "$mode" != no-pull ]; then
    case $outcome in
      updated) public_status 'done' ;;
      rolled-back|unchanged) public_status rolled-back ;;
      *) public_status failed ;;
    esac
  fi
  [ -n "$QUIET" ] || say "$message"
  [ "$mode" != no-pull ] || exit 1
  if [ -n "$JOB" ]; then
    kv_write "helper/state/update-$JOB.final" "state=$state" op=update "outcome=$outcome" "step=$STEP" "step_n=$STEP_N" "steps=$STEPS" \
      "from=$FROM" "to=$TO" "backup=$BACKUP" "seconds=$seconds" "message=$message" "$@" || true
  fi
  [ "$state" = 'done' ] && exit 0
  exit 1
}

# Stopped by something unforeseen partway (a command failing under set -e, Ctrl-C): the page says it failed rather
# than "updating" for good. The helper answers Instance admin itself when no end was written.
on_exit() {
  local code=$?
  # Stopped after the update itself worked (Ctrl-C at the firewall's sudo prompt, below; L's read, N4): it's done, as
  # the page and the helper are told, and only what was stopped is left to do
  if [ -z "$FINISHED" ] && [ -n "${UPDATE_WORKED:-}" ]; then
    FINISHED=1
    say ""
    say "Stopped after the update itself was done ($message); what was stopped after it is left as it was. deploy/slandr doctor says if anything needs doing (the firewall's rule for LiveKit: deploy/slandr firewall)."
    (finish 'done' updated "$message") || true
    return
  fi
  if [ -z "$FINISHED" ] && [ -n "$STEP" ] && [ "$mode" != no-pull ]; then public_status failed; fi
  # --no-pull stopped while starting (0.9.18): Docker's error is above; what to do about it after it
  if [ "$code" != 0 ] && [ "$mode" = no-pull ] && [ -n "${START_STAGE:-}" ]; then
    say ""
    if [ "$START_STAGE" = images ]; then say "✗ Slandr's images didn't download or build (Docker's error is above), so what was running still runs."
    else say "✗ Slandr's containers didn't all start (Docker's error is above)."; fi
    say "deploy/slandr doctor checks the machine and the containers. Once it's fixed, run this again: deploy/update.sh --no-pull"
  fi
}
trap on_exit EXIT

# The folder this copy of Slandr is in, as you'd type it (~ for your home), for the commands it prints.
here() { local d; d=$(cd .. && pwd); [[ $d == "$HOME"/* ]] && d="~${d#"$HOME"}"; printf '%s' "$d"; }

# The new version answering with its own number, from inside its container (the check after starting it).
answers_as() { # version
  local body
  for _ in $(seq 30); do
    body=$(compose exec -T server node -e "fetch('http://127.0.0.1:3000/api/instance').then((r) => r.text()).then((t) => process.stdout.write(t), () => process.exit(1))" 2>/dev/null < /dev/null) || body=
    [[ $body == *"\"version\":\"$1\""* ]] && return 0
    sleep 3
  done
  return 1
}

# ---- Before the checkout (this version's copy)
if [ "$mode" = pull ] || [ "$mode" = no-pull ]; then
  # The server's memory limit (0.10.2, lib.sh): one that isn't a size, or is under what the server needs, ends it here,
  # before the backup and before anything is fetched, stopped or started; so does a SOCKET_CONNECTS_PER_MINUTE the
  # server and nginx would stop at, and a Docker older than Slandr's floor (1.0.0)
  why=$(server_memory_refusal); [ -n "$why" ] || why=$(socket_connects_refusal)
  [ -n "$why" ] || { why=$(docker_version_refusal); [ -z "$why" ] || why="$why Then update again."; }
  [ -z "$why" ] || finish failed unchanged "Nothing changed: $why"
  # A backup first, whenever something is running (not again after the checkout): made by the backup service while it
  # runs (0.9.18), by backup.sh itself before. Its folder is the one to go back to, and is named if the update fails.
  if compose ps --status running --services 2>/dev/null | grep -qx server; then
    step 1 backup
    newest_before=$(ls -1d backups/20??-??-??T??????Z 2>/dev/null | tail -n 1 || true)
    if ! ./backup.sh; then
      finish failed unchanged "Nothing changed: the backup before the update failed (deploy/slandr backup says why)."
    fi
    newest=$(ls -1d backups/20??-??-??T??????Z 2>/dev/null | tail -n 1 || true)
    [ -n "$newest" ] && [ "$newest" != "$newest_before" ] && BACKUP=${newest#backups/}
    export SLANDR_UPDATE_BACKUP=$BACKUP
  elif [ "$mode" = pull ]; then
    # Nothing is running, so nothing has changed since it stopped: the last backup is as good as a new one
    step 1 backup
    say "Slandr isn't running, so there's no backup to make first (nothing was written since it stopped)."
  fi
fi

if [ "$mode" = pull ]; then
  step 2 fetch
  has_checkout || finish failed unchanged "Nothing changed: $NO_CHECKOUT_WORDS"
  # Where to come back to if the new version won't start: this release's tag, or the commit
  from_ref=$(git -C .. describe --exact-match --tags HEAD 2>/dev/null || true)
  [[ $from_ref =~ $RELEASE_TAG_RE ]] || from_ref=$(git -C .. rev-parse HEAD)
  export SLANDR_UPDATE_FROM_REF=$from_ref
  # Whether it moves at all (0.9.18): said at the end, "updated from … to …" or "already on the newest"
  SLANDR_UPDATE_FROM_COMMIT=$(git -C .. rev-parse HEAD)
  export SLANDR_UPDATE_FROM_COMMIT
  if ! fetched=$(git -C .. fetch --tags 2>&1 < /dev/null); then
    printf '%s\n' "$fetched"
    if grep -q 'would clobber existing tag' <<<"$fetched"; then
      finish failed unchanged "Nothing changed: a release tag was moved in the repository, so git fetch wouldn't overwrite the one here (git fetch --tags in the Slandr folder says which)."
    fi
    finish failed unchanged "Nothing changed: the repository didn't answer (git fetch failed; the address, a key, or the network)."
  fi
  if git -C .. symbolic-ref -q HEAD >/dev/null; then
    [ -z "$JOB" ] || finish failed unchanged "Nothing changed: this copy follows a branch, so it's updated on the command line (deploy/slandr update)."
    step 3 checkout
    git -C .. pull --ff-only < /dev/null || finish failed unchanged "Nothing changed: git pull --ff-only failed (local changes, or the branch was rewritten)."
  else
    latest=$(newest_release_tag)
    [ -n "$latest" ] || finish failed unchanged "Nothing changed: no releases found (v* tags)."
    TO=${latest#v}
    # Asked for one version (Instance admin, through the helper): only that one, and only while it's the newest
    if [ -n "${SLANDR_UPDATE_TO:-}" ] && [ "$latest" != "v$SLANDR_UPDATE_TO" ]; then
      finish failed unchanged "Nothing changed: $SLANDR_UPDATE_TO isn't the newest release any more ($TO is). Check again, then update."
    fi
    if [ "$(git -C .. rev-parse "$latest^{commit}" 2>/dev/null)" = "$SLANDR_UPDATE_FROM_COMMIT" ]; then
      say "Already on the newest release, $latest: nothing to fetch. Starting it again as it is."
    else
      say "Moving from $(git -C .. describe --tags --exact-match HEAD 2>/dev/null || git -C .. rev-parse --short HEAD) to $latest, the newest release…"
    fi
    step 3 checkout
    if ! git -C .. -c advice.detachedHead=false checkout --quiet "$latest" < /dev/null; then
      # deploy/compose.yml changed here (0.10.1's Health said to raise the server's mem_limit in it, read S2): what to
      # do instead, since SERVER_MEMORY (0.10.2) is how
      { git -C .. diff --quiet HEAD -- deploy/compose.yml 2> /dev/null \
        || git -C .. diff --quiet HEAD "$latest" -- deploy/compose.yml 2> /dev/null; } \
        || finish failed unchanged "Nothing changed: $latest couldn't be checked out, because deploy/compose.yml was changed here and each update replaces it. If that was to raise the server's memory (mem_limit), put the size in deploy/.env instead (SERVER_MEMORY=1g, say), run git checkout deploy/compose.yml, then update again (git status says whether anything else was changed)."
      finish failed unchanged "Nothing changed: $latest couldn't be checked out (files changed here: git status says which)."
    fi
  fi
  # From here on, the version just checked out does the work.
  exec "$SELF" --after-checkout "$before"
fi

# ---- After the checkout (the new version's copy), or restarting what's here (--no-pull)
TO=$SLANDR_TAG
if [ "$mode" = no-pull ]; then
  start_slandr --remove-orphans
  say "Slandr $SLANDR_TAG is running."
  livekit_firewall_follows
  exit 0
fi

# Where to go back to: what the version before said, or its release's tag (a version before 0.9.18 says nothing)
from_ref=${SLANDR_UPDATE_FROM_REF:-}
if [ -z "$from_ref" ] && git -C .. rev-parse -q --verify "refs/tags/v$before" >/dev/null; then from_ref=v$before; fi
# Nothing to go back to when nothing moved (the newest was already here): what's checked out is what was running
nothing_moved=
if [ -n "$from_ref" ] && [ "$(git -C .. rev-parse "$from_ref^{commit}" 2>/dev/null)" = "$(git -C .. rev-parse HEAD)" ]; then from_ref=; nothing_moved=1; fi
if [ -n "${SLANDR_UPDATE_FROM_COMMIT:-}" ] && [ "$(git -C .. rev-parse HEAD)" = "$SLANDR_UPDATE_FROM_COMMIT" ]; then nothing_moved=1; fi

# Back to the version before, and it started again: only ever when the database wasn't changed. Exits.
go_back() { # what failed, why
  local why=$2
  step "$STEPS" rollback
  if [ "$before" = "$TO" ]; then say "Going back to the commit that ran before (also $before)…"
  else say "Going back to $before…"; fi
  if [ -n "$from_ref" ] && git -C .. -c advice.detachedHead=false checkout --quiet "$from_ref" < /dev/null; then
    SLANDR_TAG=$(slandr_version)
    export SLANDR_TAG
    # A network with no way out made again as the version before has it (1.0.0: back to 0.10.2, Postgres and Redis's
    # without the isolated gateway), so Compose doesn't meet one that differs (Compose 2.33 stops there, and the site
    # with it)
    recreate_network
    # Its images are still here; built or downloaded again only if they're gone
    if timeout "$UP_TIMEOUT" docker compose -f compose.yml up -d --no-build --wait --remove-orphans < /dev/null || start_slandr --remove-orphans; then
      finish failed rolled-back "Still on $SLANDR_TAG: $why It went back by itself, and nothing was lost." "failed_step=$1"
    fi
  fi
  stuck "$1" "$why It couldn't go back by itself."
}

# Left as it is, with the commands for going back. Exits.
stuck() { # what failed, why
  local folder backup_dir
  folder=$(here)
  backup_dir=${BACKUP:+deploy/backups/$BACKUP}
  say ""
  say "To go back, in $folder:"
  say "  git checkout v$before"
  say "  docker compose -f deploy/compose.yml down"
  say "  deploy/slandr restore ${backup_dir:-deploy/backups/<the backup made just before the update>}"
  say "(The second line stops everything and removes Postgres and Redis's network, never the volumes, so the version before makes it again as it has it; restoring loses what was written since that backup.) Or stay and ask for help with this log: deploy/slandr helper status"
  finish failed stuck "$2" "failed_step=$1" "goback_tag=v$before" "folder=$folder"
}

# The new server healthy, or not going to be: given until UP_TIMEOUT while it runs (its migrations can take minutes, and
# its health check fails all the while, so Compose's own --wait would give up on it), and not once Docker has had to
# start it again twice (it crashed) or it stays stopped. Then the rest, as Compose waits for them.
wait_started() {
  local deadline=$(( $(date +%s) + UP_TIMEOUT )) id state health restarts stopped=0
  while :; do
    id=$(compose ps -aq server 2>/dev/null | head -n 1)
    state='' health='' restarts=0
    [ -z "$id" ] || read -r state health restarts < <(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}' "$id" 2>/dev/null) || true
    [ "$health" = healthy ] && break
    [ "${restarts:-0}" -lt 2 ] 2>/dev/null || return 1
    case $state in exited|dead|'') stopped=$((stopped + 1)) ;; *) stopped=0 ;; esac
    [ "$stopped" -lt 3 ] || return 1
    [ "$(date +%s)" -lt "$deadline" ] || return 1
    sleep 3
  done
  timeout 300 docker compose -f compose.yml up -d --no-build --wait < /dev/null
}

# The new server stopped, and with it anything it had begun in the database: its connections' transactions end with
# it, and one still running a statement (a long migration) is ended now, so nothing it began can commit after the
# migrations are read again.
stop_server() {
  local id addrs a
  id=$(compose ps -aq server 2>/dev/null | head -n 1)
  addrs=$([ -z "$id" ] || docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}} {{end}}' "$id" 2>/dev/null) || addrs=
  compose stop -t 30 server > /dev/null 2>&1 < /dev/null || compose kill server > /dev/null 2>&1 < /dev/null || true
  for a in $addrs; do
    [[ $a =~ ^[0-9a-f.:]+$ ]] || continue
    for _ in $(seq 10); do
      [ "$(db_query "select count(*) from pg_stat_activity where client_addr = '$a'")" = 0 ] && break
      db_query "select pg_terminate_backend(pid) from pg_stat_activity where client_addr = '$a'" > /dev/null || true
      sleep 1
    done
  done
}

# The server's memory limit and SOCKET_CONNECTS_PER_MINUTE again (0.10.2), for an update from a release whose own copy
# didn't ask (0.10.1 and older), and Docker's version (1.0.0; 0.10.2's copy doesn't know the floor, and has made its
# backup by now). Nothing was built, stopped or started yet, so only the checkout goes back and what runs is left
# running: going back the long way would start the version before again, with deploy/.env as it now is. A checkout that
# won't go back takes that way.
why=$(server_memory_refusal); [ -n "$why" ] || why=$(socket_connects_refusal)
[ -n "$why" ] || { why=$(docker_version_refusal); [ -z "$why" ] || why="$why Then update again."; }
if [ -n "$why" ]; then
  if [ -n "$nothing_moved" ] || { [ -n "$from_ref" ] && git -C .. -c advice.detachedHead=false checkout --quiet "$from_ref" < /dev/null; }; then
    finish failed unchanged "Nothing changed: $why" failed_step=settings
  fi
  go_back settings "$why"
fi
# Voice's settings for this release (0.9.19: TURN's UDP port picked here); none to be had stops here, going back
ensure_voice_env || go_back voice "No UDP port from 3478 to 3499 is free for LiveKit's STUN server: set LIVEKIT_TURN_UDP_PORT in deploy/.env to a free one, then update again."
make_folders
step 4 images
if ! prepare_images; then
  # Nothing swapped yet. With nowhere to go back to (the newest was already checked out), nothing changed either
  [ -n "$from_ref" ] || finish failed unchanged "Nothing changed: the images for $TO couldn't be downloaded or built, so what was running still runs. deploy/slandr update tries again." "failed_step=images"
  go_back images "The images for $TO couldn't be downloaded or built."
fi
# The migrations applied before the new server starts, to tell afterwards whether it changed the database
applied_before=$(migrations_applied)
step 5 restart
recreate_network
# The server's own database role (0.10.0, S92, lib.sh): made the first time, given what the database holds, and its
# server back as the superuser this time when that fails
ensure_db_app_role
# Caddy's certificates given to its own user before its new image starts (0.10.0, lib.sh)
caddy_volumes_owned
started=yes
timeout "$UP_TIMEOUT" docker compose -f compose.yml up -d --no-build --remove-orphans < /dev/null || started=
[ -z "$started" ] || wait_started || started=
if [ -n "$started" ]; then
  step 6 check
  answers_as "$TO" || started=
fi
if [ -z "$started" ]; then
  failed_step=$STEP
  # Its warnings and errors, when it logged any (pino's levels 40 and up, or the words), else its last few lines
  server_log=$(compose logs --no-color --no-log-prefix --tail 300 server 2>&1 < /dev/null || true)
  server_said=$(grep -iE '"level":(4|5|6)0|\b(warn|warning|error|fatal|panic)\b' <<<"$server_log" | tail -n 15 || true)
  if [ -n "$server_said" ]; then say "Slandr $TO didn't start. Its server's last warnings and errors:"
  else server_said=$(tail -n 10 <<<"$server_log"); say "Slandr $TO didn't start. Its server said, last:"; fi
  [ -z "$server_said" ] || sed 's/^/  /' <<<"$server_said"
  # Nothing moved (the newest was already here): it stays on what was running, which is this, and nothing is undone
  if [ -n "$nothing_moved" ]; then
    compose start server > /dev/null 2>&1 < /dev/null || true
    finish failed unchanged "Staying on $TO, which was already running: nothing moved, but its server didn't answer as $TO after restarting. deploy/slandr logs server says why, and deploy/slandr doctor checks the rest." "failed_step=$failed_step"
  fi
  stop_server
  applied_after=$(migrations_applied)
  if [ -n "$applied_before" ] && [ "$applied_before" = "$applied_after" ]; then
    say "No migration was applied ($applied_after before and after), so the database wasn't changed."
    go_back "$failed_step" "$TO's server wouldn't start. The database wasn't changed."
  fi
  # Left as it is: its server started again (Docker goes on trying it, as before it was stopped to read the database)
  compose start server > /dev/null 2>&1 < /dev/null || true
  if [ -z "$applied_before" ] || [ -z "$applied_after" ]; then
    stuck "$failed_step" "$TO's server didn't start, and whether it changed the database couldn't be read, so Slandr didn't go back by itself."
  fi
  stuck "$failed_step" "$TO changed the database, then its server didn't start. Slandr doesn't go back by itself after the database has changed: going back means restoring the backup made just before, and whatever was written since is lost."
fi

# LiveKit told the range Docker gave the network (0.10.0, lib.sh): changed (the first update to 0.10.0), it starts
# again once to read it
livekit_trusts_network || say "! LiveKit didn't start again with the network's range: deploy/slandr logs livekit says why."
# nginx told whom it believes X-Forwarded-For from (0.10.0, S94, lib.sh): written the first time, and again when the
# network's range changes; the web container starts again once to read it
web_trusts_network
# The machine's own addresses, which the backup service sends no copy to (0.10.0, D12, lib.sh)
ensure_host_addresses

# What the update did, in so many words (0.9.18): moved, or nothing to move to
if [ -n "${SLANDR_UPDATE_FROM_COMMIT:-}" ] && [ "$(git -C .. rev-parse HEAD)" = "$SLANDR_UPDATE_FROM_COMMIT" ]; then
  if git -C .. symbolic-ref -q HEAD >/dev/null; then message="Already up to date with $(git -C .. symbolic-ref -q --short HEAD): nothing to update. Slandr $SLANDR_TAG is running."
  else message="Already on the newest release, $(git -C .. describe --tags --exact-match HEAD 2>/dev/null || echo "v$SLANDR_TAG"): nothing to update. Slandr $SLANDR_TAG is running."; fi
elif [ "$SLANDR_TAG" = "$before" ] && [ -n "${SLANDR_UPDATE_FROM_COMMIT:-}" ]; then message="Slandr $SLANDR_TAG is running (the same version, with what changed since)."
elif [ "$SLANDR_TAG" = "$before" ]; then message="Slandr $SLANDR_TAG is running."
else message="Updated from $before to $SLANDR_TAG. Slandr $SLANDR_TAG is running."; fi
say "$message"
QUIET=1
# The update worked: anything that stops it from here on (Ctrl-C at a sudo or a question below) leaves it done (on_exit)
UPDATE_WORKED=1
# The first update to 0.9.18: a nightly backup in your crontab moves into the backup service (lib.sh), and, when
# someone is at the keyboard, the host helper is offered once (lib.sh, offer_helper).
nightly_into_service
offer_helper
# Run as root: a login message about first-run setup goes once setup is done (lib.sh)
login_message_tidy || true
# The first update to 0.9.0 with voice on: LiveKit moved to the host network,
# and a host firewall needs to let the containers reach it.
if [ -n "$VOICE_ENV_UPGRADED" ] && [[ ",$(env_get COMPOSE_PROFILES)," == *,voice,* ]]; then
  say ""
  say "Voice now runs on the machine's own network (0.9.0)."
  livekit_firewall
  say "Then check it: deploy/voice.sh check"
else
  # The range changed: the firewall's rule for the containers follows it (0.10.0)
  livekit_firewall_follows
fi
finish 'done' updated "$message"
