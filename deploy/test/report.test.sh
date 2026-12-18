#!/usr/bin/env bash
# deploy/slandr report (0.10.0, K9), on a copy of deploy/ with stand-ins for docker, curl, getent, uname and voice.sh on
# its PATH, so nothing real is touched. Every secret kind is planted where it could come out: each deploy/.env secret
# by its name (and a made-up FOO_SECRET nobody has heard of), a bot's token (bare, as a Bearer token, in ?token=), an
# Anthropic key (bare and as x-api-key), a password in an SMTP address, TURN's credential (in JSON and as credential=)
# and an email address in every service's log lines; then the report is made as it is on a machine: the machine's part
# alone (what the host helper hands back), with the server's part run in its container (the real script, from
# apps/server/src/scripts/support-report.ts, under tsx), in a one-off container when the server isn't running, and
# made here alone when neither can run (Docker down too). No planted value may come out, as it is, in base64 or
# URL-encoded. Without a database the script's Postgres doesn't answer, so the log lines must be left out and counted
# (K9-D2). With REPORT_TEST_DATABASE_URL and REPORT_TEST_REDIS_URL (a migrated database and a Redis of the test's own:
# never an instance people use), the stored secrets are planted too (the mail server's password, a sign-in provider's
# client secret, a webhook's signing secret), and the server's own kept errors, and the log lines must come back with
# all of them taken out. Also: the machine's size on a VPS and a Pi, the install kind, the file's mode, --print, the
# headings the machine's own form shares with packages/shared, and a day of errors from every service, timed.
#   bash deploy/test/report.test.sh         (CI; REPORT_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
unset INVOCATION_ID
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${REPORT_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-report.XXXXXX") || { echo "report.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
d="$work/deploy"
mkdir -p "$d/backups/2026-11-01" "$work/bin" "$work/vps/proc" "$work/vps/etc" "$work/pi/proc/device-tree" "$work/pi/etc" "$work/do/proc" "$work/do/var/lib/cloud/scripts/per-instance"
cp "$repo"/deploy/*.sh "$repo/deploy/slandr" "$d/"
cp "$repo/package.json" "$work/"
# Voice's own checks are voice.sh's (turn.test.sh): here a line of its own, in doctor's form
cat > "$d/voice.sh" <<'SH'
#!/bin/bash
if [ "${SLANDR_FORMAT:-}" = kv ]; then echo 'level=ok area=voice text=LiveKit answers (the stand-in)'; else echo '✓ LiveKit answers (the stand-in)'; fi
SH
chmod +x "$d/voice.sh"

# ---- What's planted
SECRET=7f3c1e0b9a8d4c2e6f1a0b3c5d7e9f11a2b4c6d8e0f1a3b5c7d9e1f3a5b7c9d1
OLDSECRET=9c1e7a5b3d2f4e6a8b0c1d3e5f7a9b2c4d6e8f0a1b3c5d7e9f2a4b6c8d0e1f3a
PGPASS=correct-horse-battery-staple-42
APPPASS=app-role-password-Zq81Lm3
LKKEY=APIplantedKey7781
LKSECRET=livekit-planted-secret-Xv02bN44-and-32-long
ANTHROPIC=sk-ant-api03-cGxhbnRlZEFudGhyb3BpY0tleTEyMzQ1Njc
MINIOAK=minio-access-planted-4471
MINIOSK=minio-secret-planted-Kq55Wd90
CFTOKEN=eyJhIjoicGxhbnRlZHR1bm5lbHRva2VuIiwidCI6IjEyMzQifQ8x
REDISPW=4d2a6c8e0f1b3d5a7c9e2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a
FOOSECRET=foo-secret-nobody-heard-of-8812
QUOTED=quoted-planted-value-Hh71
BOT=slandr_cGxhbnRlZEJvdFRva2VuVmFsdWVfMTIzNDU2Nzg5MA
ANT2=sk-ant-api03-c2Vjb25kUGxhbnRlZEtleVZhbHVlXzk4NzY
SMTPPW=hunter2hunter2
TURNCRED=Vq7mPz3kR9tL2wXc8bNf
TURNCRED2=Tq8nRz4kS0uM3xYd9cOg
EMAIL=ada.lovelace@example.com
STORED_SMTP=Smtp-Stored-Pass-4471xyz
STORED_PROVIDER=prov-client-Secret-AbC998877
STORED_HOOK=whsig-Hook-55667788QQzz
# (fix round 1) Values named a secret, private or access key, and a deploy/.env value with characters that escape
AWSKEY=sakEr4tQw9plantedAwsSecret0
PRIVKEY=pkQw3rPlantedVapidPrivate77
XTRA='Xs"tr\a/+ u-77zz'
PLANTED=("$SECRET" "$OLDSECRET" "$PGPASS" "$APPPASS" "$LKKEY" "$LKSECRET" "$ANTHROPIC" "$MINIOAK" "$MINIOSK" "$CFTOKEN" "$REDISPW"
  "$FOOSECRET" "$QUOTED" "$BOT" "$ANT2" "$SMTPPW" "$TURNCRED" "$TURNCRED2" "$EMAIL" "$STORED_SMTP" "$STORED_PROVIDER" "$STORED_HOOK" "$AWSKEY" "$PRIVKEY" "$XTRA")
# Each kind's name, for saying which one came out
KINDS=(BETTER_AUTH_SECRET BETTER_AUTH_PREVIOUS_SECRETS POSTGRES_PASSWORD POSTGRES_APP_PASSWORD LIVEKIT_API_KEY LIVEKIT_API_SECRET
  ANTHROPIC_API_KEY MINIO_ACCESS_KEY MINIO_SECRET_KEY CLOUDFLARE_TUNNEL_TOKEN REDIS_PASSWORD FOO_SECRET "a quoted value"
  "a bot token" "an Anthropic key in a log" "an SMTP address's password" "TURN's credential (JSON)" "TURN's credential="
  "an email address" "the stored SMTP password" "a provider's stored client secret" "a webhook's stored signing secret"
  "an AWS secret key by its name" "a private key by its name" "a deploy/.env value that escapes (XTRA_SECRET)")

cat > "$d/.env" <<ENV
# Slandr's settings
PUBLIC_URL=https://chat.example.org
DOMAIN=chat.example.org
STORAGE_DRIVER=disk
COMPOSE_PROFILES=caddy,voice,mystery-profile
TURN_DOMAIN=turn.chat.example.org
HTTP_PORT=8080
POSTGRES_PASSWORD=$PGPASS
POSTGRES_APP_PASSWORD=$APPPASS
BETTER_AUTH_SECRET="$SECRET"
BETTER_AUTH_PREVIOUS_SECRETS=$OLDSECRET
LIVEKIT_API_KEY=$LKKEY
LIVEKIT_API_SECRET='$LKSECRET' # a comment after a quoted value
ANTHROPIC_API_KEY=$ANTHROPIC
MINIO_ACCESS_KEY=$MINIOAK
MINIO_SECRET_KEY=$MINIOSK
CLOUDFLARE_TUNNEL_TOKEN=$CFTOKEN
REDIS_PASSWORD=$REDISPW
FOO_SECRET=$FOOSECRET
XTRA_SECRET='$XTRA'
SOMETHING_QUOTED="$QUOTED"
EMPTY_QUOTED=""
EMPTY_PLAIN=
SERVER_MEMORY=1536m
MALLOC_ARENA_MAX=4
VIPS_CONCURRENCY=2
lowercase_name=not-a-setting-name-value
ENV
# The machines: a 4 GB VPS (3,911 MB seen) and an 8 GB Pi 5; DigitalOcean's one-click image
printf 'MemTotal:        4004864 kB\nMemFree:          100000 kB\nSwapTotal:       2097148 kB\n' > "$work/vps/proc/meminfo"
printf 'PRETTY_NAME="Ubuntu 24.04.1 LTS"\nID=ubuntu\n' > "$work/vps/etc/os-release"
echo '1234567.89 100.0' > "$work/vps/proc/uptime"
printf 'MemTotal:        8245000 kB\nSwapTotal:             0 kB\n' > "$work/pi/proc/meminfo"
printf 'Raspberry Pi 5 Model B Rev 1.0\0' > "$work/pi/proc/device-tree/model"
printf 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\n' > "$work/pi/etc/os-release"
cp "$work/vps/proc/meminfo" "$work/do/proc/"
printf '#!/bin/bash\nsetup=(env SLANDR_BUILD=never ./setup.sh --yes)\n' > "$work/do/var/lib/cloud/scripts/per-instance/001_onboot"

export DOCKER_LOG="$work/docker.log" UNEXPECTED="$work/unexpected.log" SERVER_ERR="$work/server-part.err" REPO="$repo" SECRET
export SERVICES="server web video backup postgres redis caddy livekit claude-bot" RUNNING="server web video backup postgres redis caddy livekit claude-bot"
export LOG_LINE_FILE="$work/planted.log"
cat > "$LOG_LINE_FILE" <<LOG
{"level":30,"time":1,"msg":"listening"}
2026-11-08T10:00:01Z error: bare $BOT and Authorization: Bearer $BOT and GET /api/x?token=$BOT failed
2026-11-08T10:00:02Z error: key $ANT2 and x-api-key: $ANT2 refused
2026-11-08T10:00:03Z error: mail smtps://user:$SMTPPW@mail.example.org:465 failed for $EMAIL
2026-11-08T10:00:04Z error: turn {"username":"1730000000:u1","credential":"$TURNCRED"} and credential=$TURNCRED2
2026-11-08T10:00:05Z error: env values $SECRET $OLDSECRET $PGPASS $APPPASS $LKKEY $LKSECRET $ANTHROPIC $MINIOAK $MINIOSK $CFTOKEN $REDISPW $FOOSECRET $QUOTED
2026-11-08T10:00:06Z error: stored values $STORED_SMTP then $STORED_PROVIDER then $STORED_HOOK
2026-11-08T10:00:08Z error: aws_secret_access_key=$AWSKEY private_key=$PRIVKEY refused; {"msg":"Xs\\"tr\\\\a/+ u-77zz"} GET /x/Xs%22tr%5Ca%2F%2B%20u-77zz/y body=Xs%22tr%5Ca%2F%2B+u-77zz
2026-11-08T10:00:07Z error: the disk under /srv is slow, with \`backticks\` and \`\`\`\` a fence of four
LOG

# docker: what doctor and the report ask; the server's part run for real (the script under tsx, with the environment
# Compose gives the server: its passwords inside the addresses, the ones it never reads blanked), unless SERVER_FAIL;
# anything else it isn't expecting is logged as such
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
args="$*"
server_part() {
  [ -z "${SERVER_FAIL:-}" ] || exit 1
  cd "$REPO/apps/server" || exit 1
  # Postgres and Redis not answering (nothing on port 9), unless the test's own are asked for
  local db=postgresql://slandr_app:app-role-password-Zq81Lm3@127.0.0.1:9/slandr redis=redis://:4d2a6c8e0f1b3d5a7c9e2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a@127.0.0.1:9
  if [ -n "${USE_DB:-}" ]; then db=$REPORT_TEST_DATABASE_URL redis=$REPORT_TEST_REDIS_URL; fi
  env -i PATH="$PATH" HOME="${HOME:-/}" NODE_ENV=production \
    DATABASE_URL="$db" REDIS_URL="$redis" \
    BETTER_AUTH_SECRET="$SECRET" BETTER_AUTH_PREVIOUS_SECRETS=9c1e7a5b3d2f4e6a8b0c1d3e5f7a9b2c4d6e8f0a1b3c5d7e9f2a4b6c8d0e1f3a \
    LIVEKIT_API_KEY=APIplantedKey7781 LIVEKIT_API_SECRET=livekit-planted-secret-Xv02bN44-and-32-long LIVEKIT_HOST=http://127.0.0.1:9 \
    ANTHROPIC_API_KEY='' POSTGRES_PASSWORD='' COMPOSE_PROFILES=caddy,voice,mystery-profile PUBLIC_URL=https://chat.example.org \
    CLIENT_URL=https://chat.example.org BETTER_AUTH_URL=https://chat.example.org STORAGE_DRIVER=disk UPLOADS_DIR="$REPORT_UPLOADS" \
    node --import tsx src/scripts/support-report.ts "$@" 2>> "$SERVER_ERR"
}
case "$args" in
  "compose version"|info) [ -z "${DOCKER_DOWN:-}" ]; exit ;;
  "compose version --short") echo 2.29.7; exit 0 ;;
  "version -f {{.Server.Version}}") echo "${DOCKER_VERSION:-29.1.3}"; exit 0 ;;
  "info -f "*) echo /nonexistent/docker; exit 0 ;;
  "network inspect "*) exit 1 ;;
  "network ls "*) exit 0 ;;
  "compose -f compose.yml config --services") [ -z "${DOCKER_DOWN:-}" ] || exit 1; printf '%s\n' $SERVICES; exit 0 ;;
  "compose -f compose.yml ps --status running --services") printf '%s\n' $RUNNING; exit 0 ;;
  "compose -f compose.yml ps -a --format {{.State}} "*) echo running; exit 0 ;;
  "compose -f compose.yml ps -a --format {{.Health}} "*) echo healthy; exit 0 ;;
  "compose -f compose.yml ps -aq "*) echo "cid-${args##* }"; exit 0 ;;
  "compose -f compose.yml ps -q caddy cloudflared") exit 0 ;;
  "inspect -f {{.State.OOMKilled}} {{.RestartCount}} {{.State.StartedAt}} cid-"*) echo "false 0 2026-01-01T00:00:00.000000000Z"; exit 0 ;;
  "compose -f compose.yml exec -T redis sh -c "*) echo "NOAUTH Authentication required."; exit 0 ;;
  "compose -f compose.yml exec -T web sh -c "*) echo "2026/11/08 09:59:00 [error] 30#30: *9 open() failed, client: 192.0.2.44, request: \"GET /nope?token=$SECRET HTTP/1.1\""; exit 0 ;;
  "compose -f compose.yml logs --no-color --no-log-prefix --timestamps --since 24h --tail 5000 "*)
    s=${args##* }; echo "logs $s" >> "$DOCKER_LOG"
    if [ -n "${LOG_LONG:-}" ]; then
      # One line of 16,020 bytes, a value straddling byte 16,000 (fix round 1): words, then STRADDLE…
      awk 'BEGIN { l = "2026-11-08T10:00:00Z error: "; while (length(l) < 15990) l = l "abcdefghi "; print substr(l, 1, 15990) "STRADDLE-Hook-5566778899QQzz-tail" }'
    elif [ -n "${LOG_FLOOD:-}" ]; then
      # A day's worth: 5,000 lines of errors that don't repeat, about 200 characters each
      awk -v n="$LOG_FLOOD" -v s="$s" 'BEGIN { srand(7); for (i = 0; i < n; i++) { w = ""; for (j = 0; j < 24; j++) w = w sprintf("%c", 97 + int(rand() * 26)); printf "2026-11-08T%02d:%02d:%02dZ error: %s failed: %s while doing the thing it was asked to do, for the %s time, and gave up on it; the next try is in a while %s\n", i / 3600 % 24, i / 60 % 60, i % 60, s, w, w, w } }'
    else
      echo "2026-11-08T09:00:00Z error: $s says hello from the planted log"
      cat "$LOG_LINE_FILE"
    fi
    exit 0 ;;
  "compose -f compose.yml exec -T server node dist/scripts/support-report.js --machine")
    echo "exec server" >> "$DOCKER_LOG"; server_part --machine; exit ;;
  "compose -f compose.yml run --rm --no-deps -T server node dist/scripts/support-report.js --machine --one-off")
    echo "run server" >> "$DOCKER_LOG"; server_part --machine --one-off; exit ;;
esac
echo "unexpected: docker $args" | tee -a "$UNEXPECTED" >> "$DOCKER_LOG"
exit 3
SH
cat > "$work/bin/curl" <<'SH'
#!/bin/bash
case "$*" in
  *api.ipify.org*) echo 203.0.113.7 ;;
  *-w*) echo 200 ;;
  */api/instance*) echo '{"instance":{"version":"0.9.21"}}' ;;
