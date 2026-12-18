#!/usr/bin/env bash
# deploy/setup.sh's answers (0.9.18) and the one-line installer, deploy/get.sh, on a scratch copy of deploy/ with
# stand-ins for docker, ss, getent, curl, sudo and systemctl on PATH, so nothing real is touched: every answer as an
# option or a setting (the option wins); --yes and no keyboard ask nothing and stop on a missing answer; bad values
# refused before anything is written; at a keyboard (through script(1)'s terminal), only what wasn't given is asked;
# the .env it writes (every key, the secrets random and distinct); --no-start starting nothing; a start printing the
# setup code; the host helper installed without a question where sudo needs no password; and get.sh against a local
# repository with release tags (the newest taken, the domain the one question, setup run with it); setup without
# Docker offering get.sh at a keyboard, and get.sh --ask leaving setup's questions to the keyboard. Also: the SHA-256
# the guide gives for get.sh is get.sh's, in deploy/README.md and on the quick path's page, and the guide's pages the
# scripts name exist.
#   bash deploy/test/setup.test.sh            (CI; SETUP_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${SETUP_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-setup.XXXXXX") || { echo "setup.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\"" EXIT
mkdir -p "$work/bin" "$work/config"
export LOG="$work/calls.log" XDG_CONFIG_HOME="$work/config"
g() { git -c user.name=test -c user.email=test@example.com -c advice.detachedHead=false "$@"; }

# The copy: deploy/ as the repository has it, and the version setup reads
co="$work/slandr"
mkdir -p "$co/deploy"
cp -r "$repo"/deploy/*.sh "$repo/deploy/slandr" "$repo/deploy/compose.yml" "$co/deploy/"
# (the web image's check of REAL_IP_FROM, which setup runs on --proxy-from where the copy has it, 0.10.0)
mkdir -p "$co/docker/nginx"; cp "$repo/docker/nginx/18-slandr-real-ip.sh" "$co/docker/nginx/"
printf '{\n  "name": "slandr",\n  "version": "1.0.0",\n  "private": true\n}\n' > "$co/package.json"

# The stand-ins. docker: what setup asks of it, everything logged; the setup code from a started server. ss: every
# port free. getent: chat.example.com points here (203.0.113.7), turn.chat.example.com too when TURN_POINTS is set.
# curl: this machine's address is 203.0.113.7; anything else (the speed test) is a call nobody expected. sudo: works
# only for `sudo -n true` when SUDO_OK is set (the rest logged and done by nobody), and `sudo -v` (asking for the
# password) when SUDO_V_OK is. systemctl: logged.
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
a="$*"
# DOCKER_ABSENT: as if Docker weren't installed yet (get.sh would install it: get.docker.com, through curl), until
# its installer has run when DOCKER_MARK names the file that says so (0.9.19)
[ -z "${DOCKER_ABSENT:-}" ] || { [ -n "${DOCKER_MARK:-}" ] && [ -e "$DOCKER_MARK" ]; } || exit 127
echo "docker $a" >> "$LOG"
# Whether a token reached this far (setup.sh's environment): it mustn't
env | grep -qE '^(SLANDR_TOKEN|GIT_CONFIG_VALUE_0)=' && echo "token in setup's environment" >> "$LOG"
case "$a" in
  info) [ -z "${DOCKER_INFO_FAIL:-}" ] || [ -n "${SG_ACTIVE:-}" ] || exit 1; exit 0 ;;
  "compose version") exit 0 ;;
  # The daemon's version (1.0.0): DOCKER_VERSION, 29.1.3 without it; empty, the daemon doesn't say
  "version -f {{.Server.Version}}") [ -z "${DOCKER_INFO_FAIL:-}" ] || [ -n "${SG_ACTIVE:-}" ] || exit 1; [ -n "${DOCKER_VERSION-29.1.3}" ] || exit 1; echo "${DOCKER_VERSION-29.1.3}"; exit 0 ;;
  "compose -f "*"/compose.yml exec -T server node dist/scripts/setup-code.js") [ -z "${DOCKER_FAIL:-}" ] || exit 1; echo ABCD-EFGH-JKLM; exit 0 ;;
  "info -f {{.DockerRootDir}}") echo /; exit 0 ;;
  "network inspect bridge -f "*) echo 172.17.0.1; exit 0 ;;
  "network inspect "*) exit 1 ;;
  "compose -f compose.yml pull --quiet "*) echo "unauthorized"; exit 1 ;;
  # BUILD_FAIL: the images' build fails, as Docker says it
  "compose -f compose.yml build") [ -z "${BUILD_FAIL:-}" ] || { echo "target backup: failed to solve: exit code: 2" >&2; exit 1; }; exit 0 ;;
  "compose -f compose.yml up -d --no-build --wait") exit 0 ;;
  # The images beside Slandr's own (0.10.0), as compose.yml names them: all here already
  "compose -f compose.yml config --images") printf '%s\n' 'postgres:16.15-alpine@sha256:aa' 'redis:7.4.12-alpine@sha256:cc'; exit 0 ;;
  "image inspect -f {{.Id}} "*) exit 0 ;;
  # This version's images here already (a 1-Click image's) when IMAGES_HERE is set
  "image inspect "*) [ -n "${IMAGES_HERE:-}" ] && exit 0; exit 1 ;;
  "compose -f compose.yml exec -T server node dist/scripts/setup-code.js") [ -z "${SET_UP:-}" ] || exit 1; echo ABCD-EFGH-JKLM; exit 0 ;;
  "compose -f compose.yml ps "*) exit 0 ;;
  # Slandr's images built here before (IMAGES_BUILT)
  "images -q "*) [ -z "${IMAGES_BUILT:-}" ] || echo 0123456789ab; exit 0 ;;
  # Slandr's own database role (0.10.0, S92): Postgres started first, then its SQL on standard input, whose role and
  # password are kept in $LOG.role (never in the log of arguments)
  "compose -f compose.yml up -d --wait postgres") exit 0 ;;
  "compose -f compose.yml exec -T postgres psql "*)
    sql=$(cat)
    case "$sql" in
      # (its two parts: the role's from the postgres database, then the database's; whether it's there before them)
      *slandr-app-role-ready*) printf '%s %s\n' "$(sed -n 's/^\\set app //p' <<<"$sql")" "$(sed -n 's/^\\set pw //p' <<<"$sql")" >> "$LOG.role"; echo slandr-app-role-ready ;;
      *slandr-app-role-ok*) echo slandr-app-role-ok ;;
      *"THEN 'yes' ELSE 'no'"*) echo no ;;
    esac
    exit 0 ;;
  # Another install's volumes here (VOLUMES), and the folder its containers came from (VOLUMES_AT)
  "volume ls -q --filter label=com.docker.compose.project=slandr") [ -z "${VOLUMES:-}" ] || echo slandr_postgres; exit 0 ;;
  "ps -a --filter label=com.docker.compose.project=slandr --format "*) [ -z "${VOLUMES_AT:-}" ] || echo "$VOLUMES_AT"; exit 0 ;;
esac
echo "unexpected: docker $a" >> "$LOG"
exit 3
SH
cat > "$work/bin/ss" <<'SH'
#!/bin/bash
exit 0
SH
cat > "$work/bin/getent" <<'SH'
#!/bin/bash
# passwd: this user's home is $FAKE_HOME; group docker: has this user when IN_DOCKER_GROUP is set
[ "$1" = passwd ] && { echo "me:x:$(id -u):$(id -g)::$FAKE_HOME:/bin/bash"; exit 0; }
[ "$1" = group ] && { echo "docker:x:999:${IN_DOCKER_GROUP:+$(id -un)}"; exit 0; }
case "$2" in
  chat.example.com) echo "203.0.113.7  STREAM chat.example.com" ;;
  turn.chat.example.com) [ -z "${TURN_POINTS:-}" ] || echo "203.0.113.7  STREAM turn.chat.example.com" ;;
esac
exit 0
SH
cat > "$work/bin/curl" <<'SH'
#!/bin/bash
case "$*" in
  *api.ipify.org*) echo 203.0.113.7; exit 0 ;;
  *127.0.0.1:*/api/instance*) printf '{"instance":{"name":"x","setupComplete":%s}}' "$([ -n "${CLAIMED:-}" ] && echo true || echo false)"; exit 0 ;;
  # A release feed (0.9.18, the deployers' server): its notes name the invite (as GitHub's JSON escapes them), or don't
  *releases.example.test/named*) echo "curl releases named" >> "$LOG"; printf '{"tag_name":"v1.0.11","body":"Fixes.\\r\\n<!-- slandr-deployers-server: https:\\/\\/slandr.app\\/i\\/AB2CD-EF3GH -->"}'; exit 0 ;;
  *releases.example.test/none*) printf '{"tag_name":"v1.0.11","body":"Fixes only."}'; exit 0 ;;
  *releases.example.test/down*) exit 28 ;;
  # Docker's installer, with DOCKER_MARK: fetched (logged) and, as far as the docker stand-in knows, run (0.9.19)
  *get.docker.com*) [ -z "${DOCKER_MARK:-}" ] || { echo "curl get.docker.com" >> "$LOG"; touch "$DOCKER_MARK"; exit 0; } ;;
