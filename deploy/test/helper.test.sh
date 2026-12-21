#!/usr/bin/env bash
# The host helper (0.9.18, deploy/helper.sh), on a copy of deploy/ with stand-ins for docker, curl and getent on its
# PATH, so nothing real is touched. Crafted requests that must all be refused (a bad signature, expired, set too far
# ahead, an id handled before, an id that's a path, unknown, extra, missing, repeated and reordered keys, carriage
# returns and NUL bytes, shell characters, too long, an unknown operation, a link instead of a file, the server, a
# service Compose doesn't know, past its limits, no secret to check with), each leaving nothing done and the inbox
# empty; then good ones acted on (ping, doctor, logs, restart one and all), what comes back free of every secret,
# and a run cut off partway answered as interrupted. Updating (0.9.18, later): requests for a branch, a ref
# expression, a tag name, an older version, one that isn't the newest release (before and after fetching), on a
# branch or a changed copy, all refused; the newest one handed to update.sh (a stand-in here: the real one is the
# drill on a scratch stack) and its end handed back with its log cleaned; its own limit (three a day); check-release
# against a repository of its own with release tags, and one that doesn't answer. set-domain (0.9.18, later): names it
# must refuse (an IP address, sslip.io and nip.io, special-use names, a trailing dot, capitals, shell characters), only
# from the temporary address, only to a name whose A and AAAA records (and turn.<name>'s, TURN on) all point here;
# the change written and Compose started again; back to the temporary address by itself when the new one doesn't
# answer over HTTPS (or Compose fails), stuck when neither does; its limit; a drill's DOMAIN_TEST_SUFFIX. The signatures here are made with openssl and the key with
# node, not with the helper's own code, and lib.sh's key is checked against node's: the server's and the helper's
# must agree.
#   bash deploy/test/helper.test.sh            (CI; HELPER_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
# The helper tells a systemd run by INVOCATION_ID; a CI runner that is itself a systemd service passes one down, and
# every run here is by hand
unset INVOCATION_ID
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${HELPER_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-helper.XXXXXX") || { echo "helper.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
d="$work/deploy"
mkdir -p "$d" "$work/bin"
cp "$repo"/deploy/*.sh "$repo/deploy/slandr" "$d/"
cp "$repo/package.json" "$work/"
inbox="$d/helper/inbox" outbox="$d/helper/outbox" state="$d/helper/state"
mkdir -p "$inbox" "$outbox"
SECRET=7f3c1e0b9a8d4c2e6f1a0b3c5d7e9f11a2b4c6d8e0f1a3b5c7d9e1f3a5b7c9d1
PGPASS=correct-horse-battery-staple-42
# Redis's password (0.10.0): in deploy/.env, and in an address a log names (REDIS_URL's shape: no user name)
REDISPW=4d2a6c8e0f1b3d5a7c9e2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a
# An earlier root secret, still listed after a rotation (0.10.0, S97): requests signed with its key are taken, and it's
# taken out of what comes back on its own (it's in the docker stand-in's log below)
OLDSECRET=9c1e7a5b3d2f4e6a8b0c1d3e5f7a9b2c4d6e8f0a1b3c5d7e9f2a4b6c8d0e1f3a
cat > "$d/.env" <<ENV
PUBLIC_URL=https://slandr.example
COMPOSE_PROFILES=
HTTP_PORT=8080
POSTGRES_PASSWORD=$PGPASS
BETTER_AUTH_SECRET="$SECRET"
LIVEKIT_API_SECRET='quoted-livekit-secret-value' # a comment after a quoted value
SMTP_SOMETHING=unquoted-secret-value # a comment after an unquoted one
REDIS_PASSWORD=$REDISPW
BETTER_AUTH_PREVIOUS_SECRETS= $OLDSECRET ,$SECRET
BETTER_AUTH_ROTATED_AT=$(( $(date +%s) - 60 ))
ENV
export DOCKER_LOG="$work/docker.log" RUNNING="server web backup postgres redis" SERVICES="server web backup postgres redis"

# The helper's own PATH, with the stand-ins first (only in this copy: the real one is fixed)
sed -i "s|^export PATH=/usr/local/sbin|export PATH=$work/bin:/usr/local/sbin|" "$d/helper.sh"

# docker: Compose's services (SERVICES) and running ones (RUNNING), one stopped for using too much memory (OOM), a log
# full of secrets for logs, restart logged (failing with RESTART_FAIL); anything else it isn't expecting is logged as such
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
args="$*"
case "$args" in
  "compose version"|info) [ -z "${DOCKER_DOWN:-}" ]; exit ;;
  "info -f "*) echo /nonexistent/docker; exit 0 ;;
  # deploy/slandr report (0.10.0, K9): the versions it names; doctor and set-domain ask it too (1.0.0: DOCKER_VERSION)
  "version -f {{.Server.Version}}") echo "${DOCKER_VERSION:-29.1.3}"; exit 0 ;;
  "compose version --short") echo 2.29.7; exit 0 ;;
  "network inspect "*) exit 1 ;;
  "compose -f compose.yml config --services") printf '%s\n' $SERVICES; exit 0 ;;
  "compose -f compose.yml ps --status running --services") printf '%s\n' $RUNNING; exit 0 ;;
  "compose -f compose.yml ps -a --format {{.State}} "*) if [ "${args##* }" = "${EXITED:-}" ]; then echo exited; else echo running; fi; exit 0 ;;
  "compose -f compose.yml ps -a --format {{.Health}} "*) if [ "${args##* }" = "${EXITED:-}" ]; then echo; else echo "${HEALTH:-healthy}"; fi; exit 0 ;;
  "compose -f compose.yml ps -aq "*) echo "cid-${args##* }"; exit 0 ;;
  "inspect -f {{.State.OOMKilled}} {{.RestartCount}} {{.State.StartedAt}} cid-"*)
    # OOM: that service's OOMKilled set; RESTARTS: how many times Docker started each, STARTED: when it last did
    if [ "${args##*cid-}" = "${OOM:-}" ]; then oomk=true; else oomk=false; fi
    echo "$oomk ${RESTARTS:-0} ${STARTED:-2026-01-01T00:00:00.000000000Z}"; exit 0 ;;
  # Redis asked without its password (0.10.0, doctor): what it answers (REDIS_PING)
  "compose -f compose.yml exec -T redis sh -c "*) echo "exec redis;" >> "$DOCKER_LOG"; echo "${REDIS_PING:-NOAUTH Authentication required.}"; exit 0 ;;
  # nginx's error log, a file in the web container (0.9.19)
  "compose -f compose.yml exec -T web sh -c "*)
    echo "exec web;" >> "$DOCKER_LOG"
    # NGINX_LOGS: the helper's own command run on a folder standing in for the container's (0.9.19, part eleven)
    if [ -n "${NGINX_LOGS:-}" ]; then sh -c "$(printf '%s' "${args#compose -f compose.yml exec -T web sh -c }" | sed "s#/var/log/nginx/slandr#$NGINX_LOGS#")"; exit 0; fi
    echo '2026/10/19 09:59:00 [error] 30#30: *9 open() "/usr/share/nginx/html/nope" failed (2: No such file or directory), client: 192.0.2.44, server: _, request: "GET /nope HTTP/1.1"'
    exit 0 ;;
  "compose -f compose.yml logs --no-color --no-log-prefix --timestamps --since 24h --tail 5000 "*)
    echo "logs ${args##* }" >> "$DOCKER_LOG"
    cat <<'LOG'
{"level":30,"time":1,"msg":"listening"}
{"level":50,"msg":"login failed for ada@example.com from 203.0.113.77","password":"hunter2hunter2"}
2026/10/19 10:00:00 [error] 12#12: upstream timed out, client: 198.51.100.23, request: "GET /api/invites/AbC123xyz?token=deadbeefcafe HTTP/1.1"
ERROR: connection to postgres://slandr:correct-horse-battery-staple-42@postgres:5432 refused
2026-10-19T10:00:01Z WARN Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 from 2001:db8:85a3:1:2:8a2e:370:7334
info: all good here
FATAL: reset link https://slandr.example/reset-password?token=r3s3tt0k3nvalue sent, jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJlc2ln
error: secret=quoted-livekit-secret-value in cookie better-auth.session_token=s3ss10nt0k3n.sig
2026/10/19 10:00:02 [error] 12#12: upstream reset, request: "POST /api/webhooks/7b1f0c2e-1111-4222-8333-944445555666/wh00ktok3nsecret HTTP/1.1"
2026/10/19 10:00:03 [warn] 12#12: GET /i/InV1teC0de and /api/friends/links/Fr1endL1nk9 failed
ERROR: could not connect to postgres://slandr:p%40ss%2Fw0rd-encoded@db:5432/slandr
ERROR:  duplicate key value violates unique constraint "user_email_key" DETAIL:  Key (email)=(leaked.person@example.com) already exists
error: unquoted-secret-value and 9c1e7a5b3d2f4e6a8b0c1d3e5f7a9b2c4d6e8f0a1b3c5d7e9f2a4b6c8d0e1f3a showed up here, from redis://:4d2a6c8e0f1b3d5a7c9e2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f4a@redis:6379 and rediss://:0therRedisPass9@cache:6380
error: bot slandr_Q2xhbmRyQm90VG9rZW5WYWx1ZTEyMzQ1Njc4OTAx refused, x-api-key: sk-ant-api03-Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFi, {"username":"1730000000:u1","credential":"Vq7mPz3kR9tL2wXc8bNf"} turn credential=Tq8nRz4kS0uM3xYd9cOg, ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8 AKIAIOSFODNN7EXAMPL2 sk_live_51Habcdefghijklmnopqrstu dop_v1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb aws_secret_access_key=sakEr4tQw9plantedAwsSecret0 private_key=pkQw3rPlantedVapidPrivate77 cookie __Host-slandr.known=IcW_JPb7ckeXlm75ubaGcqgI-2fWdRxhKfq; -----BEGIN PRIVATE KEY-----MIIEvQIBADANBgkqhkiG9w0BAQEFAASC
LOG
    exit 0 ;;
  "compose -f compose.yml restart "*) echo "restart ${args#compose -f compose.yml restart }" >> "$DOCKER_LOG"; exit "${RESTART_FAIL:-0}" ;;
  # set-domain (0.9.18): Compose started again with deploy/.env as it is then (the address it names, logged)
  "compose -f compose.yml up -d --no-build --wait")
    addr=$(sed -n 's/^PUBLIC_URL=https:\/\///p' .env); echo "up $addr" >> "$DOCKER_LOG"
    # The temporary address isn't forwarded while the new one is being tried (MOVED_FROM comes after)
    grep -q '^MOVED_FROM=' .env && echo "unexpected: MOVED_FROM set before the new address answered" >> "$DOCKER_LOG"
    # ABORT_UP: the helper's run stopped partway (a signal to the request's subshell, timeout's parent), once
    if [ -n "${ABORT_UP:-}" ] && [ ! -e "$ABORT_UP" ]; then
      : > "$ABORT_UP"; kill -TERM "$(ps -o ppid= -p "$PPID" | tr -d ' ')"
    fi
    [ "$addr" != "${UP_FAIL:-}" ]; exit ;;
  "compose -f compose.yml up -d --no-build --wait caddy")
    echo "up-caddy $(sed -n 's/^PUBLIC_URL=https:\/\///p' .env)" >> "$DOCKER_LOG"; exit "${CADDY_FAIL:-0}" ;;
esac
echo "unexpected: docker $args" >> "$DOCKER_LOG"
exit 3
SH
# curl and getent: the site answering, as doctor asks it; for set-domain, https://<name> not answering for the names in
# HTTPS_DOWN, and each name resolving to 203.0.113.7 unless DNS4 or DNS6 says otherwise ("name=address …"); ip: this
# machine's own IPv6 addresses (OWN6)
cat > "$work/bin/curl" <<'SH'
#!/bin/bash
for a in "$@"; do
  case $a in https://*/api/instance) n=${a#https://}; n=${n%%/*}; [[ " ${HTTPS_DOWN:-} " == *" $n "* ]] && exit 7 ;; esac
done
case "$*" in
  *api.ipify.org*) echo 203.0.113.7 ;;
  *-w*) echo 200 ;;
  */api/instance*) echo '{"instance":{"version":"0.9.18"}}' ;;
