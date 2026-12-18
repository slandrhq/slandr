#!/usr/bin/env bash
# nginx's logs kept 30 days at most (0.9.19, part ten): docker/nginx/20-slandr-logs.sh, the web container's daily cut,
# run here on a folder of its own at pretend times (SLANDR_LOG_NOW), with no nginx to tell (SLANDR_LOG_NO_RELOAD).
# A new day cuts the day's files and names them for the day they started; a cut file whose day is 30 days back goes,
# a 29-day-old one stays; the size cap takes the oldest first; a day's files past a third of the cap are cut early;
# the same day changes nothing; and nginx.conf writes its two logs there, not to Docker's.
#   bash deploy/test/logs.test.sh            (CI; LOGS_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${LOGS_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-logs.XXXXXX") || { echo "logs.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap 'rm -rf "$work"' EXIT
script="$repo/docker/nginx/20-slandr-logs.sh"
export SLANDR_LOG_DIR="$work/logs" SLANDR_LOG_NO_RELOAD=1 TZ=UTC

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1: expected [$2], got [$3]"; fi
}
day0=$(date -u -d '2026-11-01 12:00' +%s)
at() { echo $((day0 + $1 * 86400)); }
tick() { SLANDR_LOG_NOW=$(at "$1") sh "$script" tick; }
files() { (cd "$SLANDR_LOG_DIR" && ls -1 ./*.log 2>/dev/null | sed 's|^\./||' | tr '\n' ' ' | sed 's/ $//'); }
write() { printf '%s\n' "$2" >> "$SLANDR_LOG_DIR/$1.log"; }

tick 0
check 'the first look starts the day and cuts nothing' "2026-11-01 " "$(cat "$SLANDR_LOG_DIR/.day") $(files)"
write access 'a request on the 1st'; write error 'an error on the 1st'
tick 0
check 'the same day: nothing is cut' "access.log error.log" "$(files)"
tick 1
check 'a new day cuts both, named for the day they started' "2026-11-01.access.log 2026-11-01.error.log 2026-11-02" "$(files) $(cat "$SLANDR_LOG_DIR/.day")"
check '…with their lines' "a request on the 1st" "$(cat "$SLANDR_LOG_DIR/2026-11-01.access.log")"
tick 2
check 'an empty day leaves no file' "2026-11-01.access.log 2026-11-01.error.log" "$(files)"
write access 'a request on the 3rd'
tick 29
check 'on the 30th, the 1st (29 days back) stays; the 3rd is cut' "2026-11-01.access.log 2026-11-01.error.log 2026-11-03.access.log" "$(files)"
tick 30
check 'on the 31st, the 1st (30 days back) goes' "2026-11-03.access.log" "$(files)"
tick 33
check 'on December 4th, nothing older than 30 days is left' "" "$(files)"

# The size cap: 30 KB here; the day's files past a third of it are cut early, with the time
rm -rf "$SLANDR_LOG_DIR"; mkdir -p "$SLANDR_LOG_DIR"
export SLANDR_LOG_KEEP_KB=30
tick 0
head -c 6000 /dev/zero | tr '\0' x > "$SLANDR_LOG_DIR/access.log"; tick 1
head -c 6000 /dev/zero | tr '\0' y > "$SLANDR_LOG_DIR/access.log"; tick 2
head -c 6000 /dev/zero | tr '\0' z > "$SLANDR_LOG_DIR/access.log"; tick 3
check 'three days of 6 KB fit under 30 KB' "2026-11-01.access.log 2026-11-02.access.log 2026-11-03.access.log" "$(files)"
head -c 12000 /dev/zero | tr '\0' w > "$SLANDR_LOG_DIR/access.log"; tick 3
check 'a day past a third of the cap is cut early, named with its time' "2026-11-01.access.log 2026-11-02.access.log 2026-11-03.access.log 2026-11-04-120000.access.log" "$(files)"
head -c 9000 /dev/zero | tr '\0' v > "$SLANDR_LOG_DIR/access.log"; tick 3
check 'past the cap, the oldest go first' "2026-11-03.access.log 2026-11-04-120000.access.log access.log" "$(files)"
unset SLANDR_LOG_KEEP_KB

# nginx.conf writes its logs into the folder the script cuts, and the web image runs the script before nginx
conf="$repo/docker/nginx/nginx.conf"
check 'nginx.conf: errors and requests to /var/log/nginx/slandr' "1 1" "$(grep -c '^error_log /var/log/nginx/slandr/error.log' "$conf") $(grep -c '^  access_log /var/log/nginx/slandr/access.log slandr;' "$conf")"
# A request's line (0.10.0, F7, W11-8): its own format, with none of the query string, the Referer or the browser
check 'nginx.conf: requests in its own format, without the query string, the Referer or the browser' "1 0" "$(grep -c '^  log_format slandr ' "$conf") $(grep '^  log_format' "$conf" | grep -c -E 'request_uri|[$]request[^_]|[$]args|query_string|http_referer|http_user_agent')"
check 'the web image runs the cut from /docker-entrypoint.d' "1" "$(grep -c '^COPY docker/nginx/20-slandr-logs.sh /docker-entrypoint.d/' "$repo/Dockerfile")"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