esac
exit 0
SH
cat > "$work/bin/getent" <<'SH'
#!/bin/bash
[ "$1" = ahostsv6 ] && exit 0
echo "203.0.113.7 STREAM $2"
SH
cat > "$work/bin/uname" <<'SH'
#!/bin/bash
case ${1:-} in -m) echo "${UNAME_M:-x86_64}" ;; -r) echo 6.8.0-45-generic ;; *) /usr/bin/uname "$@" ;; esac
SH
chmod +x "$work/bin/docker" "$work/bin/curl" "$work/bin/getent" "$work/bin/uname"
export REPORT_UPLOADS="$work/uploads"; mkdir -p "$REPORT_UPLOADS"

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}
calls() { grep -v '^$' "$DOCKER_LOG" 2>/dev/null | tr '\n' ';'; }
report() { : > "$DOCKER_LOG"; (cd "$d" && PATH="$work/bin:$PATH" SLANDR_TEST_ROOT="${ROOT:-$work/vps}" ./slandr report "$@" 2> "$work/stderr"); }
urlenc() { node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$1"; }
formenc() { node -e 'process.stdout.write(new URLSearchParams([["", process.argv[1]]]).toString().slice(1))' "$1"; }
jsonenc() { node -e 'process.stdout.write(JSON.stringify(process.argv[1]).slice(1, -1))' "$1"; }
# None of the planted values in a file: as it is, in base64, URL-encoded; prints which kinds came out, or nothing
leaks() { # file
  local i v out=''
  for i in "${!PLANTED[@]}"; do
    v=${PLANTED[$i]}
    if grep -qF -- "$v" "$1" || grep -qF -- "$(printf '%s' "$v" | base64 -w0)" "$1" || grep -qF -- "$(urlenc "$v")" "$1" \
      || grep -qF -- "$(formenc "$v")" "$1" || grep -qF -- "$(jsonenc "$v")" "$1"; then out="$out${KINDS[$i]}; "; fi
  done
  printf '%s' "$out"
}

# ------------------------------------------------------------ the machine's part alone (the host helper's)
report --machine --format kv > "$work/kv"; code=$?
check 'the machine'"'"'s part: exits 0, result=ok last, no server asked' "0 result=ok 0" "$code $(tail -n 1 "$work/kv") $(calls | grep -c '^exec server;\|;exec server;\|run server;' || true)"
check '…every line is one of its keys' 0 "$(grep -cvE '^(v=1|section=[a-z-]+|line=.*|log=[a-z-]+|seen=[0-9]+|env=[A-Za-z0-9_-]*=.*|memory=[0-9]+|install=[a-z]+|result=ok)$' "$work/kv")"
# (the secrets kept in the database aren't known on the machine: the server that reads this part knows them, and takes them out)
check '…no planted value in it (but the stored ones, which only the server knows)' "the stored SMTP password; a provider's stored client secret; a webhook's stored signing secret; " "$(leaks "$work/kv")"
check '…deploy/.env'"'"'s names: a public setting'"'"'s value, set for any other, nothing for an empty one (quoted or not), "-" for a line that isn'"'"'t a setting' \
  "env=STORAGE_DRIVER=disk env=BETTER_AUTH_SECRET=set env=FOO_SECRET=set env=SOMETHING_QUOTED=set env=EMPTY_QUOTED= env=EMPTY_PLAIN= env=-=" \
  "$(grep -E '^env=(STORAGE_DRIVER|BETTER_AUTH_SECRET|FOO_SECRET|SOMETHING_QUOTED|EMPTY_QUOTED|EMPTY_PLAIN|-)=' "$work/kv" | tr '\n' ' ' | sed 's/ $//')"
check '…the server'"'"'s memory settings (0.10.2, read N6): SERVER_MEMORY and the image'"'"'s two allocator settings shown with their values' \
  "env=SERVER_MEMORY=1536m env=MALLOC_ARENA_MAX=4 env=VIPS_CONCURRENCY=2" "$(grep -E '^env=(SERVER_MEMORY|MALLOC_ARENA_MAX|VIPS_CONCURRENCY)=' "$work/kv" | tr '\n' ' ' | sed 's/ $//')"
check '…no value but a public setting'"'"'s: every env= line of a name not in PUBLIC_SETTINGS says set or nothing' 0 \
  "$(cd "$d" && bash -c 'source ./lib.sh; for n in $PUBLIC_SETTINGS; do echo "$n"; done' > "$work/public"; grep '^env=' "$work/kv" | sed 's/^env=//' | while IFS='=' read -r n v; do grep -qxF -- "$n" "$work/public" || [ "$v" = set ] || [ -z "$v" ] || [ "$n" = - ] || echo "$n"; done | wc -l)"
check '…the services Compose runs here, the video service among them, and its log read (never the Claude bot'"'"'s)' "1 1 0" \
  "$(grep -c '^line=Services here: server, web, video, backup, postgres, redis, caddy, livekit, claude-bot$' "$work/kv") $(grep -c '^log=video$' "$work/kv") $(grep -c '^log=claude-bot$' "$work/kv")"
check '…doctor'"'"'s checks under its headings, voice'"'"'s in a section of its own' "1 1 1" \
  "$(grep -c '^line=-- The containers --$' "$work/kv") $(grep -c '^line=✓ web is running and healthy$' "$work/kv") $(sed -n '/^section=voice$/,/^section=/p' "$work/kv" | grep -c '^line=✓ LiveKit answers (the stand-in)$')"
check '…the machine: memory in kB, its processors, its system, no host name' "memory=4004864 1 1 0" \
  "$(grep '^memory=' "$work/kv") $(grep -c '^line=Processors: [0-9]* (x86_64)$' "$work/kv") $(grep -c '^line=System: Ubuntu 24.04.1 LTS, Linux 6.8.0-45-generic$' "$work/kv") $(grep -c "$(hostname)" "$work/kv")"
check '…a log'"'"'s lines cleaned as the helper'"'"'s are (addresses cut too), its count beside them' "1 1 0" \
  "$(grep -c '^line=.*client: 192.0.2.0/24' "$work/kv") $(sed -n '/^log=web$/{n;p}' "$work/kv" | grep -c '^seen=[1-9]') $(grep -c '192.0.2.44' "$work/kv")"
LOG_LONG=1 report --machine --format kv > "$work/long.kv"
check 'a line past 16,000 bytes: cut at its last space before them, so nothing is left half there (fix round 1)' "0 yes" \
  "$(grep -c 'STRADD' "$work/long.kv") $(awk '/^line=2026-11-08T10:00:00Z error: abcdefghi/ { if (length($0) <= 16005 && $0 ~ /abcdefghi $/) ok = 1 } END { print ok ? "yes" : "no" }' "$work/long.kv")"
check '--machine without --format kv: refused' 1 "$(report --machine > /dev/null 2>&1; echo $?)"

# ------------------------------------------------------------ the whole report, the server in its container, Postgres not answering
start=$(date +%s%N)
report --print > "$work/full"; code=$?
check 'deploy/slandr report --print (the server running, its Postgres not answering): exits 0, the server'"'"'s part asked in its container' "0 1 0" \
  "$code $(calls | grep -c 'exec server;') $(calls | grep -c 'run server;' || true)"
check '…a report, from the server'"'"'s script (its headings in the shared order)' "# Slandr support report|Slandr and the install|The machine|Doctor's checks|Voice, checked from the machine|Health, as the server sees it|Settings|Errors in the last 24 hours|Not in this report" \
  "$(head -n 1 "$work/full")|$(sed -n 's/^## //p' "$work/full" | paste -sd'|')"
check '…no planted value in it' '' "$(leaks "$work/full")"
check '…no log line in it, only how many were left out, and why' "1 1 0" \
  "$(grep -c '^Left out: server 9, web 10, video 9, backup 9, postgres 9, redis 9, livekit 9, caddy 9\.$' "$work/full") $(grep -c "^Every log line (the errors above are only counted): the secrets kept in the database couldn't be looked up to take them out (Postgres didn't answer)\.$" "$work/full") $(grep -c 'says hello from the planted log' "$work/full")"
