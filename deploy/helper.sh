#!/usr/bin/env bash
# The host helper (0.9.18): what Instance admin asks of this machine that needs Docker. The server leaves a request
# in deploy/helper/inbox; systemd (slandr-helper.path, installed by deploy/slandr helper install) starts
# slandr-helper.service, which runs this as you, once per batch of requests, one batch at a time.
#   deploy/helper.sh run        handle what's in the inbox now (what the service runs; deploy/slandr helper run)
# It does only what's on its list, and never a command, a path, a version or anything else a request names:
#   ping                        say it's here: its version, the release checked out and whether it's changed
#   doctor                      deploy/slandr doctor's checks (--format kv), for Instance admin → Health
#   logs <service> <lines>      a service's last errors and warnings, with secrets, emails and addresses taken out
#   restart <service|all>       restart a service (never the server, which restarts itself), or all but the server
#   check-release               the newest release in the repository this copy came from (git ls-remote, over the key
#                               it already updates with)
#   update <version>            deploy/update.sh, to that version only: it must be the newest release tag the helper
#                               itself finds, later than the one checked out; never a branch, a ref or an older one
#   set-domain <domain>         move from the one-click image's temporary address (<ip>.sslip.io) to a domain of the
#                               Creator's, once: only while on that address, only to a name whose DNS already points
#                               here, and back to the temporary address by itself if the new one doesn't answer
#   report                      the machine's part of a support report (deploy/slandr report --machine --format kv):
#                               its size, the release, doctor's checks, deploy/.env's names (no values but the public
#                               settings), and each service's last errors, cleaned as logs' are; the server adds its own
# A request is a few key=value lines (docs/self-hosting/host-helper.md, "A request") and is refused unless it's exactly what its
# operation takes, line by line; signed with the key both sides derive from deploy/.env's BETTER_AUTH_SECRET (lib.sh,
# helper_key); not expired (five minutes) and not seen before; and within this helper's own limits. Answers go to
# deploy/helper/outbox, which the server reads (and can't write), and never carry a secret.
set -euo pipefail
# Its own PATH and locale, whatever started it
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin
export LC_ALL=C
IFS=$' \t\n'
umask 027
# shellcheck source-path=SCRIPTDIR source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

HELPER_VERSION=3
# When this run began (run sets it): an update fits what is left of the service's two hours
RUN_STARTED=$(date +%s)
INBOX=helper/inbox OUTBOX=helper/outbox STATE=helper/state
# A request is a few short lines; anything bigger isn't one
MAX_BYTES=1024
# At most this many requests in one run; the rest are refused, so the inbox is always left empty (systemd starts the
# service again whenever it isn't, and gives up watching it if that happens too often)
MAX_PER_RUN=50
UUID_RE='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

# What each line's value may be: nothing here can carry a space, a quote, a slash or a shell character, and only a
# version a dot (between its numbers)
declare -A PATTERN=(
  [v]='^1$'
  [id]=$UUID_RE
  [op]='^(ping|doctor|logs|restart|check-release|update|set-domain|report)$'
  [service]='^[a-z][a-z0-9-]{0,30}$'
  [lines]='^[1-9][0-9]{0,2}$'
  # Three numbers, no leading zeros, no v: compared with the release tags the helper finds itself, never used as a ref
  [version]='^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,5})$'
  # A domain: lowercase letters, digits, hyphens and dots only (lib.sh's good_public_domain checks the rest)
  [domain]='^[a-z0-9][a-z0-9.-]{2,99}$'
  [by]='^[A-Za-z0-9_-]{1,64}$'
  [expires]='^[0-9]{10}$'
  [mac]='^[0-9a-f]{64}$'
)
# The lines each operation takes between op= and by=, in this order
declare -A ARGS=([ping]='' [doctor]='' [logs]='service lines' [restart]='service' [check-release]='' [update]='version' [set-domain]='domain' [report]='')
# Its own limits, whatever the server allows: each operation's most in an hour and in a day
declare -A PER_HOUR=([ping]=60 [doctor]=12 [logs]=30 [restart]=10 [check-release]=12 [update]=3 [set-domain]=3 [report]=6)
declare -A PER_DAY=([ping]=400 [doctor]=100 [logs]=200 [restart]=30 [check-release]=24 [update]=3 [set-domain]=3 [report]=24)
OPS=ping,doctor,logs,restart,check-release,update,set-domain,report
# set-domain: how long the new address may take to answer over HTTPS (Caddy getting its certificate) before it goes
# back to the temporary one, and the old one to answer again after that
DOMAIN_WAIT=${SLANDR_DOMAIN_WAIT:-300}
[[ $DOMAIN_WAIT =~ ^[0-9]{1,4}$ ]] || DOMAIN_WAIT=300
# The services whose logs it reads, and those it restarts, as far as Compose knows them here (only these logs: a
# program run beside Slandr may log what people asked it; the server restarts itself)
LOG_SERVICES=(server web backup postgres redis livekit meter caddy cloudflared)
RESTART_SERVICES=(web backup postgres redis livekit meter caddy cloudflared claude-bot)
# (deploy/.env's settings that aren't secret, PUBLIC_SETTINGS, and the cleaners are in lib.sh since 0.10.0: deploy/slandr
# report cleans with them too)