esac
echo "unexpected: curl $*" >> "$LOG"
exit 7
SH
cat > "$work/bin/sudo" <<'SH'
#!/bin/bash
echo "sudo $*" >> "$LOG"
[ "$*" = "-n true" ] && [ -n "${SUDO_OK:-}" ] && exit 0
[ "$*" = -v ] && [ -n "${SUDO_V_OK:-}" ] && exit 0
[ "$1" = -n ] && exit 1
[ -n "${SUDO_OK:-}" ] || exit 1
exit 0
SH
cat > "$work/bin/systemctl" <<'SH'
#!/bin/bash
echo "systemctl $*" >> "$LOG"
exit 1
SH
# How Docker came (1.0.0, for the words that say how to update it): dpkg-query, rpm and snap know only FAKE_DPKG's,
# FAKE_RPM's and FAKE_SNAP's packages; dpkg-query also FAKE_DPKG_HELD's (apt-mark hold) and FAKE_DPKG_REMOVED's (removed,
# its settings kept, as the guide's swap leaves docker.io)
cat > "$work/bin/dpkg-query" <<'SH'
#!/bin/bash
p=${*: -1}
case " ${FAKE_DPKG:-} " in *" $p "*) printf 'install ok installed'; exit 0 ;; esac
case " ${FAKE_DPKG_HELD:-} " in *" $p "*) printf 'hold ok installed'; exit 0 ;; esac
case " ${FAKE_DPKG_REMOVED:-} " in *" $p "*) printf 'deinstall ok config-files'; exit 0 ;; esac
echo "dpkg-query: no packages found matching $p" >&2; exit 1
SH
cat > "$work/bin/rpm" <<'SH'
#!/bin/bash
[ "$1" = -q ] || exit 1
case " ${FAKE_RPM:-} " in *" $2 "*) echo "$2-27.5.1-1.el9"; exit 0 ;; esac
echo "package $2 is not installed"; exit 1
SH
cat > "$work/bin/snap" <<'SH'
#!/bin/bash
[ "$1" = list ] || exit 1
case " ${FAKE_SNAP:-} " in *" $2 "*) echo "$2 27.2.0"; exit 0 ;; esac
echo "error: no matching snaps installed" >&2; exit 1
SH
# sg: as the real one, its command to sh (dash where there is one), logged
cat > "$work/bin/sg" <<'SH'
#!/bin/bash
echo "sg $1 $2" >> "$LOG"
[ "$2" = -c ] || exit 2
SG_ACTIVE=1 exec /bin/sh -c "$3"
SH
# git: https://git.example.test/slandr.git is the local repository, with what came with it logged: the header from the
# environment (never an argument), and the token nowhere else. GitHub's address (the default source) is a private
# repository: read with a token's header scoped to it (logged), else git asks for a name at the terminal (logged, then
# a long wait) unless prompts are off
real_git=$(command -v git)
cat > "$work/bin/git" <<SH
#!/bin/bash
[ "\$*" = version ] && [ -n "\${FAKE_GIT_VERSION:-}" ] && { echo "git version \$FAKE_GIT_VERSION"; exit 0; }
args=()
for a in "\$@"; do
  case \$a in
    https://git.example.test/slandr.git) args+=("$work/remote.git"); echo "git https: header=\${GIT_CONFIG_KEY_0:-}:\${GIT_CONFIG_VALUE_0:+set} args=\$*" >> "\$LOG" ;;
    # SSH sources: GitHub's and another host's are the local repository, with the ssh command git was given logged;
    # denied.example.test refuses the key, as ssh says it
    git@github.com:slandrhq/slandr.git|git@git.example.test:slandr.git)
      args+=("$work/remote.git"); echo "git ssh \$a: GIT_SSH_COMMAND=\${GIT_SSH_COMMAND:-}" >> "\$LOG" ;;
    git@denied.example.test:slandr.git)
      printf '%s\n' "git@denied.example.test: Permission denied (publickey)." "fatal: Could not read from remote repository." "" "Please make sure you have the correct access rights" "and the repository exists." >&2
      exit 128 ;;
    https://github.com/slandrhq/slandr.git)
      if [ "\${GIT_CONFIG_KEY_0:-}" = http.https://github.com/.extraHeader ] && [ -n "\${GIT_CONFIG_VALUE_0:-}" ]; then
        args+=("$work/remote.git"); echo "git github: header=\${GIT_CONFIG_KEY_0}:set args=\$*" >> "\$LOG"; continue
      fi
      if [ "\${GIT_TERMINAL_PROMPT:-}" = 0 ]; then echo "fatal: could not read Username for 'https://github.com': terminal prompts disabled" >&2; exit 128; fi
      echo "git asked for a name" >> "\$LOG"; sleep 20; exit 128 ;;
    *) args+=("\$a") ;;
  esac