check '…the allowlisted values shown, every other name set or unset' "1 1 1 1 1 1 1" \
  "$(grep -cE '^STORAGE_DRIVER +disk$' "$work/full") $(grep -cE '^PUBLIC_URL +chat\.example\.org$' "$work/full") $(grep -cE '^DOMAIN +chat\.example\.org$' "$work/full") $(grep -cE '^FOO_SECRET +set$' "$work/full") $(grep -cE '^EMPTY_QUOTED +unset$' "$work/full") $(grep -cE '^ANTHROPIC_API_KEY +set$' "$work/full") $(grep -c '^(1 line not named as a setting, left out)$' "$work/full")"
check '…every name in deploy/.env is there' 0 \
  "$(sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' "$d/.env" | while read -r n; do grep -qE "^$n +(set|unset|.+)$" "$work/full" || echo "$n"; done | wc -l)"
check '…what the settings make: voice, TURN on 443, the profiles (one nobody knows counted, not named)' "1 1 1 0" \
  "$(grep -c '^Voice: on, beside Slandr$' "$work/full") $(grep -c '^TURN on 443: on$' "$work/full") $(grep -c '^Running beside Slandr: Caddy, voice and 1 other profile$' "$work/full") $(grep -c 'mystery-profile' "$work/full")"
check '…the machine as people know its size (a 4 GB VPS), how it was installed, the video service named' "1 1 1" \
  "$(grep -c '^Memory: about 4 GB (3,911 MB seen)$' "$work/full") $(grep -c '^Installed: Docker Compose from deploy/$' "$work/full") $(grep -c '^Services here: .*video' "$work/full")"