esac
exit 0
SH
cat > "$work/bin/getent" <<'SH'
#!/bin/bash
map=${DNS4:-}; [ "$1" = ahostsv6 ] && map=${DNS6:-}
found=''
for pair in $map; do [ "${pair%%=*}" = "$2" ] && found="$found ${pair#*=}"; done
if [ "$1" = ahostsv6 ]; then for x in $found; do echo "$x STREAM $2"; done; exit 0; fi
for x in ${found:-203.0.113.7}; do [ "$x" = none ] || echo "$x STREAM $2"; done
SH
cat > "$work/bin/ip" <<'SH'
#!/bin/bash
for x in ${OWN6:-}; do echo "2: eth0    inet6 $x/64 scope global"; done
SH
chmod +x "$work/bin/docker" "$work/bin/curl" "$work/bin/getent" "$work/bin/ip"

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}
check 'the copy'"'"'s PATH has the stand-ins first (and the real one is the fixed list)' "1 1" \
  "$(grep -c "^export PATH=$work/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin$" "$d/helper.sh") $(grep -c '^export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin$' "$repo/deploy/helper.sh")"

# The key, as the server makes it (node's HKDF), and signatures with openssl
KEY=$(SECRET=$SECRET node -e "const { hkdfSync } = require('node:crypto'); process.stdout.write(Buffer.from(hkdfSync('sha256', Buffer.from(process.env.SECRET), Buffer.alloc(0), Buffer.from('slandr host helper'), 32)).toString('hex'))")
check 'lib.sh'"'"'s helper_key is the server'"'"'s (HKDF-SHA256 of BETTER_AUTH_SECRET, its quotes taken off as Compose does)' "$KEY" "$(cd "$d" && bash -c 'source ./lib.sh; helper_key')"
check 'env_value reads deploy/.env as Compose does: quotes off, a comment after a value left out' "quoted-livekit-secret-value|unquoted-secret-value|https://slandr.example" \
  "$(cd "$d" && bash -c 'source ./lib.sh; printf "%s|%s|%s" "$(env_value LIVEKIT_API_SECRET)" "$(env_value SMTP_SOMETHING)" "$(env_value PUBLIC_URL)"')"
check 'lib.sh'"'"'s hmac_sha256 is openssl'"'"'s' \
  "$(printf 'a\nb\n' | openssl dgst -sha256 -mac HMAC -macopt "hexkey:$KEY" | awk '{print $NF}')" "$(cd "$d" && printf 'a\nb\n' | bash -c "source ./lib.sh; hmac_sha256 $KEY")"
mac_of() { printf '%s' "$1" | openssl dgst -sha256 -mac HMAC -macopt "hexkey:${2:-$KEY}" | awk '{print $NF}'; }
uuid() { cat /proc/sys/kernel/random/uuid; }
soon() { echo $(( $(date +%s) + 300 )); }
# A request: its lines, signed (MAC=… to give another), into the inbox as <id>.req
req() { # id, lines…
  local id=$1 body; shift
  body=$(printf '%s\n' "$@")
  printf '%s\nmac=%s\n' "$body" "${MAC:-$(mac_of "$body"$'\n')}" > "$inbox/$id.req"
}
st() { sed -n "s/^$2=//p" "$outbox/$1.status" 2>/dev/null | head -n 1; }
run_helper() { : > "$DOCKER_LOG"; (cd "$work" && bash "$d/helper.sh" run) > "$work/run.out" 2>&1; echo $?; }
calls() { cat "$DOCKER_LOG" 2>/dev/null | grep -v '^$' | tr '\n' ';'; }
empty_inbox() { [ -z "$(ls -A "$inbox")" ] && echo empty || ls -A "$inbox"; }
canary="$work/canary"

# ------------------------------------------------------------ refused, every one
# Refused before its signature is checked: logged, never answered in the outbox; after it, answered
SIGNED_REASONS=' expired expires service lines limit '
refused() { # name, reason expected, id, lines… (signed)
  local name=$1 want=$2 id=$3; shift 3
  req "$id" "$@"
  local code; code=$(run_helper)
  if [[ $SIGNED_REASONS == *" $want "* ]]; then
    check "$name: refused ($want) and answered, nothing run, the inbox empty" "0 refused $want  empty" "$code $(st "$id" state) $(st "$id" reason) $(calls) $(empty_inbox)"
  else
    check "$name: refused ($want), logged only (no answer), nothing run, the inbox empty" "0 no 1  empty" \
      "$code $([ -e "$outbox/$id.status" ] && echo yes || echo no) $(grep -c "^[^ ]* $id [^ ]* refused: $want\$" "$state/helper.log") $(calls) $(empty_inbox)"
  fi
}
id=$(uuid); MAC=$(mac_of "x" "$(printf '%064d' 0)") refused 'a bad signature' mac "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"
id=$(uuid); refused 'expired' expired "$id" v=1 "id=$id" op=ping by=u1 "expires=$(( $(date +%s) - 5 ))"
id=$(uuid); refused 'expiring an hour ahead' expires "$id" v=1 "id=$id" op=ping by=u1 "expires=$(( $(date +%s) + 3600 ))"
id=$(uuid); refused 'id=../x' bad-id "$id" v=1 "id=../x" op=ping by=u1 "expires=$(soon)"
id=$(uuid); refused 'another id inside than in its name' id-mismatch "$id" v=1 "id=$(uuid)" op=ping by=u1 "expires=$(soon)"
id=$(uuid); refused 'an unknown key' unknown-key "$id" v=1 "id=$id" op=ping cmd=reboot by=u1 "expires=$(soon)"
id=$(uuid); refused 'a key its operation doesn'"'"'t take (service on a ping)' extra-key "$id" v=1 "id=$id" op=ping service=web by=u1 "expires=$(soon)"
id=$(uuid); refused 'a missing key (restart without service)' missing-key "$id" v=1 "id=$id" op=restart by=u1 "expires=$(soon)"
id=$(uuid); refused 'a key twice' repeated-key "$id" v=1 "id=$id" op=restart service=web service=postgres by=u1 "expires=$(soon)"
id=$(uuid); refused 'keys out of order' malformed "$id" v=1 op=ping "id=$id" by=u1 "expires=$(soon)"
id=$(uuid); refused 'a line without =' malformed "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)" "just words"
id=$(uuid); refused 'a carriage return in a value' bad-service "$id" v=1 "id=$id" op=restart $'service=web\r' by=u1 "expires=$(soon)"
# (the helper works in deploy/, so ../canary is $work/canary)
id=$(uuid); refused 'service=web;touch' bad-service "$id" v=1 "id=$id" op=restart "service=web;touch ../canary" by=u1 "expires=$(soon)"
id=$(uuid); refused 'service=$(…)' bad-service "$id" v=1 "id=$id" op=restart "service=\$(touch ../canary)" by=u1 "expires=$(soon)"
id=$(uuid); refused 'service=`…`' bad-service "$id" v=1 "id=$id" op=restart "service=\`touch ../canary\`" by=u1 "expires=$(soon)"
id=$(uuid); refused 'service with a space and a flag' bad-service "$id" v=1 "id=$id" op=logs "service=web --tail" lines=5 by=u1 "expires=$(soon)"
id=$(uuid); refused 'service=../../etc' bad-service "$id" v=1 "id=$id" op=logs "service=../../etc" lines=5 by=u1 "expires=$(soon)"
id=$(uuid); refused 'lines that isn'"'"'t a number' bad-lines "$id" v=1 "id=$id" op=logs service=web 'lines=5;id' by=u1 "expires=$(soon)"
id=$(uuid); refused 'a too-long value' bad-service "$id" v=1 "id=$id" op=restart "service=$(printf 'a%.0s' {1..40})" by=u1 "expires=$(soon)"
id=$(uuid); refused 'an unknown operation (exec)' unknown-op "$id" v=1 "id=$id" op=exec by=u1 "expires=$(soon)"
id=$(uuid); refused 'an update without its version' missing-key "$id" v=1 "id=$id" op=update by=u1 "expires=$(soon)"
id=$(uuid); refused 'another version of the format' bad-v "$id" v=2 "id=$id" op=ping by=u1 "expires=$(soon)"
id=$(uuid); refused 'restart the server' service "$id" v=1 "id=$id" op=restart service=server by=u1 "expires=$(soon)"
id=$(uuid); refused 'restart a service Compose doesn'"'"'t know here (caddy, not in the profiles)' service "$id" v=1 "id=$id" op=restart service=caddy by=u1 "expires=$(soon)"
id=$(uuid); refused 'the Claude bot'"'"'s logs' service "$id" v=1 "id=$id" op=logs service=claude-bot lines=5 by=u1 "expires=$(soon)"
id=$(uuid); refused 'more than 500 lines' lines "$id" v=1 "id=$id" op=logs service=web lines=999 by=u1 "expires=$(soon)"
check 'nothing a request named was ever run (no canary file)' no "$([ -e "$canary" ] && echo yes || echo no)"

# Byte-level: the same lines but CRLF, no newline at the end, a NUL, a blank line, a file too big
raw() { # name, reason, id, file content (printf %b)
  printf '%b' "$4" > "$inbox/$3.req"
  local code; code=$(run_helper)
  check "$1: refused ($2), logged only, the inbox empty" "0 no 1 empty" \
    "$code $([ -e "$outbox/$3.status" ] && echo yes || echo no) $(grep -c "^[^ ]* $3 [^ ]* refused: $2\$" "$state/helper.log") $(empty_inbox)"
}
signed_body() { local id=$1 b; b=$(printf 'v=1\nid=%s\nop=ping\nby=u1\nexpires=%s\n' "$id" "$(soon)"); printf '%s\nmac=%s' "$b" "$(mac_of "$b"$'\n')"; }
id=$(uuid); raw 'CRLF line ends' bad-v "$id" "$(signed_body "$id" | sed 's/$/\r/')\r\n"
id=$(uuid); raw 'no newline at the end' malformed "$id" "$(signed_body "$id")"
id=$(uuid); raw 'a NUL byte (read as \\001, which no value takes)' bad-by "$id" "$(signed_body "$id" | sed 's/^by=u1$/by=u\\x001/')\n"
id=$(uuid); raw 'a blank line' malformed "$id" "\n$(signed_body "$id")\n"
id=$(uuid); raw 'a file over 1 KB' too-long "$id" "$(signed_body "$id")\n$(printf '#%.0s' {1..1100})\n"

