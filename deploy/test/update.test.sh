#!/usr/bin/env bash
# deploy/update.sh's decisions (0.9.18), on a scratch checkout with two releases (v1.0.0 running, v1.0.1 the newest) and
# stand-ins for docker (Compose, its containers, the database's migration journals) and backup.sh on PATH, so nothing
# real is touched: updated; images that can't be had (back by itself); a server that won't start with the database
# unchanged (back by itself); the database changed (left, with the commands for going back), including a migration
# that commits only as the server is stopped, which must be read after it stops; the journals unreadable (left);
# nothing to go back to (nothing changed); a migration slower than Compose's own --wait (installs); the handover from a
# release before 0.9.18 (`--after-checkout <before>`, nothing else said); the backup skipped while nothing runs; and
# what the helper and the web server's page are told; the video meter off unless turned on (0.10.0 k11f) through an
# update from 0.9.21 or an earlier 0.10.0, on where it was turned on; Slandr's LiveKit left alone by a version bump;
# SERVER_MEMORY (0.10.2): one that isn't a size, or is under 512m, refused before anything is stopped; the same for a
# SOCKET_CONNECTS_PER_MINUTE the server and nginx would stop at (0.10.2).
#   bash deploy/test/update.test.sh            (CI; UPDATE_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${UPDATE_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-update.XXXXXX") || { echo "update.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
mkdir -p "$work/bin" "$work/stub"
export STUB="$work/stub" DOCKER_LOG="$work/docker.log" NOPW_LOG="$work/nopw.log"
: > "$work/nopw.log"
g() { git -c user.name=test -c user.email=test@example.com -c advice.detachedHead=false "$@"; }

# The checkout: deploy/ as the repository has it, backup.sh a stand-in (a folder per backup, failing with BACKUP_FAIL)
co="$work/slandr"
mkdir -p "$co/deploy"
cp "$repo"/deploy/*.sh "$repo/deploy/slandr" "$repo/deploy/compose.yml" "$co/deploy/"
REAL_DOCKER=$(command -v docker || true)
cat > "$co/deploy/backup.sh" <<'SH'
#!/usr/bin/env bash
[ -z "${BACKUP_FAIL:-}" ] || { echo "backup failed"; exit 1; }
mkdir -p "$(dirname "$0")/backups/2026-10-19T120000Z" && echo "backed up"
SH
chmod +x "$co/deploy/backup.sh"
printf 'deploy/.env\ndeploy/backups/\ndeploy/helper/\n' > "$co/.gitignore"
version() { printf '{\n  "name": "slandr",\n  "version": "%s",\n  "private": true\n}\n' "$1" > "$co/package.json"; }
(
  cd "$co" && version 1.0.0 && g init -q -b main && g add -A && g commit -qm 1.0.0 && g tag v1.0.0
  version 1.0.1 && g commit -qam 1.0.1 && g tag v1.0.1
  g init -q --bare "$work/remote.git" && g remote add origin "$work/remote.git" && g push -q origin main --tags
) > /dev/null 2>&1
printf 'PUBLIC_URL=https://slandr.example\nPOSTGRES_PASSWORD=x\nBETTER_AUTH_SECRET=y\nLIVEKIT_BIND=172.17.0.1\nLIVEKIT_UDP_PORT=7882\n' > "$co/deploy/.env"

# docker: Compose's answers from files in $STUB. running (the version the server runs), migrations (the core journal's
# count), new (how the new version's server behaves: healthy | crash | slow), and the scenario's switches: RUNNING (a
# server running before), BUILD_FAIL, MIGRATES (the new server applies one), COMMIT_ON_STOP (its migration commits as
# it's stopped), COUNT_FAIL (the journals can't be read once it has started), SLOW_POLLS (how long slow takes)
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
a="$*"
log() { echo "$*" >> "$DOCKER_LOG"; }
r() { cat "$STUB/$1" 2>/dev/null; }
# Every Compose call finds Redis's password in deploy/.env (0.10.0): compose.yml refuses to run without it. Kept across
# scenarios (NOPW_LOG), for the check at the end.
case "$a" in "compose -f "*) grep -qE '^REDIS_PASSWORD=[0-9a-f]{64}$' .env || echo "$a" >> "$NOPW_LOG" ;; esac
# …and the video meter's secret (0.10.0, K11), which compose.yml refuses to run without too
case "$a" in "compose -f "*) grep -qE '^VIDEO_METER_SECRET=[0-9a-f]{64}$' .env || echo "meter: $a" >> "$NOPW_LOG" ;; esac
case "$a" in
  "compose version"|info) exit 0 ;;
  # The daemon's version (1.0.0): DOCKER_VERSION, 29.1.3 without it; empty, the daemon doesn't say
  "version -f {{.Server.Version}}") [ -n "${DOCKER_VERSION-29.1.3}" ] || exit 1; echo "${DOCKER_VERSION-29.1.3}"; exit 0 ;;
  # The Compose network's range (0.10.0, K5): NET_RANGE, when it's been made
  "network ls -q --filter label=com.docker.compose.project=slandr --filter label=com.docker.compose.network=default") [ -z "${NET_RANGE:-}" ] || echo net-default; exit 0 ;;
  "network inspect net-default -f "*) echo "$NET_RANGE"; echo 'fd8e:1:2::/64'; exit 0 ;;
  # Postgres and Redis's network (1.0.0): DATA_NET says it's been made, DATA_OPT its isolated-gateway option as Docker
  # has it (none without it), DATA_OPT6 its IPv6 one (DATA_OPT's without it); on it, Slandr's postgres, redis, server
  # and backup. The tunnel's isn't made.
  "network ls -q --filter label=com.docker.compose.project=slandr --filter label=com.docker.compose.network=data") [ -z "${DATA_NET:-}" ] || echo net-data; exit 0 ;;
  "network ls -q --filter label=com.docker.compose.project=slandr --filter label=com.docker.compose.network=tunnel") exit 0 ;;
  "network inspect net-data -f {{index .Options \"com.docker.network.bridge.gateway_mode_ipv6\"}}") echo "${DATA_OPT6-${DATA_OPT:-}}"; exit 0 ;;
  "network inspect net-data -f {{index .Options "*) echo "${DATA_OPT:-}"; exit 0 ;;
  "network inspect -f {{.Name}} net-data") echo slandr_data; exit 0 ;;
  "ps -aq --no-trunc --filter network=net-data"|"ps -aq --no-trunc --filter network=slandr_data") printf '%s\n' cid-postgres cid-redis cid-server cid-backup; exit 0 ;;
  "inspect -f {{index .Config.Labels \"com.docker.compose.project\"}}|"*) c=${a##* cid-}; echo "slandr|$c|False"; exit 0 ;;
  "inspect -f {{index .Config.Labels \"com.docker.compose.project\"}} cid-"*) echo slandr; exit 0 ;;
  "compose -f compose.yml stop -t 30 postgres redis server backup") log "net-stop $SLANDR_TAG ${a#compose -f compose.yml stop -t 30 }"; exit 0 ;;
  "compose -f compose.yml rm -f postgres redis server backup") log "net-rm ${a#compose -f compose.yml rm -f }"; exit 0 ;;
  "network rm net-data") log "network-rm data"; exit 0 ;;
  "compose -f compose.yml up -d --no-build --wait --no-deps postgres redis") log "net-up $SLANDR_TAG postgres redis"; exit 0 ;;
  "network inspect "*) exit 1 ;;
  "compose -f compose.yml up -d --no-build --wait livekit") log "livekit-up $SLANDR_TAG"; exit 0 ;;
  "compose -f compose.yml ps --status running --services") [ -n "${RUNNING:-}" ] && echo server; exit 0 ;;
  "compose -f compose.yml pull --quiet "*) echo "${a#compose -f compose.yml pull --quiet }" > "$STUB/pulled"; echo "${PULL_OUT:-dial tcp 127.0.0.1:5999: connect: connection refused}"; exit 1 ;;
  # The images beside Slandr's own (0.10.0, K5 S51), as compose.yml names them: here already, but those THIRD_MISSING
  # names (space-separated, without their digests); downloading one fails with PULL3_FAIL
  "compose -f compose.yml config --images") printf '%s\n' "ghcr.io/slandrhq/slandr-server:$SLANDR_TAG" 'postgres:16.15-alpine@sha256:aa' 'redis:7.4.12-alpine@sha256:cc' "ghcr.io/slandrhq/slandr-web:$SLANDR_TAG"; exit 0 ;;
  "image inspect -f {{.Id}} "*) case " ${THIRD_MISSING:-} " in *" ${5%%@*} "*) exit 1 ;; esac; exit 0 ;;
  "pull -q "*) log "pull ${3%%@*}"; [ -z "${PULL3_FAIL:-}" ] || { echo "Error response from daemon: Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: no such host"; exit 1; }; exit 0 ;;
  # The new version's images here already (LOCAL_IMAGES): none; built here (no digest); or downloaded (a digest)
  "image inspect -f {{len .RepoDigests}} "*) case "${LOCAL_IMAGES:-}" in built) echo 0 ;; pulled) echo 1 ;; *) exit 1 ;; esac; exit 0 ;;
  # Slandr's LiveKit's image under its own tag here already (LK_IMAGE)
  "image inspect "*"/slandr-livekit:"*) [ -n "${LK_IMAGE:-}${LOCAL_IMAGES:-}" ] && exit 0; exit 1 ;;
  "image inspect "*) [ -n "${LOCAL_IMAGES:-}" ] && exit 0; exit 1 ;;
  "compose -f compose.yml build") log "build $SLANDR_TAG"; exit "${BUILD_FAIL:-0}" ;;
  # Some of Slandr's images built (0.10.0 k11f: not its LiveKit when its tag is here already)
  "compose -f compose.yml build "*) log "build-some ${a#compose -f compose.yml build }"; exit "${BUILD_FAIL:-0}" ;;
  # The video meter's container removed (0.10.0 k11f: off for the first time after an update from before it)
  "compose -f compose.yml rm -sf meter") echo rm >> "$STUB/meter-rm"; exit 0 ;;
  "compose -f compose.yml up -d --no-build --remove-orphans")
    log "up $SLANDR_TAG"; echo "$SLANDR_TAG" > "$STUB/running"; echo 0 > "$STUB/polls"; echo "${POSTGRES_APP_USER-unset}|${POSTGRES_APP_PASSWORD-unset}" > "$STUB/up-env"; echo "${SLANDR_DB_ROLE_STEP-unset}" > "$STUB/up-step"
    if [ "$SLANDR_TAG" = "${NEW:-}" ] && [ -n "${MIGRATES:-}" ] && [ -z "${COMMIT_ON_STOP:-}" ]; then echo 110 > "$STUB/migrations"; fi
    if [ "$SLANDR_TAG" = "${NEW:-}" ]; then echo "${NEW_SERVER:-healthy}" > "$STUB/state"; else echo healthy > "$STUB/state"; fi
    exit 0 ;;
  "compose -f compose.yml up -d --no-build --wait") log "wait $SLANDR_TAG"; exit 0 ;;
  "compose -f compose.yml up -d --no-build --wait --remove-orphans") log "back-up $SLANDR_TAG"; echo "${POSTGRES_APP_USER-unset}|${POSTGRES_APP_PASSWORD-unset}" > "$STUB/up-env"; echo "${SLANDR_DB_ROLE_STEP-unset}" > "$STUB/up-step"; echo "$SLANDR_TAG" > "$STUB/running"; echo healthy > "$STUB/state"; exit 0 ;;
  "compose -f compose.yml ps -aq server") echo cid-server; exit 0 ;;
  # Caddy's volumes given to its own user (0.10.0): CADDY_ROOTS says they were root's, CADDY_OWN_FAIL that it failed
  "compose -f compose.yml run --rm --no-deps -T --user 0 --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --entrypoint sh caddy -c "*)
    log "caddy-own $SLANDR_TAG"; [ -z "${CADDY_ROOTS:-}" ] || echo "Gave /data to Caddy's own user."; exit "${CADDY_OWN_FAIL:-0}" ;;
  "inspect -f {{.State.Status}} "*" cid-server")
    n=$(( $(r polls) + 1 )); echo "$n" > "$STUB/polls"
    case $(r state) in
      healthy) echo "running healthy 0" ;;
      crash) echo "restarting starting 3" ;;
      slow) if [ "$n" -ge "${SLOW_POLLS:-3}" ]; then echo "running healthy 0"; [ -z "${MIGRATES:-}" ] || echo 110 > "$STUB/migrations"; else echo "running unhealthy 0"; fi ;;
      stopped) echo "exited starting 0" ;;
    esac
    exit 0 ;;
  "inspect -f {{range .NetworkSettings.Networks}}"*) echo "172.30.0.5 "; exit 0 ;;
  "compose -f compose.yml exec -T server node -e "*) printf '{"instance":{"version":"%s"}}' "$(r running)"; exit 0 ;;
  "compose -f compose.yml exec -T postgres psql "*)
    # Every statement on standard input (0.10.0: the session's settings put back first, pg_session_sql)
    sql=$(cat)
    case "$sql" in
      # Slandr's own database role (0.10.0, S92): its two parts, the role's from the postgres database (-d postgres),
      # then the database's; the role and password it was given kept in $STUB/role-calls, never in the log of
      # arguments; ROLE_FAIL refuses the first as Postgres would (a lock held on the role's row); ROLE_THERE=no: the
      # role isn't there yet (a new install's deploy/.env has its password before it's made)
      *slandr-app-role-ready*)
        [ "${a#* -d postgres }" != "$a" ] || { log "role part not from the postgres database"; exit 3; }
        printf '%s %s\n' "$(sed -n 's/^\\set app //p' <<<"$sql")" "$(sed -n 's/^\\set pw //p' <<<"$sql")" >> "$STUB/role-calls"
        [ -z "${ROLE_FAIL:-}" ] || { echo 'psql:<stdin>:20: ERROR:  canceling statement due to lock timeout'; exit 3; }
        echo slandr-app-role-ready ;;
      *slandr-app-role-ok*) echo slandr-app-role-ok ;;
      *"THEN 'yes' ELSE 'no'"*) echo "${ROLE_THERE:-yes}" ;;
      *drizzle*) log "count $(r migrations)"; if [ -n "${COUNT_FAIL:-}" ] && [ -s "$STUB/started" ]; then exit 2; fi; printf '__drizzle_migrations:%s\n' "$(r migrations)" ;;
      *"select count(*) from pg_stat_activity"*) echo 0 ;;
      *) : ;;
    esac
    exit 0 ;;
  # Postgres started for the role (0.10.0), on its own first
  "compose -f compose.yml up -d --wait postgres") echo up >> "$STUB/pg-up"; exit 0 ;;
  # restore.sh (1.0.0): what it stops before replacing anything, then Postgres and Redis started for it
  "compose -f compose.yml stop server web backup") log "restore-stop"; exit 0 ;;
  "compose -f compose.yml up -d --wait postgres redis") log "restore-up postgres redis"; exit 0 ;;
  "compose -f compose.yml logs "*) printf '%s\n' '{"level":30,"msg":"GET /api/instance 200"}' '{"level":50,"msg":"migration 0120 failed"}' '{"level":30,"msg":"GET /health 200"}'; exit 0 ;;
  # Slandr's images built here before (IMAGES_BUILT)
  "images -q "*) [ -z "${IMAGES_BUILT:-}" ] || echo 0123456789ab; exit 0 ;;
  "compose -f compose.yml stop -t 30 server") log stop; [ -z "${COMMIT_ON_STOP:-}" ] || echo 110 > "$STUB/migrations"; echo stopped > "$STUB/state"; exit 0 ;;
  "compose -f compose.yml start server") log start; exit 0 ;;
  # LiveKit's TURN port (0.9.19, part eleven): this instance's LiveKit running (LK_RUNNING), and holding socket 4242 (LK_HOLDS)
  "compose -f compose.yml ps -q livekit") [ -z "${LK_RUNNING:-}" ] || echo cid-livekit; exit 0 ;;
  "exec cid-livekit sh -c "*) [ -z "${LK_HOLDS:-}" ] || echo "lrwx------ 1 root root 64 Oct 26 12:00 9 -> socket:[4242]"; echo "lrwx------ 1 root root 64 Oct 26 12:00 3 -> socket:[777]"; exit 0 ;;
esac
echo "unexpected: docker $a" >> "$DOCKER_LOG"
exit 3
SH
chmod +x "$work/bin/docker"
# The count is read once the new server has been started: COUNT_FAIL applies from then
sed -i 's|log "up $SLANDR_TAG"; |log "up $SLANDR_TAG"; [ "$SLANDR_TAG" != "${NEW:-}" ] \|\| echo 1 > "$STUB/started"; |' "$work/bin/docker"
# ss: the UDP ports other programs hold (SS_UDP, space-separated), as `ss -Hlun` lists them
cat > "$work/bin/ss" <<'SH'
#!/bin/bash
for p in ${SS_UDP:-}; do printf 'UNCONN 0      0            0.0.0.0:%s        0.0.0.0:*\n' "$p"; done
SH
chmod +x "$work/bin/ss"
# /proc/net/udp as the kernel lists it: UDP 3478 (0D96) on socket 4242
mkdir -p "$work/proc-net"
printf '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   1: 00000000:0D96 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 4242 2 0000000000000000 0\n' > "$work/proc-net/udp"
printf '  sl  local_address remote_address st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n' > "$work/proc-net/udp6"
export SLANDR_PROC_NET="$work/proc-net"
export PATH="$work/bin:$PATH"

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}
# A scenario from v1.0.0 running: the checkout reset, the stand-ins' state fresh; then update.sh run as given
JOB=6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f
reset() {
  g -C "$co" checkout -q v1.0.0
  rm -rf "$co/deploy/backups" "$co/deploy/helper" "${STUB:?}"/*
  mkdir -p "$co/deploy/helper/outbox" "$co/deploy/helper/state" "$co/deploy/helper/public"
  echo 1.0.0 > "$STUB/running"; echo 109 > "$STUB/migrations"; echo healthy > "$STUB/state"
  : > "$DOCKER_LOG"
}
run() { # environment… (then update.sh's arguments after --)
  local -a envs=() args=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do envs+=("$1"); shift; done
  [ "${1:-}" != -- ] || { shift; args=("$@"); }
  (cd "$co" && env RUNNING=1 NEW=1.0.1 SLANDR_UP_TIMEOUT=60 "${envs[@]}" bash deploy/update.sh "${args[@]}") < /dev/null > "$work/out" 2>&1
  echo $?
}
final() { sed -n "s/^$1=//p" "$co/deploy/helper/state/update-$JOB.final" 2>/dev/null | head -n 1; }
pub() { sed -n "s/.*\"$1\":\"\\{0,1\\}\\([^\",}]*\\).*/\\1/p" "$co/deploy/helper/public/update-status.json" 2>/dev/null; }
head_tag() { g -C "$co" describe --exact-match --tags HEAD 2>/dev/null; }
calls() { grep -v '^count' "$DOCKER_LOG" | tr '\n' ';'; }