done
exec "$real_git" "\${args[@]}"
SH
chmod +x "$work/bin"/*
# The real Compose, before the stand-ins take its name (the video meter's check below asks it what would start)
REAL_DOCKER=$(command -v docker || true)
export PATH="$work/bin:$PATH"
# No SLANDR_* setting from whoever runs this
while read -r v; do unset "$v"; done < <(env | sed -n 's/^\(SLANDR_[A-Z_]*\)=.*/\1/p')

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "PASS  $1"
  else failed=$((failed + 1)); echo "FAIL  $1"; echo "      expected: $(printf '%q' "$2")"; echo "      got:      $(printf '%q' "$3")"; fi
}
reset() { rm -rf "$co/deploy/.env" "$co/deploy/helper" "$co/deploy/backups" "$co/deploy/desktop" "$work/config"/*; : > "$LOG"; }
# setup.sh with no keyboard: settings first (NAME=value…), then -- and its options; prints its exit code
run() {
  local -a envs=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do envs+=("$1"); shift; done
  [ "${1:-}" != -- ] || shift
  (cd "$co" && env "${envs[@]}" bash deploy/setup.sh "$@") < /dev/null > "$work/out" 2>&1
  echo $?
}
# …at a keyboard: script(1) gives it a terminal, and the answers come in on it, one a line
run_tty() { # answers file, then setup.sh's options
  local answers=$1; shift
  (cd "$co" && script -qec "bash deploy/setup.sh $(printf '%q ' "$@")" /dev/null) < "$answers" 2>&1 | tr -d '\r' > "$work/out"
  echo "${PIPESTATUS[0]}"
}
env_of() { sed -n "s/^$1=//p" "$co/deploy/.env" 2>/dev/null | tail -n 1; }
said() { grep -cF -- "$1" "$work/out"; }
no_env() { [ -e "$co/deploy/.env" ] && echo written || echo none; }
started() { grep -c 'up -d --no-build --wait' "$LOG"; }
# Whether Compose would start the video meter (0.10.0) with the deploy/.env setup wrote: the real Compose (not the
# stand-in) reads compose.yml with its COMPOSE_PROFILES; "no Compose" where there's none to ask
meter_starts() {
  [ -n "$REAL_DOCKER" ] || { echo 'no Compose'; return; }
  local services
  services=$(cd "$co/deploy" && "$REAL_DOCKER" compose -f compose.yml --env-file .env config --services 2>"$work/compose.err") || { echo "compose refused: $(head -n 1 "$work/compose.err")"; return; }
  grep -qx meter <<< "$services" && echo yes || echo no
}
OUTSIDE=(--domain chat.example.com --https outside --voice off --backup on --helper off)

# ------------------------------------------------------------ --yes, everything given: the .env
reset
code=$(run -- --yes "${OUTSIDE[@]}" --no-start)
check '--yes with every answer: exit 0, nothing started, no docker call it wasn'"'"'t expecting' "0 0 0" "$code $(started) $(grep -c unexpected "$LOG")"
keys="PUBLIC_URL COMPOSE_PROFILES DOMAIN HTTP_PORT HTTP_BIND REAL_IP_FROM HOST_ADDRESSES POSTGRES_PASSWORD BETTER_AUTH_SECRET REDIS_PASSWORD POSTGRES_USER POSTGRES_DB POSTGRES_APP_USER POSTGRES_APP_PASSWORD STORAGE_DRIVER CLOUDFLARE_TUNNEL_TOKEN LIVEKIT_API_KEY LIVEKIT_API_SECRET LIVEKIT_URL LIVEKIT_HOST LIVEKIT_CSP LIVEKIT_BIND LIVEKIT_UDP_PORT LIVEKIT_PORT_RANGE_START LIVEKIT_PORT_RANGE_END TURN TURN_DOMAIN BACKUP_NIGHTLY BACKUP_TIME_UTC HOST_HELPER VIDEO_METER VIDEO_METER_SECRET"
have=0; for k in $keys; do grep -qE "^$k=" "$co/deploy/.env" && have=$((have + 1)); done
check '…every key in deploy/.env' "$(wc -w <<<"$keys" | tr -d ' ')" "$have"
check '…voice off: the video meter not started (0.10.0)' no "$(meter_starts)"
check '…the address, outside on 127.0.0.1:8080, voice off, the backup on at a UTC time, the helper off' \
  "https://chat.example.com||127.0.0.1:8080||on yes off" \
  "$(env_of PUBLIC_URL)|$(env_of COMPOSE_PROFILES)|$(env_of HTTP_BIND):$(env_of HTTP_PORT)|$(env_of LIVEKIT_API_KEY)|$(env_of BACKUP_NIGHTLY) $([[ $(env_of BACKUP_TIME_UTC) =~ ^[0-2][0-9]:[0-5][0-9]$ ]] && echo yes) $(env_of HOST_HELPER)"
pg=$(env_of POSTGRES_PASSWORD); auth=$(env_of BETTER_AUTH_SECRET); rpw=$(env_of REDIS_PASSWORD); apw=$(env_of POSTGRES_APP_PASSWORD); mpw=$(env_of VIDEO_METER_SECRET)
check '…the secrets (Redis'"'"'s password, the database role'"'"'s and the video meter'"'"'s too, 0.10.0): 64 hex characters each, and not the same' "yes yes yes yes yes 5" \
  "$([[ $pg =~ ^[0-9a-f]{64}$ ]] && echo yes) $([[ $auth =~ ^[0-9a-f]{64}$ ]] && echo yes) $([[ $rpw =~ ^[0-9a-f]{64}$ ]] && echo yes) $([[ $apw =~ ^[0-9a-f]{64}$ ]] && echo yes) $([[ $mpw =~ ^[0-9a-f]{64}$ ]] && echo yes) $(printf '%s\n' "$pg" "$auth" "$rpw" "$apw" "$mpw" | sort -u | wc -l)"
check '…the server'"'"'s own database role named, apart from the superuser' "slandr_app slandr" "$(env_of POSTGRES_APP_USER) $(env_of POSTGRES_USER)"
check '…deploy/.env readable by its owner alone' 600 "$(stat -c %a "$co/deploy/.env")"
check '…no question asked' 0 "$(grep -cE '\? \(y/n\)|Choose 1, 2 or 3|Domain people will open' "$work/out")"
first_auth=$auth
reset
run -- --yes "${OUTSIDE[@]}" --no-start > /dev/null
check 'a second setup: fresh secrets, not the first one'"'"'s' yes "$([ "$(env_of BETTER_AUTH_SECRET)" != "$first_auth" ] && [ -n "$(env_of BETTER_AUTH_SECRET)" ] && echo yes)"

# ------------------------------------------------------------ the deployers' server (0.9.18): named by the release feed
reset
code=$(run SLANDR_RELEASES_URL=https://releases.example.test/named -- --yes "${OUTSIDE[@]}" --no-start)
check 'a release feed naming the deployers'"'"' server: its invite in setup'"'"'s last lines, asked once' "0 1 1 0" \
  "$code $(said '  https://slandr.app/i/AB2CD-EF3GH') $(grep -c 'curl releases named' "$LOG") $(grep -c unexpected "$LOG")"
check '…after everything else it says' 'https://slandr.app/i/AB2CD-EF3GH' "$(tail -n 1 "$work/out" | tr -d ' ')"
reset
code=$(run SLANDR_RELEASES_URL=https://releases.example.test/none -- --yes "${OUTSIDE[@]}" --no-start)
check '…a feed that names none: nothing about it' "0 0" "$code $(said "deployers' server")"
reset
code=$(run SLANDR_RELEASES_URL=https://releases.example.test/down -- --yes "${OUTSIDE[@]}" --no-start)
check '…a feed that doesn'"'"'t answer: nothing about it, setup still done' "0 0 written" "$code $(said "deployers' server") $(no_env)"
reset
code=$(run SLANDR_RELEASES_URL=http://releases.example.test/named -- --yes "${OUTSIDE[@]}" --no-start)
check '…a feed over plain http: never asked' "0 0 0" "$code $(said "deployers' server") $(grep -c 'curl releases named' "$LOG")"
reset
code=$(run SLANDR_RELEASES_URL=https://releases.example.test/named SLANDR_BUILD=never -- --yes "${OUTSIDE[@]}")
check '…setup stopped by an error: the invite after the error, as where to ask' "1 1 1" \
  "$([ "$code" != 0 ] && echo 1) $(said 'Stuck? People who run Slandr help each other') $(said '  https://slandr.app/i/AB2CD-EF3GH')"
reset
code=$(run SLANDR_BUILD=never -- --yes "${OUTSIDE[@]}")
check '…stopped with no feed named: nothing about it, nothing asked' "1 0 0" "$([ "$code" != 0 ] && echo 1) $(said 'Stuck?') $(grep -c unexpected "$LOG")"
# Where the feed is named (lib.sh's deployers_invite): the environment, else deploy/.env, else deploy/.env.example (the
# public copy's names the public feed); the first that has the line wins even when it's empty, so an empty line in
# deploy/.env turns it off for setup as it does for the server
invite_of() { : > "$LOG"; (cd "$co/deploy" && env "$@" bash -c 'source ./lib.sh; printf "%s|" "$(deployers_invite)"' 2>&1; grep -c 'curl releases named' "$LOG"); }
reset
printf '# The releases address\nSLANDR_RELEASES_URL=https://releases.example.test/named\n' > "$co/deploy/.env.example"
check 'a feed named only in deploy/.env.example: its invite' 'https://slandr.app/i/AB2CD-EF3GH|1' "$(invite_of -u SLANDR_RELEASES_URL)"
printf 'DOMAIN=chat.example.com\nSLANDR_RELEASES_URL=\n' > "$co/deploy/.env"
check '…an empty SLANDR_RELEASES_URL line in deploy/.env: no feed, nothing asked' '|0' "$(invite_of -u SLANDR_RELEASES_URL)"
printf 'DOMAIN=chat.example.com\nSLANDR_RELEASES_URL=https://releases.example.test/none\n' > "$co/deploy/.env"
check '…a feed named in deploy/.env: that one, not the example'"'"'s' '|0' "$(invite_of -u SLANDR_RELEASES_URL)"
printf 'DOMAIN=chat.example.com\n' > "$co/deploy/.env"
check '…deploy/.env without the line: the example'"'"'s' 'https://slandr.app/i/AB2CD-EF3GH|1' "$(invite_of -u SLANDR_RELEASES_URL)"
check '…an empty SLANDR_RELEASES_URL in the environment: no feed, nothing asked' '|0' "$(invite_of SLANDR_RELEASES_URL=)"
rm -f "$co/deploy/.env.example"; reset

# ------------------------------------------------------------ the same answers as settings, and options over them
reset
code=$(run SLANDR_YES=1 SLANDR_DOMAIN=chat.example.com SLANDR_HTTPS=outside SLANDR_HTTP_PORT=8123 SLANDR_PROXY=elsewhere SLANDR_VOICE=off SLANDR_BACKUP=off SLANDR_HELPER=off SLANDR_NO_START=1 --)
check 'every answer as a SLANDR_* setting: the port, open to the network, the backup off, nothing started' "0 0.0.0.0:8123 off 0" \
  "$code $(env_of HTTP_BIND):$(env_of HTTP_PORT) $(env_of BACKUP_NIGHTLY) $(started)"
reset
code=$(run SLANDR_DOMAIN=old.example.com SLANDR_HTTP_PORT=8123 SLANDR_BACKUP=off -- --yes --domain=chat.example.com --https outside --http-port 9000 --voice off --backup on --helper off --no-start)
check 'an option wins over its setting (--name=value and --name value alike)' "0 https://chat.example.com 9000 on" "$code $(env_of PUBLIC_URL) $(env_of HTTP_PORT) $(env_of BACKUP_NIGHTLY)"

# ------------------------------------------------------------ the proxy's address (0.10.0, S94): REAL_IP_FROM
reset
code=$(run -- --yes --domain chat.example.com --https outside --proxy elsewhere --proxy-from '10.0.0.0/24 !10.0.0.1' --voice off --helper off --no-start)
check '--proxy elsewhere --proxy-from: written as REAL_IP_FROM, the port open to the network' "0 10.0.0.0/24 !10.0.0.1 0.0.0.0" "$code $(env_of REAL_IP_FROM) $(env_of HTTP_BIND)"
reset
code=$(run SLANDR_PROXY_FROM=fd00::5 -- --yes --domain chat.example.com --https outside --proxy elsewhere --voice off --helper off --no-start)
check '…as SLANDR_PROXY_FROM' "0 fd00::5" "$code $(env_of REAL_IP_FROM)"
reset
code=$(run -- --yes --domain chat.example.com --https outside --proxy elsewhere --voice off --helper off --no-start)
check '…not given: empty (any private address, as before)' "0 1" "$code $(grep -cx 'REAL_IP_FROM=' "$co/deploy/.env")"
for bad in 'proxy.lan' '10.0.0.0/33' '!10.0.0.1' '10.0.0.1 $(id)'; do
  reset
  code=$(run -- --yes --domain chat.example.com --https outside --proxy elsewhere --voice off --no-start --proxy-from "$bad")
  check "--proxy-from refused: $(printf '%q' "$bad") (exit 1, said why, nothing written)" "1 1 none" "$code $(said 'must be the address or range your proxy connects from') $(no_env)"
done
for other in "--https caddy" "--https outside --proxy here" "--https tunnel"; do
  reset
  # shellcheck disable=SC2086 # (the options, split)
  code=$(run -- --yes --domain chat.example.com $other --voice off --no-start --proxy-from 192.168.1.5)
  check "--proxy-from with $other: refused (Slandr knows the address there)" "1 1 none" "$code $(said '--proxy-from is for a proxy elsewhere') $(no_env)"
done

# ------------------------------------------------------------ SLANDR_BUILD (0.9.18, a 1-Click image's first boot)
reset
code=$(run SLANDR_BUILD=never -- --yes "${OUTSIDE[@]}" --no-start)
check 'SLANDR_BUILD=never from the environment: written to deploy/.env' "0 never" "$code $(env_of SLANDR_BUILD)"
reset
code=$(run SLANDR_BUILD=sometimes -- --yes "${OUTSIDE[@]}" --no-start)
check '…a value it doesn'"'"'t know: refused, nothing written' "1 1 none" "$code $(said 'SLANDR_BUILD must be always|never') $(no_env)"
reset
code=$(run SLANDR_BUILD=never IMAGES_HERE=1 -- --yes "${OUTSIDE[@]}")
check '…started with the images already here: nothing downloaded or built, up, the setup code' "0 0 0 1 1" \
  "$code $(grep -c 'pull --quiet' "$LOG") $(grep -c 'compose.yml build' "$LOG") $(started) $(said '    ABCD-EFGH-JKLM')"
reset
code=$(run SLANDR_BUILD=never -- --yes "${OUTSIDE[@]}")
check '…without them, and nothing to download them from: stopped, saying so, never built, nothing started' "1 1 0 0" \
  "$([ "$code" != 0 ] && echo 1) $(said "SLANDR_BUILD=never in") $(grep -c 'compose.yml build' "$LOG") $(started)"

# ------------------------------------------------------------ missing answers, with nobody to ask
reset
code=$(run -- --yes --https outside --voice off --no-start)
check '--yes with no domain: refused, saying which option, nothing written' "1 1 none" "$code $(said 'No domain given: pass --domain') $(no_env)"
reset
code=$(run -- --https outside --voice off --no-start)
check 'no keyboard and no --yes, no domain: refused the same, never asked' "1 1 0 none" "$code $(said 'No domain given') $(said 'Domain people will open') $(no_env)"
reset
code=$(run -- --yes --domain chat.example.com --https tunnel --no-start)
check '--https tunnel with no token: refused, saying where it goes' "1 1 none" "$code $(said 'SLANDR_TUNNEL_TOKEN') $(no_env)"
reset
code=$(run SLANDR_LIVEKIT_URL=wss://lk.example.com SLANDR_LIVEKIT_KEY=key -- --yes --domain chat.example.com --https outside --voice elsewhere --no-start)
check '--voice elsewhere with no secret: refused' "1 1 none" "$code $(said 'SLANDR_LIVEKIT_SECRET') $(no_env)"

# ------------------------------------------------------------ values refused before anything is written
for bad in "--https=apache" "--voice=maybe" "--backup=sometimes" "--helper=yes" "--udp=many" "--turn=sometimes" "--proxy=far" \
  "--domain=not_a_domain" "--domain=localhost" "--http-port=http" "--http-port=70000" "--upload=fast" "--upload=0" \
  "--http-port=08080" "--http-port=0" "--livekit-url=https://lk.example.com" "--livekit-secret=short" "--tunnel-token=abc" "--unknown" "--domain" \
  "--livekit-key=a key" "--livekit-key=key\$HOME" "--livekit-key=key#1" "--livekit-key=key"$'\n'"INJECTED=1" "--livekit-key=$(printf 'k%.0s' {1..129})" \
  "--livekit-secret=$(printf 's%.0s' {1..40})\$x" "--livekit-secret=$(printf 's%.0s' {1..40}) #x" "--livekit-secret=$(printf 's%.0s' {1..40})\"" \
  "--livekit-secret=$(printf 's%.0s' {1..40})"$'\n'"INJECTED=1" "--domain=chat.exämple.com"; do
  reset
  code=$(run -- --yes --domain chat.example.com --https outside --voice off --no-start "$bad")
  check "refused: $(printf '%q' "$bad") (exit 1, an error line, nothing written)" "1 1 none" "$code $(grep -c '^Error: ' "$work/out") $(no_env)"
done
reset
code=$(run -- --yes --domain chat.example.com --https outside --voice off --turn on --no-start)
check '--turn on without Caddy and voice here: refused' "1 1 none" "$code $(said 'needs Caddy') $(no_env)"
reset
printf 'PUBLIC_URL=https://kept.example.com\n' > "$co/deploy/.env"
code=$(run -- --yes "${OUTSIDE[@]}" --no-start)
check 'deploy/.env already there: refused, the file left as it was' "1 https://kept.example.com" "$code $(env_of PUBLIC_URL)"
reset
code=$(run -- --help)
check '--help: every option, and exit 0, with nothing checked or written' "0 1 1 none" "$code $(said 'SLANDR_TUNNEL_TOKEN') $(said '--no-start') $(no_env)"

# ------------------------------------------------------------ the other ways in
reset
token=$(printf 'eyJ%.0s' {1..30})
code=$(run SLANDR_TUNNEL_TOKEN="$token" -- --yes --domain https://chat.example.com/ --https tunnel --helper off --backup on --no-start)
check 'a Cloudflare Tunnel from the setting: the tunnel profile, the token, the domain cleaned, voice off by default' "0 tunnel yes chat.example.com " \
  "$code $(env_of COMPOSE_PROFILES) $([ "$(env_of CLOUDFLARE_TUNNEL_TOKEN)" = "$token" ] && echo yes) $(site=$(env_of PUBLIC_URL); echo "${site#https://}") $(env_of LIVEKIT_API_KEY)"
reset
secret=$(printf 's%.0s' {1..40})
code=$(run SLANDR_LIVEKIT_SECRET="$secret" -- --yes --domain chat.example.com --https outside --voice elsewhere --livekit-url wss://lk.example.com --livekit-key APIkey --helper off --no-start)
check 'a LiveKit elsewhere: its address, key and secret, the webhook step said' "0 wss://lk.example.com https://lk.example.com APIkey yes 1" \
  "$code $(env_of LIVEKIT_URL) $(env_of LIVEKIT_HOST) $(env_of LIVEKIT_API_KEY) $([ "$(env_of LIVEKIT_API_SECRET)" = "$secret" ] && echo yes) $(said '/api/voice/webhook')"
check '…the video meter off there, as everywhere unless turned on (0.10.0 k11f), and so not started; no note of why' "off no 0" \
  "$(env_of VIDEO_METER) $(meter_starts) $(grep -c '^VIDEO_METER_ELSEWHERE=' "$co/deploy/.env")"
reset
code=$(run -- --yes --domain chat.example.com --upload 500 --helper off --no-start)
check 'Caddy and voice here by default: both profiles, LiveKit'"'"'s key and a fresh secret, sized calls, one UDP port' "0 caddy,voice chat.example.com slandr yes yes 7882" \
  "$code $(env_of COMPOSE_PROFILES) $(env_of DOMAIN) $(env_of LIVEKIT_API_KEY) $([[ $(env_of LIVEKIT_API_SECRET) =~ ^[0-9a-f]{64}$ ]] && echo yes) $([ -n "$(env_of CALL_PEOPLE)" ] && echo yes) $(env_of LIVEKIT_UDP_PORT)"
check '…the video meter off beside LiveKit too (0.10.0 k11f): its secret made ahead, VIDEO_METER=off, not started with the voice profile' "yes off no" \
  "$([[ $(env_of VIDEO_METER_SECRET) =~ ^[0-9a-f]{64}$ ]] && echo yes) $(env_of VIDEO_METER) $(meter_starts)"
check '…TURN off (turn.chat.example.com doesn'"'"'t point here), the speed test never run (--upload 500)' "false  0" "$(env_of TURN) $(env_of TURN_DOMAIN) $(grep -c 'speed.cloudflare' "$LOG")"
reset
code=$(run TURN_POINTS=1 -- --yes --domain chat.example.com --upload 500 --udp range --helper off --no-start)
check '…with turn.<domain> pointing here: TURN on by default; --udp range: a port for each connection' "0 true turn.chat.example.com " \
  "$code $(env_of TURN) $(env_of TURN_DOMAIN) $(env_of LIVEKIT_UDP_PORT)"
reset
code=$(run TURN_POINTS=1 -- --yes --domain chat.example.com --upload 500 --no-turn --helper off --no-start)
check '…--no-turn: off all the same' "0 false" "$code $(env_of TURN)"

# ------------------------------------------------------------ at a keyboard: only what wasn't given
reset
printf '3\n\n\n3\nn\n' > "$work/answers"
code=$(run_tty "$work/answers" --domain chat.example.com --helper off --no-start)
check 'at a keyboard with --domain: not asked for the domain' 0 "$(said 'Domain people will open')"
check '…asked the rest: HTTPS (3, outside), its port and where the proxy is, voice (3, off), the nightly backup (n)' "0 1 1 1 1 8080 127.0.0.1  off" \
  "$code $(said 'How is HTTPS handled?') $(said 'Port for the tunnel or proxy to reach') $(said 'Voice channels let people talk live') $(said 'Back up every night') $(env_of HTTP_PORT) $(env_of HTTP_BIND) $(env_of COMPOSE_PROFILES) $(env_of BACKUP_NIGHTLY)"
reset
printf 'chat.example.com\n9090\nn\n\n' > "$work/answers"
code=$(run_tty "$work/answers" --https outside --voice off --backup on --helper off --no-start)
check 'at a keyboard with HTTPS, voice and the backup given: asked the domain and the proxy'"'"'s port, place and address, nothing else' "0 1 0 1 1 0 0 https://chat.example.com 0.0.0.0:9090 none" \
  "$code $(said 'Domain people will open') $(said 'How is HTTPS handled?') $(said 'Is the tunnel or proxy on this same machine') $(said 'The address your proxy connects from') $(said 'Voice channels let people talk live') $(said 'Back up every night') $(env_of PUBLIC_URL) $(env_of HTTP_BIND):$(env_of HTTP_PORT) $(env_of REAL_IP_FROM || true)$([ -z "$(env_of REAL_IP_FROM)" ] && echo none)"
reset
printf 'chat.example.com\n9090\nn\nproxy.lan\n192.168.1.5\n' > "$work/answers"
code=$(run_tty "$work/answers" --https outside --voice off --backup on --helper off --no-start)
check '…the proxy'"'"'s address (0.10.0): a name refused and asked again, the address written as REAL_IP_FROM' "0 1 2 192.168.1.5" \
  "$code $(said "That isn't an address or a range") $(said 'The address your proxy connects from') $(env_of REAL_IP_FROM)"
reset
: > "$work/answers"
code=$(run_tty "$work/answers" --yes "${OUTSIDE[@]}" --no-start)
check 'at a keyboard with --yes: nothing asked' "0 0" "$code $(grep -cE '\(y/n\)|Choose 1, 2 or 3|Domain people will open' "$work/out")"

reset
printf 'n\n' > "$work/answers"
code=$(SLANDR_YES=no run_tty "$work/answers" --domain chat.example.com --https outside --http-port 8080 --proxy here --voice off --helper off --no-start)
check 'SLANDR_YES=no at a keyboard: asks all the same (the backup)' "0 1 off" "$code $(said 'Back up every night') $(env_of BACKUP_NIGHTLY)"
reset
chmod a-w "$co/deploy"
code=$(run -- --yes "${OUTSIDE[@]}" --no-start)
chmod u+w "$co/deploy"
check 'deploy/ not writable (a checkout made as root): refused, saying whose it is and what to do' "1 1 none" "$code $(said "Can't write to") $(no_env)"

# ------------------------------------------------------------ starting: the setup code, the helper
reset
rm -f "$LOG.role"
code=$(run -- --yes "${OUTSIDE[@]}")
check 'a start: Slandr'"'"'s own database role made, with deploy/.env'"'"'s password, before Compose starts everything; nothing more written or said' \
  "slandr_app $(env_of POSTGRES_APP_PASSWORD) yes 0 0 1" \
  "$(cat "$LOG.role" 2>/dev/null) $([ "$(grep -n 'exec -T postgres psql' "$LOG" | head -n 1 | cut -d: -f1)" -lt "$(grep -n 'up -d --no-build --wait' "$LOG" | head -n 1 | cut -d: -f1)" ] && echo yes) $(said "Made slandr_app") $(grep -cF "$(env_of POSTGRES_APP_PASSWORD)" "$LOG") $(grep -c '^POSTGRES_APP_PASSWORD=' "$co/deploy/.env")"
check 'a start: built (the download needs a sign-in, never asked for), up, the setup code printed after the rest' "0 1 0 1 yes" \
  "$code $(started) $(said 'Sign in now') $(said '    ABCD-EFGH-JKLM') $([ "$(grep -n '^    ABCD-EFGH-JKLM$' "$work/out" | cut -d: -f1)" -gt "$(grep -n 'nightly backup is on' "$work/out" | cut -d: -f1)" ] && echo yes)"
check '…the backup said to be on, at 3:15 here, in the backup service' 1 "$(said 'The nightly backup is on: every night at 3:15 here')"
check '…then the line to send, with the domain and the same code, after the code and the rest of its block' "1 yes yes" \
  "$(said 'Setting it up for someone else? Send them: Open https://chat.example.com and enter the setup code ABCD-EFGH-JKLM.') $([ "$(grep -n 'Setting it up for someone else' "$work/out" | cut -d: -f1)" -gt "$(grep -n '^    ABCD-EFGH-JKLM$' "$work/out" | cut -d: -f1)" ] && echo yes) $([ "$(grep -n 'Setting it up for someone else' "$work/out" | cut -d: -f1)" -gt "$(grep -n 'Lost it? deploy/slandr setup-code' "$work/out" | cut -d: -f1)" ] && echo yes)"
if [ "$(id -u)" != 0 ]; then
  check '…not root: no login message written, the command for one said' "1 0" "$(said 'deploy/slandr login-message on') $(grep -c '^sudo install' "$LOG")"
fi
reset
code=$(run SET_UP=1 -- --yes "${OUTSIDE[@]}")
check 'a start on an instance already set up: said so, no code and no line to send' "0 1 0 0 0" \
  "$code $(said 'This instance is already set up: open https://chat.example.com and sign in.') $(said 'ABCD') $(said 'Setting it up for someone else') $(said 'Next: open https://')"
if [ -d /run/systemd/system ] && [ "$(id -u)" != 0 ]; then
  reset
  code=$(run -- --yes --domain chat.example.com --https outside --voice off --backup on)
  check 'the helper by default, with nobody to ask and sudo that wants a password: not installed, the command said, HOST_HELPER left for the next update to offer' \
    "0 1 " "$code $(said 'Install it at the keyboard: deploy/slandr helper install') $(env_of HOST_HELPER)"
  if [ "$(id -u)" != 1000 ]; then :; else
    check '…as uid 1000 it tried your own units first (systemctl --user)' 1 "$(grep -c '^systemctl --user show-environment' "$LOG")"
  fi
  reset
  code=$(run SUDO_OK=1 -- --yes --domain chat.example.com --https outside --voice off --backup on)
  check '…with sudo that needs no password: installed as the system'"'"'s units, through sudo, HOST_HELPER=on' "0 1 1 on" \
    "$code $(grep -c "^sudo install -m 0644 -o root -g root .*/slandr-helper.path .*/slandr-helper.service /etc/systemd/system/" "$LOG") $(grep -c '^sudo systemctl enable --now slandr-helper.path' "$LOG") $(env_of HOST_HELPER)"
fi

# ------------------------------------------------------------ another install on this machine (0.9.18): refused, nothing written
reset
code=$(run VOLUMES=1 VOLUMES_AT=/srv/other/deploy -- --yes "${OUTSIDE[@]}" --no-start)
check 'setup with another install'"'"'s volumes here: refused, saying where it is and how to update it, nothing written' "1 1 1 none" \
  "$code $(said 'already installed on this machine, in /srv/other') $(said '/srv/other/deploy/slandr update') $(no_env)"
reset
code=$(run VOLUMES=1 VOLUMES_AT="$co/deploy" -- --yes "${OUTSIDE[@]}" --no-start)
check '…this copy'"'"'s own, with deploy/.env gone: refused, saying to put it back from a backup, or how to start over' "1 1 1 none" \
  "$code $(said 'This copy was set up before') $(said 'down -v') $(no_env)"

# ------------------------------------------------------------ a start that fails (0.9.18): what to do next, after Docker's error
reset
code=$(run BUILD_FAIL=1 -- --yes "${OUTSIDE[@]}")
check 'the images'"'"' build fails: said before it (how long it takes), then after Docker'"'"'s error what to do (not setup again)' "1 1 1 1 1 written" \
  "$([ "$code" != 0 ] && echo 1) $(said "Building Slandr's images on this machine. The first build takes 15 to 20 minutes") $(said 'failed to solve') $(said "images didn't download or build") $(said 'start Slandr with: deploy/update.sh --no-pull') $(no_env)"
check '…in that order: the build line, Docker'"'"'s error, then the advice' yes \
  "$(b=$(grep -n 'Building Slandr' "$work/out" | cut -d: -f1); e=$(grep -n 'failed to solve' "$work/out" | cut -d: -f1); a=$(grep -n "didn't download or build" "$work/out" | cut -d: -f1); [ "$b" -lt "$e" ] && [ "$e" -lt "$a" ] && echo yes)"
# A SERVER_MEMORY the shared start refuses (0.10.2; here this shell's, as deploy/.env is setup's own): its sentence, then
# what to do next, never "Docker's error is above" (read N4: Docker wasn't asked to start anything)
reset
code=$(run SERVER_MEMORY=64m -- --yes "${OUTSIDE[@]}")
check 'SERVER_MEMORY=64m at the start: refused in its sentence, then "wasn'"'"'t started", no word of Docker'"'"'s error, nothing started' "1 1 1 0 1 0 written" \
  "$([ "$code" != 0 ] && echo 1) $(said "Error: SERVER_MEMORY in this shell's environment (which comes before deploy/.env's) is 64m, and the server needs at least 512m") $(said "✗ Slandr wasn't started: what's wrong is said above.") $(said "Docker's error is above") $(said 'start Slandr with: deploy/update.sh --no-pull') $(started) $(no_env)"