# Not a request at all, a link, a second name
printf 'hello\n' > "$inbox/hello.txt"; mkdir "$inbox/somedir.req"
code=$(run_helper)
check 'files that aren'"'"'t requests (a name that isn'"'"'t one, a folder) are removed, unread' "0 empty" "$code $(empty_inbox)"
id=$(uuid); good="$work/elsewhere.req"
body=$(printf 'v=1\nid=%s\nop=restart\nservice=web\nby=u1\nexpires=%s\n' "$id" "$(soon)"); printf '%s\nmac=%s\n' "$body" "$(mac_of "$body"$'\n')" > "$good"
ln -s "$good" "$inbox/$id.req"
code=$(run_helper)
check 'a symbolic link to a good request: refused (logged), not followed, its target left alone' "0 no 1 0 empty 1" "$code $([ -e "$outbox/$id.status" ] && echo yes || echo no) $(grep -c "$id - refused: not a file" "$state/helper.log") $(calls | grep -c restart || true) $(empty_inbox) $([ -f "$good" ] && echo 1)"
ln "$good" "$inbox/$id.req" 2>/dev/null
code=$(run_helper)
check 'a second name (hard link) for a good request: refused (logged)' "0 no 1 0" "$code $([ -e "$outbox/$id.status" ] && echo yes || echo no) $(grep -c "$id - refused: linked" "$state/helper.log") $(calls | grep -c restart || true)"

# A request with a good request's id doesn't overwrite its answer
id=$(uuid); req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; run_helper >/dev/null
first_at=$(st "$id" at); sleep 1
MAC=$(printf '%064d' 0) req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; run_helper >/dev/null
check 'a forged request with a done request'"'"'s id: its answer stays as it was' "done $first_at" "$(st "$id" state) $(st "$id" at)"
# …and the very same request again is seen before: not acted on, answer unchanged
req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; code=$(run_helper)
check 'the same request again (a replay): not acted on, its answer unchanged, the log says so' "0 done $first_at 1" "$code $(st "$id" state) $(st "$id" at) $(grep -c "$id ping refused: seen before" "$state/helper.log")"

# No secret to check with: everything refused
sed -i 's/^BETTER_AUTH_SECRET=.*/BETTER_AUTH_SECRET=""/' "$d/.env"
id=$(uuid); req "$id" v=1 "id=$id" op=restart service=web by=u1 "expires=$(soon)"; code=$(run_helper)
check 'BETTER_AUTH_SECRET empty: refused (logged), nothing run' "0 no 1 " "$code $([ -e "$outbox/$id.status" ] && echo yes || echo no) $(grep -c "$id - refused: BETTER_AUTH_SECRET is empty" "$state/helper.log") $(calls | grep restart)"
sed -i "s/^BETTER_AUTH_SECRET=.*/BETTER_AUTH_SECRET=\"$SECRET\"/" "$d/.env"

# A rotated root secret (0.10.0, S97): the earlier one's key checks a request too while deploy/.env lists it, and stops
# when it doesn't
OLDKEY=$(SECRET=$OLDSECRET node -e "const { hkdfSync } = require('node:crypto'); process.stdout.write(Buffer.from(hkdfSync('sha256', Buffer.from(process.env.SECRET), Buffer.alloc(0), Buffer.from('slandr host helper'), 32)).toString('hex'))")
check 'helper_keys: the current secret'"'"'s key, then the earlier one'"'"'s (BETTER_AUTH_PREVIOUS_SECRETS: spaces and the current one left out)' "$KEY $OLDKEY " \
  "$(cd "$d" && bash -c 'source ./lib.sh; helper_keys' | tr '\n' ' ')"
req_under() { # key, id, lines…
  local key=$1 id=$2 body; shift 2
  body=$(printf '%s\n' "$@")
  printf '%s\nmac=%s\n' "$body" "$(mac_of "$body"$'\n' "$key")" > "$inbox/$id.req"
}
id=$(uuid); req_under "$OLDKEY" "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; code=$(run_helper)
check 'a request signed with the earlier secret'"'"'s key, a minute after the rotation: done' "0 done" "$code $(st "$id" state)"
cp "$d/.env" "$work/env.listed"
# 15 minutes after the rotation, or with no time written (by hand): the earlier key signs nothing, though it's listed
sed -i "s/^BETTER_AUTH_ROTATED_AT=.*/BETTER_AUTH_ROTATED_AT=$(( $(date +%s) - 901 ))/" "$d/.env"
check '…helper_keys 15 minutes after the rotation, or with no time written: the current secret'"'"'s key alone' "$KEY |$KEY " \
  "$(cd "$d" && bash -c 'source ./lib.sh; helper_keys' | tr '\n' ' ')|$(cd "$d" && sed -i '/^BETTER_AUTH_ROTATED_AT=/d' .env && bash -c 'source ./lib.sh; helper_keys' | tr '\n' ' ')"
id=$(uuid); req_under "$OLDKEY" "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; code=$(run_helper)
check '…a request signed with it then: refused (logged), not answered' "0 no 1" \
  "$code $([ -e "$outbox/$id.status" ] && echo yes || echo no) $(grep -c "$id ping refused: mac" "$state/helper.log")"
cp "$work/env.listed" "$d/.env"
sed -i 's/^BETTER_AUTH_PREVIOUS_SECRETS=.*/BETTER_AUTH_PREVIOUS_SECRETS=/' "$d/.env"
id=$(uuid); req_under "$OLDKEY" "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; code=$(run_helper)
check '…and once the list is emptied (rotate-secret --finish): refused (logged), not answered' "0 no 1" \
  "$code $([ -e "$outbox/$id.status" ] && echo yes || echo no) $(grep -c "$id ping refused: mac" "$state/helper.log")"
cp "$work/env.listed" "$d/.env"

# ------------------------------------------------------------ good requests, acted on
id=$(uuid); req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; code=$(run_helper)
check 'ping: done, and helper.status says it'"'"'s here (version 1, Slandr from package.json, run by hand)' \
  "0 done 3 $(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repo/package.json") hand ping,doctor,logs,restart,check-release,update,set-domain,report" \
  "$code $(st "$id" state) $(st helper helper) $(st helper slandr) $(st helper by) $(st helper ops)"
check '…files in the outbox readable by the server'"'"'s group, not by others (umask 027)' "-rw-r-----" "$(stat -c %A "$outbox/helper.status")"

id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(run_helper)
check 'doctor: done, its result and its checks as kv lines' "0 done 1" "$code $(st "$id" state) $([ -s "$outbox/$id.out" ] && echo 1)"
check '…every line of it level=… area=… text=…, version= first, result= last' 0 \
  "$(grep -cvE '^(version=[0-9.]+|level=(ok|bad|warn|info) area=[a-z]* text=.*|result=(ok|bad))$' "$outbox/$id.out")"
check '…with the containers checked, and the result it gave' "1 $(st "$id" result)" \
  "$(grep -c '^level=ok area=containers text=web is running and healthy$' "$outbox/$id.out") $(sed -n 's/^result=//p' "$outbox/$id.out")"
# Docker older than Slandr's floor (1.0.0): a ✗ in the machine's checks (so Health shows it), and the rest still run
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(DOCKER_VERSION=27.3.1 run_helper)
check 'doctor on Docker 27.3.1: result=bad, a ✗ in the machine'"'"'s checks naming it and the floor, the containers still checked' "0 done bad 1 1" \
  "$code $(st "$id" state) $(st "$id" result) $(grep -c "^level=bad area=machine text=Docker 27.3.1 is on this machine, and from 1.0.0 Slandr needs Docker 28 or newer: " "$outbox/$id.out") $(grep -c '^level=ok area=containers text=web is running and healthy$' "$outbox/$id.out")"
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(run_helper)
check '…on 29.1.3 (the stand-in'"'"'s own): a ✓ for it' "0 1" "$code $(grep -c '^level=ok area=machine text=Docker 29.1.3$' "$outbox/$id.out")"
sed -i '$d' "$state/rate-doctor"; sed -i '$d' "$state/rate-doctor"   # (these two left out of the hour's count the checks below use)
# A container that isn't healthy: a ✗ for it, and the checks after it still run (a ✗ used to end doctor there)
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(HEALTH=starting run_helper)
check 'doctor with the containers starting: result=bad, a ✗ for each, and the site still checked after them' "0 done bad 5 1 result=bad" \
  "$code $(st "$id" state) $(st "$id" result) $(grep -c '^level=bad area=containers text=.* is running but starting$' "$outbox/$id.out") $(grep -c '^level=ok area=site text=The API answers' "$outbox/$id.out") $(tail -n 1 "$outbox/$id.out")"
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(EXITED=postgres run_helper)
check 'doctor with postgres stopped: a ✗ for it (not a warning), result=bad' "0 done bad 1" \
  "$code $(st "$id" state) $(st "$id" result) $(grep -c '^level=bad area=containers text=postgres is exited' "$outbox/$id.out")"
# Something inside a running container stopped for using too much memory (0.9.18): a warning, not a ✗ (Docker keeps
# OOMKilled on a container whose Postgres backend or nginx worker was stopped, until it starts again)
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(OOM=redis run_helper)
check 'doctor with something inside running redis stopped for using too much memory: a warning, redis still ✓, result=ok' "0 done ok 1 1" \
  "$code $(st "$id" state) $(st "$id" result) $(grep -c '^level=warn area=containers text=something inside redis was stopped for using too much memory' "$outbox/$id.out") $(grep -c '^level=ok area=containers text=redis is running' "$outbox/$id.out")"
# A container that stopped for using too much memory: a ✗ saying so
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(OOM=postgres EXITED=postgres run_helper)
check 'doctor with postgres stopped for using too much memory: a ✗ saying so, result=bad' "0 done bad 1" \
  "$code $(st "$id" state) $(st "$id" result) $(grep -c '^level=bad area=containers text=postgres was stopped for using too much memory' "$outbox/$id.out")"
# Started again by Docker within the day: a warning; long ago: nothing
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(RESTARTS=3 STARTED="$(date -u -d '-2 hours' +%Y-%m-%dT%H:%M:%S.000000000Z)" run_helper)
check 'doctor with web started again by Docker 2 hours ago: a warning saying when' "0 1" \
  "$code $(grep -c '^level=warn area=containers text=web was started again by Docker 2 hour(s) ago' "$outbox/$id.out")"
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(RESTARTS=3 run_helper)
check 'doctor with web started again by Docker long ago: no warning' "0 0" "$code $(grep -c 'started again by Docker' "$outbox/$id.out")"
# Redis asked without its password (0.10.0): NOAUTH is ✓; an answer is ✗ with the way out; not asked while it's stopped
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(run_helper)
check 'doctor: Redis refuses whoever hasn'"'"'t its password, a ✓ in an area of its own (Health reads it)' "0 ok 1 1" \
  "$code $(st "$id" result) $(grep -c '^level=ok area=redis text=Redis asks for its password$' "$outbox/$id.out") $(calls | grep -o 'exec redis;' | wc -l)"
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(REDIS_PING=PONG run_helper)
check '…Redis answering without it: a ✗ naming deploy/update.sh --no-pull, result=bad' "0 bad 1" \
  "$code $(st "$id" result) $(grep -c '^level=bad area=redis text=Redis answers without its password (deploy/update.sh --no-pull' "$outbox/$id.out")"
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(EXITED=redis run_helper)
check '…Redis stopped: not asked (its ✗ is the container'"'"'s own)' "0 0 1" \
  "$code $(grep -c 'Redis asks\|Redis answers\|Redis didn' "$outbox/$id.out") $(grep -c '^level=bad area=containers text=redis is exited' "$outbox/$id.out")"
