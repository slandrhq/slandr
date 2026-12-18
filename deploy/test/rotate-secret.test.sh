#!/usr/bin/env bash
# deploy/slandr rotate-secret (0.10.0, S97), on a copy of deploy/ with a stand-in for docker, so nothing real is
# touched: away from a keyboard it asks for --yes and changes nothing; with it, a new BETTER_AUTH_SECRET (64 hex) and
# the old one first in BETTER_AUTH_PREVIOUS_SECRETS, written exactly (a base64 secret's / + = too), deploy/.env's mode
# kept, the server recreated (up, not restart: a restart keeps the old environment), and the wait for the server's
# count of values still under an earlier secret; a second rotation keeps both earlier ones; --finish refuses while the
# count isn't 0 or the server can't say, and otherwise empties the list and recreates the server; a secret the list
# can't carry (a comma) is refused with nothing changed.
#   bash deploy/test/rotate-secret.test.sh            (CI; ROTATE_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${ROTATE_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-rotate.XXXXXX") || { echo "rotate-secret.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
d="$work/deploy"
mkdir -p "$d" "$work/bin"
cp "$repo"/deploy/*.sh "$repo/deploy/slandr" "$d/"
cp "$repo/package.json" "$work/"

# docker: Compose answers; `up` of the server logged; the count the server gives, one line of COUNTS per ask (the last
# one kept), or nothing at all with COUNTS empty (the server not answering)
export DOCKER_LOG="$work/docker.log" COUNTS="$work/counts" STARTING="$work/starting"
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
args="$*"
case "$args" in
  "compose version"|info) exit 0 ;;
  # The daemon's version (1.0.0, lib.sh's floor), not logged
  "version -f {{.Server.Version}}") echo 29.1.3; exit 0 ;;
  "compose -f compose.yml up -d --no-deps --wait server") echo "up server" >> "$DOCKER_LOG"; exit 0 ;;
  # The server's health: "starting" for as many asks as STARTING holds lines, then healthy (f8e)
  "compose -f compose.yml ps --format {{.Health}} server")
    if [ -s "$STARTING" ]; then echo "starting" >> "$DOCKER_LOG"; sed -i 1d "$STARTING"; echo starting; else echo healthy; fi
    exit 0 ;;
  "compose -f compose.yml exec -T server node dist/scripts/earlier-secrets.js")
    echo "count" >> "$DOCKER_LOG"
    [ -s "$COUNTS" ] || exit 1
    head -n 1 "$COUNTS"
    [ "$(wc -l < "$COUNTS")" -le 1 ] || sed -i 1d "$COUNTS"
    exit 0 ;;
  *) echo "unexpected: $args" >> "$DOCKER_LOG"; exit 0 ;;
esac
SH
chmod +x "$work/bin/docker"
# No waiting between the asks
printf '#!/bin/bash\nexit 0\n' > "$work/bin/sleep"; chmod +x "$work/bin/sleep"
export PATH="$work/bin:$PATH"

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1: expected [$2], got [$3]"; fi
}
envv() { sed -n "s/^$1=//p" "$d/.env" | tail -n 1; }
lines() { grep -c "^$1=" "$d/.env"; }
calls() { grep -v '^$' "$DOCKER_LOG" 2>/dev/null | tr '\n' ';'; }
slandr() { : > "$DOCKER_LOG"; (cd "$work" && bash "$d/slandr" "$@") > "$work/out" 2>&1 < /dev/null; echo $?; }

FIRST=Zm9vYmFyYmF6+/quxquuxcorgegraultgarplywaldo=
REDISPW=4d2a6c8e0f1b3d5a7c9e2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a
cat > "$d/.env" <<ENV
PUBLIC_URL=https://slandr.example
POSTGRES_PASSWORD=correct-horse-battery-staple-42
BETTER_AUTH_SECRET="$FIRST"
BETTER_AUTH_PREVIOUS_SECRETS=
REDIS_PASSWORD=$REDISPW
VIDEO_METER_SECRET=$REDISPW
ENV
chmod 600 "$d/.env"
before=$(sha256sum < "$d/.env")

code=$(slandr rotate-secret)
check 'away from a keyboard without --yes: refused, saying how, nothing changed, Compose not asked' "1 1 $before " \
  "$code $(grep -c 'rotate-secret --yes to go ahead' "$work/out") $(sha256sum < "$d/.env") $(calls)"
check '…and what a rotation does said first: everyone signed out once, two-step sign-in kept' "1 1" \
  "$(grep -c 'Everyone is signed out once' "$work/out") $(grep -c 'Two-step sign-in' "$work/out")"

printf '3\n1\n0\n' > "$COUNTS"
code=$(slandr rotate-secret --yes)
second=$(envv BETTER_AUTH_SECRET)
check 'rotate-secret --yes: a new secret (64 hex), the old one (a base64 one: / + = kept) first in the list' "0 yes yes $FIRST" \
  "$code $([[ $second =~ ^[0-9a-f]{64}$ ]] && echo yes) $([ "$second" != "$FIRST" ] && echo yes) $(envv BETTER_AUTH_PREVIOUS_SECRETS)"
check '…each setting on one line, the others as they were, deploy/.env still 600 and no file left beside it' "1 1 $REDISPW 600 0" \
  "$(lines BETTER_AUTH_SECRET) $(lines BETTER_AUTH_PREVIOUS_SECRETS) $(envv REDIS_PASSWORD) $(stat -c %a "$d/.env") $(find "$d" -name '.env.rotate.*' | wc -l)"
at=$(envv BETTER_AUTH_ROTATED_AT)
check '…and when, in seconds (signatures under the old one are taken 15 minutes after)' "yes" "$([[ $at =~ ^[0-9]+$ ]] && [ $(( $(date +%s) - at )) -lt 30 ] && echo yes)"
check '…the server recreated with it (up, not restart), then asked until nothing is left under the old one' "up server;count;count;count;" "$(calls)"
check '…and said so, with --finish next' "1 1" "$(grep -c 'Everything kept under the old secret is under the new one now' "$work/out") $(grep -c "When you're ready: deploy/slandr rotate-secret --finish" "$work/out")"

printf '0\n' > "$COUNTS"
code=$(slandr rotate-secret --yes)
third=$(envv BETTER_AUTH_SECRET)
check 'a second rotation: a third secret, both earlier ones listed, newest first' "0 yes $second,$FIRST" \
  "$code $([ "$third" != "$second" ] && [[ $third =~ ^[0-9a-f]{64}$ ]] && echo yes) $(envv BETTER_AUTH_PREVIOUS_SECRETS)"

printf '2\n' > "$COUNTS"
code=$(slandr rotate-secret --yes)
check 'values the server couldn'"'"'t write again: said with the count after the wait, the old one still listed' "0 1 40" \
  "$code $(grep -c '^! 2 value(s) are still under the old secret' "$work/out") $(calls | grep -o count | wc -l)"
fourth=$(envv BETTER_AUTH_SECRET)

printf '2\n' > "$COUNTS"
before=$(sha256sum < "$d/.env")
code=$(slandr rotate-secret --finish)
check '--finish while 2 are left: refused with the count, nothing changed, the server left alone' "1 1 $before count;" \
  "$code $(grep -c '2 value(s) are still under an earlier secret' "$work/out") $(sha256sum < "$d/.env") $(calls)"
: > "$COUNTS"
code=$(slandr rotate-secret --finish); cp "$work/out" "$work/out.cant"
check '--finish when the server can'"'"'t say: refused, nothing changed' "1 1 $before" \
  "$code $(grep -c "Couldn't ask the server" "$work/out") $(sha256sum < "$d/.env")"
printf '0\n' > "$COUNTS"; printf 'starting\nstarting\n' > "$STARTING"
code=$(slandr rotate-secret --finish)
check '--finish at 0, the server still starting at first (just restarted, f8e): asked once it isn'"'"'t, then the list and the time emptied, the secret kept, the server recreated' "0 | $fourth starting;starting;count;up server; 600" \
  "$code $(envv BETTER_AUTH_PREVIOUS_SECRETS)|$(envv BETTER_AUTH_ROTATED_AT) $(envv BETTER_AUTH_SECRET) $(calls) $(stat -c %a "$d/.env")"
code=$(slandr rotate-secret --finish)
check '--finish with nothing listed: nothing to finish, Compose not asked' "0 1 " "$code $(grep -c 'Nothing to finish' "$work/out") $(calls)"

sed -i 's/^BETTER_AUTH_SECRET=.*/BETTER_AUTH_SECRET=has,a-comma-in-it-0123456789abcdef0123456789/' "$d/.env"
before=$(sha256sum < "$d/.env")
code=$(slandr rotate-secret --yes)
check 'a secret with a comma (the list'"'"'s separator): refused, nothing changed' "1 1 $before " \
  "$code $(grep -c "can't carry over safely" "$work/out") $(sha256sum < "$d/.env") $(calls)"

