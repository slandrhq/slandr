#!/bin/sh
# nginx's logs, kept 30 days at most (0.9.19, part ten). Each request's line (with the visitor's address) and nginx's
# errors go to files in the web container (nginx.conf: /var/log/nginx/slandr), not to Docker's log, which Docker
# rotates by size alone: on a quiet instance its 30 MB lasted months. Here, once a day (at the first look after
# midnight UTC) the day's two files are cut and named for the day they started ("2026-10-25.access.log"), nginx is told
# to open new ones, and cut files whose day is 30 days back or more are deleted; past the size cap (30 MB together,
# SLANDR_LOG_KEEP_KB) the oldest go first, and a day's files bigger than a third of it are cut early (named with the
# time too). It looks every minute, so between two looks the folder can't grow far past the cap. The folder is a volume
# of its own since 0.10.0 (deploy/compose.yml's web_logs, the container being read-only), so the files and their cap
# outlast an update. Health's web panel reads the error log from here
# through the host helper (deploy/helper.sh), its addresses cut to their network as every log it reads.
#   Run by the nginx image before nginx starts (no argument): one look now, then one a minute, in the background, for
#   as long as the container runs.
#   20-slandr-logs.sh tick   one look (deploy/test/logs.test.sh runs it with SLANDR_LOG_DIR, SLANDR_LOG_NOW and
#                            SLANDR_LOG_NO_RELOAD set: a folder of its own, a pretend time, no nginx to tell)
set -eu
DIR=${SLANDR_LOG_DIR:-/var/log/nginx/slandr}
DAYS=${SLANDR_LOG_DAYS:-30}
KEEP_KB=${SLANDR_LOG_KEEP_KB:-30720}

if [ "${1:-}" != tick ]; then
  mkdir -p "$DIR"
  "$0" tick || true
  # shellcheck disable=SC2016
  nohup sh -c 'while :; do sleep 60; "$0" tick || true; done' "$0" </dev/null >/dev/null 2>&1 &
  exit 0
fi

now=${SLANDR_LOG_NOW:-$(date -u +%s)}
day() { date -u -d "@$1" +%Y-%m-%d; }
today=$(day "$now")
size() { if [ -f "$1" ]; then wc -c < "$1"; else echo 0; fi; }
reopen() { [ -n "${SLANDR_LOG_NO_RELOAD:-}" ] || nginx -s reopen 2>/dev/null || true; }
mkdir -p "$DIR"
cd "$DIR"

# Cut the current files, naming them for the day they started (and the time, for an early cut)
cut_files() {
  started=$(cat .day 2>/dev/null || echo "$today")
  for kind in access error; do
    [ -s "$kind.log" ] || continue
    name="$started$1.$kind.log"
    n=2
    while [ -e "$name" ]; do name="$started$1-$n.$kind.log"; n=$((n + 1)); done
    mv "$kind.log" "$name"
  done
  reopen
}

if [ ! -f .day ]; then
  echo "$today" > .day
elif [ "$(cat .day)" != "$today" ]; then
  cut_files ''
  echo "$today" > .day
elif [ $(( ($(size access.log) + $(size error.log)) / 1024 )) -gt $((KEEP_KB / 3)) ]; then
  cut_files "-$(date -u -d "@$now" +%H%M%S)"
fi

# A cut file whose day is DAYS days back or more holds nothing younger than that: it goes
oldest=$(day $((now - (DAYS - 1) * 86400)) | tr -d -)
for f in ????-??-??*.log; do
  [ -e "$f" ] || continue
  if [ "$(printf '%s' "$f" | cut -c1-10 | tr -d -)" -lt "$oldest" ]; then rm -f "$f"; fi
done

# The size cap, the oldest cut files first (their names sort by when they started)
total=$(( $(size access.log) + $(size error.log) ))
for f in ????-??-??*.log; do if [ -e "$f" ]; then total=$((total + $(size "$f"))); fi; done
for f in ????-??-??*.log; do
  [ "$total" -gt $((KEEP_KB * 1024)) ] || break
  [ -e "$f" ] || continue
  total=$((total - $(size "$f")))
  rm -f "$f"
done