# ------------------------------------------------------------ updated
reset
code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'updated: exit 0, on v1.0.1, built (the download failed), started, and checked' "0 v1.0.1 build 1.0.1;up 1.0.1;wait 1.0.1;" "$code $(head_tag) $(calls)"
check '…the helper told: done, updated, from and to, the backup made first' "done updated 1.0.0 1.0.1 2026-10-19T120000Z" \
  "$(final state) $(final outcome) $(final from) $(final to) $(final backup)"
check '…the web server'"'"'s page told it'"'"'s done, the step and both versions' "done check 1.0.0 1.0.1" "$(pub state) $(pub name) $(pub from) $(pub to)"
check '…its log says so: moving from and to, then updated from and to' "1 1" \
  "$(grep -c 'Moving from v1.0.0 to v1.0.1, the newest release' "$work/out") $(grep -c 'Updated from 1.0.0 to 1.0.1. Slandr 1.0.1 is running.' "$work/out")"
check '…no call to docker it wasn'"'"'t expecting' 0 "$(grep -c unexpected "$DOCKER_LOG")"

# ------------------------------------------------------------ images that can't be had: back by itself
reset
code=$(run BUILD_FAIL=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'images that can'"'"'t be downloaded or built: back on v1.0.0, started with its images, nothing swapped' "1 v1.0.0 build 1.0.1;back-up 1.0.0;" "$code $(head_tag) $(calls)"
check '…rolled back, at the images, the last step (6 of 6) for going back' "failed rolled-back images rollback 6" "$(final state) $(final outcome) $(final failed_step) $(final step) $(final step_n)"
check '…the page told it went back' "rolled-back" "$(pub state)"

# ------------------------------------------------------------ the images beside Slandr's own (0.10.0, K5 S51)
# A release that moves Redis to another digest: downloaded before anything stops or starts; a machine that can't
# download it stays on what runs, nothing built or stopped
reset
code=$(run THIRD_MISSING=redis:7.4.12-alpine SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'a release whose Redis this machine hasn'"'"'t got: downloaded first, before anything is built, stopped or started' "0 v1.0.1 pull redis:7.4.12-alpine;build 1.0.1;up 1.0.1;wait 1.0.1;" "$code $(head_tag) $(calls)"
check '…said once, by its version' 1 "$(grep -cxF 'Downloading redis:7.4.12-alpine…' "$work/out")"
reset
code=$(run THIRD_MISSING='postgres:16.15-alpine redis:7.4.12-alpine' -- )
check '…two of them: both, in compose.yml'"'"'s order, said in one line' "0 pull postgres:16.15-alpine;pull redis:7.4.12-alpine;build 1.0.1;up 1.0.1;wait 1.0.1; 1" \
  "$code $(calls) $(grep -cxF 'Downloading postgres:16.15-alpine, redis:7.4.12-alpine…' "$work/out")"
reset
code=$(run THIRD_MISSING=redis:7.4.12-alpine PULL3_FAIL=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check '…which can'"'"'t be downloaded: back on v1.0.0 with what ran, nothing built or stopped' "1 v1.0.0 pull redis:7.4.12-alpine;back-up 1.0.0;" "$code $(head_tag) $(calls)"
check '…rolled back, at the images, saying which and Docker'"'"'s reason' "rolled-back images 1" \
  "$(final outcome) $(final failed_step) $(grep -cF "Couldn't download redis:7.4.12-alpine: Error response from daemon:" "$work/out")"
reset
code=$(run THIRD_MISSING=redis:7.4.12-alpine -- --no-pull)
check '--no-pull: one missing is downloaded before anything starts' "0 pull redis:7.4.12-alpine;build 1.0.0;back-up 1.0.0;" "$code $(calls)"

# ------------------------------------------------------------ another registry with none for this version yet (0.9.19)
# An edition's images, made from each release's a few minutes after it: SLANDR_REGISTRY elsewhere, SLANDR_BUILD=never
reset
printf 'SLANDR_REGISTRY=registry.example/edition\nSLANDR_BUILD=never\n' >> "$co/deploy/.env"
code=$(run PULL_OUT='Error response from daemon: manifest unknown' SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
sed -i '/^SLANDR_REGISTRY=\|^SLANDR_BUILD=/d' "$co/deploy/.env"
check 'another registry with no images for the version yet: back on v1.0.0 by itself, nothing built' "1 v1.0.0 back-up 1.0.0;" "$code $(head_tag) $(calls)"
check '…saying so in plain words, once, and not offering to build' "1 0" \
  "$(grep -c "This machine runs images from registry.example/edition, which has none for 1.0.1 yet (an edition's images follow each release by a few minutes). Nothing changed; try again later." "$work/out") $(grep -c 'SLANDR_BUILD=always' "$work/out")"
check '…rolled back, at the images' "rolled-back images" "$(final outcome) $(final failed_step)"
reset
code=$(run PULL_OUT='Error response from daemon: manifest unknown' -- )
check 'Slandr'"'"'s own registry missing a version says nothing of other registries, and builds here as before' "0 0 build 1.0.1;up 1.0.1;wait 1.0.1;" "$code $(grep -c 'runs images from' "$work/out") $(calls)"
# Another registry with SLANDR_BUILD unset: still never built here (a build would be Slandr's own under its names)
reset
printf 'SLANDR_REGISTRY=registry.example/edition\n' >> "$co/deploy/.env"
code=$(run PULL_OUT='Error response from daemon: manifest unknown' -- )
check 'another registry, SLANDR_BUILD unset, no images yet: back on v1.0.0, nothing built, said once' "1 v1.0.0 back-up 1.0.0; 1" "$code $(head_tag) $(calls) $(grep -c 'which has none for 1.0.1 yet' "$work/out")"
reset
code=$(run LOCAL_IMAGES=built PULL_OUT='Error response from daemon: manifest unknown' -- )
check '…images built here under its names aren'"'"'t taken for its own: still downloaded first, and back by itself' "1 v1.0.0 back-up 1.0.0;" "$code $(head_tag) $(calls)"
reset
code=$(run LOCAL_IMAGES=pulled -- )
check '…its images downloaded already: taken as they are, nothing pulled or built' "0 v1.0.1 up 1.0.1;wait 1.0.1;" "$code $(head_tag) $(calls)"
reset
code=$(run SLANDR_BUILD=always PULL_OUT='dial tcp: connection refused' -- )
check '…and SLANDR_BUILD=always doesn'"'"'t build them either' "1 0" "$code $(grep -c '^build' "$DOCKER_LOG")"
sed -i '/^SLANDR_REGISTRY=/d' "$co/deploy/.env"

# ------------------------------------------------------------ the server won't start, the database unchanged: back by itself
reset
code=$(run NEW_SERVER=crash SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'a server that crashes, no migration applied: stopped first, then back on v1.0.0' "1 v1.0.0 build 1.0.1;up 1.0.1;stop;back-up 1.0.0;" "$code $(head_tag) $(calls)"
check '…rolled back, at restarting' "rolled-back restart" "$(final outcome) $(final failed_step)"
check '…the journals read before it started and after it stopped, the same' "count 109;count 109;" "$(grep '^count' "$DOCKER_LOG" | tr '\n' ';')"

# ------------------------------------------------------------ Postgres and Redis's network made again alone (1.0.0)
# Made before 1.0.0 (no isolated gateway) and compose.yml has it: what's on it stopped (thirty seconds) and removed,
# then the network, before the new version's start; never the whole project (down)
reset
code=$(run DATA_NET=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'data made before 1.0.0: postgres, redis, server and backup stopped and removed, the network removed, postgres and redis started on it, then up; no down' \
  "0 v1.0.1 build 1.0.1;net-stop 1.0.1 postgres redis server backup;net-rm postgres redis server backup;network-rm data;net-up 1.0.1 postgres redis;up 1.0.1;wait 1.0.1; 0" \
  "$code $(head_tag) $(calls) $(grep -c down "$DOCKER_LOG")"
check '…said once, as Postgres and Redis'"'"'s network, the website up; nothing of the whole project'"'"'s' "1 0" \
  "$(grep -c "^Postgres and Redis's network is made again as this version has it (from 1.0.0 the machine itself is kept off it), so Postgres, Redis, the server and the backup service stop for a moment; the website stays up.$" "$work/out") $(grep -c 'everything stops' "$work/out")"
check '…no call to docker it wasn'"'"'t expecting' 0 "$(grep -c unexpected "$DOCKER_LOG")"
reset
code=$(run DATA_NET=1 DATA_OPT=isolated SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'data already isolated: nothing stopped or removed' "0 v1.0.1 build 1.0.1;up 1.0.1;wait 1.0.1;" "$code $(head_tag) $(calls)"
# Isolated over IPv4 but not IPv6 (a Docker that gives new networks IPv6 would put the machine on it over IPv6): made
# again once, as for IPv4's
reset
code=$(run DATA_NET=1 DATA_OPT=isolated DATA_OPT6= SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'data isolated over IPv4 only: made again once, alone, then up' \
  "0 v1.0.1 build 1.0.1;net-stop 1.0.1 postgres redis server backup;net-rm postgres redis server backup;network-rm data;net-up 1.0.1 postgres redis;up 1.0.1;wait 1.0.1;" \
  "$code $(head_tag) $(calls)"
# restore.sh (1.0.0): the network made again after it stops the server, web and backup and before it starts Postgres
# and Redis, so a restore after a hand checkout doesn't meet a network that differs
reset
mkdir -p "$work/bk-net" && : > "$work/bk-net/database.dump"
(cd "$co" && DATA_NET=1 bash deploy/restore.sh "$work/bk-net") <<< restore > "$work/out" 2>&1
check 'restore.sh with data made before 1.0.0: stops, makes data again, then starts Postgres and Redis' \
  "restore-stop;net-stop postgres redis server backup;net-rm postgres redis server backup;network-rm data;net-up postgres redis;restore-up postgres redis;" \
  "$(sed -E 's/^(net-stop|net-up) [^ ]* /\1 /' "$DOCKER_LOG" | grep -E '^(restore-|net-|network-rm)' | tr '\n' ';')"
reset
(cd "$co" && DATA_NET=1 DATA_OPT=isolated bash deploy/restore.sh "$work/bk-net") <<< restore > "$work/out" 2>&1
check '…with data as this version has it: nothing made again' "restore-stop;restore-up postgres redis;" "$(grep -E '^(restore-|net-|network-rm)' "$DOCKER_LOG" | tr '\n' ';')"
# Every whole-project start in deploy/voice.sh (7) and deploy/tunnel.sh (2), and voice.sh's start of the server, comes
# right after recreate_network (1.0.0): Compose 2.33 stops at a network that differs and goes on failing
starts_after_remake() { awk '/^[ \t]*#/ { next } /compose up -d --wait (--remove-orphans|server)/ { n++; if (prev ~ /^[ \t]*recreate_network$/) ok++ } { prev = $0 } END { print n + 0, ok + 0 }' "$repo/deploy/$1"; }
check 'voice.sh: its 7 starts of the project (and the server) each right after recreate_network' "7 7" "$(starts_after_remake voice.sh)"
check 'tunnel.sh: its 2 starts of the project each right after recreate_network' "2 2" "$(starts_after_remake tunnel.sh)"
# Going back by itself: made again between the checkout of the version before and its start (its own SLANDR_TAG),
# here with an option neither version has, so it's made again on the way up and on the way back
reset
code=$(run DATA_NET=1 DATA_OPT=nat NEW_SERVER=crash SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'going back: data made again after the checkout of v1.0.0 and before its start, as on the way up' \
  "1 v1.0.0 build 1.0.1;net-stop 1.0.1 postgres redis server backup;net-rm postgres redis server backup;network-rm data;net-up 1.0.1 postgres redis;up 1.0.1;stop;net-stop 1.0.0 postgres redis server backup;net-rm postgres redis server backup;network-rm data;net-up 1.0.0 postgres redis;back-up 1.0.0; rolled-back" \
  "$code $(head_tag) $(calls) $(final outcome)"

# ------------------------------------------------------------ the database changed: left, with the commands for going back
reset
code=$(run NEW_SERVER=crash MIGRATES=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'a server that applied a migration, then crashed: left on v1.0.1, its server started again, never restored' "1 v1.0.1 build 1.0.1;up 1.0.1;stop;start;" "$code $(head_tag) $(calls)"
check '…stuck, with where to go back to and the backup' "stuck restart v1.0.0 2026-10-19T120000Z" "$(final outcome) $(final failed_step) $(final goback_tag) $(final backup)"
check '…the commands printed' "1 1" "$(grep -c '^  git checkout v1.0.0$' "$work/out") $(grep -c '^  deploy/slandr restore deploy/backups/2026-10-19T120000Z$' "$work/out")"
check '…between them (1.0.0), the project taken down so the version before makes its networks as it has them: checkout, down, restore, one after the other' "1 in order" \
  "$(grep -c '^  docker compose -f deploy/compose.yml down$' "$work/out") $([ "$(grep -A2 -x '  git checkout v1.0.0' "$work/out")" = "$(printf '  %s\n' 'git checkout v1.0.0' 'docker compose -f deploy/compose.yml down' 'deploy/slandr restore deploy/backups/2026-10-19T120000Z')" ] && echo 'in order' || echo 'out of order')"
check '…the page told it didn'"'"'t finish' failed "$(pub state)"

# A migration still running when the server is given up on, committing as it stops: read after it stops, so left
reset
code=$(run NEW_SERVER=crash MIGRATES=1 COMMIT_ON_STOP=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'a migration that commits as the server is stopped: the journals read after the stop (110), so left, not gone back' "1 v1.0.1 stuck count 109;count 110;" \
  "$code $(head_tag) $(final outcome) $(grep '^count' "$DOCKER_LOG" | tr '\n' ';')"

# The journals unreadable once it has started: left
reset
code=$(run NEW_SERVER=crash COUNT_FAIL=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'the journals unreadable after: left (stuck), saying so' "1 v1.0.1 stuck 1" "$code $(head_tag) $(final outcome) $(final message | grep -c "couldn't be read")"

# ------------------------------------------------------------ nothing to go back to: nothing changed
reset
g -C "$co" checkout -q v1.0.1
code=$(run BUILD_FAIL=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'already on the newest, its images can'"'"'t be had: nothing changed (not stuck, no restore advice), still v1.0.1' "1 v1.0.1 unchanged images 0" \
  "$code $(head_tag) $(final outcome) $(final failed_step) $(grep -c 'deploy/slandr restore' "$work/out")"

# ------------------------------------------------------------ a migration slower than Compose's own --wait: installs
reset
code=$(run NEW_SERVER=slow MIGRATES=1 SLOW_POLLS=4 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'unhealthy while it migrates (four looks), then healthy: installed, never stopped or gone back' "0 v1.0.1 updated 0" "$code $(head_tag) $(final outcome) $(grep -c '^stop' "$DOCKER_LOG")"

# ------------------------------------------------------------ the handover from a release before 0.9.18
reset
g -C "$co" checkout -q v1.0.1
code=$(run NEW_SERVER=crash -- --after-checkout 1.0.0)
check '--after-checkout 1.0.0 alone (a 0.9.17-style caller: no job, nothing exported): its tag found, so back on v1.0.0' "1 v1.0.0 1" \
  "$code $(head_tag) $(grep -c 'Still on 1.0.0' "$work/out")"
check '…and with no job, nothing for the helper' no "$([ -e "$co/deploy/helper/state/update-$JOB.final" ] && echo yes || echo no)"
reset
g -C "$co" checkout -q v1.0.1
code=$(run -- --after-checkout 1.0.0)
check '--after-checkout 1.0.0, a server that starts: updated' "0 v1.0.1 1" "$code $(head_tag) $(grep -c 'Updated from 1.0.0 to 1.0.1' "$work/out")"

# ------------------------------------------------------------ already on the newest (0.9.18): said so, not "updated"
reset
g -C "$co" checkout -q v1.0.1
echo 1.0.1 > "$STUB/running"
code=$(run)
check 'already on the newest release: said before and after, never "updated from"' "0 v1.0.1 1 1 0" \
  "$code $(head_tag) $(grep -c 'Already on the newest release, v1.0.1: nothing to fetch' "$work/out") $(grep -c 'Already on the newest release, v1.0.1: nothing to update. Slandr 1.0.1 is running.' "$work/out") $(grep -c 'Updated from' "$work/out")"

# ------------------------------------------------------------ nothing moved, and the server doesn't answer after the restart (0.9.18)
reset
g -C "$co" checkout -q v1.0.1
echo 1.0.1 > "$STUB/running"
code=$(run NEW_SERVER=crash SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'already on the newest, its server not answering after the restart: "Staying on 1.0.1", never "Going back", no commands for going back' "1 v1.0.1 unchanged 1 0 0" \
  "$code $(head_tag) $(final outcome) $(grep -c 'Staying on 1.0.1, which was already running' "$work/out") $(grep -c 'Going back' "$work/out") $(grep -c 'git checkout v' "$work/out")"
check '…the server'"'"'s warnings and errors shown, not its requests' "1 1 0" \
  "$(grep -c "Its server's last warnings and errors" "$work/out") $(grep -c 'migration 0120 failed' "$work/out") $(grep -c 'GET /health' "$work/out")"

# ------------------------------------------------------------ the build line: the first one's time, or reusing the last build
reset
code=$(run)
check 'images built here for the first time: says how long the first build takes' "0 1" "$code $(grep -c 'The first build takes 15 to 20 minutes' "$work/out")"
reset
code=$(run IMAGES_BUILT=1)
check '…built here before: says it reuses the last build, not the first build'"'"'s time' "0 1 0" "$code $(grep -c 'reusing the last build' "$work/out") $(grep -c 'The first build takes' "$work/out")"

# ------------------------------------------------------------ the backup, and the command line
reset
code=$(run RUNNING= SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'nothing running before: no backup to make, and the log says so; updated' "0 1 " "$code $(grep -c "Slandr isn't running, so there's no backup" "$work/out") $(final backup)"
reset
code=$(run BACKUP_FAIL=1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'a backup that fails: nothing changed, still v1.0.0, nothing built' "1 v1.0.0 unchanged backup " "$code $(head_tag) $(final outcome) $(final step) $(calls)"
reset
code=$(run -- --no-pull)
check '--no-pull: restarted what'"'"'s here, nothing for the page (no update-status.json)' "0 no" "$code $([ -e "$co/deploy/helper/public/update-status.json" ] && echo yes || echo no)"
# Caddy's certificates (0.10.0, K5): with Caddy in COMPOSE_PROFILES, its volumes are given to its own user after the
# images are ready and before anything starts, on an update and on --no-pull; a failure there is said, not fatal
echo 'COMPOSE_PROFILES=caddy' >> "$co/deploy/.env"
reset
code=$(run CADDY_ROOTS=1 -- )
check 'with Caddy: its volumes given to its own user after the images, before the new version starts' "0 v1.0.1 build 1.0.1;caddy-own 1.0.1;up 1.0.1;wait 1.0.1;" "$code $(head_tag) $(calls)"
check '…and said' 1 "$(grep -c "Gave /data to Caddy's own user." "$work/out")"
reset
code=$(run CADDY_OWN_FAIL=1 -- )
check '…which failing is said, and the update goes on' "0 v1.0.1 1" "$code $(head_tag) $(grep -c "Couldn't give Caddy's volumes to its own user" "$work/out")"
reset
code=$(run CADDY_ROOTS=1 -- --no-pull)
check '…and on --no-pull, before Compose starts anything' "0 build 1.0.0;caddy-own 1.0.0;back-up 1.0.0;" "$code $(calls)"
sed -i '/^COMPOSE_PROFILES=caddy$/d' "$co/deploy/.env"
reset
code=$(run -- --no-pull)
check '…without Caddy, never' "0 build 1.0.0;back-up 1.0.0;" "$code $(calls)"
reset
code=$(run BUILD_FAIL=1 -- --no-pull)
check '--no-pull whose images can'"'"'t be built: fails, saying after Docker'"'"'s error what to do (doctor, then this again)' "1 1 1" \
  "$code $(grep -c "images didn't download or build" "$work/out") $(grep -c 'run this again: deploy/update.sh --no-pull' "$work/out")"
reset
code=$(run BACKUP_FAIL=1 -- --no-pull)
check '--no-pull whose backup fails: fails, still nothing for the page' "1 no" "$code $([ -e "$co/deploy/helper/public/update-status.json" ] && echo yes || echo no)"
reset
code=$(run)
check 'on the command line (no job): updated, nothing for the helper, the page told' "0 v1.0.1 no done" \
  "$code $(head_tag) $([ -e "$co/deploy/helper/state/update-$JOB.final" ] && echo yes || echo no) $(pub state)"
# ------------------------------------------------------------ no git checkout (a one-click image made from files)
reset
mv "$co/.git" "$co/.git-aside"
code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
mv "$co/.git-aside" "$co/.git"
check 'no git checkout: nothing changed, saying why in plain words (not the address, a key or the network), nothing built' "1 unchanged 1 0 0" \
  "$code $(final outcome) $(final message | grep -c 'no git checkout (a one-click image made from files, or files copied over)') $(final message | grep -c 'a key, or the network') $(grep -v '^count\|^back-up\|^backup' "$DOCKER_LOG" | grep -c build)"

# ------------------------------------------------------------ TURN's UDP port (0.9.19, part eleven)
turn_env() { sed -n 's/^LIVEKIT_TURN_UDP_PORT=//p' "$co/deploy/.env"; }
reset
printf 'COMPOSE_PROFILES=voice\n' >> "$co/deploy/.env"
code=$(run SS_UDP="3478 3479" -- )
check 'voice here, UDP 3478 and 3479 held by other programs: the update picks 3480 and says so' "0 3480 1" "$code $(turn_env) $(grep -c 'uses UDP 3480' "$work/out")"
sed -i '/^LIVEKIT_TURN_UDP_PORT=/d' "$co/deploy/.env"
reset
code=$(run SS_UDP="3478" LK_RUNNING=1 LK_HOLDS=1 -- )
check '…3478 held by this instance'"'"'s own LiveKit (TURN on UDP from before the setting): kept, nothing said' "0 3478 0" "$code $(turn_env) $(grep -c 'is taken by another program' "$work/out")"
sed -i '/^LIVEKIT_TURN_UDP_PORT=/d' "$co/deploy/.env"
reset
code=$(run SS_UDP="3478" LK_RUNNING=1 -- )
check '…held by another program while its LiveKit runs on other sockets: 3479' "0 3479" "$code $(turn_env)"
sed -i '/^LIVEKIT_TURN_UDP_PORT=/d' "$co/deploy/.env"
reset
code=$(run SS_UDP="$(seq -s ' ' 3478 3499)" SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check '…none of 3478 to 3499 free: the update goes back by itself at the voice step, saying what to set, nothing written' "1 v1.0.0 rolled-back voice 1 " \
  "$code $(head_tag) $(final outcome) $(final failed_step) $(grep -c 'set LIVEKIT_TURN_UDP_PORT in deploy/.env to a free one' "$work/out") $(turn_env)"
sed -i '/^COMPOSE_PROFILES=/d' "$co/deploy/.env"
# ------------------------------------------------------------ the network's range, whom LiveKit's TURN believes (0.10.0, K5)
printf 'ENABLED=no\n' > "$work/ufw-off.conf"
printf 'COMPOSE_PROFILES=voice\nLIVEKIT_TURN_UDP_PORT=3478\n' >> "$co/deploy/.env"
reset
code=$(run NET_RANGE=172.18.0.0/16 SLANDR_UFW_CONF="$work/ufw-off.conf" -- )
check 'voice here, the first update to 0.10.0: the network'"'"'s range written once the new version answers, LiveKit started again once to read it' \
  "0 v1.0.1 build 1.0.1;up 1.0.1;wait 1.0.1;livekit-up 1.0.1; LIVEKIT_PROXY_TRUSTED=172.18.0.0/16" "$code $(head_tag) $(calls) $(grep '^LIVEKIT_PROXY_TRUSTED=' "$co/deploy/.env")"
reset
code=$(run NET_RANGE=172.18.0.0/16 SLANDR_UFW_CONF="$work/ufw-off.conf" -- )
check '…the next update, the same range: LiveKit left alone' "0 build 1.0.1;up 1.0.1;wait 1.0.1;" "$code $(calls)"
reset
code=$(run NET_RANGE=172.18.0.0/16 SLANDR_UFW_CONF="$work/ufw-off.conf" -- --no-pull)
check '…--no-pull, the same range: LiveKit left alone' "0 0" "$code $(grep -c livekit-up "$DOCKER_LOG")"
sed -i '/^COMPOSE_PROFILES=/d; /^LIVEKIT_TURN_UDP_PORT=/d; /^LIVEKIT_PROXY_TRUSTED=/d' "$co/deploy/.env"
# ------------------------------------------------------------ Ctrl-C at the firewall's sudo prompt, after an update that
# worked (0.10.0, S95; L's read, N4): the reason said before sudo asks, and the page and the helper told it's done
mkdir -p "$work/fwbin"; printf 'ENABLED=yes\n' > "$work/ufw-on.conf"
printf '#!/bin/bash\n[ "$1" = status ] && { printf "Status: active\\n\\n172.17.0.1 7880,7883/tcp   ALLOW       Anywhere\\n"; exit 0; }\necho "ufw $*" >> "$STUB/ufw.log"\n' > "$work/fwbin/ufw"
# sudo: refuses without a password (-n); asked for one, it's Ctrl-C at its prompt (SIGINT to the terminal's foreground group)
printf '#!/bin/bash\n[ "$1" = -n ] && exit 1\necho asked >> "$STUB/sudo.log"\nkill -INT 0\nsleep 5\n' > "$work/fwbin/sudo"
chmod +x "$work/fwbin/ufw" "$work/fwbin/sudo"
cp "$co/deploy/.env" "$work/env.before-fw"
printf 'COMPOSE_PROFILES=voice\nLIVEKIT_TURN_UDP_PORT=3478\nLIVEKIT_PROXY_TRUSTED=172.18.0.0/16\nLIVEKIT_FIREWALL=open\n' >> "$co/deploy/.env"
reset
(cd "$co" && PATH="$work/fwbin:$PATH" script -qec "env RUNNING=1 NEW=1.0.1 SLANDR_UP_TIMEOUT=60 NET_RANGE=172.18.0.0/16 SLANDR_UFW_CONF=$work/ufw-on.conf bash deploy/update.sh" /dev/null) < /dev/null > "$work/out" 2>&1
check 'Ctrl-C at the firewall'"'"'s sudo prompt after an update that worked: on v1.0.1, the reason said before sudo asked, the page told done' \
  "v1.0.1 1 1 done" "$(head_tag) $(grep -c 'so sudo asks for your password. Ctrl-C skips it' "$work/out") $(wc -l < "$STUB/sudo.log" 2>/dev/null || echo 0) $(pub state)"
check '…said so, with what to run' 1 "$(grep -c 'Stopped after the update itself was done (Updated from 1.0.0 to 1.0.1. Slandr 1.0.1 is running.)' "$work/out")"
cp "$work/env.before-fw" "$co/deploy/.env"
reset
code=$(run SS_UDP="3478" -- )
check 'voice not run here (a LiveKit elsewhere, or none): no port picked, nothing said' "0  0" "$code $(turn_env) $(grep -c 'STUN server' "$work/out")"

# ------------------------------------------------------------ Redis's password (0.10.0, K5 S44)
# A deploy/.env from before it (0.9.21's has none): one made before any Compose call, said once, its mode kept
rpw() { sed -n 's/^REDIS_PASSWORD=//p' "$co/deploy/.env" | tail -n 1; }
made() { grep -c '^Made a password for Redis (REDIS_PASSWORD in deploy/.env)\.$' "$work/out"; }
reset
sed -i '/^REDIS_PASSWORD=/d' "$co/deploy/.env"; chmod 600 "$co/deploy/.env"
n0=$(wc -l < "$NOPW_LOG")
code=$(run -- --no-pull)
rp=$(rpw)
check 'deploy/.env without REDIS_PASSWORD (--no-pull): one made, 64 hex on one line, said once, before Compose'"'"'s first call, the file still 600' \
  "0 yes 1 1 0 600" "$code $([[ $rp =~ ^[0-9a-f]{64}$ ]] && echo yes) $(grep -c '^REDIS_PASSWORD=' "$co/deploy/.env") $(made) $(( $(wc -l < "$NOPW_LOG") - n0 )) $(stat -c %a "$co/deploy/.env")"
reset
code=$(run -- --no-pull)
check '…the next run: the same one kept, nothing said' "0 $rp 0" "$code $(rpw) $(made)"
reset
code=$(run -- )
check '…an update to the newest: the same one kept, nothing said' "0 v1.0.1 $rp 0" "$code $(head_tag) $(rpw) $(made)"
for empty in '' '""' "''"; do
  reset
  sed -i "s/^REDIS_PASSWORD=.*/REDIS_PASSWORD=$empty/" "$co/deploy/.env"
  code=$(run -- --no-pull)
  check "…its line emptied (REDIS_PASSWORD=$empty): a new one on that line, said once" "0 yes yes 1 1" \
    "$code $([[ $(rpw) =~ ^[0-9a-f]{64}$ ]] && echo yes) $([ "$(rpw)" != "$rp" ] && echo yes) $(grep -c '^REDIS_PASSWORD=' "$co/deploy/.env") $(made)"
done
# A deploy/.env edited by hand whose last line has no line break: the new line after it, the last setting intact
reset
sed -i '/^REDIS_PASSWORD=/d' "$co/deploy/.env"; last=$(tail -n 1 "$co/deploy/.env"); truncate -s -1 "$co/deploy/.env"
code=$(run -- --no-pull)
check '…the file not ending with a line break: its last setting intact, the password on a line of its own' "0 1 yes" \
  "$code $(grep -cxF "$last" "$co/deploy/.env") $([[ $(rpw) =~ ^[0-9a-f]{64}$ ]] && echo yes)"
# ------------------------------------------------------------ the video meter (0.10.0, K11)
# Its secret, from a deploy/.env from before it (0.9.21's, and next's before K11, have none): made before any Compose
# call, said once; then kept. Its image fetched with the others whenever voice runs here (it starts in the voice
# profile), and not with voice off
mpw() { sed -n 's/^VIDEO_METER_SECRET=//p' "$co/deploy/.env" | tail -n 1; }
mmade() { grep -c '^Made a secret for the video meter (VIDEO_METER_SECRET in deploy/.env)\.$' "$work/out"; }
pulled() { cat "$STUB/pulled" 2>/dev/null; }
reset
sed -i '/^VIDEO_METER_SECRET=/d' "$co/deploy/.env"; chmod 600 "$co/deploy/.env"
n0=$(grep -c '^meter: ' "$NOPW_LOG")
code=$(run -- --no-pull)
mp=$(mpw)
check 'deploy/.env without VIDEO_METER_SECRET (an update from 0.9.21 or from next before K11): one made, 64 hex on one line, said once, before Compose'"'"'s first call' \
  "0 yes 1 1 0" "$code $([[ $mp =~ ^[0-9a-f]{64}$ ]] && echo yes) $(grep -c '^VIDEO_METER_SECRET=' "$co/deploy/.env") $(mmade) $(( $(grep -c '^meter: ' "$NOPW_LOG") - n0 ))"
reset
code=$(run -- )
check '…an update to the newest: the same one kept, nothing said' "0 v1.0.1 $mp 0" "$code $(head_tag) $(mpw) $(mmade)"
# One shorter than the server takes (32 characters), set by hand from next's .env.example before K11 shipped: made
# again, said so, before Compose's first call; one of exactly 32 kept (0.10.0, K11, read round 4)
mremade() { grep -c '^Made a secret for the video meter again (VIDEO_METER_SECRET in deploy/.env): the one there was shorter than 32 characters, which the server refuses\.$' "$work/out"; }
reset
sed -i '/^VIDEO_METER_SECRET=/d' "$co/deploy/.env"; echo 'VIDEO_METER_SECRET=short-by-hand' >> "$co/deploy/.env"; chmod 600 "$co/deploy/.env"
n0=$(grep -c '^meter: ' "$NOPW_LOG")
code=$(run -- --no-pull)
mp=$(mpw)
check '…one under 32 characters already there: made again, 64 hex on one line, said once, before Compose'"'"'s first call' \
  "0 yes 1 1 0 0" "$code $([[ $mp =~ ^[0-9a-f]{64}$ ]] && echo yes) $(grep -c '^VIDEO_METER_SECRET=' "$co/deploy/.env") $(mremade) $(mmade) $(( $(grep -c '^meter: ' "$NOPW_LOG") - n0 ))"
# …measured as Compose reads it (read round 5): 30 characters and two spaces after (Compose drops them), and 20 with a
# comment after (Compose reads up to it): each made again, said so
for case in "30 characters and two spaces|VIDEO_METER_SECRET=$(printf 'a%.0s' {1..30})  " "20 characters and a comment|VIDEO_METER_SECRET=$(printf 'c%.0s' {1..20}) # mine, set by hand"; do
  label=${case%%|*} line=${case#*|}
  reset
  sed -i '/^VIDEO_METER_SECRET=/d' "$co/deploy/.env"; printf '%s\n' "$line" >> "$co/deploy/.env"; chmod 600 "$co/deploy/.env"
  n0=$(grep -c '^meter: ' "$NOPW_LOG")
  code=$(run -- --no-pull)
  check "…$label, under 32 as Compose reads it: made again, said once, before Compose's first call" \
    "0 yes 1 0" "$code $([[ $(mpw) =~ ^[0-9a-f]{64}$ ]] && echo yes) $(mremade) $(( $(grep -c '^meter: ' "$NOPW_LOG") - n0 ))"
done
reset
m32=$(printf 'm%.0s' {1..32})
sed -i '/^VIDEO_METER_SECRET=/d' "$co/deploy/.env"; echo "VIDEO_METER_SECRET=$m32" >> "$co/deploy/.env"; chmod 600 "$co/deploy/.env"
n1=$(wc -l < "$NOPW_LOG")
code=$(run -- --no-pull)
# (the stand-in docker notes every call without 64 hex characters there; this one is kept on purpose)
head -n "$n1" "$NOPW_LOG" > "$NOPW_LOG.k" && mv "$NOPW_LOG.k" "$NOPW_LOG"
check '…one of exactly 32 characters: kept, nothing said' "0 $m32 0 0" "$code $(mpw) $(mremade) $(mmade)"
sed -i '/^VIDEO_METER_SECRET=/d' "$co/deploy/.env"; echo "VIDEO_METER_SECRET=$mp" >> "$co/deploy/.env"
reset
sed -i '/^COMPOSE_PROFILES=/d' "$co/deploy/.env"; echo 'COMPOSE_PROFILES=voice' >> "$co/deploy/.env"
code=$(run -- )
check '…with voice here and the meter off (0.10.0 k11f): LiveKit'"'"'s image fetched, not the meter'"'"'s' "no yes" \
  "$(grep -qw meter <<< "$(pulled)" && echo yes || echo no) $(grep -qw livekit <<< "$(pulled)" && echo yes)"
reset
sed -i '/^VIDEO_METER=/d' "$co/deploy/.env"; echo 'VIDEO_METER=on' >> "$co/deploy/.env"
code=$(run -- )
check '…with voice here and the meter turned on: the meter'"'"'s image fetched with LiveKit'"'"'s' "yes yes" \
  "$(grep -qw meter <<< "$(pulled)" && echo yes) $(grep -qw livekit <<< "$(pulled)" && echo yes)"
reset
sed -i '/^COMPOSE_PROFILES=/d' "$co/deploy/.env"; echo 'COMPOSE_PROFILES=' >> "$co/deploy/.env"
code=$(run -- )
check '…with voice off: neither fetched' "no no" "$(grep -qw meter <<< "$(pulled)" && echo yes || echo no) $(grep -qw livekit <<< "$(pulled)" && echo yes || echo no)"
reset
sed -i '/^COMPOSE_PROFILES=/d' "$co/deploy/.env"; printf 'COMPOSE_PROFILES=meter\nLIVEKIT_URL=wss://lk.example.com\n' >> "$co/deploy/.env"
code=$(run -- )
check '…a LiveKit elsewhere with deploy/voice.sh meter on (the meter profile): the meter'"'"'s fetched, not LiveKit'"'"'s' "yes no" \
  "$(grep -qw meter <<< "$(pulled)" && echo yes || echo no) $(grep -qw livekit <<< "$(pulled)" && echo yes || echo no)"
sed -i '/^COMPOSE_PROFILES=/d; /^LIVEKIT_URL=/d; /^VIDEO_METER=/d' "$co/deploy/.env"; echo 'VIDEO_METER=off' >> "$co/deploy/.env"

# ------------------------------------------------------------ the video meter off unless turned on (0.10.0 k11f)
envv() { sed -n "s/^$1=//p" "$co/deploy/.env" | tail -n 1; }
rms() { [ -e "$STUB/meter-rm" ] && wc -l < "$STUB/meter-rm" || echo 0; }
# What the real Compose would start with this deploy/.env
starts() {
  [ -n "$REAL_DOCKER" ] || { echo 'no Compose'; return; }
  (cd "$co/deploy" && SLANDR_TAG=1.0.1 "$REAL_DOCKER" compose -f compose.yml --env-file .env config --services 2>/dev/null) | grep -qx "$1" && echo yes || echo no
}
meter_env() { sed -i '/^VIDEO_METER=/d; /^VIDEO_METER_ELSEWHERE=/d; /^COMPOSE_PROFILES=/d' "$co/deploy/.env"; printf '%s\n' "$@" >> "$co/deploy/.env"; }
reset; meter_env 'COMPOSE_PROFILES=voice'
code=$(run -- )
check 'from 0.9.21 with voice on (no VIDEO_METER): VIDEO_METER=off, the profiles as they were, any meter container removed, LiveKit started, the meter not' \
  "0 off voice 1 yes no" "$code $(envv VIDEO_METER) $(envv COMPOSE_PROFILES) $(rms) $(starts livekit) $(starts meter)"
reset
code=$(run -- )
check '…the next update: nothing more to do (no removal)' "0 off 0 no" "$code $(envv VIDEO_METER) $(rms) $(starts meter)"
reset; meter_env 'COMPOSE_PROFILES=caddy,voice' 'VIDEO_METER=' 'VIDEO_METER_ELSEWHERE='
code=$(run -- )
check 'from a 0.10.0 before k11f (the meter on with voice, as it was by default): off now, its old note gone, its container removed, not started' \
  "0 off caddy,voice 0 1 no" "$code $(envv VIDEO_METER) $(envv COMPOSE_PROFILES) $(grep -c '^VIDEO_METER_ELSEWHERE=' "$co/deploy/.env") $(rms) $(starts meter)"
reset; meter_env 'COMPOSE_PROFILES=caddy,voice' 'VIDEO_METER=off' 'VIDEO_METER_ELSEWHERE='
code=$(run -- )
check '…turned off there (its container idling): off, its container removed' "0 off 0 1 no" \
  "$code $(envv VIDEO_METER) $(grep -c '^VIDEO_METER_ELSEWHERE=' "$co/deploy/.env") $(rms) $(starts meter)"
reset; meter_env 'COMPOSE_PROFILES=caddy,voice' 'VIDEO_METER=on' 'VIDEO_METER_ELSEWHERE='
code=$(run -- )
check '…turned on there (deploy/voice.sh meter on): it stays on, with its own profile now, started, not removed' \
  "0 on caddy,voice,meter 0 yes" "$code $(envv VIDEO_METER) $(envv COMPOSE_PROFILES) $(rms) $(starts meter)"
reset
code=$(run -- )
check '…and through the next update' "0 on caddy,voice,meter 0 yes" "$code $(envv VIDEO_METER) $(envv COMPOSE_PROFILES) $(rms) $(starts meter)"
meter_env 'COMPOSE_PROFILES=' 'VIDEO_METER=off'

# ------------------------------------------------------------ Slandr's LiveKit across a version bump (0.10.0 k11f)
# Compose makes a container again when its service's configuration hash or its image changes: LiveKit's must be the
# same for Slandr 1.0.0 and 1.0.1 (its image tagged by its own version, docker/livekit/TAG), the server's must differ
lkhash() { (cd "$co/deploy" && SLANDR_TAG=$1 COMPOSE_PROFILES=voice "$REAL_DOCKER" compose -f compose.yml --env-file .env config --hash "$2" 2>/dev/null | awk '{ print $2 }'); }
lkimage() { (cd "$co/deploy" && SLANDR_TAG=$1 COMPOSE_PROFILES=voice "$REAL_DOCKER" compose -f compose.yml --env-file .env config --images 2>/dev/null | grep '/slandr-livekit:'); }
if [ -n "$REAL_DOCKER" ]; then
  h0=$(lkhash 1.0.0 livekit); h1=$(lkhash 1.0.1 livekit); s0=$(lkhash 1.0.0 server); s1=$(lkhash 1.0.1 server)
  check 'a version bump with the same LiveKit: LiveKit'"'"'s configuration and image the same (its container left alone), the server'"'"'s not' \
    "yes yes yes $(sed -n 's/^tag=//p' "$repo/docker/livekit/TAG")" \
    "$([ -n "$h0" ] && [ "$h0" = "$h1" ] && echo yes) $([ -n "$s0" ] && [ "$s0" != "$s1" ] && echo yes) $([ "$(lkimage 1.0.0)" = "$(lkimage 1.0.1)" ] && echo yes) $(lkimage 1.0.1 | sed 's|.*/slandr-livekit:||')"
fi
reset; meter_env 'COMPOSE_PROFILES=voice' 'VIDEO_METER=off'
code=$(run LK_IMAGE=1 -- )
check '…built here with LiveKit'"'"'s tag here already: everything built but LiveKit, said' "0 build-some server web backup video 1" \
  "$code $(grep '^build' "$DOCKER_LOG" | head -n 1) $(grep -c "^Slandr's LiveKit $(sed -n 's/^tag=//p' "$repo/docker/livekit/TAG") is on this machine already, so it isn't built again" "$work/out")"
reset
code=$(run -- )
check '…without it: everything built, LiveKit too, nothing said of it' "0 build 1.0.1 0" "$code $(grep '^build' "$DOCKER_LOG" | head -n 1) $(grep -c "^Slandr's LiveKit .* isn't built again" "$work/out")"
reset; meter_env 'COMPOSE_PROFILES=voice' 'VIDEO_METER=off' 'SLANDR_BUILD=always'
code=$(run LK_IMAGE=1 -- )
check '…with SLANDR_BUILD=always and its tag here already: everything built, LiveKit too' "0 build 1.0.1 0" "$code $(grep '^build' "$DOCKER_LOG" | head -n 1) $(grep -c "^Slandr's LiveKit .* isn't built again" "$work/out")"
sed -i '/^SLANDR_BUILD=always$/d' "$co/deploy/.env"
meter_env 'COMPOSE_PROFILES=' 'VIDEO_METER=off'

# ------------------------------------------------------------ Slandr's own database role (0.10.0, S92)
# The first update from a deploy/.env without one (0.9.21's): Postgres started, the role made with a fresh password on
# standard input before the new server starts, then written to deploy/.env and said once; the server's start reads it
# from there (nothing set over it); later runs give the same one again, saying nothing
appv() { sed -n "s/^$1=//p" "$co/deploy/.env" | tail -n 1; }
role_made() { grep -c "^Made slandr_app, the database role Slandr's server now connects as" "$work/out"; }
role_kept() { grep -c "^! Slandr's own database role couldn't be set up, so its server connects as Postgres's superuser this time" "$work/out"; }
reset
sed -i '/^POSTGRES_APP_/d' "$co/deploy/.env"
code=$(run -- )
apw=$(appv POSTGRES_APP_PASSWORD)
check 'the first update to 0.10.0: Postgres up, the role made before the new server, then slandr_app and a 64-hex password of its own in deploy/.env, said once' \
  "0 v1.0.1 up slandr_app yes yes 1 1 unset|unset" \
  "$code $(head_tag) $(cat "$STUB/pg-up") $(appv POSTGRES_APP_USER) $([[ $apw =~ ^[0-9a-f]{64}$ ]] && echo yes) $([ "$(cut -d' ' -f2 "$STUB/role-calls")" = "$apw" ] && [ "$apw" != "$(appv POSTGRES_PASSWORD)" ] && echo yes) $(wc -l < "$STUB/role-calls") $(role_made) $(cat "$STUB/up-env")"
check '…its password in no command'"'"'s arguments' 0 "$(grep -cF "$apw" "$DOCKER_LOG")"
reset
code=$(run -- )
check '…the next update: the same role and password given again, nothing written or said' "0 slandr_app $apw 1 0 0 1 unset|unset" \
  "$code $(appv POSTGRES_APP_USER) $(appv POSTGRES_APP_PASSWORD) $(grep -c '^POSTGRES_APP_PASSWORD=' "$co/deploy/.env") $(role_made) $(role_kept) $(wc -l < "$STUB/role-calls") $(cat "$STUB/up-env")"
reset
code=$(run -- --no-pull)
check '…--no-pull (start_slandr): the same, before Compose starts everything' "0 slandr_app $apw 1 0 unset|unset" \
  "$code $(appv POSTGRES_APP_USER) $(appv POSTGRES_APP_PASSWORD) $(wc -l < "$STUB/role-calls") $(role_made) $(cat "$STUB/up-env")"
# Refused with the role there (a lock held on its row, which slandr_app itself can hold: Codex F8 C-BLOCKER 2): the
# update goes on, its server as slandr_app with the password deploy/.env has, never the superuser; said with why, and
# SLANDR_DB_ROLE_STEP=failed for Health, kept in deploy/.env (read F8 round 2 S2); deploy/.env's role and password as they were
role_failed() { grep -c "^! Slandr's own database role couldn't be checked, so its server connects as slandr_app with the password it had" "$work/out"; }
reset
code=$(run ROLE_FAIL=1 -- )
check '…refused, with the role there and in deploy/.env: updated all the same, the server as slandr_app with its password, never the superuser, said with why, Health told, deploy/.env unchanged' \
  "0 v1.0.1 1 0 1 0 slandr_app|unset failed slandr_app $apw" \
  "$code $(head_tag) $(role_failed) $(role_kept) $(grep -c 'lock timeout' "$work/out") $(role_made) $(cat "$STUB/up-env") $(cat "$STUB/up-step") $(appv POSTGRES_APP_USER) $(appv POSTGRES_APP_PASSWORD)"
reset
code=$(run ROLE_FAIL=1 -- --no-pull)
check '…the same through start_slandr (--no-pull)' "0 1 0 slandr_app|unset failed" "$code $(role_failed) $(role_kept) $(cat "$STUB/up-env") $(cat "$STUB/up-step")"
# (read F8 round 2 S2) What Compose itself gives the server from deploy/.env alone, with no shell variable: as the host
# helper's `docker compose -f compose.yml up -d` (an Instance admin change) and rotate-secret's make it again. The real
# Compose reads the repository's compose.yml (config only: nothing is started)
compose_step() {
  local d="$work/compose-step"
  rm -rf "$d"; mkdir -p "$d"; cp "$repo/deploy/compose.yml" "$co/deploy/.env" "$d/"
  (cd "$d" && env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$HOME" docker compose -f compose.yml config --format json 2> "$work/compose-step.err") |
    python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["server"]["environment"].get("SLANDR_DB_ROLE_STEP") or "empty")' 2> /dev/null || echo "no-compose"
}
step_line() { grep -c '^SLANDR_DB_ROLE_STEP=' "$co/deploy/.env"; }
check '…the step kept in deploy/.env, once: a later recreate by Compose alone (the host helper, rotate-secret) passes "failed" on, so Health still says it' \
  "1 failed failed" "$(step_line) $(appv SLANDR_DB_ROLE_STEP) $(compose_step)"
reset
code=$(run -- --no-pull)
check '…and the next step that succeeds removes it: nothing for Health, from the step or from Compose alone' "0 0 empty" "$code $(step_line) $(compose_step)"
# Its password in deploy/.env but the role not there yet (a new install: setup.sh writes the password first): refused,
# the superuser this time, as for the first update
reset
code=$(run ROLE_FAIL=1 ROLE_THERE=no -- )
check '…refused, the password in deploy/.env but the role not made yet: the superuser this time, said, Health told (and kept in deploy/.env for Compose alone)' \
  "0 1 0 | superuser $apw superuser" "$code $(role_kept) $(role_failed) $(cat "$STUB/up-env") $(cat "$STUB/up-step") $(appv POSTGRES_APP_PASSWORD) $(compose_step)"
reset
sed -i '/^POSTGRES_APP_/d' "$co/deploy/.env"
code=$(run ROLE_FAIL=1 -- )
check '…refused the first time: nothing written to deploy/.env (the next run tries again with a new one), the server as the superuser, Health told' \
  "0 1 0 | superuser" "$code $(role_kept) $(grep -c '^POSTGRES_APP_' "$co/deploy/.env") $(cat "$STUB/up-env") $(cat "$STUB/up-step")"
reset
code=$(run -- )
check '…and the next run makes it' "0 1 yes" "$code $(role_made) $([[ $(appv POSTGRES_APP_PASSWORD) =~ ^[0-9a-f]{64}$ ]] && echo yes)"
# Values that can't be used: a role named as the superuser, a password with characters a URL or psql would read
# otherwise: refused before Postgres is asked, the superuser this time
for bad in 'POSTGRES_APP_USER=slandr' 'POSTGRES_APP_PASSWORD=short' "POSTGRES_APP_PASSWORD=has'quote-and-more-than-16"; do
  reset
  sed -i "s/^${bad%%=*}=.*/$bad/" "$co/deploy/.env"
  code=$(run -- --no-pull)
  check "…$bad in deploy/.env: Postgres not asked, the superuser this time, said" "0 0 1 |" \
    "$code $( [ -e "$STUB/role-calls" ] && wc -l < "$STUB/role-calls" || echo 0) $(role_kept) $(cat "$STUB/up-env")"
  sed -i "s/^${bad%%=*}=.*/${bad%%=*}=$([ "${bad%%=*}" = POSTGRES_APP_USER ] && echo slandr_app || echo "$apw")/" "$co/deploy/.env"
done

# ------------------------------------------------------------ the server's memory limit (0.10.2): SERVER_MEMORY
# One that isn't a whole number with m or g, or is under 512m, is refused first, in one sentence naming the setting and
# how to write it: by --no-pull (how the setting is applied) and by an update before its backup and its fetch, with no call to
# Docker that builds, starts or stops anything (calls: the stand-in's log of them, empty); and by the new version's copy
# after a checkout made by a release that didn't ask, where only the checkout goes back. Every way Compose reads the
# line counts (export, spaces, "NAME: value", quotes, the last of several, this shell's own variable).
memenv() { sed -i '/SERVER_MEMORY/d' "$co/deploy/.env"; [ $# -eq 0 ] || printf '%s\n' "$@" >> "$co/deploy/.env"; }
said() { grep -cE "^(Error: )?(Nothing changed: )?SERVER_MEMORY in (deploy/\\.env|this shell's environment \\(which comes before deploy/\\.env's\\)) (isn't a size Slandr takes: write a number with m or g, at least 512m|is [0-9]+[mMgG], and the server needs at least 512m: write a number with m or g) \\(for example 768m or 1g\\), or (take the line out for 768m|unset it)\\.\$" "$work/out"; }
backed() { [ -d "$co/deploy/backups" ] && echo yes || echo no; }
for line in 'SERVER_MEMORY=abc' 'SERVER_MEMORY=1 g' 'SERVER_MEMORY=64m' 'SERVER_MEMORY=0' 'SERVER_MEMORY=-1g' 'SERVER_MEMORY=768' 'SERVER_MEMORY=1gb' \
  'SERVER_MEMORY=511m' 'SERVER_MEMORY=1.5g' 'SERVER_MEMORY=1073741824' 'SERVER_MEMORY=99999999999999999999g' 'SERVER_MEMORY=0g' 'SERVER_MEMORY="64m"' \
  'SERVER_MEMORY= # no size' 'SERVER_MEMORY=1g#raised' 'export SERVER_MEMORY=64m' '  SERVER_MEMORY=64m' 'SERVER_MEMORY = 64m' 'SERVER_MEMORY: 64m' \
  $'SERVER_MEMORY=1g\nSERVER_MEMORY=abc' $'SERVER_MEMORY=1g\nexport SERVER_MEMORY=64m' $'SERVER_MEMORY=1g\t# a tab before it (read N1)'; do
  shown=${line//$'\n'/, then }; shown=${shown//$'\t'/<tab>}
  reset; memenv "$line"
  code=$(run -- --no-pull)
  check "deploy/.env has [$shown]: --no-pull refuses in one sentence, with no backup and nothing built, started or stopped" "1 1 no  0" \
    "$code $(said) $(backed) $(calls) $(grep -c unexpected "$DOCKER_LOG")"
  reset
  code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
  check "…an update: nothing changed, still v1.0.0, no backup, nothing fetched, built, started or stopped; the helper told why" "1 v1.0.0 failed unchanged 1 1 no " \
    "$code $(head_tag) $(final state) $(final outcome) $(said) $(final message | grep -c '^Nothing changed: SERVER_MEMORY in deploy/.env ') $(backed) $(calls)"
done
reset; memenv 'SERVER_MEMORY=1g'
code=$(run SERVER_MEMORY=64m -- --no-pull)
check 'SERVER_MEMORY=64m in the shell (which Compose reads before deploy/.env'"'"'s 1g): refused, naming the shell' "1 1 1 " \
  "$code $(said) $(grep -c "in this shell's environment" "$work/out") $(calls)"
# From a release whose update.sh didn't ask (0.10.1 and older): its checkout is made, and the new version's copy refuses
reset; memenv 'SERVER_MEMORY=64m'
g -C "$co" checkout -q v1.0.1
code=$(run SLANDR_HELPER_JOB=$JOB -- --after-checkout 1.0.0)
check 'after a checkout by a release that didn'"'"'t ask (--after-checkout): the checkout goes back to v1.0.0, nothing built, started or stopped, not even the version before' \
  "1 v1.0.0 failed unchanged settings 1 " "$code $(head_tag) $(final state) $(final outcome) $(final failed_step) $(said) $(calls)"
check '…the page told it went back, and the log says the size it read' "rolled-back 1" "$(pub state) $(grep -c '^Nothing changed: SERVER_MEMORY in deploy/.env is 64m, and the server needs at least 512m' "$work/out")"
# restore.sh asks before it stops anything (its start at the end would refuse too late)
reset; memenv 'SERVER_MEMORY=abc'
mkdir -p "$work/bk" && : > "$work/bk/database.dump"
(cd "$co" && bash deploy/restore.sh "$work/bk") < /dev/null > "$work/out" 2>&1; code=$?
check 'restore.sh with SERVER_MEMORY=abc: refused before its question, nothing stopped' "1 1 0 " "$code $(said) $(grep -c 'This replaces everything' "$work/out") $(calls)"
# The scripts' shared start (lib.sh, start_slandr: setup, restore, voice.sh) refuses by itself, before its first call to Docker
reset; memenv 'SERVER_MEMORY=64m'
check 'start_slandr with SERVER_MEMORY=64m: an error naming the setting, and nothing asked of Docker' \
  "Error: SERVER_MEMORY in deploy/.env is 64m, and the server needs at least 512m: write a number with m or g (for example 768m or 1g), or take the line out for 768m.|rc=1|" \
  "$( (cd "$co/deploy" && bash -c 'source ./lib.sh; start_slandr || echo "rc=$?"') 2>&1 < /dev/null | paste -sd'|')|$(tr '\n' ';' < "$DOCKER_LOG")"
# What is taken: no line, an empty one, and sizes of 512m and up, however Compose reads them
for line in '' 'SERVER_MEMORY=' 'SERVER_MEMORY=768m' 'SERVER_MEMORY=1g' 'SERVER_MEMORY=1536M' 'SERVER_MEMORY=2G' 'SERVER_MEMORY=512m' 'SERVER_MEMORY=1g # raised 2026-12-01' \
  'SERVER_MEMORY="1g"' "SERVER_MEMORY='2g'" 'SERVER_MEMORY= 1g' 'export SERVER_MEMORY=1g' $'SERVER_MEMORY=abc\nSERVER_MEMORY=1g' '# SERVER_MEMORY=abc' 'SERVER_MEMORY_NOTE=abc' \
  $'SERVER_MEMORY=1g\t # a tab, then the space that makes it a comment'; do
  shown=${line//$'\n'/, then }; shown=${shown//$'\t'/<tab>}
  reset; memenv; [ -z "$line" ] || memenv "$line"
  code=$(run -- --no-pull)
  check "deploy/.env has [${shown:-no SERVER_MEMORY line}]: --no-pull takes it and starts" "0 0 1" "$code $(said) $(grep -c "^Slandr 1.0.0 is running\\.\$" "$work/out")"
done
reset; memenv 'SERVER_MEMORY=1536m'
code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'SERVER_MEMORY=1536m: an update goes through as any other' "0 v1.0.1 done updated 0" "$code $(head_tag) $(final state) $(final outcome) $(said)"
reset; memenv 'SERVER_MEMORY=abc'
code=$(run SERVER_MEMORY= -- --no-pull)
check 'SERVER_MEMORY emptied in the shell over a bad line in deploy/.env (Compose then uses 768m): taken' "0 0" "$code $(said)"
# doctor: a ✗ naming the setting (the function it asks, in doctor's form for people and for the helper)
doctor_says() { (cd "$co/deploy" && bash -c 'source ./lib.sh; '"$1"'; why=$(server_memory_refusal); if [ -z "$why" ]; then echo fine; else bad "$why" || echo "rc=1"; fi') 2>&1 < /dev/null | paste -sd'|'; }
memenv 'SERVER_MEMORY=64m'
check 'doctor'"'"'s line for SERVER_MEMORY=64m: a ✗ naming the setting and how to write it' \
  "✗ SERVER_MEMORY in deploy/.env is 64m, and the server needs at least 512m: write a number with m or g (for example 768m or 1g), or take the line out for 768m.|rc=1" "$(doctor_says :)"
check '…for the helper (kv): level=bad' 1 "$(doctor_says 'export SLANDR_FORMAT=kv SLANDR_AREA=machine' | grep -c '^level=bad area=machine text=SERVER_MEMORY in deploy/.env is 64m')"
check '…and deploy/slandr doctor asks it' 1 "$(grep -c 'why=$(server_memory_refusal)' "$co/deploy/slandr")"
memenv 'SERVER_MEMORY=1g'
check '…nothing for a good one' fine "$(doctor_says :)"
memenv

# ------------------------------------------------------------ Docker's version (1.0.0): 28 or newer
# Older than 28 is refused as SERVER_MEMORY is: by --no-pull, by an update before its backup and its fetch, by the new
# version's copy after a checkout made by a release that didn't know the floor (0.10.2's), by restore.sh, by the shared
# start and by every Compose call that makes a container; never by one that doesn't (restart, exec, ps, logs, stop, down)
dsaid() { grep -cE "^(Error: )?(Nothing changed: )?Docker ${1:-27\.5\.1} is on this machine, and from 1\.0\.0 Slandr needs Docker 28 or newer: it keeps the machine itself off Postgres and Redis's network and the tunnel's with a setting older Docker refuses or ignores\. Update Docker first: .+\. Docker restarts as it updates, and Slandr's containers with it\.( Then update again\.)?\$" "$work/out"; }
envsum() { sha256sum < "$co/deploy/.env" | cut -c1-16; }
reset; before=$(envsum)
code=$(run DOCKER_VERSION=27.5.1 -- --no-pull)
check 'Docker 27.5.1: --no-pull refuses in one sentence, deploy/.env as it was, no backup, nothing built, started or stopped' "1 1 $before no  0" \
  "$code $(dsaid) $(envsum) $(backed) $(calls) $(grep -c unexpected "$DOCKER_LOG")"
reset
code=$(run DOCKER_VERSION=27.5.1 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check '…an update: nothing changed, still v1.0.0, no backup, nothing fetched, built, started or stopped; the helper told why, ending "Then update again."' "1 v1.0.0 failed unchanged 1 1 no " \
  "$code $(head_tag) $(final state) $(final outcome) $(dsaid) $(final message | grep -c "^Nothing changed: Docker 27.5.1 is on this machine.* Then update again\.\$") $(backed) $(calls)"
for v in 26.1.5+dfsg1 20.10.24+dfsg1; do
  reset
  code=$(run DOCKER_VERSION=$v -- --no-pull)
  check "…Docker $v (a distribution's): refused the same, naming it" "1 1 " "$code $(dsaid "$(sed 's/[.+]/\\&/g' <<<"$v")") $(calls)"
done
# From a release whose update.sh didn't know the floor (0.10.2): its backup made and its checkout too, the new copy refuses
reset
g -C "$co" checkout -q v1.0.1
code=$(run DOCKER_VERSION=27.5.1 SLANDR_HELPER_JOB=$JOB -- --after-checkout 1.0.0)
check 'Docker 27.5.1 after a checkout by a release that didn'"'"'t know the floor (--after-checkout): the checkout goes back to v1.0.0, nothing built, started or stopped, not even the version before' \
  "1 v1.0.0 failed unchanged settings 1 " "$code $(head_tag) $(final state) $(final outcome) $(final failed_step) $(dsaid) $(calls)"
check '…the page told it went back' rolled-back "$(pub state)"
# restore.sh asks before anything (deploy/.env's secrets included)
reset; before=$(envsum)
(cd "$co" && DOCKER_VERSION=27.5.1 bash deploy/restore.sh "$work/bk") < /dev/null > "$work/out" 2>&1; code=$?
check 'restore.sh on Docker 27.5.1: refused before its question, deploy/.env as it was, nothing stopped' "1 1 0 $before " "$code $(dsaid) $(grep -c 'This replaces everything' "$work/out") $(envsum) $(calls)"
# The shared start, and the Compose wrapper: what makes a container refuses; what doesn't goes through
reset
check 'start_slandr on Docker 27.5.1: an error naming it, and nothing asked of Docker but its version' "1|rc=1|" \
  "$( (cd "$co/deploy" && DOCKER_VERSION=27.5.1 bash -c 'source ./lib.sh; start_slandr || echo "rc=$?"') 2>&1 < /dev/null | grep -c '^Error: Docker 27.5.1 is on this machine')|$( (cd "$co/deploy" && DOCKER_VERSION=27.5.1 bash -c 'source ./lib.sh; start_slandr || echo "rc=$?"') 2>/dev/null < /dev/null)|$(tr '\n' ';' < "$DOCKER_LOG")"
wrapped=''
for c in 'up -d' 'create server' 'run --rm server true'; do
  reset
  out=$( (cd "$co/deploy" && DOCKER_VERSION=27.5.1 bash -c 'source ./lib.sh; compose '"$c"' || echo "rc=$?"') 2>&1 < /dev/null)
  [[ $out == *'Error: Docker 27.5.1 is on this machine'*rc=1 ]] && [ ! -s "$DOCKER_LOG" ] || wrapped+="$c: $out; "
done
check '…Compose'"'"'s up, create and run (lib.sh'"'"'s compose): refused, Compose not called' "" "$wrapped"
wrapped=''
for c in restart ps logs stop down 'exec -T server true'; do
  reset
  out=$( (cd "$co/deploy" && DOCKER_VERSION=27.5.1 bash -c 'source ./lib.sh; compose '"$c"'') 2>&1 < /dev/null)
  grep -q "compose -f compose.yml $c" "$DOCKER_LOG" && [[ $out != *'needs Docker 28'* ]] || wrapped+="$c: $out; "
done
check '…restart, ps, logs, stop, down and exec: never asked, so backups, logs, status and doctor work on any Docker' "" "$wrapped"
reset; before=$(envsum)
for s in 'voice.sh on' 'voice.sh memory 1g' 'tunnel.sh on' 'tunnel.sh off' 'slandr rotate-secret --yes'; do
  out=$( (cd "$co" && DOCKER_VERSION=27.5.1 bash deploy/$s) 2>&1 < /dev/null; echo "rc=$?")
  [[ $out == 'Error: Nothing changed: Docker 27.5.1 is on this machine'*rc=1 ]] || wrapped+="$s: $out; "
done
check '…voice.sh, tunnel.sh and rotate-secret: refused before deploy/.env is written, nothing asked of Docker but its version' "|$before|" "$wrapped|$(envsum)|$(calls)"
# What goes on: 28 and newer, a pre-release of 28, a development build, a Docker that doesn't say
for v in 28.0.0 28.0.0-rc.1 29.1.3 100.0.0 0.0.0-20250101000000-abcdef0 none; do
  reset
  [ "$v" = none ] && dv= || dv=$v
  code=$(run DOCKER_VERSION="$dv" -- --no-pull)
  check "Docker ${v}: --no-pull takes it and starts" "0 0 1" "$code $(grep -c 'needs Docker 28' "$work/out") $(grep -c "^Slandr 1.0.0 is running\\.\$" "$work/out")"
done
reset
code=$(run DOCKER_VERSION=28.0.0 SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'Docker 28.0.0: an update goes through as any other' "0 v1.0.1 done updated 0" "$code $(head_tag) $(final state) $(final outcome) $(grep -c 'needs Docker 28' "$work/out")"

# ------------------------------------------------------------ SOCKET_CONNECTS_PER_MINUTE (0.10.2, connect-flood round 4)
# The server and Slandr's nginx stop at start on anything but a whole number from 1 to 1000000 written plainly (0.10.1
# took 2000000, 1e3 and 0120): refused first, as SERVER_MEMORY is, by --no-pull, by an update before its backup and
# fetch, and by the new version's copy after a release that didn't ask made the checkout. No line, an empty one and a
# good number go on.
scenv() { sed -i '/SOCKET_CONNECTS_PER_MINUTE/d' "$co/deploy/.env"; [ $# -eq 0 ] || printf '%s\n' "$@" >> "$co/deploy/.env"; }
scsaid() { grep -cE "^(Error: )?(Nothing changed: )?SOCKET_CONNECTS_PER_MINUTE in (deploy/\\.env|this shell's environment \\(which comes before deploy/\\.env's\\)) is \".*\", and from 0\\.10\\.2 the server and the web container stop at start on anything but a whole number from 1 to 1000000, written plainly \\(600, not 0600, 6e2 or 600\\.0\\): write one, or (take the line out for 120|unset it)\\.\$" "$work/out"; }
for line in 'SOCKET_CONNECTS_PER_MINUTE=2000000' 'SOCKET_CONNECTS_PER_MINUTE=1000001' 'SOCKET_CONNECTS_PER_MINUTE=1e3' 'SOCKET_CONNECTS_PER_MINUTE=0120' \
  'SOCKET_CONNECTS_PER_MINUTE=0' 'SOCKET_CONNECTS_PER_MINUTE=-5' 'SOCKET_CONNECTS_PER_MINUTE=600.0' 'SOCKET_CONNECTS_PER_MINUTE=abc' 'SOCKET_CONNECTS_PER_MINUTE=1 000' \
  'export SOCKET_CONNECTS_PER_MINUTE="1e3"' $'SOCKET_CONNECTS_PER_MINUTE=600\nSOCKET_CONNECTS_PER_MINUTE=10000000'; do
  shown=${line//$'\n'/, then }
  reset; scenv "$line"
  code=$(run -- --no-pull)
  check "deploy/.env has [$shown]: --no-pull refuses in one sentence, with no backup and nothing built, started or stopped" "1 1 no " \
    "$code $(scsaid) $(backed) $(calls)"
done
reset; scenv 'SOCKET_CONNECTS_PER_MINUTE=2000000'
code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check "…an update with 2000000: nothing changed, still v1.0.0, no backup, nothing fetched, built, started or stopped; the helper told why" "1 v1.0.0 failed unchanged 1 1 no " \
  "$code $(head_tag) $(final state) $(final outcome) $(scsaid) $(final message | grep -c '^Nothing changed: SOCKET_CONNECTS_PER_MINUTE in deploy/.env is \"2000000\"') $(backed) $(calls)"
reset; scenv 'SOCKET_CONNECTS_PER_MINUTE=600'
code=$(run SOCKET_CONNECTS_PER_MINUTE=1e3 -- --no-pull)
check 'SOCKET_CONNECTS_PER_MINUTE=1e3 in the shell (which Compose reads before deploy/.env'"'"'s 600): refused, naming the shell' "1 1 1 " \
  "$code $(scsaid) $(grep -c "in this shell's environment" "$work/out") $(calls)"
# From a release whose update.sh didn't ask (0.10.1): its checkout is made, and the new version's copy refuses
reset; scenv 'SOCKET_CONNECTS_PER_MINUTE=10000000'
g -C "$co" checkout -q v1.0.1
code=$(run SLANDR_HELPER_JOB=$JOB -- --after-checkout 1.0.0)
check 'SOCKET_CONNECTS_PER_MINUTE=10000000 after a checkout by a release that didn'"'"'t ask: the checkout goes back to v1.0.0, nothing built, started or stopped' \
  "1 v1.0.0 failed unchanged settings 1 " "$code $(head_tag) $(final state) $(final outcome) $(final failed_step) $(scsaid) $(calls)"
# What goes on: no line, an empty one, and whole numbers from 1 to 1000000, however Compose reads them
for line in '' 'SOCKET_CONNECTS_PER_MINUTE=' 'SOCKET_CONNECTS_PER_MINUTE=120' 'SOCKET_CONNECTS_PER_MINUTE=1' 'SOCKET_CONNECTS_PER_MINUTE=600' \
  'SOCKET_CONNECTS_PER_MINUTE=1000000' 'SOCKET_CONNECTS_PER_MINUTE="600"' 'SOCKET_CONNECTS_PER_MINUTE=600 # the campus' 'export SOCKET_CONNECTS_PER_MINUTE=600' \
  $'SOCKET_CONNECTS_PER_MINUTE=1e3\nSOCKET_CONNECTS_PER_MINUTE=600' '# SOCKET_CONNECTS_PER_MINUTE=1e3'; do
  shown=${line//$'\n'/, then }
  reset; scenv; [ -z "$line" ] || scenv "$line"
  code=$(run -- --no-pull)
  check "deploy/.env has [${shown:-no SOCKET_CONNECTS_PER_MINUTE line}]: --no-pull takes it and starts" "0 0 1" "$code $(scsaid) $(grep -c "^Slandr 1.0.0 is running\\.\$" "$work/out")"
done
reset; scenv 'SOCKET_CONNECTS_PER_MINUTE=600'
code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'SOCKET_CONNECTS_PER_MINUTE=600: an update goes through as any other' "0 v1.0.1 done updated 0" "$code $(head_tag) $(final state) $(final outcome) $(scsaid)"
scenv

# deploy/compose.yml changed here (read S2: 0.10.1's Health said to raise the server's mem_limit in it), and the release
# changes it too: the checkout stops, nothing changed, and the message says what to do instead. Another file changed
# keeps the message it had
(cd "$co" && g checkout -q v1.0.1 && printf '# 1.0.2\n' >> deploy/compose.yml && version 1.0.2 && g commit -qam 1.0.2 && g tag v1.0.2) > /dev/null 2>&1
reset
sed -i 's/mem_limit: \${SERVER_MEMORY:-768m}/mem_limit: 1g/' "$co/deploy/compose.yml"
code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check 'an update over a deploy/compose.yml raised by hand: stopped at the checkout, nothing changed, still v1.0.0, saying to put SERVER_MEMORY in deploy/.env and check the file out, the change left as it was' \
  "1 v1.0.0 failed unchanged checkout 1 kept 0" "$code $(head_tag) $(final state) $(final outcome) $(final step) $(final message | grep -c "^Nothing changed: v1.0.2 couldn't be checked out, because deploy/compose.yml was changed here and each update replaces it\. If that was to raise the server's memory (mem_limit), put the size in deploy/.env instead (SERVER_MEMORY=1g, say), run git checkout deploy/compose.yml, then update again") $(g -C "$co" diff --quiet -- deploy/compose.yml && echo clean || echo kept) $(calls | tr ';' '\n' | grep -cE '^(build|up|wait|stop|start|back-up|pull)')"
g -C "$co" checkout -q -- deploy/compose.yml
reset
printf '{ "changed": "here" }\n' > "$co/package.json"
code=$(run SLANDR_HELPER_JOB=$JOB -- --helper-job $JOB)
check '…another file changed (package.json, which the release changes too): the message as before' "1 v1.0.0 unchanged 1" \
  "$code $(head_tag) $(final outcome) $(final message | grep -c "^Nothing changed: v1.0.2 couldn't be checked out (files changed here: git status says which)\.\$")"
g -C "$co" checkout -q -- package.json
g -C "$co" tag -d v1.0.2 > /dev/null

# Going back to a release before 0.10.0 ignores the line (its compose.yml doesn't name it); and every scenario above,
# updates, going back and failures included, made its Compose calls with the password in deploy/.env
check 'no Compose call in any scenario without Redis'"'"'s password in deploy/.env' 0 "$(wc -l < "$NOPW_LOG")"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
