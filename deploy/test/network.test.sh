#!/usr/bin/env bash
# The Compose network made again (lib.sh's recreate_network, when a version changes its enable_ipv6) with containers of
# other projects on it, as a program run beside Slandr joins it: against real Docker, with a
# stand-in Slandr of this test's own (a project and network named for it, never slandr_default) and three foreigners: a
# Compose service on it as an external network, a plain container with an alias of its own, and a stopped one. Before,
# Docker wouldn't remove a network a foreigner was on and the start after failed ("has active endpoints"). Now the
# start must work, the network must have the new setting, and each foreigner must be back on it under its names. One
# that can't be put back is said so and Slandr's own start goes on; with nothing to change, nothing is touched. A
# COMPOSE_PROJECT_NAME exported in the shell names Slandr's project over deploy/.env's, as it does for Compose.
# Postgres and Redis's network (1.0.0: Docker 28's isolated gateway) made again alone when compose.yml's option differs
# from the network's, either way: the stand-in's `postgres` and `redis` (on data only) and `s` (on both) made again,
# `w` (on default only) never touched, default's id and range kept, the machine's connection to postgres's address
# answered before and not after, a foreigner on data taken off and put back under its alias; both settings changed at
# once take the whole path once, data's foreigner taken off and put back too; Docker refusing to remove the network
# falls back to it; IPv6's isolated gateway alone differing makes it again too. Those cases need Docker 28 or newer:
# below it they're skipped saying so, or fail where CI is set. With the docker CLI on another Docker (DOCKER_HOST,
# DOCKER_CONTEXT or `docker context use` naming anything but this machine's own unix:///var/run/docker.sock; a Docker-
# in-Docker, say), "the machine" is that Docker's: its probe runs in a container on that machine's own network, and the
# test refuses to start unless that machine sends the private ranges nowhere (blackhole routes), since an address no
# longer on its bridge would otherwise leave through its default route, to this machine's networks in the same ranges.
# A rootless Docker isn't supported by this test (its bridges are in a network namespace of its own, not this
# machine's): it refuses to start on one.
#   bash deploy/test/network.test.sh       (CI; NETWORK_TEST_DIR=<folder> to work somewhere else than mktemp's; needs
#                                           Docker and busybox, pinned by digest below; without them it skips saying
#                                           so, or fails where CI is set, so a CI step never passes having tested
#                                           nothing)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
skip() { if [ -n "${CI:-}" ]; then echo "network.test.sh: $1, and CI is set: failing rather than skipping" >&2; exit 1; fi; echo "  SKIP  $1"; exit 0; }
docker info > /dev/null 2>&1 || skip "no Docker here"
IMAGE=busybox:1.37@sha256:bdf57e528e45e4433820e045b29b4597825a1c9e38353532d90a01445013f82e
# The Docker the CLI really uses (DOCKER_HOST, then DOCKER_CONTEXT, then the context chosen with docker context use),
# and whether it's rootless: anything but this machine's own rootful socket is "another Docker" (an endpoint that can't
# be read counts as one, so the blackhole check decides)
endpoint=$(docker context inspect -f '{{.Endpoints.docker.Host}}' 2>/dev/null)
case " $(docker info -f '{{.SecurityOptions}}' 2>/dev/null) " in *name=rootless*)
  echo "network.test.sh: the Docker here (${endpoint:-its endpoint unreadable}) is rootless, which this test doesn't support: its bridges are in a network namespace of its own, not this machine's, so its probes of the machine would test the wrong one. Run it against a rootful Docker. Stopping before anything runs." >&2
  exit 1 ;;
esac
case "$endpoint" in unix:///var/run/docker.sock|unix:///run/docker.sock) other= ;; *) other=1 ;; esac
if [ -n "$other" ]; then
  docker image inspect "$IMAGE" > /dev/null 2>&1 || docker pull -q "$IMAGE" > /dev/null 2>&1 || skip "no $IMAGE on the Docker the CLI uses (${endpoint:-its endpoint unreadable}; the pull failed)"
  routes=$(docker run --rm --network host "$IMAGE" ip route 2>/dev/null)
  for r in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
    grep -qE "^(blackhole|unreachable|prohibit) $r( |\$)" <<<"$routes" || {
      echo "network.test.sh: the docker CLI is on another Docker (${endpoint:-its endpoint unreadable}; from DOCKER_HOST, DOCKER_CONTEXT or docker context use), whose machine sends $r somewhere (no blackhole route for it): a probe of an address its bridge no longer has could leave it for networks in that range elsewhere. Add one there (ip route add blackhole $r), or run this on the Docker's own machine against its own socket. Stopping before anything runs." >&2
      exit 1; }
  done