check '…the mail server not read (the database didn'"'"'t answer), and Health said as far as it got' "1 1" \
  "$(grep -c "^Mail server: not read (the database didn't answer)$" "$work/full") $(sed -n '/^## Health, as the server sees it$/,/^## /p' "$work/full" | grep -c '^Looked ')"
check '…a doctor line keeps the machine'"'"'s own address (DNS publishes it)' 1 "$(grep -c '203\.0\.113\.7' "$work/full" | awk '{ print ($1 > 0) }')"
# Docker older than Slandr's floor (1.0.0): doctor's ✗ for it in the report's doctor section, under the machine
DOCKER_VERSION=27.3.1 report --print > "$work/full27"
check '…on Docker 27.3.1: doctor'"'"'s ✗ naming it and the floor, under The machine in its section; the machine'"'"'s Docker line names it' "1 1" \
  "$(sed -n '/^## Doctor/,/^## Voice/p' "$work/full27" | sed -n '/^-- The machine --$/,/^-- /p' | grep -c '^✗ Docker 27.3.1 is on this machine, and from 1.0.0 Slandr needs Docker 28 or newer') $(grep -c 'Docker: 27.3.1, Compose 2.29.7' "$work/full27")"

# ------------------------------------------------------------ the server not running: a one-off container
report > "$work/written.out" 2>&1; code=$?
file=$(ls "$d"/support-report-*.txt 2>/dev/null | head -n 1)
check 'deploy/slandr report: writes deploy/support-report-<time>.txt, only its owner can read it, says where and what to do' "0 -rw------- 1 1" \
  "$code $(stat -c %A "$file" 2>/dev/null) $(grep -c "^Wrote deploy/support-report-[0-9-]*\.txt (only you can read it)\.$" "$work/written.out") $(grep -c '^Read it before you share it. Nothing has been sent anywhere\.$' "$work/written.out")"
check '…git ignores it' "deploy/$(basename "$file")" "$(git -C "$repo" check-ignore "deploy/$(basename "$file")")"
check '…the same report as --print'"'"'s (but for when it was made)' "" "$(diff <(grep -v '^Made \|^Looked \|^Memory: .* available of\|^The server.s container\|^Disk: ' "$file") <(grep -v '^Made \|^Looked \|^Memory: .* available of\|^The server.s container\|^Disk: ' "$work/full"))"
rm -f "$d"/support-report-*.txt
RUNNING="web video backup postgres redis caddy livekit" report --print > "$work/oneoff"; code=$?
check 'the server not running: its part in a one-off container (compose run --rm --no-deps), not asked in its own' "0 0 1" \
  "$code $(calls | grep -c 'exec server;' || true) $(calls | grep -c 'run server;')"
check '…a report all the same, no planted value in it, and not the one-off container'"'"'s memory said as the server'"'"'s' "# Slandr support report||0" \
  "$(head -n 1 "$work/oneoff")|$(leaks "$work/oneoff")|$(grep -c "^The server's container" "$work/oneoff")"
check '--print writes no file' 0 "$(ls "$d"/support-report-*.txt 2>/dev/null | wc -l)"

# ------------------------------------------------------------ made here alone: the server's part can't run, then Docker is down too
SERVER_FAIL=1 report --print > "$work/alone"; code=$?
check 'the server'"'"'s part failing in both places: a report made on the machine alone, tried both ways first' "0 1 1 # Slandr support report" \
  "$code $(calls | grep -c 'exec server;') $(calls | grep -c 'run server;') $(head -n 1 "$work/alone")"
check '…no planted value in it' '' "$(leaks "$work/alone")"
shared=$(sed -n "s/^  { id: '\(slandr\|machine\|doctor\|voice\|settings\|errors\|missing\)', title: [\"']\(.*\)[\"'] },\$/\2/p" "$repo/packages/shared/src/supportReport.ts" | paste -sd'|')
check '…its headings are the shared ones (packages/shared/src/supportReport.ts), in their order' "$shared" "$(sed -n 's/^## //p' "$work/alone" | paste -sd'|')"
check '…its title, when, and the reminder as the shared form writes them' "$(sed -n '2,4p' "$work/full" | sed '2s/^Made .*,/Made,/')" "$(sed -n '2,4p' "$work/alone" | sed '2s/^Made .*,/Made,/')"
check '…the settings'"'"' names with no value at all (not even the allowlisted ones), the log lines counted only' "1 1 0 1 1" \
  "$(grep -cE '^STORAGE_DRIVER +set$' "$work/alone") $(grep -cE '^EMPTY_QUOTED +unset$' "$work/alone") $(grep -c 'chat.example.org$' "$work/alone") $(grep -c '^Left out: server 9, web 10, video 9, backup 9, postgres 9, redis 9, livekit 9, caddy 9\.$' "$work/alone") $(grep -c 'says hello' "$work/alone" | awk '{ print ($1 == 0) }')"
check '…the machine'"'"'s memory in the same words as the server'"'"'s script' "$(grep '^Memory: about' "$work/full")" "$(grep '^Memory: about' "$work/alone")"
check '…what'"'"'s missing, said' 1 "$(grep -c "^Health as the server sees it, the mail server and the server's own errors: the server's part couldn't run" "$work/alone")"
check '…a backtick in a line can'"'"'t close its block (every block is three backticks, open and shut)' 0 "$(grep -c '^``' "$work/alone" | awk '{ print $1 % 2 }')"
DOCKER_DOWN=1 report --print > "$work/down"; code=$?
check 'Docker down: still a report (made here alone), doctor said not to have got through, no planted value' "0 # Slandr support report 1 " \
  "$code $(head -n 1 "$work/down") $(grep -c "^Docker: not answering" "$work/down") $(leaks "$work/down")"

# ------------------------------------------------------------ the machine's size and kind
ROOT=$work/pi UNAME_M=aarch64 report --machine --format kv > "$work/pi.kv"
SERVER_FAIL=1 ROOT=$work/pi UNAME_M=aarch64 report --print > "$work/pi.report"
check 'a Pi 5 with 8 GB (arm64): about 8 GB, its board, installed on a Pi' "memory=8245000 1 1 install=pi 1" \
  "$(grep '^memory=' "$work/pi.kv") $(grep -c '^line=Board: Raspberry Pi 5 Model B Rev 1.0$' "$work/pi.kv") $(grep -c '^line=Processors: [0-9]* (aarch64)$' "$work/pi.kv") $(grep '^install=' "$work/pi.kv") $(grep -c '^Memory: about 8 GB (8,052 MB seen)$' "$work/pi.report")"
ROOT=$work/do report --machine --format kv > "$work/do.kv"
check 'DigitalOcean'"'"'s one-click image: told by its first-boot script' "install=digitalocean" "$(grep '^install=' "$work/do.kv")"
printf 'SLANDR_INSTALL=coolify\n' >> "$d/.env"
check 'SLANDR_INSTALL in deploy/.env wins over what the machine looks like, and is a public setting' "install=coolify env=SLANDR_INSTALL=coolify" \
  "$(ROOT=$work/do report --machine --format kv | grep -E '^(install|env=SLANDR_INSTALL)=' | paste -sd' ')"
sed -i '/^SLANDR_INSTALL=/d' "$d/.env"

# ------------------------------------------------------------ the stored secrets, with a database of the test's own
if [ -n "${REPORT_TEST_DATABASE_URL:-}" ] && [ -n "${REPORT_TEST_REDIS_URL:-}" ]; then
  cat > "$work/plant.mts" <<'TS'
import { createRequire } from 'node:module'
const src = `${process.env.REPO}/apps/server/src`
const require = createRequire(`${src}/app.ts`)
const { getDb, closeDb } = await import(`${src}/db/index.ts`)
const { encryptSecret } = await import(`${src}/lib/secrets.ts`)
const { SMTP_SECRET } = await import(`${src}/lib/mailer.ts`)
const { PROVIDER_SECRET } = await import(`${src}/lib/signInProviders.ts`)
const { OUTGOING_SECRET } = await import(`${src}/lib/outgoing.ts`)
const Redis = require('ioredis')
const pool = (getDb() as unknown as { $client: { query: (q: string, v?: unknown[]) => Promise<unknown> } }).$client
const e = process.env
await pool.query(`update instance_settings set smtp_host = 'mail.example.org', smtp_port = 465, smtp_encryption = 'tls', smtp_username = $1, smtp_password = $2 where id = 1`, [e.EMAIL, encryptSecret(e.STORED_SMTP!, SMTP_SECRET)])
await pool.query(`delete from sign_in_providers where id = 'report-test'`)
await pool.query(`insert into sign_in_providers (id, kind, name, client_id, client_secret) values ('report-test', 'github', 'GitHub', 'cid', $1)`, [encryptSecret(e.STORED_PROVIDER!, PROVIDER_SECRET)])
await pool.query(`insert into "user" (id, name, email) values ('report-test-u', 'Report Test', 'report-test@example.org') on conflict do nothing`)
const s = await pool.query(`insert into servers (name, owner_id) values ('Report test', 'report-test-u') returning id`) as { rows: { id: string }[] }
await pool.query(`insert into outgoing_webhooks (server_id, name, url, secret, events) values ($1, 'Report test', 'https://hooks.example.org/x', $2, '{message.created}')`, [s.rows[0].id, encryptSecret(e.STORED_HOOK!, OUTGOING_SECRET)])
const r = new Redis(e.REPORT_TEST_REDIS_URL)
const now = Date.now()
await r.del('slandr:errors')
await r.lpush('slandr:errors', JSON.stringify({ t: now - 2000, lv: 'error', m: `kept raw: ${e.STORED_SMTP} ${e.STORED_HOOK} ${e.BOT} ${e.EMAIL} ${e.SECRET}` }))
await r.lpush('slandr:errors', JSON.stringify({ t: now - 1000, lv: 'error', m: 'An honest server error, 42 of them · GET /api/servers' }))
await r.quit()
await closeDb()
process.exit(0)
TS
  (cd "$repo/apps/server" && env -i PATH="$PATH" HOME="${HOME:-/}" REPO="$repo" DATABASE_URL="$REPORT_TEST_DATABASE_URL" REPORT_TEST_REDIS_URL="$REPORT_TEST_REDIS_URL" \
    BETTER_AUTH_SECRET="$SECRET" EMAIL="$EMAIL" STORED_SMTP="$STORED_SMTP" STORED_PROVIDER="$STORED_PROVIDER" STORED_HOOK="$STORED_HOOK" BOT="$BOT" SECRET="$SECRET" \
    node --import tsx "$work/plant.mts") > "$work/plant.log" 2>&1
  check 'planted in the database (sealed) and in the server'"'"'s kept errors' 0 "$?"
  # (the server's part asks this database and Redis from here on)
  export USE_DB=1
  report --print > "$work/db"; code=$?
  check 'with the database answering: a report, no planted value in it (the stored secrets taken out by value)' "0 # Slandr support report " \
    "$code $(head -n 1 "$work/db") $(leaks "$work/db")"
  check '…the log lines in it this time (each of the 8 services'"'"'), each secret replaced' "1 1 1 1" \
    "$(grep -c 'error: stored values ‹secret› then ‹secret› then ‹secret›' "$work/db" | awk '{ print ($1 == 8) }') $(grep -c 'error: bare ‹token› and Authorization: Bearer ‹secret› and GET /api/x?‹query› failed' "$work/db" | awk '{ print ($1 == 8) }') $(grep -c 'mail smtps://user:‹secret›@mail.example.org:465 failed for ‹email›' "$work/db" | awk '{ print ($1 == 8) }') $(grep -c '"credential":"‹secret›"} and credential=‹secret›' "$work/db" | awk '{ print ($1 == 8) }')"
  check '…the server'"'"'s own kept errors, cleaned again as they'"'"'re read; an honest one as Recent errors has it' "1 1" \
    "$(grep -c 'kept raw: ‹secret› ‹secret› ‹token› ‹email› ‹secret›' "$work/db") $(grep -c '  error  An honest server error, 42 of them · GET /api/servers$' "$work/db")"
  check '…the mail server: its host, port and encryption, the user name and password as set only' 1 \
    "$(grep -c '^Mail server: mail.example.org, port 465, TLS; user name set, password set$' "$work/db")"
  check '…a line with backticks in a longer fence, so it can'"'"'t end its block' "1 1" \
    "$(grep -c '^`````$' "$work/db" | awk '{ print ($1 == 2) }') $(grep -c 'with `backticks` and ```` a fence of four' "$work/db" | awk '{ print ($1 == 8) }')"
  check '…nothing about the log lines left out' 0 "$(grep -c '^Left out:' "$work/db")"
# ------------------------------------------------------------ a day of errors from every service, timed
  start=$(date +%s%N)
  LOG_FLOOD=5000 report --print > "$work/flood"; code=$?
  ms=$(( ($(date +%s%N) - start) / 1000000 ))
  bytes=$(wc -c < "$work/flood")
  echo "      (5,000 lines read from each of 8 services: ${ms} ms, ${bytes} bytes)"
  check '…a day of errors from every service (5,000 lines each), the newest 60 of each in it: a report under 1 MB, in under 10 seconds here' "0 yes yes" \
    "$code $([ "$bytes" -lt 1048576 ] && echo yes) $([ "$ms" -lt 10000 ] && echo yes)"

  check '…with 60 lines from each service' 8 "$(grep -c '^\[[a-z]*\] 50[0-9][0-9] errors and warnings in the last day, the newest 60 here$' "$work/flood")"
else
  echo "SKIP  the stored secrets (REPORT_TEST_DATABASE_URL and REPORT_TEST_REDIS_URL, a migrated database and a Redis of the test's own)"
fi

# ------------------------------------------------------------ a day of errors from every service, timed
start=$(date +%s%N)
LOG_FLOOD=5000 report --print > "$work/flood"; code=$?
ms=$(( ($(date +%s%N) - start) / 1000000 ))
bytes=$(wc -c < "$work/flood")
echo "      (5,000 lines read from each of 8 services: ${ms} ms, ${bytes} bytes)"
check 'a day of errors from every service (5,000 lines each): a report under 1 MB, in under 10 seconds here' "0 yes yes" \
  "$code $([ "$bytes" -lt 1048576 ] && echo yes) $([ "$ms" -lt 10000 ] && echo yes)"

check 'no call to docker it wasn'"'"'t expecting, all along' 0 "$(cat "$UNEXPECTED" 2>/dev/null | wc -l)"
echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
