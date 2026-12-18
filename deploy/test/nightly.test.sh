#!/usr/bin/env bash
# The nightly backup's move from cron into the backup service (0.9.18), on a copy of deploy/ with stand-ins for
# docker and crontab on PATH, so nothing real is touched: remove_nightly_cron with only Slandr's line, with another
# line beside it, and with no crontab; backup.sh --schedule and --unschedule (the line goes only once the service has
# the schedule); nightly_into_service (an update's), and that what follows it still runs under set -e.
#   bash deploy/test/nightly.test.sh            (CI; NIGHTLY_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${NIGHTLY_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-nightly.XXXXXX") || { echo "nightly.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/deploy" "$work/bin"
cp "$repo"/deploy/*.sh "$work/deploy/"
cp "$repo/package.json" "$work/"
printf 'PUBLIC_URL=https://slandr.example\n' > "$work/deploy/.env"
mkdir -p "$work/deploy/backups"
export TZ=UTC CRONTAB_FILE="$work/crontab" DOCKER_LOG="$work/docker.log"

# crontab: kept in a file; like the real one, `crontab -` reads all of its input before replacing
cat > "$work/bin/crontab" <<'SH'
#!/bin/sh
if [ "$1" = "-l" ]; then [ -f "$CRONTAB_FILE" ] && cat "$CRONTAB_FILE" && exit 0; echo "no crontab for you" >&2; exit 1; fi
if [ "$1" = "-" ]; then cat > "$CRONTAB_FILE.new" && mv "$CRONTAB_FILE.new" "$CRONTAB_FILE"; exit 0; fi
exit 2
SH
# docker: the backup service running (SERVICE_UP), its schedule command logged, failing with SCHEDULE_FAIL
cat > "$work/bin/docker" <<'SH'
#!/bin/sh
case "$*" in
  *"ps --status running --services"*) [ -n "${SERVICE_UP:-}" ] && echo backup; exit 0 ;;
  *"slandr-backup schedule"*) echo "${*#*slandr-backup }" >> "$DOCKER_LOG"; exit "${SCHEDULE_FAIL:-0}" ;;
  "compose version"|info) exit 0 ;;
esac
echo "unexpected: docker $*" >&2; exit 3
SH
chmod +x "$work/bin/crontab" "$work/bin/docker"
export PATH="$work/bin:$PATH"

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}
d="$work/deploy"
mine="15 3 * * * PATH=/usr/local/bin:/usr/bin:/bin:/snap/bin $d/backup.sh $d/backups >> $d/backups/backup.log 2>&1 # slandr nightly backup"
usb="15 3 * * * PATH=/usr/bin $d/backup.sh /mnt/usb >> /mnt/usb/backup.log 2>&1 # slandr nightly backup"
other="0 5 * * * echo something of mine"
fresh() { rm -f "$CRONTAB_FILE" "$DOCKER_LOG"; [ $# -gt 0 ] && printf '%s\n' "$@" > "$CRONTAB_FILE"; true; }
tab() { cat "$CRONTAB_FILE" 2>/dev/null || echo "(none)"; }
calls() { cat "$DOCKER_LOG" 2>/dev/null || echo "(none)"; }

# remove_nightly_cron
fresh "$mine"
out=$(bash -c "source '$d/lib.sh'; remove_nightly_cron; echo after" 2>&1); code=$?
check 'remove_nightly_cron, only Slandr'"'"'s line: exits 0 and what follows runs' "0 after" "$code $out"
check '…the crontab is left empty' "" "$(tab)"
fresh "$mine" "$other"
bash -c "source '$d/lib.sh'; remove_nightly_cron"
check 'Slandr'"'"'s line and another: only the other is left' "$other" "$(tab)"
fresh
out=$(bash -c "source '$d/lib.sh'; remove_nightly_cron; echo after" 2>&1); code=$?
check 'no crontab: exits 0, and none is made' "0 after (none)" "$code $out $(tab)"

# backup.sh --schedule / --unschedule with the service running
export SERVICE_UP=1
fresh "$mine"
out=$("$d/backup.sh" --schedule 2>&1); code=$?
check 'backup.sh --schedule, only Slandr'"'"'s line: exits 0' 0 "$code"
check '…the service'"'"'s schedule on at 3:15 here (UTC in this test)' "schedule on --at 03:15" "$(calls)"
check '…and the crontab line gone' "" "$(tab)"
check '…saying so' 1 "$(grep -c 'in the backup service, into deploy/backups' <<<"$out")"
fresh "$mine"
out=$(SCHEDULE_FAIL=1 "$d/backup.sh" --schedule 2>&1); code=$?
check 'the service refusing the schedule: backup.sh fails, and the crontab line stays' "1 $mine" "$([ "$code" -ne 0 ] && echo 1 || echo 0) $(tab)"
fresh "$usb" "$other"
out=$("$d/backup.sh" --schedule 2>&1)
check 'a nightly into another folder is replaced, and that is said' "1 $other" "$(grep -c 'replaces the nightly backup into /mnt/usb' <<<"$out") $(tab)"
fresh "$mine"
out=$("$d/backup.sh" --unschedule 2>&1); code=$?
check 'backup.sh --unschedule: off in the service, the line gone' "0 schedule off " "$code $(calls) $(tab)"
# deploy/.env's BACKUP_NIGHTLY and BACKUP_TIME_UTC (setup.sh, 0.9.18): kept in step where setup wrote them, never added
check '…deploy/.env without BACKUP_NIGHTLY: none added' 0 "$(grep -c '^BACKUP_' "$work/deploy/.env")"
printf 'BACKUP_NIGHTLY=on\nBACKUP_TIME_UTC=09:15\n' >> "$work/deploy/.env"
fresh "$mine"
"$d/backup.sh" --unschedule > /dev/null 2>&1
check 'with setup'"'"'s lines in deploy/.env: --unschedule writes BACKUP_NIGHTLY=off, the time left' "off 09:15" \
  "$(sed -n 's/^BACKUP_NIGHTLY=//p' "$work/deploy/.env") $(sed -n 's/^BACKUP_TIME_UTC=//p' "$work/deploy/.env")"
fresh "$mine"
"$d/backup.sh" --schedule > /dev/null 2>&1
check '…--schedule writes on, at 3:15 here in UTC' "on 03:15" \
  "$(sed -n 's/^BACKUP_NIGHTLY=//p' "$work/deploy/.env") $(sed -n 's/^BACKUP_TIME_UTC=//p' "$work/deploy/.env")"
sed -i '/^BACKUP_/d' "$work/deploy/.env"

# nightly_into_service, as update.sh runs it
fresh "$mine"
out=$(bash -c "source '$d/lib.sh'; nightly_into_service; echo after" 2>&1); code=$?
check 'nightly_into_service, only Slandr'"'"'s line: moved, and what follows in update.sh still runs' "0 schedule on --at 03:15" "$code $(calls)"
check '…the crontab empty, the move said, then "after"' "1 1" "$(grep -c 'moved into the backup service' <<<"$out") $(tail -n 1 <<<"$out" | grep -c '^after$')"
fresh "$mine"
out=$(SCHEDULE_FAIL=1 bash -c "source '$d/lib.sh'; nightly_into_service; echo after" 2>&1); code=$?
check 'the service refusing it on an update: the crontab line stays, that is said, and the update goes on' "0 $mine 1 1" "$code $(tab) $(grep -c 'stays in your crontab' <<<"$out") $(tail -n 1 <<<"$out" | grep -c '^after$')"
fresh "$usb"
out=$(bash -c "source '$d/lib.sh'; nightly_into_service; echo after" 2>&1)
check 'a nightly into another folder stays in cron on an update' "(none) $usb" "$(calls) $(tab)"
unset SERVICE_UP
fresh "$mine"
out=$(bash -c "source '$d/lib.sh'; nightly_into_service; echo after" 2>&1); code=$?
check 'without the service running, nothing moves' "0 (none) $mine" "$code $(calls) $(tab)"

# ------------------------------------------------------------ the machine's own addresses (0.10.0, D12)
# HOST_ADDRESSES, which the backup service never copies to: `ip` and `getent` stand-ins give this machine's addresses
# (ADDRS, as `ip -o addr show scope global` prints them) and what chat.example.com resolves to
cat > "$work/bin/ip" <<'SH'
#!/bin/sh
[ "$*" = "-o addr show scope global" ] || exit 2
[ -n "${ADDRS:-}" ] || exit 1
printf '%b' "$ADDRS"
SH
cat > "$work/bin/getent" <<'SH'
#!/bin/sh
[ "$1 $2" = "ahostsv4 chat.example.com" ] && printf '203.0.113.7     STREAM chat.example.com\n203.0.113.7     DGRAM\n'
exit 0
SH
chmod +x "$work/bin/ip" "$work/bin/getent"
lan='2: eth0    inet 192.168.1.10/24 brd 192.168.1.255 scope global dynamic eth0\\       valid_lft 86000sec\n2: eth0    inet6 2001:db8::10/64 scope global dynamic mngtmpaddr\\       valid_lft 86000sec\n3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\\       valid_lft forever\n'
host_line() { grep -E '^HOST_ADDRESSES=' "$d/.env" | tail -n 1; }
printf 'PUBLIC_URL=https://chat.example.com\nCOMPOSE_PROFILES=caddy,voice\nDOMAIN=chat.example.com\nLIVEKIT_TURN_PEER=198.51.100.4\n' > "$d/.env"
out=$(ADDRS=$lan bash -c "source '$d/lib.sh'; ensure_host_addresses; echo after" 2>&1); code=$?
check 'HOST_ADDRESSES from 0.9.21'"'"'s deploy/.env (no such line): the LAN and IPv6 addresses, Docker'"'"'s, the address DOMAIN points at (Caddy) and TURN'"'"'s public one, once each' \
  "0 HOST_ADDRESSES=192.168.1.10 2001:db8::10 172.17.0.1 203.0.113.7 198.51.100.4 after" "$code $(host_line) $(tail -n 1 <<<"$out")"
out=$(ADDRS=${lan/192.168.1.10/192.168.1.23} bash -c "source '$d/lib.sh'; ensure_host_addresses" 2>&1)
check '…the LAN address changed (DHCP): written again at the next start' "HOST_ADDRESSES=192.168.1.23 2001:db8::10 172.17.0.1 203.0.113.7 198.51.100.4 1" "$(host_line) $(grep -c '^HOST_ADDRESSES=' "$d/.env")"
out=$(ADDRS="" bash -c "source '$d/lib.sh'; ensure_host_addresses; echo after" 2>&1); code=$?
check '…ip reading nothing at all: what was written stays, and the start goes on' "0 HOST_ADDRESSES=192.168.1.23 2001:db8::10 172.17.0.1 203.0.113.7 198.51.100.4 after" "$code $(host_line) $(tail -n 1 <<<"$out")"
printf 'PUBLIC_URL=https://chat.example.com\nCOMPOSE_PROFILES=tunnel\nDOMAIN=chat.example.com\nHOST_ADDRESSES=\n' > "$d/.env"
ADDRS=$lan bash -c "source '$d/lib.sh'; ensure_host_addresses" > /dev/null 2>&1
check 'a tunnel: DOMAIN points at Cloudflare, not here, so its address isn'"'"'t one of the machine'"'"'s' "HOST_ADDRESSES=192.168.1.10 2001:db8::10 172.17.0.1" "$(host_line)"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