# A deploy/.env from before 0.10.0 (no REDIS_PASSWORD): doctor makes one before its first Compose call, said as a kv line
sed -i '/^REDIS_PASSWORD=/d' "$d/.env"
# (standard error left out, as the helper leaves it out)
out=$(cd "$d" && PATH="$work/bin:$PATH" ./slandr doctor --format kv 2> /dev/null)
check 'doctor --format kv on a deploy/.env without REDIS_PASSWORD: one made (64 hex), said as an info line, every line still kv' "yes 1 0" \
  "$([[ $(sed -n 's/^REDIS_PASSWORD=//p' "$d/.env") =~ ^[0-9a-f]{64}$ ]] && echo yes) $(grep -c '^level=info area=machine text=Made a password for Redis (REDIS_PASSWORD in deploy/.env)\.$' <<<"$out") $(grep -cvE '^(version=[0-9.]+|level=(ok|bad|warn|info) area=[a-z]* text=.*|result=(ok|bad))$' <<<"$out")"
sed -i "s/^REDIS_PASSWORD=.*/REDIS_PASSWORD=$REDISPW/" "$d/.env"
id=$(uuid); req "$id" v=1 "id=$id" op=doctor by=u1 "expires=$(soon)"; code=$(DOCKER_DOWN=1 run_helper)
check 'doctor that couldn'"'"'t run (Docker unreachable): failed, not "something'"'"'s wrong"' "0 failed 1" "$code $(st "$id" state) $(st "$id" message | grep -c "couldn't run")"
mv "$d/.env" "$work/env.aside"
out=$(cd "$d" && PATH="$work/bin:$PATH" ./slandr doctor --format kv 2>&1)
mv "$work/env.aside" "$d/.env"
check 'doctor --format kv with deploy/.env missing: ends result=bad' "result=bad" "$(tail -n 1 <<<"$out")"
out=$(cd "$d" && PATH="$work/bin:$PATH" ./slandr doctor 2>&1)
check 'deploy/slandr doctor without --format: for people, as before' "1 1" "$(grep -c '^The containers$' <<<"$out") $(grep -c '^✓ web is running and healthy$' <<<"$out")"

# The machine's part of a support report (0.10.0, K9; deploy/test/report.test.sh has the rest): cleaned as logs are, so
# the checks below for every planted value read its answer too
id=$(uuid); req "$id" v=1 "id=$id" op=report by=u1 "expires=$(soon)"; code=$(run_helper)
check 'report: done, result ok, the machine'"'"'s part as its key=value lines, result=ok last' "0 done ok result=ok 0" \
  "$code $(st "$id" state) $(st "$id" result) $(tail -n 1 "$outbox/$id.out") $(grep -cvE '^(v=1|section=[a-z-]+|line=.*|log=[a-z-]+|seen=[0-9]+|env=[A-Za-z0-9_-]*=.*|memory=[0-9]+|install=[a-z]+|result=ok)$' "$outbox/$id.out")"
check '…doctor'"'"'s checks, deploy/.env'"'"'s names (a public setting'"'"'s value, set for a secret), each service'"'"'s errors cleaned' "1 1 1 1 1" \
  "$(grep -c '^line=✓ web is running and healthy$' "$outbox/$id.out") $(grep -c '^env=BETTER_AUTH_SECRET=set$' "$outbox/$id.out") $(grep -c '^env=PUBLIC_URL=https://slandr.example$' "$outbox/$id.out") $(grep -c '^log=web$' "$outbox/$id.out") $(grep -c '^line=.*‹email› from 203.0.113.0/24' "$outbox/$id.out" | awk '{ print ($1 > 0) }')"
check '…the server not asked (the server that asked adds its part itself)' 0 "$(calls | grep -c 'exec -T server' || true)"
id=$(uuid); refused 'a report with a key it doesn'"'"'t take (service)' extra-key "$id" v=1 "id=$id" op=report service=web by=u1 "expires=$(soon)"
# Its own limit: six an hour (one ran above), so of six more, five go and one is refused
ids=(); for _ in 1 2 3 4 5 6; do id=$(uuid); ids+=("$id"); req "$id" v=1 "id=$id" op=report by=u1 "expires=$(soon)"; done
code=$(run_helper); n_done=0 n_limit=0
for id in "${ids[@]}"; do case "$(st "$id" state):$(st "$id" reason)" in done:) n_done=$((n_done + 1)) ;; refused:limit) n_limit=$((n_limit + 1)) ;; esac; done
check 'reports past six in an hour: refused (limit), and answered' "0 5 1 empty" "$code $n_done $n_limit $(empty_inbox)"
# …and the limit isn't held by requests dated ahead of now: six taken while the clock was a year ahead fill no hour, the
# helper's tidying drops them, and six asked now count as ever
ahead=$(( $(date +%s) + 31536000 ))
for _ in 1 2 3 4 5 6; do printf '%s\n' "$ahead"; done > "$state/rate-report"
ids=(); for _ in 1 2 3 4 5 6 7; do id=$(uuid); ids+=("$id"); req "$id" v=1 "id=$id" op=report by=u1 "expires=$(soon)"; done
code=$(run_helper); n_done=0 n_limit=0
for id in "${ids[@]}"; do case "$(st "$id" state):$(st "$id" reason)" in done:) n_done=$((n_done + 1)) ;; refused:limit) n_limit=$((n_limit + 1)) ;; esac; done
check 'six reports counted a year ahead, then seven asked now: six taken, the seventh refused, none dated ahead left in the count' "0 6 1 6 0" \
  "$code $n_done $n_limit $(awk -v t="$(date +%s)" '$1 <= t' "$state/rate-report" | wc -l) $(awk -v t="$(date +%s)" '$1 > t' "$state/rate-report" | wc -l)"

id=$(uuid); req "$id" v=1 "id=$id" op=logs service=web lines=12 by=u1 "expires=$(soon)"; code=$(run_helper)
check 'logs web, 12 lines: done, Compose asked for web'"'"'s log' "0 done web 12 logs web;" "$code $(st "$id" state) $(st "$id" service) $(st "$id" lines) $(calls | grep -o 'logs web;')"
check '…errors and warnings only (not the info lines), the newest 12' "0 0 12" \
  "$(grep -c 'listening' "$outbox/$id.out") $(grep -c 'all good here' "$outbox/$id.out") $(wc -l < "$outbox/$id.out")"
for s in "$PGPASS" quoted-livekit-secret-value hunter2hunter2 ada@example.com 203.0.113.77 198.51.100.23 deadbeefcafe AbC123xyz \
  abcdefghijklmnopqrstuvwxyz0123456789 2001:db8:85a3:1:2:8a2e:370:7334 r3s3tt0k3nvalue eyJhbGciOiJIUzI1NiJ9 s3ss10nt0k3n "$SECRET" "$KEY" \
  wh00ktok3nsecret InV1teC0de Fr1endL1nk9 'p%40ss%2Fw0rd-encoded' leaked.person unquoted-secret-value "$REDISPW" 0therRedisPass9 "$OLDSECRET"; do
  check "…and nowhere in the outbox or the helper's log: $s" 0 "$(grep -rlF -- "$s" "$outbox" "$state/helper.log" 2>/dev/null | wc -l)"
done
check '…what stands in for them' "1 1 1 1 1" "$(grep -c '‹email› from 203.0.113.0/24' "$outbox/$id.out") $(grep -c 'Authorization: Bearer ‹secret› from 2001:db8:85a3::/48' "$outbox/$id.out") $(grep -c '/api/invites/‹code›?‹query›' "$outbox/$id.out") $(grep -c 'slandr:‹secret›@postgres' "$outbox/$id.out") $(grep -c 'jwt ‹token›' "$outbox/$id.out")"
check '…the new ones too: a webhook'"'"'s token, invite and friend codes, a password in an address, a value in a Postgres key' "1 1 1 1" \
  "$(grep -c '/api/webhooks/7b1f0c2e-1111-4222-8333-944445555666/‹secret›' "$outbox/$id.out") $(grep -c '/i/‹code› and /api/friends/links/‹code›' "$outbox/$id.out") $(grep -c 'postgres://slandr:‹secret›@db:5432' "$outbox/$id.out") $(grep -c 'Key (email)=(‹value›)' "$outbox/$id.out")"
check '…Redis'"'"'s password (0.10.0): its value from deploy/.env, and one in an address with no user name' "1 1" \
  "$(grep -c 'redis://:‹secret›@redis:6379' "$outbox/$id.out") $(grep -c 'rediss://:‹secret›@cache:6380' "$outbox/$id.out")"
# Secrets with shapes of their own (0.10.0, K9), none of them in deploy/.env: a bot's token, an Anthropic key (bare and as
# x-api-key), TURN's credential (in JSON and as credential=), other services' shapes (GitHub, AWS, Stripe,
# DigitalOcean, a private key), and Slandr's device pass (a cookie)
for s in slandr_Q2xhbmRyQm90VG9rZW5WYWx1ZTEyMzQ1Njc4OTAx sk-ant-api03-Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFi Vq7mPz3kR9tL2wXc8bNf Tq8nRz4kS0uM3xYd9cOg \
  ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8 AKIAIOSFODNN7EXAMPL2 sk_live_51Habcdefghijklmnopqrstu dop_v1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb MIIEvQIBADANBgkqhkiG9w0BAQEFAASC \
  IcW_JPb7ckeXlm75ubaGcqgI-2fWdRxhKfq sakEr4tQw9plantedAwsSecret0 pkQw3rPlantedVapidPrivate77; do
  check "…and a shape of its own, nowhere in the outbox or the helper's log: $s" 0 "$(grep -rlF -- "$s" "$outbox" "$state/helper.log" 2>/dev/null | wc -l)"
done
check '…what stands in for them' 1 \
  "$(grep -c 'error: bot ‹token› refused, x-api-key: ‹secret›, {"username":"1730000000:u1","credential":"‹secret›"} turn credential=‹secret›, ‹token› ‹secret› ‹secret› ‹token› aws_secret_access_key=‹secret› private_key=‹secret› cookie __Host-slandr.known=‹secret›; ‹secret›$' "$outbox/$id.out")"

id=$(uuid); req "$id" v=1 "id=$id" op=logs service=web lines=500 by=u1 "expires=$(soon)"; code=$(run_helper)
check 'logs web: nginx'"'"'s error log is read from its file in the container too, its address cut to the network' "0 done 1 1 0" \
  "$code $(st "$id" state) $(calls | grep -c 'exec web;') $(grep -c 'open() .* failed (2: No such file or directory), client: 192.0.2.0/24' "$outbox/$id.out") $(grep -rlF 192.0.2.44 "$outbox" 2>/dev/null | wc -l)"

