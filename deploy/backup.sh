#!/usr/bin/env bash
# Backs up Slandr while it runs: the database, the uploads and deploy/.env
# (its secrets unlock the data) into deploy/backups/<time>/, or under the
# folder given. Keeps the newest KEEP backups there (14 by default).
#   deploy/backup.sh [folder]
#   deploy/backup.sh --schedule [folder]   every night at 3:15
#   deploy/backup.sh --unschedule
# Redis isn't backed up: it only holds presence and rate limits.
#
# Since 0.9.18 the backup service (deploy/compose.yml) makes backups into
# deploy/backups whenever it's running: this hands it the work and prints its
# log, so the command line, the nightly backup and Instance admin → Backups
# make the same folders and the page lists them all. KEEP then keeps that many
# this time; the page's number is the service's own. The nightly backup is the
# service's schedule too (in UTC), with cron only for another folder.
# Without the service (stopped, or before 0.9.18) it does the work itself.
schedule=
case ${1:-} in --schedule) schedule=on; shift ;; --unschedule) schedule=off; shift ;; esac
root=${1:-}
case $root in ''|/*) ;; *) root="$PWD/$root" ;; esac
source "$(dirname "$0")/lib.sh"

# deploy/.env's BACKUP_NIGHTLY and BACKUP_TIME_UTC (setup.sh, 0.9.18) kept to what the schedule now is, where setup
# wrote them: the server takes them only once, but a copy of deploy/.env set up elsewhere should say the same.
nightly_env() { # on|off [HH:MM]
  grep -qE '^BACKUP_NIGHTLY=' .env 2>/dev/null || return 0
  env_put BACKUP_NIGHTLY "$1"
  [ -z "${2:-}" ] || env_put BACKUP_TIME_UTC "$2"
}

# The nightly backup into deploy/backups with the backup service running
# (0.9.18): the service's own schedule, at 3:15 here (in UTC for it), and no
# line in your crontab (one left from before goes).
# The crontab's line goes only once the service has taken the schedule over.
if [ -n "$schedule" ] && { [ -z "$root" ] || [ "$(cd "$root" 2>/dev/null && pwd)" = "$PWD/backups" ]; } && [ -f .env ] && backup_service_up; then
  old_target=$(nightly_cron_target "$(nightly_cron_line)")
  if [ "$schedule" = off ]; then
    compose exec -T backup slandr-backup schedule off >/dev/null
    remove_nightly_cron
    nightly_env off
    say "The nightly backup is off."
    [ -n "$old_target" ] && [ "$old_target" != "$PWD/backups" ] && say "The nightly backup into $old_target in your crontab is gone too."
    exit 0
  fi
  utc=$(utc_time 03:15)
  compose exec -T backup slandr-backup schedule on --at "$utc" >/dev/null
  remove_nightly_cron
  nightly_env on "$utc"
  say "Backups will run every night at 3:15 ($utc UTC) in the backup service, into deploy/backups."
  [ -n "$old_target" ] && [ "$old_target" != "$PWD/backups" ] && say "It replaces the nightly backup into $old_target in your crontab, which is gone."
  say "Control panel → Backups shows them and changes the time. Keep copies off this machine too: see docs/self-hosting/backups.md."
  exit 0
fi
# Otherwise one line in your crontab, marked so it's replaced, not doubled.
# Cron's PATH is short, so Docker's usual homes are added (a snap's too), and
# the log goes next to the backups.
if [ -n "$schedule" ]; then
  command -v crontab >/dev/null || die "cron isn't installed ($(cron_install_words)), so a nightly backup into another folder can't be scheduled."
  mark=$NIGHTLY_MARK
  current=$(crontab -l 2>/dev/null | grep -vF "$mark" || true)
  if [ "$schedule" = off ]; then
    printf '%s\n' "$current" | sed '/^$/d' | crontab -
    say "The nightly backup is off."
    exit 0
  fi
  target=$(cd "${root:-backups}" 2>/dev/null && pwd || { mkdir -p "${root:-backups}" && cd "${root:-backups}" && pwd; })
  line="15 3 * * * PATH=/usr/local/bin:/usr/bin:/bin:/snap/bin $PWD/backup.sh $target >> $target/backup.log 2>&1 $mark"
  { printf '%s\n' "$current" | sed '/^$/d'; printf '%s\n' "$line"; } | crontab -
  say "Backups will run every night at 3:15 into $target (log: $target/backup.log)."
  say "Keep copies off this machine too: see docs/self-hosting/backups.md."
  exit 0
fi

require_docker
require_env
root=${root:-backups}
keep=${KEEP:-14}
[[ $keep =~ ^[1-9][0-9]?$ ]] && [ "$keep" -le 90 ] || die "KEEP must be a number of backups, 1 to 90"
db_name=$(env_get POSTGRES_DB slandr)

umask 077
mkdir -p "$root"

# The backup service makes it when it's running (0.9.18): into deploy/backups, the folder it writes to, with the same
# check for room first. Its log comes through as it goes, and its exit code is this script's. A backup already running
# (the nightly one, the page's) is waited for, half an hour at most, so an update doesn't stop at it.
if [ "$(cd "$root" && pwd)" = "$PWD/backups" ] && backup_service_up; then
  exec docker compose -f compose.yml exec -T backup slandr-backup now --wait ${KEEP:+--keep "$KEEP"}
fi

# Room for it first (0.9.18): a backup that fills the disk stops Postgres
# and everything else with it. Twice the last backup's size must be free where
# backups go; the first backup has nothing to go by.
last=$(find "$root" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??T??????Z' | sort | tail -n 1)
if [ -n "$last" ]; then
  last_kb=$(du -sk "$last" | cut -f1)
  free_kb=$(df -Pk "$root" | awk 'NR == 2 { print $4 }')
  if [[ $last_kb =~ ^[0-9]+$ && $free_kb =~ ^[0-9]+$ ]] && [ "$free_kb" -lt $((last_kb * 2)) ]; then
    die "Not enough room for a backup: $((free_kb / 1024)) MB free in $root, and the last one took $((last_kb / 1024)) MB (a new one needs twice that free). Make room first: copy older backups off this machine and delete them here (each is a folder named by its time; keep the newest), or clean up in Control panel → Storage. Then run it again. See docs/self-hosting/troubleshooting.md: Running out of room."
  fi
fi

stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
dir="$root/$stamp"
work="$dir.partial"
trap 'rm -rf "$work"' EXIT
mkdir "$work"

# Through pipes: Docker installed as a snap can't write to files it's handed.
# As Slandr's own database role once it's there (0.10.0): it owns everything, and the superuser reads nothing it made
compose exec -T postgres pg_dump -U "$(db_owner_user)" -d "$db_name" --format=custom | cat > "$work/database.dump"

if [ "$(env_get STORAGE_DRIVER disk)" = disk ]; then
  # Archives waiting for an import (0.9.18: kept on the uploads volume), videos being worked on and waiting their turn
  # (.video and its queue, 0.9.19: originals with their metadata, never backed up) and half-written files are left out
  compose exec -T server tar -C /data/uploads --exclude=./.imports --exclude=./.video --exclude='*.tmp' -czf - . | cat > "$work/uploads.tar.gz"
else
  say "Uploads are in an S3 bucket: back that up with your storage provider's tools."
fi

cp .env "$work/env"
printf 'Slandr %s, backed up %s\n' "$SLANDR_TAG" "$stamp" > "$work/VERSION"
mv "$work" "$dir"
trap - EXIT
say "Backed up to $(cd "$dir" && pwd) ($(du -sh "$dir" | cut -f1))"

# Keep the newest $keep backups made by this script.
mapfile -t old < <(find "$root" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??T??????Z' | sort | head -n "-$keep")
for d in "${old[@]}"; do rm -rf "$d"; say "Removed the old backup $(basename "$d")"; done