fi
work=$(mktemp -d "${NETWORK_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-network.XXXXXX") || { echo "network.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
unset COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_FILE
P="slandr-nettest-$$"
NET="${P}_default"
d="$work/deploy" b="$work/beside"
cleanup() {
  docker compose -f "$b/compose.yml" down -t 0 > /dev/null 2>&1 || true
  (cd "$d" && docker compose -f compose.yml down -t 0 --remove-orphans > /dev/null 2>&1) || true
  docker rm -f "$P-plain" "$P-stopped" "$P-dbtool" > /dev/null 2>&1 || true
  docker network rm "$NET" "${P}_data" > /dev/null 2>&1 || true
  [ -n "${KEEP_WORK:-}" ] || rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$d" "$b"
cp "$repo"/deploy/*.sh "$d/"
cp "$repo/package.json" "$work/"
printf 'COMPOSE_PROJECT_NAME=%s\n' "$P" > "$d/.env"
OPTION=com.docker.network.bridge.gateway_mode_ipv4 OPTION6=com.docker.network.bridge.gateway_mode_ipv6
stand_in() { # enable_ipv6, then data's isolated gateways: isolated (IPv4's and IPv6's), isolated4 (IPv4's only) or nothing
  cat > "$d/compose.yml" <<YML
name: slandr
services:
  s:
    image: $IMAGE
    command: sleep 600
    networks: [default, data]
  postgres:
    image: $IMAGE
    command: nc -lk -p 5432 -e echo hi
    networks: [data]
  redis:
    image: $IMAGE
    command: sleep 600
    networks: [data]
  w:
    image: $IMAGE
    command: sleep 600
networks:
  default:
    enable_ipv6: $1
  data:
    internal: true
YML
  case ${2:-} in
    isolated) printf '    driver_opts:\n      %s: isolated\n      %s: isolated\n' "$OPTION" "$OPTION6" >> "$d/compose.yml" ;;
    isolated4) printf '    driver_opts:\n      %s: isolated\n' "$OPTION" >> "$d/compose.yml" ;;
  esac
}
cat > "$b/compose.yml" <<YML
name: $P-beside
services:
  bot:
    image: $IMAGE
    command: sleep 600
networks:
  default:
    name: $NET
    external: true
YML
docker image inspect "$IMAGE" > /dev/null 2>&1 || docker pull -q "$IMAGE" > /dev/null 2>&1 || skip "no $IMAGE here (the pull failed)"

passed=0 failed=0
check() { # name, expected, actual
  if [ "$2" = "$3" ]; then passed=$((passed + 1)); echo "  ok    $1"
  else failed=$((failed + 1)); echo "  FAIL  $1"; echo "        expected: $2"; echo "        actual:   $3"; fi
}
# What start_slandr and update.sh do at this point: recreate_network, then Compose's up (its exit code last)
start() { # extra bash run after sourcing lib.sh (a stand-in for docker, say)
  (cd "$d" && bash -c 'source ./lib.sh; eval "$1"; recreate_network; compose up -d --no-build > /dev/null 2>&1; echo "up exit $?"' _ "${1:-}") > "$work/out" 2>&1
}
said() { grep -c -- "$1" "$work/out"; }
ipv6() { docker network inspect "$NET" -f '{{.EnableIPv6}}' 2>/dev/null || echo none; }
aliases() { docker inspect -f "{{with index .NetworkSettings.Networks \"$NET\"}}{{range .Aliases}}{{.}} {{end}}{{else}}off{{end}}" "$1" 2>/dev/null | xargs -n1 | LC_ALL=C sort | xargs; }
# Whether Slandr's stand-in finds a foreigner by name on the network. The name ends in a dot: where the host's resolver
# gives containers a search domain (GitHub's runners: <id>.internal.cloudapp.net), busybox's nslookup also asks for the
# name with it, says NXDOMAIN for that and exits 1 though the name itself was found.
finds() { docker exec "${P}-s-1" nslookup "$1." > /dev/null 2>&1 && echo yes || echo no; }

# ------------------------------------------------------------ Slandr and its three foreigners running
stand_in false
(cd "$d" && docker compose -f compose.yml up -d > /dev/null 2>&1) || { echo "network.test.sh: the stand-in didn't start" >&2; exit 1; }
docker compose -f "$b/compose.yml" up -d > /dev/null 2>&1 || { echo "network.test.sh: the foreigner didn't start" >&2; exit 1; }
docker run -d --name "$P-plain" --network "$NET" --network-alias plainy "$IMAGE" sleep 600 > /dev/null
docker create --name "$P-stopped" --network "$NET" --network-alias quiet "$IMAGE" sleep 600 > /dev/null
check "set up: the network is the stand-in's, without IPv6" false "$(ipv6)"
check "set up: the stand-in finds the Compose foreigner" yes "$(finds bot)"

# ------------------------------------------------------------ nothing to change: nothing touched
start
check "unchanged: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
check "unchanged: nothing taken off" 0 "$(said 'off the network')"
check "unchanged: the Compose foreigner still found" yes "$(finds bot)"

# ------------------------------------------------------------ enable_ipv6 changed with foreigners on it
stand_in true
start
check "changed: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
check "changed: the network has the new setting" true "$(ipv6)"
check "changed: the stand-in is running" running "$(docker inspect -f '{{.State.Status}}' "${P}-s-1" 2>/dev/null)"
check "changed: three foreigners taken off" 3 "$(said 'off the network while')"
check "changed: three put back" 3 "$(said 'back on the network')"
check "changed: the Compose foreigner back under its names" "bot $P-beside-bot-1" "$(aliases "$P-beside-bot-1")"
check "changed: the stand-in finds it by its service's name" yes "$(finds bot)"
check "changed: the plain one back under its alias" plainy "$(aliases "$P-plain")"
check "changed: the stand-in finds it by its alias" yes "$(finds plainy)"
check "changed: the stopped one back under its alias" quiet "$(aliases "$P-stopped")"
docker start "$P-stopped" > /dev/null 2>&1
check "changed: the stopped one starts on the network made again" running "$(docker inspect -f '{{.State.Status}}' "$P-stopped" 2>/dev/null)"
check "changed: the stand-in finds it" yes "$(finds quiet)"
check "changed: the stand-in's own container wasn't touched as a foreigner" 0 "$(said "Took ${P}-s-1")"

# ------------------------------------------------------------ one that can't be put back: said, and the start goes on
stand_in false
start 'docker() { if [ "${1:-} ${2:-}" = "network connect" ]; then echo "refused" >&2; return 1; fi; command docker "$@"; }'
check "refused: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
check "refused: the network has the new setting" false "$(ipv6)"
check "refused: each foreigner's failure said, with the command" 3 "$(said "Couldn't put .* back on Slandr's network.*docker network connect --alias")"
check "refused: the Compose foreigner is off it" off "$(aliases "$P-beside-bot-1")"

# ------------------------------------------------------------ the project named in the shell, not deploy/.env
# deploy/.env names another project; the shell exports Slandr's, as Compose takes it over the file's. The plain
# foreigner is put back by hand first (the refused case above left it off).
docker network connect --alias plainy "$NET" "$P-plain" > /dev/null 2>&1
printf 'COMPOSE_PROJECT_NAME=%s\n' "$P-file" > "$d/.env"
stand_in true
start "export COMPOSE_PROJECT_NAME=$P"
printf 'COMPOSE_PROJECT_NAME=%s\n' "$P" > "$d/.env"
check "shell's name: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
check "shell's name: the shell's project's network has the new setting" true "$(ipv6)"
check "shell's name: the plain one taken off and put back under its alias" "1 1 plainy" "$(said "Took $P-plain") $(said "Put $P-plain back") $(aliases "$P-plain")"

# ------------------------------------------------------------ Postgres and Redis's network (1.0.0)
cid() { docker inspect -f '{{.Id}}' "$P-$1-1" 2>/dev/null || echo none; }
nid() { docker network inspect -f '{{.Id}}' "${P}_$1" 2>/dev/null || echo none; }
range() { docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' "$NET" 2>/dev/null; }
# data's isolated gateways: their value when IPv4's and IPv6's are the same (isolated, or nothing), else both
opt() {
  local v4 v6
  v4=$(docker network inspect -f "{{index .Options \"$OPTION\"}}" "${P}_data" 2>/dev/null | sed 's/<no value>//')
  v6=$(docker network inspect -f "{{index .Options \"$OPTION6\"}}" "${P}_data" 2>/dev/null | sed 's/<no value>//')
  if [ "$v4" = "$v6" ]; then echo "$v4"; else echo "v4=$v4 v6=$v6"; fi
}
pg_ip() { docker inspect -f "{{with index .NetworkSettings.Networks \"${P}_data\"}}{{.IPAddress}}{{end}}" "$P-postgres-1" 2>/dev/null; }
# The machine itself opening postgres's port at its address on data: this script's own namespace, or on another
# Docker, a container on that Docker machine's own network (postgres's stand-in answers each connection with "hi")
machine() {
  [ -n "$1" ] || { echo "no answer"; return; }
  if [ -n "$other" ]; then
    [ "$(docker run --rm --network host "$IMAGE" sh -c "nc -w 3 $1 5432 < /dev/null" 2>/dev/null | head -n 1)" = hi ] && echo connects || echo "no answer"
  else timeout 4 bash -c "exec 3<>/dev/tcp/$1/5432" 2>/dev/null && echo connects || echo "no answer"; fi
}
# The stand-in's s reaching postgres by name on data (postgres answers each connection with "hi")
s_reaches_pg() { docker exec "$P-s-1" sh -c 'nc -w 3 postgres 5432 < /dev/null' 2>/dev/null | head -n 1; }
data_aliases() { docker inspect -f "{{with index .NetworkSettings.Networks \"${P}_data\"}}{{range .Aliases}}{{.}} {{end}}{{else}}off{{end}}" "$1" 2>/dev/null | xargs -n1 | LC_ALL=C sort | xargs; }
remade="Postgres and Redis's network is made again as this version has it"
major=$(docker version -f '{{.Server.Version}}' 2>/dev/null | cut -d. -f1)
if ! [ "${major:-0}" -ge 28 ] 2>/dev/null; then
  if [ -n "${CI:-}" ]; then check "Docker 28 or newer here for the isolated gateway (CI is set)" "28 or newer" "Docker $(docker version -f '{{.Server.Version}}' 2>/dev/null)"
  else echo "  SKIP  Postgres and Redis's network (1.0.0): Docker $(docker version -f '{{.Server.Version}}' 2>/dev/null) is older than 28, which the isolated gateway needs"; fi
else
  # The state the cases above left (enable_ipv6 true, data without the option), with a foreigner on data under an alias
  docker run -d --name "$P-dbtool" --network "${P}_data" --network-alias dbtool "$IMAGE" sleep 600 > /dev/null
  w0=$(cid w) pg0=$(cid postgres) s0=$(cid s) def0=$(nid default) range0=$(range) data0=$(nid data) ip0=$(pg_ip)
  check "data, set up: without the option, the machine reaches postgres's address" " connects" "$(opt) $(machine "$ip0")"

  stand_in true isolated
  start
  check "data, option added: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
  check "data, option added: said once, and not the whole path" "1 0" "$(said "$remade") $(said 'everything stops')"
  check "data, option added: data made again, with the option" "yes isolated" "$([ "$(nid data)" != "$data0" ] && echo yes || echo no) $(opt)"
  check "data, option added: postgres and s made again, w untouched (its container id the same)" "new new same" \
    "$([ "$(cid postgres)" != "$pg0" ] && echo new || echo same) $([ "$(cid s)" != "$s0" ] && echo new || echo same) $([ "$(cid w)" = "$w0" ] && echo same || echo new)"
  check "data, option added: w still running" running "$(docker inspect -f '{{.State.Status}}' "$P-w-1" 2>/dev/null)"
  check "data, option added: default's id and range kept" "same $range0" "$([ "$(nid default)" = "$def0" ] && echo same || echo new) $(range)"
  check "data, option added: s reaches postgres by name" hi "$(s_reaches_pg)"
  check "data, option added: the machine gets no answer at postgres's address" "no answer" "$(machine "$(pg_ip)")"
  check "data, option added: none of default's three foreigners taken off" "0 0 0" "$(said "Took $P-beside-bot-1") $(said "Took $P-plain") $(said "Took $P-stopped")"
  check "data, option added: the foreigner on data taken off and put back under its alias" "1 1 dbtool" "$(said "Took $P-dbtool (not Slandr's) off the network while") $(said "Put $P-dbtool back on the network") $(data_aliases "$P-dbtool")"
  check "data, option added: s finds it by its alias" yes "$(docker exec "$P-s-1" nslookup dbtool. > /dev/null 2>&1 && echo yes || echo no)"

  w1=$(cid w) pg1=$(cid postgres) data1=$(nid data)
  start
  check "data, nothing to change: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
  check "data, nothing to change: nothing said, nothing made again" "0 same same same" \
    "$(said "$remade") $([ "$(nid data)" = "$data1" ] && echo same || echo new) $([ "$(cid postgres)" = "$pg1" ] && echo same || echo new) $([ "$(cid w)" = "$w1" ] && echo same || echo new)"

  # IPv6's isolated gateway alone differing (an install whose network has IPv4's only): made again once, alone
  stand_in true isolated4
  start
  check "data, IPv6's isolated gateway alone taken out: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
  check "data, IPv6's alone taken out: said once, made again with IPv4's only, w untouched" "1 0 yes v4=isolated v6= same" \
    "$(said "$remade") $(said 'everything stops') $([ "$(nid data)" != "$data1" ] && echo yes || echo no) $(opt) $([ "$(cid w)" = "$w1" ] && echo same || echo new)"
  data1=$(nid data)
  stand_in true isolated
  start
  check "data, IPv6's isolated gateway alone put back: said once, made again with both, s reaches postgres by name" "1 yes isolated hi" \
    "$(said "$remade") $([ "$(nid data)" != "$data1" ] && echo yes || echo no) $(opt) $(s_reaches_pg)"
  w1=$(cid w) data1=$(nid data)

  stand_in true
  start
  check "data, option removed (going back): Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
  check "data, option removed: said once, made again without it, w untouched" "1 yes  same" \
    "$(said "$remade") $([ "$(nid data)" != "$data1" ] && echo yes || echo no) $(opt) $([ "$(cid w)" = "$w1" ] && echo same || echo new)"
  check "data, option removed: s reaches postgres by name, the machine reaches postgres's address again" "hi connects" "$(s_reaches_pg) $(machine "$(pg_ip)")"

  w2=$(cid w)
  stand_in false isolated
  start
  check "data and enable_ipv6 both changed: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
  check "data and enable_ipv6 both changed: the whole path once, no remaking of data alone" "1 0" "$(said 'everything stops') $(said "$remade")"
  check "data and enable_ipv6 both changed: both settings right after" "false isolated" "$(ipv6) $(opt)"
  check "data and enable_ipv6 both changed: the foreigner on data taken off and put back too (or data couldn't be removed)" "1 1 dbtool" \
    "$(said "Took $P-dbtool (not Slandr's) off the network while") $(said "Put $P-dbtool back on the network") $(data_aliases "$P-dbtool")"
  check "data and enable_ipv6 both changed: w made again too (everything stops)" new "$([ "$(cid w)" != "$w2" ] && echo new || echo same)"
  check "data and enable_ipv6 both changed: s reaches postgres by name" hi "$(s_reaches_pg)"

  stand_in false
  start 'docker() { if [ "${1:-} ${2:-}" = "network rm" ]; then echo "refused" >&2; return 1; fi; command docker "$@"; }'
  check "data, Docker won't remove it: Compose's up works" "up exit 0" "$(tail -n 1 "$work/out")"
  check "data, Docker won't remove it: said, then the whole path" "1 1" "$(said "Docker wouldn't remove the ${P}_data network") $(said 'everything stops')"
  check "data, Docker won't remove it: made again without the option all the same" "" "$(opt)"
  check "data, Docker won't remove it: s reaches postgres by name" hi "$(s_reaches_pg)"
  check "data, Docker won't remove it: the foreigner on data back under its alias" dbtool "$(data_aliases "$P-dbtool")"
fi

echo ""
echo "network.test.sh: $passed passed, $failed failed"
[ "$failed" = 0 ]