# ------------------------------------------------------------ sudo with nobody to ask: the login message too, where it needs no password
if [ "$(id -u)" != 0 ] && [ -d /etc/profile.d ]; then
  reset
  code=$(run SUDO_OK=1 -- --yes "${OUTSIDE[@]}")
  check 'with sudo that needs no password (or kept fresh by get.sh): the login message written through it' "0 1" \
    "$code $(grep -c '^sudo install -m 0644 .* /etc/profile.d/slandr-setup.sh' "$LOG")"
fi

# ------------------------------------------------------------ at a keyboard: every question first, sudo before the build
if [ -d /run/systemd/system ] && [ "$(id -u)" != 0 ]; then
  reset
  printf 'y\ny\n' > "$work/answers"
  code=$(SUDO_V_OK=1 run_tty "$work/answers" --domain chat.example.com --https outside --http-port 8080 --proxy here --voice off --backup on)
  first() { grep -n -m1 -F -- "$1" "$work/out" | cut -d: -f1; }
  check 'at a keyboard: the host helper asked with the other questions, before deploy/.env is written' "1 yes" \
    "$(said 'Let the Control panel update and restart Slandr? (y/n)') $([ "$(first 'Let the Control panel update')" -lt "$(first 'Wrote deploy/.env')" ] && echo yes)"
  check '…sudo asked for before the images build, saying what for, and nothing asked after the build' "1 1 yes 0" \
    "$(grep -c '^sudo -v$' "$LOG") $(said "At the end, setup uses sudo for the host helper's systemd units.") $([ "$(first 'setup uses sudo for')" -lt "$(first 'Building Slandr')" ] && echo yes) $(sed -n "$(first 'Building Slandr'),\$p" "$work/out" | grep -c '(y/n)')"
  reset
  printf 'y\ny\n' > "$work/answers"
  code=$(run_tty "$work/answers" --domain chat.example.com --https outside --http-port 8080 --proxy here --voice off --backup on)
  check '…sudo refused: setup goes on, saying the commands come at the end' "0 1" "$code $(said 'Without sudo, setup ends with those commands')"