# Every error file of yesterday and today, early cuts too (0.9.19, part eleven), never older ones or the access logs
logs="$work/nginx-logs"; mkdir -p "$logs"
today=$(date -u +%Y-%m-%d); yesterday=$(date -u -d "@$(( $(date -u +%s) - 86400 ))" +%Y-%m-%d); before=$(date -u -d "@$(( $(date -u +%s) - 3 * 86400 ))" +%Y-%m-%d)
echo '[error] from three days back' > "$logs/$before.error.log"
echo '[error] yesterday, cut early at the size cap' > "$logs/$yesterday-031500.error.log"
echo '[error] yesterday, cut at midnight' > "$logs/$yesterday.error.log"
echo '[error] today, cut early' > "$logs/$today-021500.error.log"
echo '[error] today, still being written' > "$logs/error.log"
echo '[error] an access line' > "$logs/$today-021500.access.log"
id=$(uuid); req "$id" v=1 "id=$id" op=logs service=web lines=500 by=u1 "expires=$(soon)"; code=$(NGINX_LOGS="$logs" run_helper)
check 'logs web: every error file of yesterday and today is read, early cuts first, in order; nothing older, no access log' \
  "0 done|yesterday, cut early at the size cap|yesterday, cut at midnight|today, cut early|today, still being written|" \
  "$code $(st "$id" state)|$(grep -o '\(yesterday\|today\|three days\|an access\).*' "$outbox/$id.out" | head -6 | tr '\n' '|')"

id=$(uuid); req "$id" v=1 "id=$id" op=restart service=web by=u1 "expires=$(soon)"; code=$(run_helper)
check 'restart web: done, Compose restarted web alone' "0 done web restart web;" "$code $(st "$id" state) $(st "$id" services) $(calls | grep -o 'restart web;')"
id=$(uuid); req "$id" v=1 "id=$id" op=restart service=all by=u1 "expires=$(soon)"; code=$(run_helper)
check 'restart all: every running service but the server, in one restart' "0 done web,backup,postgres,redis restart web backup postgres redis;" "$code $(st "$id" state) $(st "$id" services) $(calls | grep -o 'restart [a-z ]*;')"
id=$(uuid); req "$id" v=1 "id=$id" op=restart service=postgres by=u1 "expires=$(soon)"; code=$(RESTART_FAIL=1 run_helper)
check 'a restart Docker fails: failed, saying so' "0 failed 1" "$code $(st "$id" state) $(st "$id" message | grep -c "Docker couldn't restart postgres")"

# Its own limits: ten restarts an hour, counted once the request's arguments pass (the server and caddy, refused by
# name above, cost nothing; web, all and postgres ran), so of eight more, seven go and one is refused
ids=(); for _ in 1 2 3 4 5 6 7 8; do id=$(uuid); ids+=("$id"); req "$id" v=1 "id=$id" op=restart service=redis by=u1 "expires=$(soon)"; done
code=$(run_helper); n_done=0 n_limit=0
for id in "${ids[@]}"; do case "$(st "$id" state):$(st "$id" reason)" in done:) n_done=$((n_done + 1)) ;; refused:limit) n_limit=$((n_limit + 1)) ;; esac; done
check 'restarts past ten in an hour: refused (limit), and answered' "0 7 1 empty" "$code $n_done $n_limit $(empty_inbox)"

# A request the server is still writing waits a moment; one left over a minute is cleared
id=$(uuid); req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; mv "$inbox/$id.req" "$inbox/.$id.tmp"
( sleep 1.5; mv "$inbox/.$id.tmp" "$inbox/$id.req" ) &
code=$(run_helper); wait
check 'a request still being written: waited for, then answered in the same run' "0 done empty" "$code $(st "$id" state) $(empty_inbox)"
printf 'half' > "$inbox/.$(uuid).tmp"; touch -d '5 minutes ago' "$inbox"/.*.tmp
code=$(run_helper)
check 'a request left half-written for minutes: removed' "0 empty" "$code $(empty_inbox)"

# A run cut off partway (the machine restarted): answered as interrupted, never resumed
id=$(uuid); printf 'v=1\nstate=running\nop=restart\n' > "$outbox/$id.status"; printf '%s restart %s\n' "$id" "$(date +%s)" > "$state/running"
code=$(run_helper)
check 'a run cut off partway: answered as interrupted, never resumed' "0 failed 1 " "$code $(st "$id" state) $(st "$id" message | grep -c Interrupted) $(calls | grep restart)"

# Too many at once: the first fifty handled, the rest refused, the inbox left empty
for _ in $(seq 52); do id=$(uuid); req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; done
code=$(run_helper)
check 'fifty-two at once: fifty answered, two refused (logged), the inbox empty' "0 2 empty" "$code $(tail -n 60 "$state/helper.log" | grep -c 'refused: too many at once') $(empty_inbox)"

# ------------------------------------------------------------ updating (0.9.18)
# This copy becomes a checkout of a release, 0.9.18, with a repository of its own as origin holding later release
# tags; update.sh is a stand-in that says how it was run and writes an end as the real one does
git_t() { git -c user.name=test -c user.email=test@example.com -c advice.detachedHead=false "$@"; }
sed -i 's/^  "version": ".*",$/  "version": "0.9.18",/' "$work/package.json"
printf 'Slandr\n' > "$work/README.md"
(
  cd "$work" && git_t init -q -b main && git_t add package.json README.md && git_t commit -qm 0.9.18 && git_t tag v0.9.18
  git_t init -q --bare remote.git && git_t remote add origin "$work/remote.git"
  for v in 0.9.19 0.9.20; do sed -i "s/^  \"version\": \".*\",\$/  \"version\": \"$v\",/" package.json; git_t commit -qam "$v"; git_t tag "v$v"; done
  # Odd tags beside them, which are never releases: a suffix, leading zeros, no v
  git_t tag v0.9.99-rc1; git_t tag v00.9.30; git_t tag 0.9.40
  git_t push -q origin main --tags 2>/dev/null
  git_t checkout -q v0.9.18
) > /dev/null 2>&1
check 'the scratch checkout: on the release v0.9.18, unchanged' "v0.9.18 0" "$(git -C "$work" describe --exact-match --tags HEAD 2>/dev/null) $(git -C "$work" status --porcelain --untracked-files=no | wc -l)"
cat > "$d/update.sh" <<'SH'
#!/usr/bin/env bash
# A stand-in for deploy/update.sh: how it was run, a line of log with a secret in it, a step, and an end
echo "update.sh $* to=${SLANDR_UPDATE_TO:-} job=${SLANDR_HELPER_JOB:-} umask=$(umask)" >> "$DOCKER_LOG"
echo "pulling, with POSTGRES_PASSWORD=correct-horse-battery-staple-42 for ada@example.com"
printf 'v=1\nstate=running\nop=update\nstep=images\nstep_n=4\nsteps=6\nfrom=0.9.18\nto=%s\n' "$SLANDR_UPDATE_TO" > "helper/outbox/$SLANDR_HELPER_JOB.status"
case ${UPDATE_STANDIN:-done} in
  done) printf 'v=1\nstate=done\nop=update\noutcome=updated\nstep=check\nfrom=0.9.18\nto=%s\nseconds=42\n' "$SLANDR_UPDATE_TO" > "helper/state/update-$SLANDR_HELPER_JOB.final" ;;
  none) exit 3 ;;
  # A long one (0.10.0, K1f): it holds the run while a check (a ping) arrives behind it
  slow) sleep "${UPDATE_SLOW:-3}"; printf 'v=1\nstate=done\nop=update\noutcome=updated\nstep=check\nfrom=0.9.18\nto=%s\nseconds=42\n' "$SLANDR_UPDATE_TO" > "helper/state/update-$SLANDR_HELPER_JOB.final" ;;
  # As a real update leaves the checkout: on the new release (so the helper's later requests say that version)
  moved) sed -i "s/^  \"version\": \".*\",\$/  \"version\": \"$SLANDR_UPDATE_TO\",/" ../package.json
    printf 'v=1\nstate=done\nop=update\noutcome=updated\nstep=check\nfrom=0.9.18\nto=%s\nseconds=42\n' "$SLANDR_UPDATE_TO" > "helper/state/update-$SLANDR_HELPER_JOB.final" ;;
esac
SH
chmod +x "$d/update.sh"
ran_update() { grep -c '^update.sh' "$DOCKER_LOG" 2>/dev/null || true; }

# Refused by its pattern (before the signature is checked: logged only): never a branch, a ref or a tag's name
for bad in main v0.9.20 'v0.9.20^' 'HEAD~1' '0.9.20^{}' '0.9.19..0.9.20' '0.9.20~1' '00.9.20' '0.9' '0.9.20.1' '0.9.20-rc1' \
  '0.9.20;touch ../canary' '$(touch ../canary)' 'refs/tags/v0.9.20' '-0.9.20' '0.9.20 '; do
  id=$(uuid); refused "update version=$bad" bad-version "$id" v=1 "id=$id" op=update "version=$bad" by=u1 "expires=$(soon)"
done
check '…and update.sh never ran for any of them' 0 "$(ran_update)"
id=$(uuid); refused 'an update with a key it doesn'"'"'t take (service)' extra-key "$id" v=1 "id=$id" op=update version=0.9.20 service=web by=u1 "expires=$(soon)"
# Refused once signed (answered), before its limit counts it
SIGNED_REASONS=' expired expires service lines limit older not-newest branch changed '
id=$(uuid); refused 'update to an older version (0.9.17)' older "$id" v=1 "id=$id" op=update version=0.9.17 by=u1 "expires=$(soon)"
id=$(uuid); refused 'update to the version it runs (0.9.18)' older "$id" v=1 "id=$id" op=update version=0.9.18 by=u1 "expires=$(soon)"
id=$(uuid); refused 'update to a version that isn'"'"'t the newest release this copy knows (0.9.19, with 0.9.20 here)' not-newest "$id" v=1 "id=$id" op=update version=0.9.19 by=u1 "expires=$(soon)"
git_t -C "$work" checkout -q main
id=$(uuid); refused 'update while the copy follows a branch (main)' branch "$id" v=1 "id=$id" op=update version=0.9.20 by=u1 "expires=$(soon)"
git_t -C "$work" checkout -q v0.9.18
printf 'changed\n' >> "$work/README.md"
id=$(uuid); refused 'update of a copy whose code was changed' changed "$id" v=1 "id=$id" op=update version=0.9.20 by=u1 "expires=$(soon)"
git_t -C "$work" checkout -q -- README.md
check '…none of them reached update.sh, nor used the limit' "0 no" "$(ran_update) $([ -s "$state/rate-update" ] && echo yes || echo no)"

# A newer release than any this copy knows, in its repository: found by fetching, so 0.9.20 isn't the newest any more
( cd "$work" && git_t checkout -q main && sed -i 's/^  "version": ".*",$/  "version": "0.9.21",/' package.json && git_t commit -qam 0.9.21 \
  && git_t tag v0.9.21 && git_t push -q origin main --tags && git_t tag -d v0.9.21 && git_t checkout -q v0.9.18 ) > /dev/null 2>&1
check 'the repository has v0.9.21, this copy doesn'"'"'t yet' "v0.9.21 0" "$(git -C "$work/remote.git" tag --list v0.9.21) $(git -C "$work" tag --list v0.9.21 | wc -l)"
id=$(uuid); req "$id" v=1 "id=$id" op=update version=0.9.20 by=u1 "expires=$(soon)"; code=$(run_helper)
check 'update to 0.9.20 once fetching finds 0.9.21: refused (not-newest, naming 0.9.21), update.sh not run' "0 refused not-newest 0.9.21 0" \
  "$code $(st "$id" state) $(st "$id" reason) $(st "$id" latest) $(ran_update)"