# The request id in an inbox entry's name (<id>.req), or a failure.
name_id() { [[ ${1##*/} =~ ^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.req$ ]] && printf '%s' "${BASH_REMATCH[1]}"; }
in_list() { local want=$1 x; shift; for x in "$@"; do [ "$x" = "$want" ] && return 0; done; return 1; }
now() { date +%s; }
# One line of at most 500 characters, for a value in an answer
oneline() { local s=${1//[$'\r\n']/ }; printf '%s' "${s:0:500}"; }
# Two strings compared through their hashes, so how long it takes says nothing about the MAC being checked
same() { local a b; a=$(printf '%s' "$1" | sha256sum); b=$(printf '%s' "$2" | sha256sum); [ "$a" = "$b" ]; }

# ---- Answers, in deploy/helper/outbox: each written whole under a temporary name, then renamed.

# <id>.status: key=value lines (state=running|done|failed|refused, then what the operation adds), and when.
answer() { # id, key=value…
  local id=$1 tmp line; shift
  tmp="$OUTBOX/.$id.status.tmp"
  {
    printf 'v=1\n'
    for line in "$@"; do printf '%s\n' "$(oneline "$line")"; done
    printf 'at=%s\n' "$(now)"
  } > "$tmp"
  mv -f -- "$tmp" "$OUTBOX/$id.status"
}

# A refusal, said once: never over an answer already given (a replayed or forged request with a real request's id
# must not change what the server reads for it).
refusal() { # id, reason
  [ -e "$OUTBOX/$1.status" ] || answer "$1" state=refused "reason=$2"
}

# helper.status: that it's here, and what it knows of the checkout, for Instance admin → Health.
write_helper_status() {
  local tag clean registry by tmp="$OUTBOX/.helper.status.tmp"
  tag=$(git -C .. describe --exact-match --tags HEAD 2>/dev/null || true)
  [[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || tag=
  if [ -z "$(git -C .. status --porcelain --untracked-files=no -- ':!deploy' 2>/dev/null || echo changed)" ]; then clean=yes; else clean=no; fi
  registry=$(env_get SLANDR_REGISTRY ghcr.io/slandrhq)
  [[ $registry =~ ^[A-Za-z0-9./:_-]{1,200}$ ]] || registry=
  # systemd sets INVOCATION_ID for the service it runs; otherwise someone ran it by hand
  if [ -n "${INVOCATION_ID:-}" ]; then by=systemd; else by=hand; fi
  {
    printf 'v=1\nhelper=%s\nslandr=%s\ntag=%s\nclean=%s\nregistry=%s\nby=%s\nops=%s\nat=%s\n' \
      "$HELPER_VERSION" "$(oneline "$SLANDR_TAG")" "$tag" "$clean" "$registry" "$by" "$OPS" "$(now)"
  } > "$tmp"
  mv -f -- "$tmp" "$OUTBOX/helper.status"
}

# For an update cut off partway: where to go back to (the release it was updating from) and this copy's folder, as
# key=value arguments for answer
goback_args() { # id
  local from folder
  from=$(kv_of "$OUTBOX/$1.status" from) || from=
  folder=$(cd .. && pwd); [[ $folder == "$HOME"/* ]] && folder="~${folder#"$HOME"}"
  [ -z "$from" ] || printf '%s\n' "goback_tag=v$from"
  printf '%s\n' "folder=$folder"
}

# A value from one of the outbox's key=value files (a step's version, its backup), checked to be a plain word, or nothing.
kv_of() { local v; v=$(sed -n "s/^$2=//p" "$1" 2>/dev/null | head -n 1); [[ $v =~ ^[A-Za-z0-9._-]{1,40}$ ]] && printf '%s' "$v"; }
# The same for an address (from=, to= of set-domain), which may be longer
name_of() { local v; v=$(sed -n "s/^$2=//p" "$1" 2>/dev/null | head -n 1); [[ $v =~ ^[a-z0-9.-]{1,100}$ ]] && printf '%s' "$v"; }

# A line in the helper's own log (deploy/slandr helper status shows the last of them): when, which request, what came
# of it. Never what was in it beyond the operation.
note() { # id, op, outcome
  printf '%s %s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$(oneline "$3")" >> "$STATE/helper.log"
}

# ---- Taking secrets out of what it hands back.

# ---- The operations. Each is handed a request already checked (R), and answers for it.

compose_knows() { compose config --services 2>/dev/null | grep -qxF -- "$1"; }

op_ping() {
  write_helper_status
  # The server asked, so it's up: the web server's page about an update that failed or was cut off is over (none runs now)
  if [ -f helper/public/update-status.json ] && grep -qE '"state":"(failed|running)"' helper/public/update-status.json; then
    clear_update_status
  fi
  answer "$ID" state=done op=ping
  note "$ID" ping 'done'
}

op_doctor() {
  local out="$OUTBOX/.$ID.out.tmp" code=0 last
  answer "$ID" state=running op=doctor step=check
  timeout 300 ./slandr doctor --format kv < /dev/null 2> /dev/null | clean_secrets > "$out" || code=${PIPESTATUS[0]}
  mv -f -- "$out" "$OUTBOX/$ID.out"
  # Its last line says how it ended; without one it didn't get through (Docker unreachable, a script error)
  last=$(tail -n 1 "$OUTBOX/$ID.out")
  if [ "$code" -le 1 ] && [[ ! $last =~ ^result=(ok|bad)$ ]]; then code=2; fi
  case $code in
    0) answer "$ID" state=done op=doctor result=ok; note "$ID" doctor ok ;;
    1) answer "$ID" state=done op=doctor result=bad; note "$ID" doctor "something's wrong" ;;
    124) answer "$ID" state=failed op=doctor "message=The checks took longer than 5 minutes, so they were stopped."; note "$ID" doctor timeout ;;
    *) answer "$ID" state=failed op=doctor "message=The checks couldn't run (exit $code): deploy/slandr doctor on the machine says why."; note "$ID" doctor "exit $code" ;;
  esac
}

# The machine's part of a support report (0.10.0, K9): what deploy/slandr report --machine --format kv prints, cleaned
# there with every value in deploy/.env (lib.sh, clean_secrets and clean_log), and a line result=ok last. The server that
# asked cleans it again with the secrets it keeps in the database and adds its own part (the app's form of the report).
op_report() {
  local out="$OUTBOX/.$ID.out.tmp" code=0 last
  answer "$ID" state=running op=report step=read
  timeout 600 ./slandr report --machine --format kv < /dev/null 2> /dev/null > "$out" || code=$?
  mv -f -- "$out" "$OUTBOX/$ID.out"
  last=$(tail -n 1 "$OUTBOX/$ID.out")
  if [ "$code" -eq 0 ] && [ "$last" != result=ok ]; then code=2; fi
  case $code in
    0) answer "$ID" state=done op=report result=ok; note "$ID" report ok ;;
    124) answer "$ID" state=failed op=report "message=The report took longer than 10 minutes, so it was stopped."; note "$ID" report timeout ;;
    *) answer "$ID" state=failed op=report "message=The machine's part of the report couldn't be made (exit $code): deploy/slandr report on the machine says why."; note "$ID" report "exit $code" ;;
  esac
}

# What a signed request's arguments may be here: logs of a service on its list that Compose knows, 500 lines at most;
# a restart of one on its list that Compose knows (never the server), or all of those running; an update of a copy
# on a release (not a branch), unchanged, to a later version than it runs, which no release this copy already knows is
# later than (the newest after fetching is checked once its limit has counted it: op_update). Sets TARGETS; fails
# with REASON. Checked before its limits count it, so a request refused by name costs nothing.
TARGETS=()
check_args() {
  local s
  TARGETS=()
  case ${R[op]} in
    logs)
      [ "$((10#${R[lines]}))" -le 500 ] || { REASON=lines; return 1; }
      in_list "${R[service]}" "${LOG_SERVICES[@]}" && compose_knows "${R[service]}" || { REASON=service; return 1; } ;;
    restart)
      if [ "${R[service]}" = all ]; then
        while IFS= read -r s; do
          if in_list "$s" "${RESTART_SERVICES[@]}"; then TARGETS+=("$s"); fi
        done < <(compose ps --status running --services 2>/dev/null || true)
        [ "${#TARGETS[@]}" -gt 0 ] || { REASON=nothing-running; return 1; }
      elif [ "${R[service]}" != server ] && in_list "${R[service]}" "${RESTART_SERVICES[@]}" && compose_knows "${R[service]}"; then
        TARGETS=("${R[service]}")
      else
        REASON=service; return 1
      fi ;;
    set-domain)
      # A name it may move to, and only from the one-click image's temporary address (once a domain of its own is set,
      # changing it is the command line's: a mistake would take down the page that could undo it)
      good_public_domain "${R[domain]}" || { REASON=domain; return 1; }
      temporary_ip > /dev/null || { REASON=already-set; return 1; }
      [ "${R[domain]}" != "$(site_domain)" ] || { REASON=already-set; return 1; } ;;
    update)
      # No checkout at all (a one-click image made from files): op_update says so in plain words, changing nothing
      has_checkout || return 0
      if git -C .. symbolic-ref -q HEAD > /dev/null 2>&1; then REASON=branch; return 1; fi
      [ -z "$(git -C .. status --porcelain --untracked-files=no -- ':!deploy' 2>/dev/null || echo changed)" ] || { REASON=changed; return 1; }
      newer_version "${R[version]}" "$SLANDR_TAG" || { REASON=older; return 1; }
      s=$(newest_release_tag)
      if [ -n "$s" ] && newer_version "${s#v}" "${R[version]}"; then REASON=not-newest; return 1; fi ;;
  esac
}

op_logs() {
  local service=${R[service]} lines=$((10#${R[lines]})) out="$OUTBOX/.$ID.out.tmp" code=0
  answer "$ID" state=running op=logs step=read
  # The errors and warnings in the last day's last 5,000 lines (lib.sh, service_log), the newest of those
  service_log "$service" | only_problems | tail -n "$lines" | clean_log > "$out" || code=${PIPESTATUS[0]}
  mv -f -- "$out" "$OUTBOX/$ID.out"
  if [ "$code" -eq 0 ]; then
    answer "$ID" state=done op=logs "service=$service" "lines=$(wc -l < "$OUTBOX/$ID.out")"
    note "$ID" logs "done: $service"
  else
    answer "$ID" state=failed op=logs "service=$service" "message=Docker couldn't read $service's log (exit $code)."
    note "$ID" logs "failed: $service, exit $code"
  fi
}

op_restart() {
  local out="$OUTBOX/.$ID.out.tmp" code=0 joined
  local -a targets=("${TARGETS[@]}")
  joined=$(IFS=,; printf '%s' "${targets[*]}")
  answer "$ID" state=running op=restart step=restart "services=$joined"
  timeout 300 docker compose -f compose.yml restart "${targets[@]}" < /dev/null > "$out" 2>&1 || code=$?
  clean_log < "$out" > "$out.clean"; rm -f -- "$out"; mv -f -- "$out.clean" "$OUTBOX/$ID.out"
  if [ "$code" -eq 0 ]; then
    answer "$ID" state=done op=restart "services=$joined"; note "$ID" restart "done: $joined"
  else
    answer "$ID" state=failed op=restart "services=$joined" "message=Docker couldn't restart $joined (exit $code)."; note "$ID" restart "failed: $joined, exit $code"
  fi
}

# git, never waiting for someone to type: no prompt for a password, nothing on its standard input, and a time limit.
# The checkout's own settings stay (a core.sshCommand that names a key, for a copy cloned over SSH).
git_quiet() { # seconds, git's arguments…
  local t=$1; shift
  timeout "$t" env GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false SSH_ASKPASS=/bin/false git -C .. "$@" < /dev/null
}

# The newest release in the repository this copy came from, without fetching anything: its tags, as the remote has
# them (over the checkout's own origin), the strict ones only.
op_check_release() {
  local out code=0 latest
  answer "$ID" state=running op=check-release step=check
  if ! has_checkout; then
    answer "$ID" state=failed op=check-release "message=$NO_CHECKOUT_WORDS"
    note "$ID" check-release "failed: no git checkout"
    return 0
  fi
  out=$(git_quiet 60 ls-remote --tags --refs origin 'v*' 2>&1) || code=$?
  if [ "$code" -ne 0 ]; then
    answer "$ID" state=failed op=check-release "message=The repository didn't answer (git ls-remote, exit $code): on the machine, git fetch in the Slandr folder says why (the address, a key, or the network)."
    note "$ID" check-release "failed: exit $code"
    return 0
  fi
  latest=$(awk '{ sub("^refs/tags/", "", $2); print $2 }' <<<"$out" | grep -E "$RELEASE_TAG_RE" | sort -V | tail -n 1 || true)
  answer "$ID" state=done op=check-release "latest=${latest#v}" "current=$(oneline "$SLANDR_TAG")"
  note "$ID" check-release "done: ${latest:-no releases}"
}

# Updating: the newest release, fetched now, must be the version asked for; then deploy/update.sh does the work (a
# backup, the checkout, its images, the restart, the check; going back by itself only when the database wasn't
# changed), writing each step into this request's answer. Its end (helper/state/update-<id>.final) is handed over
# once its log is in the outbox, cleaned (<id>.out), so the server reads both together.
op_update() {
  local version=${R[version]} raw="$STATE/work/$ID.log" final="$STATE/update-$ID.final" code=0 newest budget
  # The service's two hours (TimeoutStartSec) hold this whole run: what earlier requests took, the fetch, and the update,
  # with five minutes to spare, so systemd never stops it partway
  budget=$(( 7200 - 300 - ($(now) - RUN_STARTED) - 300 ))
  [ "$budget" -le 6600 ] || budget=6600
  if [ "$budget" -lt 1800 ]; then
    answer "$ID" state=failed op=update outcome=unchanged "from=$SLANDR_TAG" "to=$version" "message=Nothing changed: the helper was busy for most of its time on this run. Try again in a minute."
    note "$ID" update "refused: not enough time left in this run"
    return 0
  fi
  answer "$ID" state=running op=update step=prepare step_n=0 steps=6 "from=$SLANDR_TAG" "to=$version"
  # The checkout's files as a person's update leaves them (umask 022): the web server's image copies them, and its
  # nginx can't read a file only you and your group can
  umask 022
  if ! has_checkout; then
    answer "$ID" state=failed op=update outcome=unchanged step=fetch "from=$SLANDR_TAG" "to=$version" "message=Nothing changed: $NO_CHECKOUT_WORDS"
    note "$ID" update "failed: no git checkout"
    return 0
  fi
  if ! git_quiet 300 fetch --tags > "$raw" 2>&1; then
    clean_log < "$raw" | tail -n 50 > "$OUTBOX/.$ID.out.tmp"; mv -f -- "$OUTBOX/.$ID.out.tmp" "$OUTBOX/$ID.out"
    if grep -q 'would clobber existing tag' "$raw"; then
      answer "$ID" state=failed op=update outcome=unchanged step=fetch "from=$SLANDR_TAG" "to=$version" \
        "message=Nothing changed: a release tag was moved in the repository, so git fetch wouldn't overwrite the one here. On the machine, git fetch --tags in the Slandr folder says which."
      note "$ID" update "failed: a release tag moved"
      return 0
    fi
    answer "$ID" state=failed op=update outcome=unchanged step=fetch "from=$SLANDR_TAG" "to=$version" \
      "message=Nothing changed: the repository didn't answer (git fetch failed; the address, a key, or the network)."
    note "$ID" update "failed: fetch"
    return 0
  fi
  newest=$(newest_release_tag)
  if [ "$newest" != "v$version" ]; then
    answer "$ID" state=refused op=update reason=not-newest "latest=${newest#v}"
    note "$ID" update "refused: $version isn't the newest (${newest:-none})"
    return 0
  fi
  note "$ID" update "started: $SLANDR_TAG to $version"
  rm -f -- "$final"
  SLANDR_HELPER_JOB=$ID SLANDR_UPDATE_TO=$version timeout -k 120 "$budget" ./update.sh --helper-job "$ID" < /dev/null >> "$raw" 2>&1 || code=$?
  clean_log < "$raw" | tail -n 400 > "$OUTBOX/.$ID.out.tmp"; mv -f -- "$OUTBOX/.$ID.out.tmp" "$OUTBOX/$ID.out"
  cp -f -- "$raw" "$STATE/update-last.log" 2>/dev/null || true
  rm -f -- "$raw"
  hand_over_final "$ID" "$code"
}

# update.sh's end, moved into the answer (or, when it wrote none, that it stopped: exit 124 is its time limit).
hand_over_final() { # id, update.sh's exit code
  local id=$1 code=$2 final="$STATE/update-$1.final" outcome
  local -a gb=()
  if [ -f "$final" ]; then
    outcome=$(sed -n 's/^outcome=//p' "$final" | head -n 1)
    mv -f -- "$final" "$OUTBOX/$id.status"
    note "$id" update "${outcome:-ended}"
  elif [ "$code" -eq 124 ]; then
    mapfile -t gb < <(goback_args "$id")
    answer "$id" state=failed op=update outcome=unknown "${gb[@]}" "from=$(kv_of "$OUTBOX/$id.status" from)" "to=$(kv_of "$OUTBOX/$id.status" to)" "backup=$(kv_of "$OUTBOX/$id.status" backup)" \
      "step=$(kv_of "$OUTBOX/$id.status" step)" "message=The update ran out of time and was stopped partway, so whether it changed anything isn't known. On the machine: deploy/slandr helper status shows how far it got and the commands for going back."
    note "$id" update "stopped: out of time"
  else
    mapfile -t gb < <(goback_args "$id")
    answer "$id" state=failed op=update outcome=unknown "${gb[@]}" "from=$(kv_of "$OUTBOX/$id.status" from)" "to=$(kv_of "$OUTBOX/$id.status" to)" "backup=$(kv_of "$OUTBOX/$id.status" backup)" \
      "step=$(kv_of "$OUTBOX/$id.status" step)" "message=deploy/update.sh stopped partway (exit $code), so whether it changed anything isn't known. On the machine: deploy/slandr helper status shows its log and the commands for going back."
    note "$id" update "failed: exit $code, no end written"
  fi
}

# ---- set-domain (0.9.18): from the one-click image's temporary address to a domain of the Creator's.

# Whether a name's DNS points here and only here: every A record this machine's address (the one the temporary address
# was made from), every AAAA record one of its own. Prints what it found (a,b,…) either way.
points_here() { # name, this machine's IPv4
  local v4 v6 mine x ok=0
  v4=$(ipv4s_of "$1"); v6=$(ipv6s_of "$1"); mine=$(own_ipv6s)
  printf '%s' "$(printf '%s\n' $v4 $v6 | grep . | paste -sd, -)"
  [ -n "$v4" ] || ok=1
  for x in $v4; do [ "$x" = "$2" ] || ok=1; done
  for x in $v6; do grep -qxF -- "$x" <<<"$mine" || ok=1; done
  return "$ok"
}

# The site answering over HTTPS at a name, with a certificate this machine trusts, as anyone would see it
answers_at() { # name, seconds
  local until=$(( $(now) + $2 ))
  while :; do
    curl -fsS -m 10 "https://$1/api/instance" 2>/dev/null | grep -q '"version"' && return 0
    [ "$(now)" -lt "$until" ] || return 1
    sleep 5
  done
}

# deploy/.env with these settings changed, written whole under a temporary name and renamed, its mode kept (0600)
env_rewrite() { # KEY=value…
  local tmp=.env.domain.tmp kv
  cp -p .env "$tmp"
  for kv in "$@"; do
    if grep -qE "^${kv%%=*}=" "$tmp"; then sed -i "s|^${kv%%=*}=.*|$kv|" "$tmp"; else printf '%s\n' "$kv" >> "$tmp"; fi
  done
  mv -f -- "$tmp" .env
}

# The commands that put the settings before back, for an answer's message
domain_goback() { # backup
  printf 'On the machine, in the Slandr folder: cp deploy/%s deploy/.env && deploy/update.sh --no-pull' "$1"
}

# set-domain stopped partway after the settings were written (an error under set -e, a signal): the settings before put
# back and Compose started with them (rolled-back), or, when that fails, stuck with the commands for doing it by hand.
# Runs as the request's subshell exits; a run that ended as it should has taken the trap off first.
domain_aborted() {
  local code=$? backup=${DOMAIN_BACKUP:-}
  trap - EXIT
  [ -n "$backup" ] && [ -f "$backup" ] || exit "$code"
  if cp -p "$backup" .env 2>/dev/null && timeout 900 docker compose -f compose.yml up -d --no-build --wait < /dev/null > /dev/null 2>&1; then
    rm -f -- "$backup"
    answer "$ID" state=failed op=set-domain outcome=rolled-back "from=${DOMAIN_FROM:-}" "to=${DOMAIN_TO:-}" \
      "message=The move to https://${DOMAIN_TO:-} stopped partway (the helper ran into an error), so the settings before were put back: Slandr is on https://${DOMAIN_FROM:-} again. On the machine: deploy/slandr helper status."
    note "$ID" set-domain "stopped partway (exit $code): settings put back"
  else
    answer "$ID" state=failed op=set-domain outcome=stuck "from=${DOMAIN_FROM:-}" "to=${DOMAIN_TO:-}" "backup=${backup#helper/state/}" \
      "message=The move to https://${DOMAIN_TO:-} stopped partway, and putting the settings before back didn't work either. $(domain_goback "$backup")"
    note "$ID" set-domain "stopped partway (exit $code): stuck"
  fi
  exit "$code"
}

op_set_domain() {
  local domain=${R[domain]} from ip found turn_on turn_found why backup="$STATE/domain-$ID.env" code=0
  local -a settings=()
  from=$(site_domain); ip=$(temporary_ip)
  turn_on=$(env_value TURN)
  answer "$ID" state=running op=set-domain step=dns step_n=1 steps=4 "from=$from" "to=$domain"
  # 0. The server's memory limit (0.10.2, lib.sh): one Slandr refuses ends it before the settings are touched, as
  # deploy/update.sh does; Compose would make the server with it, or stop at it, and then fail going back too. So does
  # a Docker older than Slandr's floor (1.0.0): its docker compose calls below don't go through lib.sh's compose
  why=$(server_memory_refusal)
  if [ -n "$why" ]; then
    answer "$ID" state=failed op=set-domain outcome=unchanged "from=$from" "to=$domain" "message=Nothing changed: $why"
    note "$ID" set-domain "refused: SERVER_MEMORY"
    return 0
  fi
  why=$(docker_version_refusal)
  if [ -n "$why" ]; then
    answer "$ID" state=failed op=set-domain outcome=unchanged "from=$from" "to=$domain" "message=Nothing changed: $why"
    note "$ID" set-domain "refused: Docker older than $DOCKER_FLOOR"
    return 0
  fi
  # 1. Its DNS points here (and turn.<it> too, when calls go through 443): checked before anything changes
  if ! found=$(points_here "$domain" "$ip"); then
    answer "$ID" state=refused op=set-domain reason=dns "name=$domain" "found=$found" "want=$ip" "from=$from" "to=$domain"
    note "$ID" set-domain "refused: $domain doesn't point here (${found:-nothing})"
    return 0
  fi
  if [ "$turn_on" = true ] && ! turn_found=$(points_here "turn.$domain" "$ip"); then
    answer "$ID" state=refused op=set-domain reason=dns "name=turn.$domain" "found=$turn_found" "want=$ip" "from=$from" "to=$domain"
    note "$ID" set-domain "refused: turn.$domain doesn't point here (${turn_found:-nothing})"
    return 0
  fi
  # 2. The settings: the address people open, Caddy's name, and TURN's on 443 when it's on (what setup.sh writes)
  answer "$ID" state=running op=set-domain step=settings step_n=2 steps=4 "from=$from" "to=$domain"
  cp -p .env "$backup"
  # From here on, anything that stops this partway (an error, a signal) puts the settings before back: domain_aborted
  DOMAIN_FROM=$from DOMAIN_TO=$domain DOMAIN_BACKUP=$backup
  trap domain_aborted EXIT
  settings=("PUBLIC_URL=https://$domain" "DOMAIN=$domain")
  # TURN on 443 follows the domain; off, no name of the temporary address's is left behind
  if [ "$turn_on" = true ]; then settings+=("TURN_DOMAIN=turn.$domain"); else settings+=("TURN_DOMAIN="); fi
  env_rewrite "${settings[@]}"
  note "$ID" set-domain "started: $from to $domain"
  # 3. Restarted with them: Compose makes again what they changed (the server, Caddy, LiveKit for TURN). The server
  # asking goes too, and takes up this answer when it's back
  answer "$ID" state=running op=set-domain step=restart step_n=3 steps=4 "from=$from" "to=$domain"
  timeout 900 docker compose -f compose.yml up -d --no-build --wait < /dev/null > "$STATE/work/$ID.log" 2>&1 || code=$?
  # 4. The new address answering over HTTPS: Caddy's certificate for it, and the site through it
  answer "$ID" state=running op=set-domain step=https step_n=4 steps=4 "from=$from" "to=$domain"
  if [ "$code" -eq 0 ] && answers_at "$domain" "$DOMAIN_WAIT"; then
    # Moved: only now does the temporary address forward to the new one (Caddy's MOVED_FROM: old links, and the page that
    # asked, which learns from its /moved.json that it's done). Never while the new one might still be given up on
    env_rewrite "MOVED_FROM=$from"
    local warning=''
    if ! timeout 300 docker compose -f compose.yml up -d --no-build --wait caddy < /dev/null >> "$STATE/work/$ID.log" 2>&1; then
      warning="The old address doesn't forward yet: Caddy didn't start again to forward it. On the machine: deploy/slandr restart caddy"
      note "$ID" set-domain "moved, but Caddy didn't start again to forward https://$from"
    fi
    trap - EXIT
    rm -f -- "$backup" "$STATE/work/$ID.log"
    answer "$ID" state=done op=set-domain outcome=changed "from=$from" "to=$domain" "turn=$turn_on" ${warning:+"warning=$warning"}
    note "$ID" set-domain "done: $domain answers"
    return 0
  fi
  # Not answering (no certificate: ports 80 and 443 not reaching Caddy, Let's Encrypt refusing), or Compose failing:
  # back to the temporary address, which keeps its certificate
  answer "$ID" state=running op=set-domain step=rollback step_n=4 steps=4 "from=$from" "to=$domain"
  trap - EXIT
  cp -p "$backup" .env
  code=0
  timeout 900 docker compose -f compose.yml up -d --no-build --wait < /dev/null >> "$STATE/work/$ID.log" 2>&1 || code=$?
  clean_log < "$STATE/work/$ID.log" | tail -n 60 > "$OUTBOX/.$ID.out.tmp"; mv -f -- "$OUTBOX/.$ID.out.tmp" "$OUTBOX/$ID.out"
  rm -f -- "$STATE/work/$ID.log"
  if [ "$code" -eq 0 ] && answers_at "$from" "$DOMAIN_WAIT"; then
    rm -f -- "$backup"
    answer "$ID" state=failed op=set-domain outcome=rolled-back "from=$from" "to=$domain" \
      "message=https://$domain didn't answer within $((DOMAIN_WAIT / 60)) minutes (Caddy couldn't get its certificate: ports 80 and 443 must reach this machine from the internet), so Slandr went back to https://$from. Nothing else changed."
    note "$ID" set-domain "rolled back: $domain didn't answer"
  else
    answer "$ID" state=failed op=set-domain outcome=stuck "from=$from" "to=$domain" "backup=domain-$ID.env" \
      "message=https://$domain didn't answer, and going back to https://$from didn't either. deploy/slandr doctor says what's wrong; the settings before are kept: $(domain_goback "$backup")"
    note "$ID" set-domain "stuck: neither $domain nor $from answers"
  fi
}

# ---- Reading a request: R holds its lines once it passes; REASON says, in a word, why it didn't.
declare -A R=()
REASON=
LINES=()

# Strict: every line key=value, each key known and once, each value matching its pattern, the keys in exactly the
# order its operation takes, its id the one in its file name, and the file exactly those lines and nothing more (no
# carriage return, no blank or extra line, no NUL, a newline at the end). The file is read once, into a variable (a
# NUL becomes \001, which no pattern takes), and everything after is checked against that.
parse_request() { # file, id from its name
  local file=$1 want_id=$2 line key value content rebuilt
  local -a keys=() want=()
  R=(); REASON=; LINES=()
  content=$(head -c $((MAX_BYTES + 1)) -- "$file" | tr '\000' '\001'; printf x)
  content=${content%x}
  [ "${#content}" -le "$MAX_BYTES" ] || { REASON=too-long; return 1; }
  [[ $content == *$'\n' ]] || { REASON=malformed; return 1; }
  mapfile -t LINES <<< "${content%$'\n'}"
  [ "${#LINES[@]}" -le 16 ] || { REASON=malformed; return 1; }
  printf -v rebuilt '%s\n' "${LINES[@]}"
  [ "$rebuilt" = "$content" ] || { REASON=malformed; return 1; }
  for line in "${LINES[@]}"; do
    [[ $line =~ ^([a-z]{1,16})=(.*)$ ]] || { REASON=malformed; return 1; }
    key=${BASH_REMATCH[1]}; value=${BASH_REMATCH[2]}
    [ -n "${PATTERN[$key]+x}" ] || { REASON=unknown-key; return 1; }
    [ -z "${R[$key]+x}" ] || { REASON=repeated-key; return 1; }
    [ ${#value} -le 100 ] || { REASON=too-long; return 1; }
    if [[ ! $value =~ ${PATTERN[$key]} ]]; then
      if [ "$key" = op ]; then REASON=unknown-op; else REASON="bad-$key"; fi
      return 1
    fi
    R[$key]=$value; keys+=("$key")
  done
  [ -n "${R[op]+x}" ] || { REASON=malformed; return 1; }
  read -ra want <<< "v id op ${ARGS[${R[op]}]} by expires mac"
  for key in "${keys[@]}"; do in_list "$key" "${want[@]}" || { REASON=extra-key; return 1; }; done
  # (quoted: ShellCheck reads missing-key bare as a subtraction, SC2100)
  [ "${#keys[@]}" -eq "${#want[@]}" ] || { REASON='missing-key'; return 1; }
  [ "${keys[*]}" = "${want[*]}" ] || { REASON=malformed; return 1; }
  [ "${R[id]}" = "$want_id" ] || { REASON='id-mismatch'; return 1; }
}

# Under this helper's limits for its operation: counted, and refused past them.
within_limits() { # op
  local file="$STATE/rate-$1" t hour=0 day=0 at
  t=$(now)
  touch "$file"
  while IFS= read -r at; do
    [[ $at =~ ^[0-9]+$ ]] || continue
    # (one dated after now was counted while the clock ran ahead: it fills no hour, or the limit would hold until the
    # clock passed it, a year for a clock a year ahead)
    [ "$at" -le "$t" ] || continue
    [ "$at" -gt $((t - 86400)) ] && day=$((day + 1))
    [ "$at" -gt $((t - 3600)) ] && hour=$((hour + 1))
  done < "$file"
  [ "$hour" -lt "${PER_HOUR[$1]}" ] && [ "$day" -lt "${PER_DAY[$1]}" ] || return 1
  printf '%s\n' "$t" >> "$file"
}

# One request, taken out of the inbox already (to $1, under state/work): checked, then acted on or refused. Runs in a
# subshell of its own, so a step that fails ends it alone (the caller says so to the server). A request refused before
# its signature is checked is only logged: nothing unsigned writes to the outbox (the server, hearing nothing about a
# request that was taken, says the helper refused it and where to look). Once signed, a refusal is answered.
process() { # file, id
  local file=$1 mac t
  ID=$2
  # What it is on disk: a file of its own (not a link, not a second name for another file), written by the server or you
  if [ -L "$file" ] || [ ! -f "$file" ]; then note "$ID" - "refused: not a file"; return 0; fi
  if [ "$(stat -c %h -- "$file")" -ne 1 ]; then note "$ID" - "refused: linked"; return 0; fi
  case $(stat -c %u -- "$file") in
    "$HELPER_SERVER_UID"|"$(id -u)") ;;
    *) note "$ID" - "refused: owner"; return 0 ;;
  esac
  if ! parse_request "$file" "$ID"; then note "$ID" - "refused: $REASON"; return 0; fi
  # Signed with the key: the lines before mac=, exactly as read
  # (under the current secret's key, or an earlier one's still listed: 0.10.0, S97)
  local k signed=''
  for k in "${KEYS[@]}"; do
    mac=$(printf '%s\n' "${LINES[@]:0:${#LINES[@]}-1}" | hmac_sha256 "$k")
    if same "$mac" "${R[mac]}"; then signed=1; break; fi
  done
  if [ -z "$signed" ]; then note "$ID" "${R[op]}" "refused: mac"; return 0; fi
  # Not expired, and not set further ahead than the server sets it (five minutes; ten allowed)
  t=$(now)
  if [ "$((10#${R[expires]}))" -lt "$t" ]; then refusal "$ID" expired; note "$ID" "${R[op]}" "refused: expired"; return 0; fi
  if [ "$((10#${R[expires]}))" -gt $((t + 600)) ]; then refusal "$ID" expires; note "$ID" "${R[op]}" "refused: expires too far ahead"; return 0; fi
  # Once: an id it has handled is never handled again
  if [ -e "$STATE/done/$ID" ]; then note "$ID" "${R[op]}" "refused: seen before"; return 0; fi
  : > "$STATE/done/$ID"
  if ! check_args; then refusal "$ID" "$REASON"; note "$ID" "${R[op]}" "refused: $REASON"; return 0; fi
  if ! within_limits "${R[op]}"; then refusal "$ID" limit; note "$ID" "${R[op]}" "refused: over its limit"; return 0; fi
  printf '%s %s %s\n' "$ID" "${R[op]}" "$t" > "$STATE/running"
  case ${R[op]} in
    ping) op_ping ;;
    doctor) op_doctor ;;
    logs) op_logs ;;
    restart) op_restart ;;
    check-release) op_check_release ;;
    update) op_update ;;
    set-domain) op_set_domain ;;
    report) op_report ;;
  esac
  rm -f -- "$STATE/running"
}

# A run cut off partway (the machine restarted, or the service was stopped): its request is answered as interrupted,
# never resumed.
interrupted() {
  local id op _
  local -a gb=()
  [ -f "$STATE/running" ] || return 0
  read -r id op _ < "$STATE/running" || true
  rm -f -- "$STATE/running"
  [[ ${id:-} =~ $UUID_RE ]] || return 0
  # An update that wrote its end before the helper was cut off ended as it says, log or not
  if [ -f "$STATE/update-$id.final" ]; then hand_over_final "$id" 0; return 0; fi
  if grep -qx 'state=running' "$OUTBOX/$id.status" 2>/dev/null || [ ! -e "$OUTBOX/$id.status" ]; then
    if [ "${op:-}" = update ]; then
      # Cut off partway, an update may have changed anything or nothing: never "nothing changed". Its log as far as it got
      # is what deploy/slandr helper status shows
      [ ! -f "$STATE/work/$id.log" ] || cp -f -- "$STATE/work/$id.log" "$STATE/update-last.log"
      # The web server's page, left saying "updating", says it didn't finish (and to look on the machine)
      if grep -q '"state":"running"' helper/public/update-status.json 2>/dev/null; then
        sed 's/"state":"running"/"state":"failed"/' helper/public/update-status.json > helper/public/.update-status.json.tmp \
          && chmod 0644 helper/public/.update-status.json.tmp && mv -f -- helper/public/.update-status.json.tmp helper/public/update-status.json
      fi
      mapfile -t gb < <(goback_args "$id")
      answer "$id" state=failed op=update outcome=unknown "${gb[@]}" "from=$(kv_of "$OUTBOX/$id.status" from)" "to=$(kv_of "$OUTBOX/$id.status" to)" \
        "backup=$(kv_of "$OUTBOX/$id.status" backup)" "step=$(kv_of "$OUTBOX/$id.status" step)" \
        "message=The update was cut off partway (the machine restarted, or the helper was stopped), so whether it changed anything isn't known. On the machine: deploy/slandr helper status shows how far it got and the commands for going back."
    elif [ "${op:-}" = set-domain ]; then
      # Cut off partway (a restart of the machine): its settings may be the new ones, the old ones, or halfway; never
      # "nothing changed". The copy of the settings before, when there is one, and how to put it back
      if [ -f "$STATE/domain-$id.env" ]; then
        answer "$id" state=failed op=set-domain outcome=unknown "from=$(name_of "$OUTBOX/$id.status" from)" "to=$(name_of "$OUTBOX/$id.status" to)" "backup=domain-$id.env" \
          "message=The move was cut off partway (the machine restarted, or the helper was stopped), so which address Slandr is on isn't known. If it doesn't answer at either: $(domain_goback "$STATE/domain-$id.env")"
      else
        answer "$id" state=failed op=set-domain outcome=unchanged "from=$(name_of "$OUTBOX/$id.status" from)" "to=$(name_of "$OUTBOX/$id.status" to)" \
          "message=The move was cut off before anything was changed (the machine restarted, or the helper was stopped). Try again."
      fi
    else
      answer "$id" state=failed "op=${op:-}" "message=Interrupted: the machine restarted or the helper was stopped partway. Nothing was resumed."
    fi
    note "$id" "${op:--}" interrupted
  fi
}

# What's old goes: handled ids after a day (a request expires in five minutes, so it can't come back), answers after
# a week, the limits' counts past a day and any dated after now (counted while the clock ran ahead), the log past 500
# lines.
tidy() {
  local f t
  t=$(now)
  find "$STATE/done" -type f -mmin +1440 -delete 2>/dev/null || true
  find "$STATE/work" -mindepth 1 -mmin +60 -exec rm -rf -- {} + 2>/dev/null || true
  find "$OUTBOX" -maxdepth 1 -type f -name '*-*' -mtime +7 -delete 2>/dev/null || true
  for f in "$STATE"/rate-*; do
    [ -f "$f" ] || continue
    awk -v t="$t" '$1 > t - 86400 && $1 <= t' "$f" > "$f.new" && mv -f -- "$f.new" "$f"
  done
  if [ -f "$STATE/helper.log" ] && [ "$(wc -l < "$STATE/helper.log")" -gt 500 ]; then
    tail -n 500 "$STATE/helper.log" > "$STATE/helper.log.new" && mv -f -- "$STATE/helper.log.new" "$STATE/helper.log"
  fi
}

# One entry of the inbox: a request is moved out of it first (so the server, which takes back one nobody picked up,
# and the helper never both have it), then handled in a subshell of its own.
take() { # path in the inbox
  local f=$1 name=${1##*/} id work code=0
  case $name in
    .*.tmp)
      # The server is writing it; one left over a minute is from a server that stopped mid-write
      [ -z "$(find "$f" -maxdepth 0 -mmin +1 2>/dev/null)" ] || rm -rf -- "$f"
      return 0 ;;
  esac
  if ! id=$(name_id "$name"); then
    rm -rf -- "$f"; note - - "refused: a file that isn't a request"; return 0
  fi
  work="$STATE/work/$id.req"
  rm -rf -- "$work"
  mv -f -- "$f" "$work" 2> /dev/null || return 0
  ( exec 9>&-; process "$work" "$id" ) &
  wait "$!" || code=$?
  # An update may have checked out another release: the requests after it, and helper.status, say which
  SLANDR_TAG=$(slandr_version 2>/dev/null) || true
  rm -rf -- "$work"
  if [ "$code" -ne 0 ]; then
    rm -f -- "$STATE/running"
    if [ ! -e "$OUTBOX/$id.status" ] || grep -qx 'state=running' "$OUTBOX/$id.status"; then
      answer "$id" state=failed "message=The helper ran into an error. deploy/slandr helper status on the machine shows its log." || true
    fi
    note "$id" - "error (exit $code)" || true
  fi
}

run() {
  local f id n=0 waiting waited=0
  RUN_STARTED=$(now)
  [ -d "$INBOX" ] && [ -d "$OUTBOX" ] || die "There's no deploy/helper/inbox here: deploy/slandr helper install sets it up."
  mkdir -p "$STATE/done" "$STATE/work"
  chmod 700 "$STATE"
  # Redis's password (0.10.0) before any Compose call, for a copy of Slandr changed without deploy/update.sh
  [ ! -f .env ] || ensure_secrets
  # One at a time, whoever started it (systemd never runs two, but someone may run it by hand meanwhile)
  exec 9> "$STATE/lock"
  flock 9
  interrupted
  tidy
  KEY=$(helper_key) || KEY=
  KEYS=()
  [ -z "$KEY" ] || mapfile -t KEYS < <(helper_keys)
  shopt -s nullglob dotglob
  for _ in $(seq 20); do
    waiting=
    for f in "$INBOX"/*; do
      case ${f##*/} in
        .*.tmp) take "$f"; [ ! -e "$f" ] || waiting=1; continue ;;
      esac
      if [ -z "$KEY" ]; then
        # No secret to check signatures with: nothing can be trusted, so everything is refused (logged only)
        id=$(name_id "$f") || id=-
        rm -rf -- "$f"; note "$id" - "refused: BETTER_AUTH_SECRET is empty in deploy/.env"; continue
      fi
      n=$((n + 1))
      if [ "$n" -gt "$MAX_PER_RUN" ]; then
        id=$(name_id "$f") || id=-
        rm -rf -- "$f"; note "$id" - "refused: too many at once"; continue
      fi
      take "$f"
    done
    # Empty: done. A request still being written: a moment for the server to finish it (five at most; then systemd
    # starts the service again when it lands).
    if [ -n "$waiting" ]; then
      waited=$((waited + 1))
      [ "$waited" -le 5 ] || break
      sleep 1
    elif [ -z "$(ls -A "$INBOX")" ]; then
      break
    fi
  done
}

case ${1:-} in
  # Run as root (installed by root): a login message about first-run setup goes once setup is done (lib.sh)
  run) run ;;
  *) die "deploy/helper.sh run (systemd runs it when the server leaves a request; deploy/slandr helper shows the rest)" ;;
esac