fi

# ------------------------------------------------------------ ufw (0.9.18): read from its settings, nothing said when it's off
mkdir -p "$work/ufwbin"
printf '#!/bin/bash\necho "ufw $*" >> "$LOG"\necho "Status: active"\n' > "$work/ufwbin/ufw"; chmod +x "$work/ufwbin/ufw"
fw() { (cd "$co/deploy" && PATH="$work/ufwbin:$PATH" SLANDR_UFW_CONF="$work/ufw.conf" bash -c 'source ./lib.sh; livekit_firewall' 2>&1); }
printf 'ENABLED=no\n' > "$work/ufw.conf"
: > "$LOG"
check 'ufw installed but off (DigitalOcean'"'"'s Ubuntu): nothing said about it, sudo never used' "|0" "$(fw)|$(grep -c '^sudo' "$LOG")"
printf 'ENABLED=yes\n' > "$work/ufw.conf"
if [ "$(id -u)" != 0 ]; then
  check 'ufw on, sudo wanting a password and nobody to ask: says it'"'"'s on, the rule to run (from the network'"'"'s range, 0.10.0), and the older one to remove' "1 1 1" \
    "$(fw | grep -c "firewall (ufw) is on. Let the containers reach LiveKit") $(fw | grep -c 'sudo ufw allow proto tcp from 172.16.0.0/12 to 172.17.0.1 port 7880,7883') $(fw | grep -c 'sudo ufw delete allow proto tcp to 172.17.0.1 port 7880,7883')"
fi
check 'no ufw at all (Debian'"'"'s image): nothing said' "" "$(cd "$co/deploy" && PATH="$work/bin:/usr/bin:/bin" bash -c 'command -v ufw >/dev/null && echo has-ufw; source ./lib.sh; [ "$(ufw_state)" = none ] || echo "not none"' 2>&1 | grep -v has-ufw)"

# ------------------------------------------------------------ the login message's snippet (written as root; its text here)
(cd "$co/deploy" && bash -c 'source ./lib.sh; login_message_text /srv/slandr/deploy chat.example.com 8080 /etc/profile.d/slandr-setup.sh') > "$work/snippet.sh"
check 'the snippet: POSIX sh, as /etc/profile reads it' 0 "$(sh -n "$work/snippet.sh" > /dev/null 2>&1; echo $?)"
if command -v shellcheck > /dev/null; then
  check '…shellcheck -s sh finds nothing' 0 "$(shellcheck -s sh "$work/snippet.sh" > /dev/null 2>&1; echo $?)"
fi
snip() { (cd "$work" && sh -c '. ./snippet.sh' 2>/dev/null); }
snip_i() { (cd "$work" && env "$@" sh -ic '. ./snippet.sh' 2>/dev/null < /dev/null); }
check '…quiet in a shell that isn'"'"'t interactive (scripts, scp)' "" "$(snip)"
check '…at an interactive login while setup waits: the address and, for whoever can run Docker, the code' "1 1" \
  "$(snip_i | grep -c 'https://chat.example.com is waiting') $(snip_i | grep -c 'enter this setup code: ABCD-EFGH-JKLM')"
check '…for someone who can'"'"'t run Docker: the command, not the code' "0 1" \
  "$(snip_i DOCKER_FAIL=1 | grep -c ABCD) $(snip_i DOCKER_FAIL=1 | grep -c '/srv/slandr/deploy/slandr setup-code prints')"
check '…once setup is done: nothing' "" "$(snip_i CLAIMED=1)"
check '…and as root once it'"'"'s done it removes itself (the line that does)' 1 "$(grep -c "\[ \"\$(id -u)\" != 0 \] || rm -f '/etc/profile.d/slandr-setup.sh'" "$work/snippet.sh")"