# check-release: the newest strict release tag in the repository, nothing fetched
id=$(uuid); req "$id" v=1 "id=$id" op=check-release by=u1 "expires=$(soon)"; code=$(run_helper)
check 'check-release: done, the newest release in the repository (0.9.21; not the rc, the zero-padded or the bare tag), and what runs here' \
  "0 done 0.9.21 0.9.18" "$code $(st "$id" state) $(st "$id" latest) $(st "$id" current)"

# The newest: handed to update.sh, which writes its steps; its end handed back once its log is in, cleaned
id=$(uuid); req "$id" v=1 "id=$id" op=update version=0.9.21 by=u1 "expires=$(soon)"; code=$(run_helper)
check 'update to 0.9.21, the newest: update.sh run with the request'"'"'s id and the version, under umask 022' \
  "update.sh --helper-job $id to=0.9.21 job=$id umask=0022" "$(grep '^update.sh' "$DOCKER_LOG")"
check '…its end handed back: done, updated, from and to, how long' "0 done updated 0.9.18 0.9.21 42" \
  "$code $(st "$id" state) $(st "$id" outcome) $(st "$id" from) $(st "$id" to) $(st "$id" seconds)"
check '…its log in the outbox, cleaned of the secret and the email' "1 0 0 1" \
  "$(grep -c 'pulling, with POSTGRES_PASSWORD=' "$outbox/$id.out") $(grep -c "$PGPASS" "$outbox/$id.out") $(grep -c 'ada@example.com' "$outbox/$id.out") $(grep -c '‹email›' "$outbox/$id.out")"
check '…nothing left behind (its end and raw log moved), the helper'"'"'s log says how it ended' "no no 1" \
  "$([ -e "$state/update-$id.final" ] && echo yes || echo no) $([ -e "$state/work/$id.log" ] && echo yes || echo no) $(grep -c "$id update updated" "$state/helper.log")"
# update.sh stopping without an end: failed, and how far it got isn't known (never "nothing changed")
id=$(uuid); req "$id" v=1 "id=$id" op=update version=0.9.21 by=u1 "expires=$(soon)"; code=$(UPDATE_STANDIN=none run_helper)
check 'update.sh stopping partway with no end written: failed, unknown, its versions and step, saying where to look' "0 failed unknown 0.9.18 0.9.21 images 1" \
  "$code $(st "$id" state) $(st "$id" outcome) $(st "$id" from) $(st "$id" to) $(st "$id" step) $(st "$id" message | grep -c 'deploy/slandr helper status')"
# Its own limit: three a day (the refusal after fetching, and the two runs, counted)
id=$(uuid); req "$id" v=1 "id=$id" op=update version=0.9.21 by=u1 "expires=$(soon)"; code=$(run_helper)
check 'a fourth update in a day: refused (limit), update.sh not run again' "0 refused limit 0" "$code $(st "$id" state) $(st "$id" reason) $(ran_update)"
# An update cut off after update.sh wrote its end (the machine restarted before the helper handed it over): as it says
id=$(uuid); printf 'v=1\nstate=running\nop=update\n' > "$outbox/$id.status"; printf '%s update %s\n' "$id" "$(date +%s)" > "$state/running"
printf 'v=1\nstate=done\nop=update\noutcome=updated\nfrom=0.9.18\nto=0.9.21\n' > "$state/update-$id.final"
code=$(run_helper)
check 'an update whose end was written before the helper was cut off: handed over as it ended, not "interrupted"' "0 done updated" "$code $(st "$id" state) $(st "$id" outcome)"
# …and one cut off with no end: unknown, never "nothing changed", with what its last step said
id=$(uuid); printf 'v=1\nstate=running\nop=update\nstep=restart\nstep_n=5\nfrom=0.9.18\nto=0.9.21\nbackup=2026-10-19T120000Z\n' > "$outbox/$id.status"
printf '%s update %s\n' "$id" "$(date +%s)" > "$state/running"
mkdir -p "$d/helper/public"; printf '{"v":1,"state":"running","step":5,"steps":6,"name":"restart","from":"0.9.18","to":"0.9.21","at":1}\n' > "$d/helper/public/update-status.json"
code=$(run_helper)
check '…the web server'"'"'s page, left saying updating, now says it didn'"'"'t finish' 1 "$(grep -c '"state":"failed"' "$d/helper/public/update-status.json")"
check 'an update cut off partway with no end: failed, unknown, from, to, the backup and the step kept, where to go back to, how far it got to be looked at' "0 failed unknown 0.9.18 0.9.21 2026-10-19T120000Z restart v0.9.18 1 1" \
  "$code $(st "$id" state) $(st "$id" outcome) $(st "$id" from) $(st "$id" to) $(st "$id" backup) $(st "$id" step) $(st "$id" goback_tag) $(st "$id" folder | grep -c .) $(st "$id" message | grep -c "isn't known")"
# A release tag moved in the repository: git fetch won't overwrite it, and the answer says so (not "didn't answer")
rm -f "$state/rate-update"
orig=$(git -C "$work" rev-parse v0.9.18)
( cd "$work" && git_t tag -f v0.9.18 v0.9.20 && git_t push -q -f origin v0.9.18 && git_t tag -f v0.9.18 "$orig" ) > /dev/null 2>&1
id=$(uuid); req "$id" v=1 "id=$id" op=update version=0.9.21 by=u1 "expires=$(soon)"; code=$(run_helper)
check 'a release tag moved in the repository: nothing changed, saying a tag moved, update.sh not run' "0 failed unchanged 1 0" \
  "$code $(st "$id" state) $(st "$id" outcome) $(st "$id" message | grep -c 'tag was moved') $(ran_update)"
( cd "$work" && git_t push -q -f origin v0.9.18 ) > /dev/null 2>&1
# After an update, the same run's later requests say the new version (ids ordered so the update goes first)
rm -f "$state/rate-update" "$state/rate-ping"
uid=00000000-0000-4000-8000-$(printf '%012d' $RANDOM); pid=ffffffff-0000-4000-8000-$(printf '%012d' $RANDOM)
req "$uid" v=1 "id=$uid" op=update version=0.9.21 by=u1 "expires=$(soon)"; req "$pid" v=1 "id=$pid" op=ping by=u1 "expires=$(soon)"
code=$(UPDATE_STANDIN=moved run_helper)
check 'a ping after an update in the same run: helper.status says the new version' "0 done done 0.9.21" "$code $(st "$uid" state) $(st "$pid" state) $(st helper slandr)"
git -C "$work" checkout -q -- package.json
# The web server's page about an update that failed, cleared at the server's next word (a ping); one that finished kept
mkdir -p "$d/helper/public"
printf '{"v":1,"state":"failed","step":5,"steps":6,"name":"restart","from":"0.9.18","to":"0.9.21","at":1}\n' > "$d/helper/public/update-status.json"
id=$(uuid); req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; code=$(run_helper)
check 'a ping clears the page'"'"'s failed update (the server is up again)' "0 no" "$code $([ -e "$d/helper/public/update-status.json" ] && echo yes || echo no)"
printf '{"v":1,"state":"done","step":6,"steps":6,"name":"check","from":"0.9.18","to":"0.9.21","at":1}\n' > "$d/helper/public/update-status.json"
id=$(uuid); req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"; code=$(run_helper)
check '…and leaves one that finished' "0 yes" "$code $([ -e "$d/helper/public/update-status.json" ] && echo yes || echo no)"
# The server's check on an update that went quiet (0.10.0, K1f): a ping, sent outside the host lane. One run of the
# helper at a time (its lock, and systemd's oneshot), and each run first answers a run cut off before it, so the ping
# ends an update whose run is gone, and waits behind one still going, changing nothing.
rm -f "$state/rate-update" "$state/rate-ping"
id=$(uuid); printf 'v=1\nstate=running\nop=update\nstep=images\nstep_n=4\nfrom=0.9.18\nto=0.9.21\n' > "$outbox/$id.status"
printf '%s update %s\n' "$id" "$(( $(date +%s) - 900 ))" > "$state/running"
pid=$(uuid); req "$pid" v=1 "id=$pid" op=ping by=server "expires=$(soon)"; code=$(run_helper)
check 'a check (a ping) after an update'"'"'s run was cut off: the update answered as cut off (failed, unknown, its step kept), the ping done, the marker gone' \
  "0 failed unknown images done no" "$code $(st "$id" state) $(st "$id" outcome) $(st "$id" step) $(st "$pid" state) $([ -e "$state/running" ] && echo yes || echo no)"
git -C "$work" checkout -q v0.9.18 2>/dev/null; rm -f "$state/rate-update" "$state/rate-ping"
uid=$(uuid); req "$uid" v=1 "id=$uid" op=update version=0.9.21 by=u1 "expires=$(soon)"
( UPDATE_STANDIN=slow UPDATE_SLOW=4 run_helper > "$work/first.code" ) &
first=$!
for _ in $(seq 50); do [ -e "$state/running" ] && grep -q update "$state/running" && break; sleep 0.1; done
pid=$(uuid); req "$pid" v=1 "id=$pid" op=ping by=server "expires=$(soon)"
# (its own run, as systemd starts one when a request lands: it waits for the lock)
( cd "$work" && bash "$d/helper.sh" run ) > "$work/second.out" 2>&1 &
second=$!
sleep 1
during="$(st "$uid" state) $([ -e "$outbox/$pid.status" ] && echo answered || echo waiting)"
wait "$first"; wait "$second"
upd_at=$(stat -c %Y "$outbox/$uid.status"); ping_at=$(stat -c %Y "$outbox/$pid.status" 2>/dev/null || echo 0)
check 'a check while an update still runs: it waits (the update running, the ping unanswered), then the update ends as itself (done, updated) and the ping after it' \
  "running waiting done updated done yes" "$during $(st "$uid" state) $(st "$uid" outcome) $(st "$pid" state) $([ "$ping_at" -ge "$upd_at" ] && echo yes || echo no)"
git -C "$work" checkout -q -- package.json 2>/dev/null; rm -f "$state/rate-update"

# check-release with the repository gone: failed, saying so
git -C "$work" remote set-url origin "$work/nowhere.git"
id=$(uuid); req "$id" v=1 "id=$id" op=check-release by=u1 "expires=$(soon)"; code=$(run_helper)
check 'check-release with the repository not answering: failed, saying where to look' "0 failed 1" "$code $(st "$id" state) $(st "$id" message | grep -c "didn't answer")"
git -C "$work" remote set-url origin "$work/remote.git"
check 'nothing a request named was ever run, updates included (no canary file)' no "$([ -e "$canary" ] && echo yes || echo no)"

# deploy/slandr helper install through sudo would install a helper that runs as root: refused (an id that says root)
printf '#!/bin/bash\n[ "$1" = -u ] && { echo 0; exit 0; }\nexec /usr/bin/id "$@"\n' > "$work/bin/id"; chmod +x "$work/bin/id"
out=$(cd "$d" && SUDO_USER=someone PATH="$work/bin:$PATH" ./slandr helper install 2>&1); code=$?
rm -f "$work/bin/id"
check 'helper install run through sudo: refused, saying to run it without' "1 1" "$([ "$code" -ne 0 ] && echo 1) $(grep -c 'Run it without sudo' <<<"$out")"
check 'the service it installs has no start limit (StartLimitIntervalSec=0)' 1 "$(grep -c "printf 'StartLimitIntervalSec=0" "$repo/deploy/slandr")"