# Another rotate-secret running (holding its lock): refused, nothing changed (read F8 N3)
if command -v flock > /dev/null; then
  lock="${TMPDIR:-/tmp}/slandr-rotate-secret.lock"
  ( exec 9> "$lock"; flock 9; exec /bin/sleep 20 ) &
  holder=$!
  for _ in $(seq 50); do flock -n "$lock" true 2> /dev/null || break; /bin/sleep 0.1; done
  sed -i 's/^BETTER_AUTH_SECRET=.*/BETTER_AUTH_SECRET=fine-secret-0123456789abcdef0123456789abcdef/' "$d/.env"
  before=$(sha256sum < "$d/.env")
  code=$(slandr rotate-secret --yes)
  check 'another rotate-secret running: refused, one at a time, nothing changed, Compose not asked' "1 1 $before " \
    "$code $(grep -c 'Another deploy/slandr rotate-secret is running on this machine: one at a time. Nothing changed.' "$work/out") $(sha256sum < "$d/.env") $(calls)"
  kill "$holder" 2> /dev/null; wait "$holder" 2> /dev/null
  code=$(slandr rotate-secret --finish)
  check '…and once it'"'"'s done, rotate-secret runs again' "0 1" "$code $(grep -c 'Nothing to finish' "$work/out")"
fi

code=$(slandr rotate-secret --sideways)
check 'an option it doesn'"'"'t know: refused with how it'"'"'s used' "1 1" "$code $(grep -c 'rotate-secret \[--finish\] \[--yes\]' "$work/out")"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