# ------------------------------------------------------------ get.sh, against a local repository with release tags
src="$work/source"
mkdir -p "$src"
cp -r "$co/deploy" "$src/"
rm -rf "$src/deploy/.env" "$src/deploy/helper" "$src/deploy/backups" "$src/deploy/desktop"
cp "$repo/deploy/get.sh" "$work/get.sh"
ver() { printf '{\n  "name": "slandr",\n  "version": "%s",\n  "private": true\n}\n' "$1" > "$src/package.json"; }
(
  cd "$src" && ver 1.0.9 && g init -q -b main && g add -A && g commit -qm 1.0.9 && g tag v1.0.9
  ver 1.0.10 && g commit -qam 1.0.10 && g tag v1.0.10
  ver 2.0.0-rc.1 && g commit -qam rc && g tag v2.0.0-rc.1 && g tag v1.0.11x && g tag 3.0.0
  ver 9.9.9 && g commit -qam main
  g init -q --bare "$work/remote.git" && g remote add origin "$work/remote.git" && g push -q origin main --tags
) > /dev/null 2>&1
get() { # settings…, then -- and get.sh's arguments; no keyboard (setsid: no terminal to ask on)
  local -a envs=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do envs+=("$1"); shift; done
  [ "${1:-}" != -- ] || shift
  rm -rf "$work/inst"; : > "$LOG"
  (cd "$work" && env SLANDR_REPO="$work/remote.git" SLANDR_DIR="$work/inst" "${envs[@]}" setsid -w bash "$work/get.sh" "$@") < /dev/null > "$work/out" 2>&1
  echo $?
}
code=$(get -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh: the newest release tag (v1.0.10, not v1.0.9, a release candidate, v1.0.11x, 3.0.0 or main)' "0 v1.0.10" \
  "$code $(g -C "$work/inst" describe --exact-match --tags HEAD 2>/dev/null)"
check '…then setup with the domain and the options passed on, nothing asked' "https://chat.example.com 8080 0" \
  "$(sed -n 's/^PUBLIC_URL=//p' "$work/inst/deploy/.env") $(sed -n 's/^HTTP_PORT=//p' "$work/inst/deploy/.env") $(grep -cE '\(y/n\)|Choose 1, 2 or 3' "$work/out")"
code=$(get SLANDR_DOMAIN=chat.example.com -- --https outside --voice off --helper off --no-start)
check '…the domain as SLANDR_DOMAIN' "0 https://chat.example.com" "$code $(sed -n 's/^PUBLIC_URL=//p' "$work/inst/deploy/.env" 2>/dev/null)"
code=$(get -- --https outside --voice off --no-start)
check 'get.sh with no domain and no keyboard: refused, saying how, nothing fetched' "1 1 no" "$code $(said 'bash -s -- --domain') $([ -e "$work/inst" ] && echo yes || echo no)"
mkdir -p "$work/inst"; touch "$work/inst/something"
(cd "$work" && env SLANDR_REPO="$work/remote.git" SLANDR_DIR="$work/inst" setsid -w bash "$work/get.sh" --domain chat.example.com --no-start) < /dev/null > "$work/out" 2>&1
check 'get.sh into a folder that isn'"'"'t empty: refused' "1 1" "$? $(said 'already exists')"
g init -q --bare "$work/notags.git"
# "Before Docker": with Docker not installed yet (DOCKER_ABSENT), its installer never fetched
code=$(get DOCKER_ABSENT=1 -- --domain chat.example.com --no-start)
check '(Docker not installed yet, a good source: its installer is fetched, so the checks below mean something)' 1 "$(grep -c 'get.docker.com' "$LOG")"
code=$(get DOCKER_ABSENT=1 SLANDR_REPO="$work/notags.git" -- --domain chat.example.com --no-start)
check 'get.sh from a source with no release: refused, before Docker is installed' "1 1 0" "$code $(said 'No release found') $(grep -c 'get.docker.com' "$LOG")"
code=$(get DOCKER_ABSENT=1 SLANDR_REPO="$work/nothing.git" -- --domain chat.example.com --no-start)
check 'get.sh from a local folder that isn'"'"'t there: refused, saying so, before Docker is installed' "1 1 0" "$code $(said "there's no folder there") $(grep -c 'get.docker.com' "$LOG")"
# GitHub's address with no token, answered as a repository that needs a sign-in (the stub's): no question from git,
# the reason at once
start=$(date +%s)
code=$(get DOCKER_ABSENT=1 SLANDR_REPO= -- --domain chat.example.com --no-start)
check 'get.sh from GitHub with no token: no name asked (git'"'"'s prompts off), refused at once naming SLANDR_TOKEN and an SSH address, before Docker is installed' "1 0 1 1 1 0 yes" \
  "$code $(grep -c 'git asked for a name' "$LOG") $(said 'give a token that can read it (SLANDR_TOKEN)') $(said 'SSH address with a key that can (SLANDR_REPO)') $(said 'terminal prompts disabled') $(grep -c 'get.docker.com' "$LOG") $([ $(( $(date +%s) - start )) -lt 10 ] && echo yes)"
# A folder there already, at a keyboard: refused before the domain is asked
rm -rf "$work/inst"; mkdir -p "$work/inst"; touch "$work/inst/something"
(cd "$work" && env SLANDR_REPO="$work/remote.git" SLANDR_DIR="$work/inst" script -qec "bash $work/get.sh --no-start" /dev/null) < /dev/null 2>&1 | tr -d '\r' > "$work/out"
check 'get.sh into a folder that isn'"'"'t empty, at a keyboard: refused before the domain is asked' "1 0" "$(said "already exists, and isn't a copy of Slandr") $(said 'Domain people will open')"
rm -rf "$work/inst"
code=$(get SLANDR_TOKEN=abc -- --domain chat.example.com --no-start)
check 'get.sh with a token for a source that isn'"'"'t https://github.com/: refused' "1 1" "$code $(said 'https://github.com/ SLANDR_REPO only')"
code=$(get SLANDR_REPO=https://git.example.test/slandr.git SLANDR_TOKEN=abc -- --domain chat.example.com --no-start)
check '…another https:// host too (the token is GitHub'"'"'s, sent to GitHub alone)' "1 1 0" "$code $(said 'https://github.com/ SLANDR_REPO only') $(grep -c 'git https:' "$LOG")"
code=$(get SLANDR_REPO=-uhack -- --domain chat.example.com --no-start)
check 'get.sh with SLANDR_REPO starting with a dash: refused' "1 1" "$code $(said "can't start with a dash")"
code=$(get SLANDR_DIR=-x -- --domain chat.example.com --no-start)
check '…SLANDR_DIR starting with a dash: refused' "1 1" "$code $(said "can't start with a dash")"
code=$(get -- --domain 'chat example.com' --no-start)
check 'get.sh with a domain that isn'"'"'t one: refused before anything is fetched' "1 1 0" "$code $(said "doesn't look like a domain") $(said 'Looking for the newest')"
code=$(get -- --help)
check 'get.sh --help: its settings, nothing installed or fetched' "0 1 0" "$code $(said 'SLANDR_TOKEN') $(said 'Looking for the newest')"
(cd "$work" && env SLANDR_REPO="$work/remote.git" SLANDR_DIR="$work/inst" script -qec "bash $work/get.sh" /dev/null) < /dev/null 2>&1 | tr -d '\r' > "$work/out"
check 'get.sh at a keyboard closed without a domain (Ctrl-D): says so, nothing fetched' "1 0" "$(said 'the question was closed') $(said 'Looking for the newest')"
mkdir -p "$work/home"
code=$(get SLANDR_DIR= FAKE_HOME="$work/home" -- --domain chat.example.com --https outside --voice off --helper off --no-start)
code=$(rm -rf "$work/home/slandr"; cd "$work" && env -u HOME -u SLANDR_DIR SLANDR_REPO="$work/remote.git" FAKE_HOME="$work/home" setsid -w bash "$work/get.sh" --domain chat.example.com --https outside --voice off --helper off --no-start < /dev/null > "$work/out" 2>&1; echo $?)
check 'get.sh with HOME unset (cloud-init): the home folder from the system'"'"'s list, Slandr in it' "0 yes" "$code $([ -f "$work/home/slandr/deploy/.env" ] && echo yes)"
: > "$LOG"
code=$(get SLANDR_REPO= SLANDR_TOKEN=ghp_secret123 -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'a token: fetched (the newest release) with the header from git'"'"'s environment, for GitHub'"'"'s address alone, never an argument (the tags, then the clone)' "0 v1.0.10 2 0" \
  "$code $(g -C "$work/inst" describe --exact-match --tags HEAD 2>/dev/null) $(grep -c 'git github: header=http.https://github.com/.extraHeader:set' "$LOG") $(grep -c 'ghp_secret123' "$LOG")"
check '…kept nowhere: not in the copy'"'"'s settings, not in the environment of anything get.sh starts' "0 0" \
  "$(grep -ciE 'extraheader|authorization|ghp_secret123' "$work/inst/.git/config") $(grep -c "token in setup's environment" "$LOG")"
code=$(get SLANDR_REPO= SLANDR_TOKEN=ghp_secret123 FAKE_GIT_VERSION=2.30.2 -- --domain chat.example.com --no-start)
check 'a token with git older than 2.31: refused, saying what to do instead' "1 1 no" "$code $(said 'older than 2.31') $([ -e "$work/inst" ] && echo yes || echo no)"

# ------------------------------------------------------------ get.sh from a copy (before get.slandr.dev, 0.10.2)
# Run from a copy's own deploy/get.sh, with no source or folder named: that copy is set up where it is, nothing fetched
g clone -q --branch v1.0.10 "$work/remote.git" "$work/copy" > /dev/null 2>&1
: > "$LOG"
code=$(cd "$work" && env -u SLANDR_REPO -u SLANDR_DIR setsid -w bash "$work/copy/deploy/get.sh" --domain chat.example.com --https outside --voice off --helper off --no-start < /dev/null > "$work/out" 2>&1; echo $?)
check 'bash <copy>/deploy/get.sh: that copy set up where it is (v1.0.10), nothing fetched, nothing put in ~/slandr' "0 1 0 https://chat.example.com no" \
  "$code $(said 'Setting up Slandr 1.0.10, the copy in') $(said 'Looking for the newest') $(sed -n 's/^PUBLIC_URL=//p' "$work/copy/deploy/.env" 2>/dev/null) $([ -e "$work/inst" ] && echo yes || echo no)"
code=$(cd "$work" && env -u SLANDR_REPO -u SLANDR_DIR setsid -w bash "$work/copy/deploy/get.sh" --https outside --no-start < /dev/null > "$work/out" 2>&1; echo $?)
check '…again, once it'"'"'s set up: refused before the domain is asked, saying how to update it' "1 1 0" "$code $(said 'deploy/slandr update') $(said 'No domain given')"
code=$(get SLANDR_DIR="$work/copy" -- --domain chat.example.com --no-start)
check '…or with that folder as SLANDR_DIR: "installed already", how to update it, and update.sh --no-pull after a failed first start; not "set SLANDR_DIR"' "1 1 1 0" \
  "$code $(said "Slandr is installed in $work/copy already") $(said "$work/copy/deploy/update.sh --no-pull") $(said 'set SLANDR_DIR')"
# Another install on this machine (Compose's project slandr has volumes): refused before anything is fetched
code=$(get VOLUMES=1 VOLUMES_AT=/srv/other/deploy -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh with another install'"'"'s volumes on this machine: refused before anything is fetched, saying where it is and how to update it' "1 1 1 0 no" \
  "$code $(said 'already installed on this machine, in /srv/other') $(said '/srv/other/deploy/slandr update') $(said 'Looking for the newest') $([ -e "$work/inst" ] && echo yes || echo no)"
code=$(get VOLUMES=1 -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check '…its volumes without containers: refused, saying so and how to remove them' "1 1 1" \
  "$code $(said 'data from an earlier install') $(said 'docker volume rm')"
# The folder setup.md clones into (~/slandr), with a copy there that follows main, and no source named
g clone -q --branch main "$work/remote.git" "$work/copy-main" > /dev/null 2>&1
code=$(get SLANDR_REPO= SLANDR_DIR="$work/copy-main" -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh with SLANDR_DIR on a copy of Slandr that follows main: set up there, saying it follows main and how to be on the newest release' "0 1 1 written" \
  "$code $(said 'It follows main, not a release') $(said "git -C $work/copy-main checkout v1.0.10") $([ -f "$work/copy-main/deploy/.env" ] && echo written)"
rm -f "$work/copy-main/deploy/.env"
code=$(get SLANDR_DIR="$work/copy-main" -- --domain chat.example.com --no-start)
check '…with a source named too: refused (it would fetch into a copy), saying so' "1 1" "$code $(said 'already holds a copy of Slandr')"
# A copy without git's history (unpacked from an archive): set up where it is; as a source, refused saying that instead
mkdir -p "$work/plain" && cp -r "$work/copy/deploy" "$work/copy/package.json" "$work/plain/" && rm -f "$work/plain/deploy/.env"
code=$(get DOCKER_ABSENT=1 SLANDR_REPO="$work/plain" -- --domain chat.example.com --no-start)
check 'get.sh from a folder without git'"'"'s history: refused before Docker is installed, saying to run its own get.sh' "1 1 0" \
  "$code $(said "bash $work/plain/deploy/get.sh") $(grep -c 'get.docker.com' "$LOG")"
code=$(cd "$work" && env -u SLANDR_REPO -u SLANDR_DIR setsid -w bash "$work/plain/deploy/get.sh" --domain chat.example.com --https outside --voice off --helper off --no-start < /dev/null > "$work/out" 2>&1; echo $?)
check '…its own get.sh: set up where it is, saying it can'"'"'t fetch updates until it has a git history' "0 written 1" \
  "$code $([ -f "$work/plain/deploy/.env" ] && echo written) $(said 'This copy has no git history, so deploy/slandr update')"
# Fetched from a local folder: where its updates come from, said last
code=$(get -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh from a local folder: says updates come from it, and how to bring it up to date' "0 1" "$code $(said "Updates come from $work/remote.git")"

# ------------------------------------------------------------ get.sh and an SSH source (0.9.18): nothing waits on ssh's host-key question
mkdir -p "$work/sshhome"
code=$(get HOME="$work/sshhome" SLANDR_REPO=git@github.com:slandrhq/slandr.git -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh from GitHub over SSH, its host keys unknown here: GitHub'"'"'s published ones added (ED25519, ECDSA, RSA), ssh run with BatchMode for the tags and the clone, fetched' "0 3 1 2 1 v1.0.10" \
  "$code $(grep -c '^github.com ' "$work/sshhome/.ssh/known_hosts" 2>/dev/null) $(ssh-keygen -lf "$work/sshhome/.ssh/known_hosts" 2>/dev/null | grep -c 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU github.com (ED25519)') $(grep -c 'git ssh git@github.com:slandrhq/slandr.git: GIT_SSH_COMMAND=ssh -o BatchMode=yes$' "$LOG") $(said "Added GitHub's published SSH host keys") $(g -C "$work/inst" describe --exact-match --tags HEAD 2>/dev/null)"
check '…the file only you can read' 600 "$(stat -c %a "$work/sshhome/.ssh/known_hosts" 2>/dev/null)"
code=$(get HOME="$work/sshhome" SLANDR_REPO=git@github.com:slandrhq/slandr.git -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check '…again: nothing added twice, nothing said about it' "0 3 0" "$code $(grep -c '^github.com ' "$work/sshhome/.ssh/known_hosts") $(said "Added GitHub's published")"
code=$(get HOME="$work/sshhome" SLANDR_REPO=git@git.example.test:slandr.git -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh over SSH from another host whose key isn'"'"'t known: says ssh will ask and what to check, adds nothing, leaves ssh as it is (the tags, then the clone)' "0 1 3 2" \
  "$code $(said "ssh will ask you to confirm git.example.test's host key: check its fingerprint") $(grep -c . "$work/sshhome/.ssh/known_hosts") $(grep -c 'git ssh git@git.example.test:slandr.git: GIT_SSH_COMMAND=$' "$LOG")"
code=$(get HOME="$work/sshhome" SLANDR_REPO=git@denied.example.test:slandr.git -- --domain chat.example.com --no-start)
check 'get.sh over SSH with a key that isn'"'"'t accepted: quotes ssh'"'"'s own line, not git'"'"'s last' "1 1 0" \
  "$code $(said '(git said: git@denied.example.test: Permission denied (publickey).)') $(said 'and the repository exists.)')"

# ------------------------------------------------------------ get.sh and sudo: asked once, at the start
getk() { # get.sh at a keyboard (script(1)'s terminal): settings…, then -- and its arguments
  local -a envs=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do envs+=("$1"); shift; done
  [ "${1:-}" != -- ] || shift
  rm -rf "$work/inst"; : > "$LOG"
  (cd "$work" && env SLANDR_REPO="$work/remote.git" SLANDR_DIR="$work/inst" "${envs[@]}" script -qec "bash $work/get.sh $(printf '%q ' "$@")" /dev/null) < /dev/null 2>&1 | tr -d '\r' > "$work/out"
}
if [ "$(id -u)" != 0 ] && [ -d /run/systemd/system ]; then
  getk SUDO_V_OK=1 -- --domain chat.example.com --https outside --voice off
  check 'get.sh at a keyboard, sudo wanting a password, the helper to install: asked once, saying why, once the source is read and before anything is fetched' "1 1 yes" \
    "$(grep -c '^sudo -v$' "$LOG") $(said 'sudo asks for your password once, now') $(a=$(grep -n 'asks for your password once' "$work/out" | cut -d: -f1); [ "$(grep -n 'Looking for the newest' "$work/out" | cut -d: -f1)" -lt "$a" ] && [ "$a" -lt "$(grep -n 'Fetching Slandr' "$work/out" | cut -d: -f1)" ] && echo yes)"
  check '…and the password it was given forgotten again at the end (sudo -k)' 1 "$(grep -c '^sudo -k$' "$LOG")"
  getk SLANDR_REPO= SUDO_V_OK=1 -- --domain chat.example.com --https outside --voice off
  check '…a source it can'"'"'t read (GitHub, no token): stops before sudo is asked for' "0 1" "$(grep -c '^sudo -v$' "$LOG") $(said 'give a token that can read it')"
fi
if [ "$(id -u)" != 0 ]; then
  getk SUDO_V_OK=1 -- --domain chat.example.com --https outside --voice off --helper off --no-start
  check '…with nothing that needs sudo (git and Docker here, the helper off, nothing started): never asked' "0 0" "$(grep -c '^sudo -v$' "$LOG") $(said 'asks for your password')"
  getk DOCKER_INFO_FAIL=1 -- --domain chat.example.com --https outside --voice off --helper off --no-start
  check '…sudo refused when it'"'"'s needed now (to add you to the docker group): stops, saying so, nothing fetched' "1 1 0" \
    "$(grep -c '^sudo -v$' "$LOG") $(said "Without sudo, git and Docker can't be installed here") $(said 'Fetching Slandr')"
  rm -rf "$work/inst"
  code=$(get SUDO_OK=1 -- --domain chat.example.com --https outside --voice off --helper off --no-start)
  check '…sudo that needs no password: nothing asked' "0 0 0" "$code $(grep -c '^sudo -v$' "$LOG") $(said 'asks for your password')"
fi

if [ "$(id -u)" != 0 ]; then
  code=$(get DOCKER_INFO_FAIL=1 -- --domain chat.example.com --https outside --voice off --helper off --no-start)
  check 'Docker there but you aren'"'"'t in its group, and no sudo without a password: refused, saying how' "1 1 no" \
    "$code $(said "aren't in the docker group") $([ -e "$work/inst" ] && echo yes || echo no)"
  before=$(find /tmp -maxdepth 1 -name 'slandr-get.*' 2>/dev/null | wc -l)
  rm -rf "$work/inst dir"; : > "$LOG"
  (cd "$work" && env SLANDR_REPO="$work/remote.git" SLANDR_DIR="$work/inst dir" DOCKER_INFO_FAIL=1 IN_DOCKER_GROUP=1 setsid -w bash "$work/get.sh" --domain chat.example.com --https outside --voice off --helper off --no-start) < /dev/null > "$work/out" 2>&1
  check 'in the docker group but not in this login: Docker'"'"'s version read and setup run through sg, its arguments intact (a folder with a space)' "0 2 https://chat.example.com" \
    "$? $(grep -c '^sg docker -c' "$LOG") $(sed -n 's/^PUBLIC_URL=//p' "$work/inst dir/deploy/.env" 2>/dev/null)"
  check '…the file that carried them gone' "$before" "$(find /tmp -maxdepth 1 -name 'slandr-get.*' 2>/dev/null | wc -l)"
fi

# ------------------------------------------------------------ 0.9.19: setup without Docker, and get.sh --ask
# At a keyboard, setup offers Docker's install through get.sh, which installs it and carries on with setup here, with
# setup's own arguments, asking the rest (no --yes) at the keyboard
reset; rm -f "$work/docker-mark"
printf 'y\n9090\nn\n\n' > "$work/answers"
code=$(DOCKER_ABSENT=1 DOCKER_MARK="$work/docker-mark" SUDO_OK=1 run_tty "$work/answers" --domain chat.example.com --https outside --voice off --backup on --helper off --no-start)
check 'setup without Docker, at a keyboard, yes: offered once, get.sh installs Docker (get.docker.com), then setup carries on here with its arguments, asking the rest' \
  "0 1 1 0 https://chat.example.com 0.0.0.0:9090 on 1" \
  "$code $(said "Docker isn't installed. Install it now with Docker's own script (get.docker.com), then carry on here? (y/n)") $(grep -c 'curl get.docker.com' "$LOG") $(said 'Domain people will open') $(env_of PUBLIC_URL) $(env_of HTTP_BIND):$(env_of HTTP_PORT) $(env_of BACKUP_NIGHTLY) $(said 'Is the tunnel or proxy on this same machine')"
reset; rm -f "$work/docker-mark"
printf 'n\n' > "$work/answers"
code=$(DOCKER_ABSENT=1 DOCKER_MARK="$work/docker-mark" run_tty "$work/answers" --domain chat.example.com --https outside --voice off --helper off --no-start)
check '…no: refused, naming bash deploy/get.sh, nothing installed or written' "1 1 0 none" \
  "$([ "$code" != 0 ] && echo 1) $(said 'bash deploy/get.sh') $(grep -c 'get.docker.com' "$LOG") $(no_env)"
reset; : > "$work/answers"
code=$(DOCKER_ABSENT=1 DOCKER_MARK="$work/docker-mark" run_tty "$work/answers" --yes "${OUTSIDE[@]}" --no-start)
check '…--yes at a keyboard: refused without a question, naming bash deploy/get.sh' "1 0 1 0" \
  "$([ "$code" != 0 ] && echo 1) $(said 'Install it now') $(said 'bash deploy/get.sh') $(grep -c 'get.docker.com' "$LOG")"
reset
code=$(run DOCKER_ABSENT=1 DOCKER_MARK="$work/docker-mark" -- "${OUTSIDE[@]}" --no-start)
check '…no keyboard: refused the same way' "1 0 1 0 none" \
  "$([ "$code" != 0 ] && echo 1) $(said 'Install it now') $(said 'bash deploy/get.sh') $(grep -c 'get.docker.com' "$LOG") $(no_env)"
reset; printf 'y\n' > "$work/answers"
code=$(SLANDR_FROM_GET=1 DOCKER_ABSENT=1 DOCKER_MARK="$work/docker-mark" run_tty "$work/answers" --domain chat.example.com --https outside --voice off --helper off --no-start)
check '…started by get.sh (SLANDR_FROM_GET): never sent back to it, so the two can'"'"'t loop' "1 0 0" \
  "$([ "$code" != 0 ] && echo 1) $(said 'Install it now') $(grep -c 'get.docker.com' "$LOG")"
# get.sh --ask from a source: setup asks what wasn't given, at the keyboard (script(1)'s terminal, the answers on it)
rm -rf "$work/inst"; : > "$LOG"
printf '9090\nn\n\n' > "$work/answers"
(cd "$work" && env SLANDR_REPO="$work/remote.git" SLANDR_DIR="$work/inst" script -qec "bash $work/get.sh --ask --domain chat.example.com --https outside --voice off --backup on --helper off --no-start" /dev/null) < "$work/answers" 2>&1 | tr -d '\r' > "$work/out"
check 'get.sh --ask: setup without --yes, its questions answered at the keyboard (the proxy'"'"'s port and place)' "v1.0.10 1 0.0.0.0:9090 0" \
  "$(g -C "$work/inst" describe --exact-match --tags HEAD 2>/dev/null) $(said 'Port for the tunnel or proxy to reach') $(sed -n 's/^HTTP_BIND=//p' "$work/inst/deploy/.env" 2>/dev/null):$(sed -n 's/^HTTP_PORT=//p' "$work/inst/deploy/.env" 2>/dev/null) $(said 'Domain people will open')"
code=$(get SLANDR_ASK=1 -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh with SLANDR_ASK and no keyboard: refused before anything is fetched, saying to run it in a terminal or without --ask' "1 1 0 no" \
  "$code $(said 'Run it in a terminal, or without --ask') $(said 'Looking for the newest') $([ -e "$work/inst" ] && echo yes || echo no)"

# ------------------------------------------------------------ Docker's version (1.0.0): 28 or newer
# lib.sh's docker_version_refusal and get.sh's copy, the daemon answering each kind of version string: the same verdict
# from both, and doctor's line from lib.sh's docker_version_check
gv() { # version string (or "none": the daemon says nothing), then lib|get|line: the verdict, or doctor's line
  local v=$1 how=$2
  [ "$v" != none ] || v=
  case $how in
    lib) (cd "$co/deploy" && DOCKER_VERSION=$v bash -c 'source ./lib.sh; docker_version_refusal') 2>&1 ;;
    get) DOCKER_VERSION=$v bash -c 'source <(sed "/^main \"\$@\"$/d" "$1"); docker_version_refusal' _ "$repo/deploy/get.sh" 2>&1 ;;
    line) (cd "$co/deploy" && DOCKER_VERSION=$v bash -c 'source ./lib.sh; docker_version_check') 2>&1 ;;
  esac
}
verdict() { case $1 in '') echo on ;; *'needs Docker 28 or newer'*) echo refused ;; *) echo "other: $1" ;; esac; }
table=''
for row in 28.5.2:on:ok 29.1.3:on:ok 100.0.0:on:ok 28.0.0:on:ok 28.0.0-rc.1:on:ok 27.5.1:refused:bad 27.5.1+dfsg:refused:bad \
           26.1.5+dfsg1:refused:bad 20.10.24+dfsg1:refused:bad 5.4.2:refused:bad 0.0.0-20250101000000-abcdef0:on:dev dev:on:dev \
           master:on:dev none:on:none 1234567.0.0:on:dev; do
  IFS=: read -r v want line <<<"$row"
  l=$(verdict "$(gv "$v" lib)"); gt=$(verdict "$(gv "$v" get)"); d=$(gv "$v" line)
  case $d in
    "✓ Docker $v") d=ok ;;
    "✗ Docker $v is on this machine, and from 1.0.0 Slandr needs Docker 28 or newer"*) d=bad ;;
    "! Docker's version reads as \"$v\", not a release: Slandr needs Docker 28 or newer, and can't tell.") d=dev ;;
    "! Couldn't read Docker's version"*) d=none ;;
  esac
  [ "$l $gt $d" = "$want $want $line" ] || table+="$v: lib $l, get.sh $gt, doctor $d; "
done
check 'Docker'"'"'s version, each kind of string (releases, pre-releases, Debian'"'"'s, development builds, none): lib.sh and get.sh agree, doctor says it' "" "$table"
check '…the refusal names the version as read, and the same sentence from both copies' "1 yes" \
  "$(gv 27.5.1+dfsg lib | grep -c '^Docker 27.5.1+dfsg is on this machine') $([ "$(gv 26.1.5+dfsg1 lib)" = "$(gv 26.1.5+dfsg1 get)" ] && echo yes)"
check '…a version with characters a version hasn'"'"'t: left out of the sentence' "Docker 27.5.1xy is on this machine" \
  "$(gv '27.5.1$(x) y' lib | cut -d, -f1)"
words() { # lib|get, then the fakes' settings: how this machine is told to update Docker
  local how=$1; shift
  if [ "$how" = lib ]; then (cd "$co/deploy" && env "$@" bash -c 'source ./lib.sh; docker_update_words')
  else env "$@" bash -c 'source <(sed "/^main \"\$@\"$/d" "$1"); docker_update_words' _ "$repo/deploy/get.sh"; fi
}
for how in lib get; do
  check "Docker's update words ($how): Docker's own packages on apt" 'sudo apt-get update && sudo apt-get install --only-upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin' "$(words $how FAKE_DPKG='docker-ce docker-ce-cli')"
  check "…Docker's own packages on dnf ($how)" 'sudo dnf upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin' "$(words $how FAKE_RPM=docker-ce)"
  check "…the snap ($how)" "sudo snap refresh docker (if it's still older than 28 after that, Docker's own packages: docs/self-hosting/requirements.md#updating-docker)" "$(words $how FAKE_SNAP=docker)"
  check "…the distribution's docker.io ($how)" "this is your distribution's own Docker (docker.io), older than Docker's own packages; docs/self-hosting/requirements.md#updating-docker says how to swap it for them" "$(words $how FAKE_DPKG=docker.io)"
  check "…the distribution's docker.io, held (apt-mark hold) ($how)" "this is your distribution's own Docker (docker.io), older than Docker's own packages; docs/self-hosting/requirements.md#updating-docker says how to swap it for them" "$(words $how FAKE_DPKG_HELD=docker.io)"
  check "…Docker's own packages on apt, held ($how)" 'sudo apt-get update && sudo apt-get install --only-upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin' "$(words $how FAKE_DPKG_HELD='docker-ce docker-ce-cli')"
  check "…docker.io removed with its settings kept, nothing else: not named ($how)" "docs/self-hosting/requirements.md#updating-docker says how" "$(words $how FAKE_DPKG_REMOVED=docker.io)"
  check "…Fedora's moby-engine ($how)" "this is your distribution's own Docker (moby-engine), older than Docker's own packages; docs/self-hosting/requirements.md#updating-docker says how to swap it for them" "$(words $how FAKE_RPM=moby-engine)"
  check "…anything else ($how)" "docs/self-hosting/requirements.md#updating-docker says how" "$(words $how)"
done
check 'the guide has the section the words name (Updating Docker)' 1 "$(grep -c '^## Updating Docker$' "$repo/docs/self-hosting/requirements.md")"

# setup on Docker 27: refused at the machine's check, naming the version and the command, nothing written or started
reset
code=$(run DOCKER_VERSION=27.5.1 FAKE_DPKG=docker-ce -- "${OUTSIDE[@]}")
check 'setup --yes on Docker 27.5.1: refused, the version and the command named, nothing written, no Compose call' "1 1 1 1 none 0" \
  "$code $(said '✗ Docker 27.5.1 is on this machine, and from 1.0.0 Slandr needs Docker 28 or newer') $(said 'sudo apt-get install --only-upgrade docker-ce') $(said 'Fix that first, then run setup again.') $(no_env) $(grep -c '^docker compose -f' "$LOG")"
reset
code=$(run DOCKER_VERSION=28.0.0 -- "${OUTSIDE[@]}" --no-start)
check '…on Docker 28.0.0: the machine'"'"'s check says it, and setup goes on' "0 1 written" "$code $(said '✓ Docker 28.0.0') $(no_env)"
reset
code=$(run DOCKER_VERSION= -- "${OUTSIDE[@]}" --no-start)
check '…a Docker that doesn'"'"'t say its version: a warning, and setup goes on' "0 1 written" "$code $(said "! Couldn't read Docker's version") $(no_env)"
reset

# get.sh: Docker already here and older than 28, refused before anything is fetched; none here, installed and on
code=$(get DOCKER_VERSION=27.5.1+dfsg FAKE_DPKG=docker.io -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check 'get.sh with Docker 27.5.1+dfsg here: refused before the clone, naming it and the guide'"'"'s swap, Docker'"'"'s script not run' "1 1 1 1 no 0 0" \
  "$code $(said 'Docker 27.5.1+dfsg is on this machine, and from 1.0.0 Slandr needs Docker 28 or newer') $(said "distribution's own Docker (docker.io)") $(said 'Then run this again.') $([ -e "$work/inst" ] && echo yes || echo no) $(said 'Fetching Slandr') $(grep -c 'get.docker.com' "$LOG")"
rm -f "$work/docker-mark"
code=$(get DOCKER_ABSENT=1 DOCKER_MARK="$work/docker-mark" SUDO_OK=1 -- --domain chat.example.com --https outside --voice off --helper off --no-start)
check '…no Docker here: installed with Docker'"'"'s script (which answers 29.1.3), fetched and set up' "0 1 0 v1.0.10 1" \
  "$code $(grep -c 'curl get.docker.com' "$LOG") $(said 'needs Docker 28') $(g -C "$work/inst" describe --exact-match --tags HEAD 2>/dev/null) $(said '✓ Docker 29.1.3')"
if [ "$(id -u)" != 0 ]; then
  code=$(get DOCKER_INFO_FAIL=1 IN_DOCKER_GROUP=1 DOCKER_VERSION=26.1.5+dfsg1 -- --domain chat.example.com --https outside --voice off --helper off --no-start)
  check '…in the docker group from this run on (read through sg): Docker 26 refused the same, nothing fetched' "1 1 1 no" \
    "$code $(grep -c '^sg docker -c' "$LOG") $(said 'Docker 26.1.5+dfsg1 is on this machine') $([ -e "$work/inst" ] && echo yes || echo no)"
fi

# ------------------------------------------------------------ the guide's hash is get.sh's
sum=$(sha256sum "$repo/deploy/get.sh" | cut -d' ' -f1)
check 'deploy/README.md gives get.sh'"'"'s SHA-256' 1 "$(grep -c "$sum  get.sh" "$repo/deploy/README.md")"
check 'the quick path'"'"'s page gives the same SHA-256' 1 "$(grep -c "$sum  get.sh" "$repo/docs/self-hosting/quick-path.md")"
# The guide's pages the scripts send people to (0.9.18, the guide as pages): each one there
missing=$(grep -ohE 'docs/self-hosting/[a-z0-9-]+\.md' "$repo"/deploy/*.sh "$repo/deploy/slandr" "$repo/deploy/compose.yml" | sort -u \
  | while read -r page; do [ -f "$repo/$page" ] || printf '%s ' "$page"; done)
check 'every guide page the scripts name exists' "" "$missing"

echo "---"
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