# Requests in quick succession through systemd itself, as the units run it (transient units of your own, where
# there's a systemd for you; skipped elsewhere): ten, each landing after the last was handled, all answered, and the
# path unit still watching (systemd's default start limit turned it off after five)
unit="slandr-helper-test-$$"
if command -v systemd-run >/dev/null && systemctl --user is-system-running >/dev/null 2>&1 || [ "$(systemctl --user is-system-running 2>/dev/null)" = degraded ]; then
  if systemd-run --user --quiet --unit="$unit" --path-property="DirectoryNotEmpty=$inbox" -p StartLimitIntervalSec=0 \
      --property=Type=oneshot --working-directory="$d" /bin/bash "$d/helper.sh" run 2>/dev/null; then
    ids=(); answered=0
    rm -f "$state/rate-ping"   # (the pings above used most of the hour's sixty)
    for _ in $(seq 10); do
      id=$(uuid); ids+=("$id"); req "$id" v=1 "id=$id" op=ping by=u1 "expires=$(soon)"
      for _ in $(seq 40); do [ -e "$outbox/$id.status" ] && break; sleep 0.1; done
    done
    for id in "${ids[@]}"; do if [ "$(st "$id" state)" = 'done' ]; then answered=$((answered + 1)); fi; done
    check 'ten requests in quick succession through systemd: all answered, the path unit still watching' "10 active" "$answered $(systemctl --user is-active "$unit.path")"
    systemctl --user stop "$unit.path" "$unit.service" >/dev/null 2>&1
    systemctl --user reset-failed "$unit.path" "$unit.service" >/dev/null 2>&1 || true
  else
    echo "SKIP  ten requests through systemd (systemd-run --user couldn't make the units here)"
  fi
else
  echo "SKIP  ten requests through systemd (no systemd for this user here)"
fi

# ------------------------------------------------------------ set-domain (0.9.18): from the temporary address to a domain
cp -p "$d/.env" "$work/env.before-domain"
tmp_env() { # the one-click image's: PUBLIC_URL on 203-0-113-7.sslip.io, Caddy serving it; TURN as given
  sed -i -e 's|^PUBLIC_URL=.*|PUBLIC_URL=https://203-0-113-7.sslip.io|' -e 's|^COMPOSE_PROFILES=.*|COMPOSE_PROFILES=caddy,voice|' "$d/.env"
  sed -i '/^DOMAIN=/d; /^TURN=/d; /^TURN_DOMAIN=/d; /^DOMAIN_TEST_SUFFIX=/d; /^MOVED_FROM=/d' "$d/.env"
  printf 'DOMAIN=203-0-113-7.sslip.io\nTURN=%s\nTURN_DOMAIN=%s\n' "${1:-false}" "$([ "${1:-false}" = true ] && echo turn.203-0-113-7.sslip.io)" >> "$d/.env"
  chmod 600 "$d/.env"
  rm -f "$state/rate-set-domain"
}
envv() { sed -n "s/^$1=//p" "$d/.env" | tail -n 1; }
dom() { # domain → the helper's answer for it: state reason outcome
  local id; id=$(uuid); req "$id" v=1 "id=$id" op=set-domain "domain=$1" by=u1 "expires=$(soon)"
  LAST=$id; run_helper > /dev/null
}
SIGNED_REASONS="$SIGNED_REASONS domain already-set dns "
tmp_env
cp -p "$d/.env" "$work/env.tmp"
for bad in 1.2.3.4 203-0-113-9.sslip.io foo.nip.io x.local chat.localhost chat.example.com. example a.b..c chat-.example.com; do
  dom "$bad"
  check "set-domain to $bad: refused (domain), answered, nothing run" "refused domain " "$(st "$LAST" state) $(st "$LAST" reason) $(calls)"
done
id=$(uuid); refused 'set-domain with capitals in the name (never lowered for it)' bad-domain "$id" v=1 "id=$id" op=set-domain domain=Chat.Example.com by=u1 "expires=$(soon)"
id=$(uuid); refused 'set-domain starting with a hyphen' bad-domain "$id" v=1 "id=$id" op=set-domain domain=-bad.example.com by=u1 "expires=$(soon)"
id=$(uuid); refused 'set-domain with a space in the name' bad-domain "$id" v=1 "id=$id" op=set-domain 'domain=chat example.com' by=u1 "expires=$(soon)"
id=$(uuid); refused 'set-domain with shell characters' bad-domain "$id" v=1 "id=$id" op=set-domain 'domain=$(touch canary).com' by=u1 "expires=$(soon)"
id=$(uuid); refused 'set-domain with no domain' missing-key "$id" v=1 "id=$id" op=set-domain by=u1 "expires=$(soon)"
check '…deploy/.env untouched by any of them' same "$(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed)"
# DNS that doesn't point here: refused before anything changes, saying what it found
DNS4='chat.example.com=198.51.100.9' dom chat.example.com
check 'set-domain to a name whose A record points elsewhere: refused (dns), with what it found and what it wanted, nothing run' \
  "refused dns 198.51.100.9 203.0.113.7  same" "$(st "$LAST" state) $(st "$LAST" reason) $(st "$LAST" found) $(st "$LAST" want) $(calls) $(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed)"
DNS4='chat.example.com=203.0.113.7 chat.example.com=198.51.100.9' dom chat.example.com
check '…one of two A records elsewhere: refused (dns), both named' "refused dns 198.51.100.9,203.0.113.7" "$(st "$LAST" state) $(st "$LAST" reason) $(st "$LAST" found)"
DNS4='chat.example.com=none' dom chat.example.com
check '…no A record at all: refused (dns), found nothing' "refused dns " "$(st "$LAST" state) $(st "$LAST" reason) $(st "$LAST" found)"
rm -f "$state/rate-set-domain"
DNS6='chat.example.com=2001:db8::99' dom chat.example.com
check '…an AAAA record that isn'"'"'t this machine'"'"'s: refused (dns)' "refused dns 203.0.113.7,2001:db8::99" "$(st "$LAST" state) $(st "$LAST" reason) $(st "$LAST" found)"
OWN6=2001:db8::99 DNS6='chat.example.com=2001:db8::99' SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check '…an AAAA record that is this machine'"'"'s own: taken' "done changed" "$(st "$LAST" state) $(st "$LAST" outcome)"
tmp_env
rm -f "$state/rate-set-domain"
tmp_env true; cp -p "$d/.env" "$work/env.tmp"
DNS4='turn.chat.example.com=198.51.100.9' dom chat.example.com
check '…TURN on and turn.<name> pointing elsewhere: refused (dns), naming turn.<name>' "refused dns turn.chat.example.com 198.51.100.9 same" \
  "$(st "$LAST" state) $(st "$LAST" reason) $(st "$LAST" name) $(st "$LAST" found) $(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed)"
# The server's memory limit (0.10.2, read S1): one Slandr refuses ends it before the settings are touched, as the
# update does: failed (unchanged), saying why, deploy/.env as it was, no copy of it, Compose not asked (with 64m it
# would make the server with it; with abc it would stop, and then stop going back too)
for v in 64m abc; do
  tmp_env; printf 'SERVER_MEMORY=%s\n' "$v" >> "$d/.env"; cp -p "$d/.env" "$work/env.tmp"
  SLANDR_DOMAIN_WAIT=1 dom chat.example.com
  check "set-domain with SERVER_MEMORY=$v: failed (unchanged), saying why, deploy/.env as it was, no copy, Compose not asked" "failed unchanged 1 same 0 " \
    "$(st "$LAST" state) $(st "$LAST" outcome) $(st "$LAST" message | grep -c '^Nothing changed: SERVER_MEMORY in deploy/.env ') $(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed) $(find "$state" -name 'domain-*.env' | wc -l) $(calls)"
done
tmp_env; printf 'SERVER_MEMORY=1g\n' >> "$d/.env"
SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check '…with SERVER_MEMORY=1g: done (changed), as without it' "done changed" "$(st "$LAST" state) $(st "$LAST" outcome)"
# Docker older than Slandr's floor (1.0.0): the same, before the settings are touched
tmp_env; cp -p "$d/.env" "$work/env.tmp"
DOCKER_VERSION=27.3.1 SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check "set-domain on Docker 27.3.1: failed (unchanged), saying why, deploy/.env as it was, no copy, Compose not asked" "failed unchanged 1 same 0 " \
  "$(st "$LAST" state) $(st "$LAST" outcome) $(st "$LAST" message | grep -c '^Nothing changed: Docker 27.3.1 is on this machine, and from 1.0.0 Slandr needs Docker 28 or newer') $(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed) $(find "$state" -name 'domain-*.env' | wc -l) $(calls)"
sed -i '/^SERVER_MEMORY=/d' "$d/.env"
# The change, with its DNS pointing here (and turn.<name>, TURN on)
tmp_env true
SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check 'set-domain to a name pointing here: done (changed), from and to, Compose started with the new address, then Caddy again to forward the old one' \
  "done changed 203-0-113-7.sslip.io chat.example.com up chat.example.com;up-caddy chat.example.com;" "$(st "$LAST" state) $(st "$LAST" outcome) $(st "$LAST" from) $(st "$LAST" to) $(calls)"
check '…deploy/.env: PUBLIC_URL, Caddy'"'"'s DOMAIN, TURN'"'"'s turn.<name>, the temporary address to forward (MOVED_FROM), its mode kept (600), its secrets untouched' \
  "https://chat.example.com chat.example.com turn.chat.example.com 203-0-113-7.sslip.io 600 $PGPASS" "$(envv PUBLIC_URL) $(envv DOMAIN) $(envv TURN_DOMAIN) $(envv MOVED_FROM) $(stat -c %a "$d/.env") $(envv POSTGRES_PASSWORD)"
check '…no copy of the settings before left behind once it answers' 0 "$(find "$state" -name 'domain-*.env' | wc -l)"
rm -f "$state/rate-set-domain"
dom other.example.com
check 'set-domain once a domain of its own is set: refused (already-set), nothing run' "refused already-set " "$(st "$LAST" state) $(st "$LAST" reason) $(calls)"
# Not answering over HTTPS in time: back to the temporary address by itself
tmp_env; cp -p "$d/.env" "$work/env.tmp"
HTTPS_DOWN=chat.example.com SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check 'the new address not answering over HTTPS: back to the temporary one (rolled-back), Compose started with each in turn, saying why' \
  "failed rolled-back up chat.example.com;up 203-0-113-7.sslip.io; 1" "$(st "$LAST" state) $(st "$LAST" outcome) $(calls) $(st "$LAST" message | grep -c 'ports 80 and 443')"
check '…deploy/.env exactly as it was, and no copy left behind' "same 0" "$(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed) $(find "$state" -name 'domain-*.env' | wc -l)"
rm -f "$state/rate-set-domain"
HTTPS_DOWN='chat.example.com 203-0-113-7.sslip.io' SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check '…and the temporary one not answering either: stuck, saying where the settings before are, which are kept' \
  "failed stuck 1 same" "$(st "$LAST" state) $(st "$LAST" outcome) $(find "$state" -name 'domain-*.env' | wc -l) $(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed)"
rm -f "$state"/domain-*.env "$state/rate-set-domain"
UP_FAIL=chat.example.com SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check 'Compose failing with the new settings: back by itself (rolled-back), deploy/.env as it was' "failed rolled-back same" \
  "$(st "$LAST" state) $(st "$LAST" outcome) $(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed)"
# Stopped partway once the settings are written (an error, a signal): the settings before put back by itself
rm -f "$state"/domain-*.env "$state/rate-set-domain"
ABORT_UP="$work/aborted" SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check 'set-domain stopped partway after writing the settings: put back by itself (rolled-back), Compose started with the old address, deploy/.env as it was, no copy left' \
  "failed rolled-back up chat.example.com;up 203-0-113-7.sslip.io; same 0" \
  "$(st "$LAST" state) $(st "$LAST" outcome) $(calls) $(cmp -s "$d/.env" "$work/env.tmp" && echo same || echo changed) $(find "$state" -name 'domain-*.env' | wc -l)"
rm -f "$work/aborted" "$state/rate-set-domain"
ABORT_UP="$work/aborted" UP_FAIL=203-0-113-7.sslip.io SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check '…and putting it back failing too: stuck, with the copy of the settings before kept and the commands to put it back' \
  "failed stuck domain-$LAST.env 1 1" \
  "$(st "$LAST" state) $(st "$LAST" outcome) $(st "$LAST" backup) $(find "$state" -name "domain-$LAST.env" | wc -l) $(st "$LAST" message | grep -c "cp deploy/helper/state/domain-$LAST.env deploy/.env && deploy/update.sh --no-pull")"
rm -f "$work/aborted" "$state"/domain-*.env "$state/rate-set-domain"
cp -p "$work/env.tmp" "$d/.env"
# Moved, but Caddy not starting again to forward the old address: done, with a warning that says so
CADDY_FAIL=1 SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check 'moved, but Caddy not starting again with the forward: done (changed), with a warning saying the old address doesn'"'"'t forward yet' \
  "done changed 1" "$(st "$LAST" state) $(st "$LAST" outcome) $(st "$LAST" warning | grep -c "doesn't forward yet.*deploy/slandr restart caddy")"
# TURN off: an old TURN_DOMAIN of the temporary address's isn't left behind
tmp_env; sed -i 's/^TURN_DOMAIN=.*/TURN_DOMAIN=turn.203-0-113-7.sslip.io/' "$d/.env"
SLANDR_DOMAIN_WAIT=1 dom chat.example.com
check 'TURN off: an old TURN_DOMAIN cleared by the move' "done changed ." "$(st "$LAST" state) $(st "$LAST" outcome) .$(envv TURN_DOMAIN)"
# Cut off partway (the machine restarted): never "nothing changed" once its settings copy exists
tmp_env
id=$(uuid); printf 'v=1\nstate=running\nop=set-domain\nstep=restart\nfrom=203-0-113-7.sslip.io\nto=a-rather-long-name-for-a-chat.community.example.com\n' > "$outbox/$id.status"
printf '%s set-domain %s\n' "$id" "$(date +%s)" > "$state/running"; cp -p "$d/.env" "$state/domain-$id.env"
run_helper > /dev/null
check 'set-domain cut off partway: unknown (not unchanged), from and to (a long name too), the copy of the settings before and the commands to put it back' \
  "failed unknown 203-0-113-7.sslip.io a-rather-long-name-for-a-chat.community.example.com domain-$id.env 1" \
  "$(st "$id" state) $(st "$id" outcome) $(st "$id" from) $(st "$id" to) $(st "$id" backup) $(st "$id" message | grep -c "cp deploy/helper/state/domain-$id.env deploy/.env")"
rm -f "$state/domain-$id.env"
id=$(uuid); printf 'v=1\nstate=running\nop=set-domain\nstep=dns\nfrom=203-0-113-7.sslip.io\nto=chat.example.com\n' > "$outbox/$id.status"
printf '%s set-domain %s\n' "$id" "$(date +%s)" > "$state/running"
run_helper > /dev/null
check '…cut off before its settings were copied: unchanged' "failed unchanged" "$(st "$id" state) $(st "$id" outcome)"
# Its own limit: three a day, DNS refusals counted (each makes it look the name up)
tmp_env
for _ in 1 2 3; do DNS4='chat.example.com=198.51.100.9' dom chat.example.com; done
DNS4='chat.example.com=198.51.100.9' dom chat.example.com
check 'set-domain past three a day: refused (limit)' "refused limit" "$(st "$LAST" state) $(st "$LAST" reason)"
# A drill's name (DOMAIN_TEST_SUFFIX): names under that suffix only
tmp_env; echo DOMAIN_TEST_SUFFIX=nip.io >> "$d/.env"
SLANDR_DOMAIN_WAIT=1 dom 203-0-113-7.nip.io
check 'DOMAIN_TEST_SUFFIX=nip.io (a drill): a name under nip.io taken' "done changed 203-0-113-7.nip.io" "$(st "$LAST" state) $(st "$LAST" outcome) $(envv DOMAIN)"
tmp_env; echo DOMAIN_TEST_SUFFIX=nip.io >> "$d/.env"
dom 203-0-113-7.sslip.io
check '…and still not sslip.io' "refused domain" "$(st "$LAST" state) $(st "$LAST" reason)"
check 'helper.status lists set-domain, helper version 3' "1 3" "$(st helper ops | tr ',' '\n' | grep -cx set-domain) $(st helper helper)"
cp -p "$work/env.before-domain" "$d/.env"
rm -f "$state/rate-set-domain"

# ------------------------------------------------------------ helper status on a fresh install, and units of your own (0.9.18)
# No update in the helper's log yet (every fresh install): grep finds none, which must not end the command (pipefail)
xdg="$work/xdg"; mkdir -p "$xdg/systemd/user" "$work/linger"
: > "$xdg/systemd/user/slandr-helper.path"
printf '#!/bin/bash\necho "loginctl $*" >> "%s/linger.log"\n[ "$1" != show-user ] || echo "${LINGER:-no}"\n' "$work" > "$work/linger/loginctl"
printf '#!/bin/bash\n[ "$2" = is-failed ] && exit 1\nexit 0\n' > "$work/linger/systemctl"
chmod +x "$work/linger/loginctl" "$work/linger/systemctl"
cp "$state/helper.log" "$work/helper.log.kept"
grep -v ' update ' "$work/helper.log.kept" > "$state/helper.log" || true
out=$(cd "$d" && XDG_CONFIG_HOME="$xdg" PATH="$work/linger:$work/bin:$PATH" ./slandr helper status 2>&1); code=$?
check 'helper status with no update in its log yet: exit 0, to the end (the journal line last)' "0 1" "$code $(tail -n 1 <<<"$out" | grep -c 'journalctl --user -u slandr-helper.service')"
check '…as your own units, not kept going after logout: says so, and the command' 1 "$(grep -c "runs only while you're logged in.*loginctl enable-linger $(id -un)" <<<"$out")"
out=$(cd "$d" && XDG_CONFIG_HOME="$xdg" LINGER=yes PATH="$work/linger:$work/bin:$PATH" ./slandr helper status 2>&1)
check '…kept going (Linger=yes): nothing about it' 0 "$(grep -c "only while you're logged in" <<<"$out")"
out=$(cd "$d" && XDG_CONFIG_HOME="$xdg" PATH="$work/linger:$work/bin:$PATH" ./slandr doctor 2>&1)
check 'doctor with the helper as your own units, not kept going: a warning in The machine, with the command' 1 \
  "$(sed -n '/^The machine$/,/^The containers$/p' <<<"$out" | grep -c "^! The host helper runs only while you're logged in.*loginctl enable-linger")"
cp "$work/helper.log.kept" "$state/helper.log"
# helper status after an update left stuck (1.0.0): the commands for going back, with the project taken down between
# the checkout and the restore (the version before makes Postgres and Redis's network as it has it)
id=$(uuid); printf '%s %s update 0.10.4\n' "$(date -u +%FT%TZ)" "$id" >> "$state/helper.log"
printf 'v=1\nstate=failed\noutcome=stuck\nfrom=0.10.3\nto=0.10.4\ngoback_tag=v0.10.3\nfolder=/srv/slandr\nbackup=2026-12-10T120000Z\n' > "$outbox/$id.status"
out=$(cd "$d" && XDG_CONFIG_HOME="$xdg" LINGER=yes PATH="$work/linger:$work/bin:$PATH" ./slandr helper status 2>&1)
check 'helper status, an update left stuck: checkout, the project down, restore, one after the other (1.0.0)' "1 1 1 consecutive" \
  "$(grep -c '^  git checkout v0.10.3$' <<<"$out") $(grep -c '^  docker compose -f deploy/compose.yml down$' <<<"$out") $(grep -c '^  deploy/slandr restore deploy/backups/2026-12-10T120000Z$' <<<"$out") $([ "$(grep -A2 -x '  git checkout v0.10.3' <<<"$out")" = "$(printf '  %s\n' 'git checkout v0.10.3' 'docker compose -f deploy/compose.yml down' 'deploy/slandr restore deploy/backups/2026-12-10T120000Z')" ] && echo consecutive || echo 'out of order')"
rm -f "$outbox/$id.status"
cp "$work/helper.log.kept" "$state/helper.log"
# helper ping before the helper has answered (its status file not there yet): waits for the answer, which comes a moment later
rm -f "$inbox"/*.req
( for _ in $(seq 40); do r=$(ls "$inbox"/*.req 2>/dev/null | head -n 1); [ -n "$r" ] && break; sleep 0.1; done
  sleep 1; r=$(basename "$r" .req); printf 'v=1\nstate=done\n' > "$outbox/$r.status" ) &
out=$(cd "$d" && ./slandr helper ping 2>&1); code=$?
wait
check 'helper ping, the answer coming a second later: waits for it (exit 0, it says so), not ended by the first look' "0 1" "$code $(grep -c 'The helper answered' <<<"$out")"
rm -f "$inbox"/*.req

# helper uninstall turns lingering off again only when the helper turned it on (helper/state/linger-by-helper)
cp -p "$d/.env" "$work/env.before-uninstall"
: > "$work/linger.log"; : > "$state/linger-by-helper"
out=$(cd "$d" && XDG_CONFIG_HOME="$xdg" PATH="$work/linger:$work/bin:$PATH" ./slandr helper uninstall 2>&1)
check 'helper uninstall after the helper turned lingering on: turned off again, the record gone, said' "1 no 1" \
  "$(grep -c "^loginctl --no-ask-password disable-linger $(id -un)$" "$work/linger.log") $([ -e "$state/linger-by-helper" ] && echo yes || echo no) $(grep -c 'no longer keeps your own units going' <<<"$out")"
: > "$xdg/systemd/user/slandr-helper.path"; : > "$work/linger.log"
out=$(cd "$d" && XDG_CONFIG_HOME="$xdg" PATH="$work/linger:$work/bin:$PATH" ./slandr helper uninstall 2>&1)
check '…lingering that was on before (no record): left as it was' 0 "$(grep -c 'disable-linger' "$work/linger.log")"
cp -p "$work/env.before-uninstall" "$d/.env"

check 'no call to docker it wasn'"'"'t expecting, all along' 0 "$(grep -c unexpected "$DOCKER_LOG" 2>/dev/null || true)"
check 'the helper'"'"'s state is its own (0700)' drwx------ "$(stat -c %A "$state")"
out=$(bash "$d/helper.sh" 2>&1); code=$?
check 'helper.sh with no command: refuses, saying how it runs' "1 1" "$([ "$code" -ne 0 ] && echo 1) $(grep -c 'deploy/helper.sh run' <<<"$out")"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
