# shellcheck shell=bash
# Shared by setup.sh, backup.sh, restore.sh and update.sh (sourced, not run).
# They all work from the deploy/ folder, wherever they're called from.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

# Where Slandr's own images come from: compose.yml's default for SLANDR_REGISTRY
DEFAULT_REGISTRY=ghcr.io/slandrhq

say() {
  if [ "${SLANDR_FORMAT:-}" = kv ]; then kv_line "$*"; else printf '%s\n' "$*"; fi
}
# For machines (deploy/slandr doctor --format kv, 0.9.18, which the host helper hands Instance admin → Health): each
# check as one line, level=ok|bad|warn|info area=<section> text=<what it says>, from the mark it starts with (✓ ✗ ! ?);
# a line without one is a hint for the check before it.
kv_line() {
  local text=${1//[$'\r\n']/ } level
  case $text in
    '✓ '*) level=ok; text=${text#'✓ '} ;;
    '✗ '*) level=bad; text=${text#'✗ '} ;;
    '! '*|'? '*) level=warn; text=${text:2} ;;
    *[![:space:]]*) level=info ;;
    *) return 0 ;;
  esac
  printf 'level=%s area=%s text=%s\n' "$level" "${SLANDR_AREA:-}" "${text#"${text%%[![:space:]]*}"}"
}
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# The app's version, from the repository (also the images' tag).
slandr_version() { sed -n 's/^  "version": "\(.*\)",$/\1/p' ../package.json; }
# (without package.json, empty as before, and Compose names the images :local)
SLANDR_TAG=$(slandr_version) || true
export SLANDR_TAG

# Whatever makes a container (up, create, run) asks about the server's memory limit first (0.10.2, read S1:
# server_memory_refusal below), so no script's Compose call makes the server with one Slandr refuses, or stops partway
# at Compose's own error on one it can't read; then about Docker's version (1.0.0: docker_version_refusal), so none
# makes Postgres and Redis's network or the tunnel's on a Docker that refuses or ignores their setting. Never restart,
# exec, ps, logs, stop or down
compose() {
  local why
  case ${1:-} in
    up|create|run)
      why=$(server_memory_refusal)
      if [ -z "$why" ]; then docker_server_version > /dev/null; why=$(docker_version_refusal); fi
      [ -z "$why" ] || { printf 'Error: %s\n' "$why" >&2; return 1; } ;;
  esac
  docker compose -f compose.yml "$@"
}

# Slandr's own images, ready-made (0.7.6): CI publishes each release's for
# amd64 and arm64 to GitHub's registry, so a machine on a release pulls them
# instead of building (a Pi saves most of its update time). Anything else
# builds here: a branch or a changed copy (no images match it), or
# SLANDR_BUILD=always in deploy/.env. The images are public: no sign-in
# (one is offered at the keyboard if the registry asks; without it, it builds).
# SLANDR_BUILD=never (0.9.18, a DigitalOcean 1-Click image's): this machine's
# own copies of the version's images, loaded when the image was made, or
# downloaded; never built here (no build tools or source on such a machine).
slandr_images() {
  local services=(server web backup video)
  [[ ,$(env_get COMPOSE_PROFILES), == *,caddy,* ]] && services+=(caddy)
  # Slandr's LiveKit (0.10.0, K11: docker/livekit), with calls here (not LiveKit elsewhere), and the video meter where
  # deploy/voice.sh meter on added its profile (off unless turned on, 0.10.0), beside it or a LiveKit elsewhere
  [[ ,$(env_get COMPOSE_PROFILES), == *,voice,* ]] && services+=(livekit)
  [[ ,$(env_get COMPOSE_PROFILES), == *,meter,* ]] && services+=(meter)
  printf '%s\n' "${services[@]}"
}

# Slandr's LiveKit's tag (0.10.0): its own version and patch as compose.yml names it (docker/livekit/TAG), not
# Slandr's, so an update makes its container again only when it changes; every other image of Slandr's, SLANDR_TAG
livekit_tag() { sed -n 's|^ *image: .*/slandr-livekit:\([^ ]*\)$|\1|p' compose.yml 2>/dev/null | head -n 1; }
image_tag_of() { if [ "$1" = livekit ]; then livekit_tag; else printf '%s' "$SLANDR_TAG"; fi; }

pull_images() {
  # (SLANDR_BUILD=always builds Slandr's own; another registry's are only ever downloaded)
  [ "$(env_get SLANDR_BUILD)" = always ] && [ "$(env_get SLANDR_REGISTRY "$DEFAULT_REGISTRY")" = "$DEFAULT_REGISTRY" ] && return 1
  # Only a release's own commit, unchanged, matches its images.
  [ "$(git -C .. describe --exact-match --tags HEAD 2>/dev/null)" = "v$SLANDR_TAG" ] || return 1
  [ -z "$(git -C .. status --porcelain --untracked-files=no -- ':!deploy')" ] || { say "This copy of Slandr has changes, so it's built here."; return 1; }
  local out services
  mapfile -t services < <(slandr_images)
  say "Downloading Slandr $SLANDR_TAG…"
  out=$(compose pull --quiet "${services[@]}" 2>&1) && return 0
  local registry
  registry=$(env_get SLANDR_REGISTRY "$DEFAULT_REGISTRY")
  # Another registry's images (0.9.19: an edition's, made from each release's after it's out) may not be there yet
  if [ "$registry" != "$DEFAULT_REGISTRY" ] && grep -qiE 'manifest unknown|manifest for .* not found|not found: manifest' <<<"$out"; then
    say "This machine runs images from $registry, which has none for $SLANDR_TAG yet (an edition's images follow each release by a few minutes). Nothing changed; try again later."
    PULL_EXPLAINED=1
    return 1
  fi
  if grep -qiE 'denied|unauthorized|authentication required' <<<"$out"; then
    say "The registry asked for a sign-in to download Slandr's images, so they're built on this machine."
    # Asked only with someone at the keyboard: never under setup.sh --yes (SLANDR_YES), a script or the host helper
    if [ -t 0 ] && [ -z "${SLANDR_YES:-}" ]; then
      read -r -p "Sign in now, with your GitHub name and a token that can read packages? (y/n) [n] " REPLY
      if [[ $REPLY == [Yy]* ]] && docker login ghcr.io && compose pull --quiet "${services[@]}"; then return 0; fi
    fi
  else
    say "Couldn't download Slandr $SLANDR_TAG's images: $(tail -n 1 <<<"$out")"
  fi
  return 1
}

# Every one of this version's images is on this machine already, under the name Compose runs (SLANDR_REGISTRY's).
# Another registry's (0.9.19) count only once downloaded from it (they carry its digest): one built here under its name
# is Slandr's own, without what that registry's add.
local_images_ready() {
  local s registry digests
  registry=$(env_get SLANDR_REGISTRY "$DEFAULT_REGISTRY")
  while read -r s; do
    if [ "$registry" = "$DEFAULT_REGISTRY" ]; then
      docker image inspect "$registry/slandr-$s:$(image_tag_of "$s")" >/dev/null 2>&1 || return 1
    else
      digests=$(docker image inspect -f '{{len .RepoDigests}}' "$registry/slandr-$s:$(image_tag_of "$s")" 2>/dev/null) || return 1
      [ "${digests:-0}" != 0 ] || return 1
    fi
  done < <(slandr_images)
}

# Whether the Compose network as it exists differs from compose.yml in a way
# Compose can only fix by recreating it (0.9.1): today, enable_ipv6 (0.9.0
# turned it on). Compose recreates it by stopping everything, then fails at
# detaching the stopped containers ("container … is not connected to the
# network slandr_default") and leaves the site down.
network_needs_recreate() {
  local wanted have
  wanted=$(awk '/^networks:/{n=1} n && /enable_ipv6:/{print $2; exit}' compose.yml)
  wanted=${wanted:-false}
  have=$(docker network inspect "$(slandr_network)" -f '{{.EnableIPv6}}' 2>/dev/null) || return 1
  [ "$have" != "$wanted" ]
}
# Slandr's Compose project: COMPOSE_PROJECT_NAME exported in the shell first (Compose takes it over deploy/.env's),
# then deploy/.env's, then slandr. Its network is the project's default (slandr_default unless the project is named
# otherwise), which a program run beside Slandr joins as an external network.
slandr_project() { printf '%s' "${COMPOSE_PROJECT_NAME:-$(compose_project)}"; }
slandr_network() { printf '%s_default' "$(slandr_project)"; }

# The networks with no way out (1.0.0): Postgres and Redis's (data) and the tunnel's, each made with Docker 28's
# isolated gateway (ISOLATED_OPTIONS) so that it has no address on the machine either. An install made before keeps its
# network as it was made (Compose 2.40 and 5 make it again by themselves, stopping what's on it; 2.33 stops what's on
# it, then fails, and goes on failing until the project is taken down), so recreate_network makes it again first.
INTERNAL_NETWORKS="data tunnel"
# IPv4's and IPv6's (a Docker set to give every new network IPv6, daemon.json's default-network-opts, gives these two
# an IPv6 gateway on the machine unless the IPv6 one is isolated too); either differing makes the network again, once
ISOLATED_OPTIONS="com.docker.network.bridge.gateway_mode_ipv4 com.docker.network.bridge.gateway_mode_ipv6"
# The value compose.yml on disk gives a driver option of one of its networks (network key, option), read from the file
# as it is, as network_needs_recreate reads enable_ipv6, so it needs no deploy/.env (doctor, and go_back with the
# version before's file). Both YAML forms: `driver_opts:` with the option on a line of its own below it, or
# `driver_opts: { option: value }`, quoted or not; a trailing comment dropped. Nothing when the network has no such
# option; exit 1 when compose.yml doesn't declare the network at all.
network_option_wanted() {
  awk -v key="$1" -v opt="$2" '
    /^networks:/ { n = 1; next }
    !n || /^[ \t]*(#|$)/ { next }
    /^[^ ]/ { exit }
    { match($0, /^ +/); if (!ind) ind = RLENGTH }
    { l = $0; gsub(/["\047]/, "", l) }
    RLENGTH == ind { cur = l; sub(/^ +/, "", cur); sub(/:.*/, "", cur); if (cur == key) found = 1 }
    cur == key && (i = index(l, opt ":")) {
      v = substr(l, i + length(opt) + 1); sub(/^[ \t]+/, "", v); sub(/[ \t,}#].*$/, "", v)
      print v; exit
    }
    END { exit !found }' compose.yml 2>/dev/null
}
# The project's network for a key of compose.yml's (data, tunnel), by Compose's labels, or nothing.
project_network_id() {
  docker network ls -q --filter "label=com.docker.compose.project=$(slandr_project)" \
    --filter "label=com.docker.compose.network=$1" 2>/dev/null | head -n 1
}
# Whether one of the networks with no way out exists with other isolated-gateway settings (IPv4's or IPv6's) than
# compose.yml on disk gives it, either way: 1.0.0's file with a network made before (made again with them), or, after
# going back, 0.10.2's file with a network made by 1.0.0 (made again without them). Not when compose.yml doesn't
# declare the network (a tunnel network left after going back is left alone), and not when it doesn't exist yet (the
# start makes it).
internal_network_needs_recreate() {
  local opt wanted id have
  network_option_wanted "$1" "${ISOLATED_OPTIONS%% *}" > /dev/null || return 1
  id=$(project_network_id "$1")
  [ -n "$id" ] || return 1
  for opt in $ISOLATED_OPTIONS; do
    wanted=$(network_option_wanted "$1" "$opt")
    have=$(docker network inspect "$id" -f "{{index .Options \"$opt\"}}" 2>/dev/null) || return 1
    [ "$have" != "<no value>" ] || have=
    [ "$have" = "$wanted" ] || return 0
  done
  return 1
}
# Whether any of them does (doctor's warning)
internal_networks_differ() {
  local key
  for key in $INTERNAL_NETWORKS; do internal_network_needs_recreate "$key" && return 0; done
  return 1
}

# The folders Compose mounts from deploy/: the desktop app's (0.9.7), the backups' (0.9.18, the backup service writes
# there) and the host helper's (0.9.18: the server's requests, the helper's answers, and what the web server shows
# while Slandr restarts for an update, readable by it). Made here, as you, before Docker would make them as root.
make_folders() {
  mkdir -p desktop backups helper/inbox helper/outbox helper/public
  chmod 0755 helper/public 2>/dev/null || true
}

# The images Slandr runs beside its own (0.10.0): Postgres, Redis, LiveKit and the tunnel's, as compose.yml names them
# (by version and digest) for the services deploy/.env turns on. Before, Compose fetched one only when it had none of
# that name, so a machine kept the image it first got for good. Downloaded here, before anything is stopped, and only
# those this machine hasn't got (a release that moves one, a first start); one that fails leaves what runs, as a failed
# download of Slandr's own does.
third_party_images() { compose config --images 2>/dev/null | grep -v '/slandr-' || true; }
pull_third_party() {
  local img out names missing=()
  while read -r img; do
    [ -z "$img" ] || docker image inspect -f '{{.Id}}' "$img" > /dev/null 2>&1 || missing+=("$img")
  done < <(third_party_images)
  [ "${#missing[@]}" -gt 0 ] || return 0
  names=$(printf '%s, ' "${missing[@]%%@*}")
  say "Downloading ${names%, }…"
  for img in "${missing[@]}"; do
    out=$(docker pull -q "$img" 2>&1 < /dev/null) && continue
    say "Couldn't download ${img%%@*}: $(tail -n 1 <<<"$out")"
    return 1
  done
}

# The release's images, ready before anything is stopped (0.9.18): downloaded, or built here; the others first (0.10.0).
prepare_images() {
  PULL_EXPLAINED=
  pull_third_party || return 1
  # Another registry's images (0.9.19) are never built here, whatever SLANDR_BUILD says: a build makes Slandr's own,
  # without what that registry's add
  local registry
  registry=$(env_get SLANDR_REGISTRY "$DEFAULT_REGISTRY")
  if [ "$registry" != "$DEFAULT_REGISTRY" ]; then
    local_images_ready && return 0
    pull_images && return 0
    [ -n "$PULL_EXPLAINED" ] && return 1
    say "Slandr $SLANDR_TAG's images aren't on this machine and couldn't be downloaded from $registry, and images from"
    say "another registry are never built here. Nothing changed; download them later: deploy/update.sh"
    return 1
  fi
  if [ "$(env_get SLANDR_BUILD)" = never ]; then
    local_images_ready && return 0
    pull_images && return 0
    say "Slandr $SLANDR_TAG's images aren't on this machine and couldn't be downloaded, and SLANDR_BUILD=never in"
    say "deploy/.env says not to build them here. Download them later (deploy/update.sh), or build: SLANDR_BUILD=always"
    return 1
  fi
  if pull_images; then return 0; fi
  # Said before Docker's own output scrolls by (0.9.18): the first build is the long one; one after it reuses most of it
  if [ -n "$(docker images -q "$(env_get SLANDR_REGISTRY "$DEFAULT_REGISTRY")/slandr-server" 2>/dev/null)" ]; then
    say "Building Slandr's images on this machine, reusing the last build (usually a minute or two)…"
  else
    say "Building Slandr's images on this machine. The first build takes 15 to 20 minutes on 2 cores, longer on a Pi."
  fi
  # Slandr's LiveKit is built only when this machine hasn't its tag yet (0.10.0): a build of the same tag would
  # make its container again, cutting calls, for nothing (its tag changes whenever docker/livekit does in a release).
  # SLANDR_BUILD=always builds it too, for a copy whose docker/livekit was changed here without its tag moving.
  local services s builds=() tag
  mapfile -t services < <(slandr_images)
  tag=$(livekit_tag)
  if [ "$(env_get SLANDR_BUILD)" != always ] && [[ " ${services[*]} " == *" livekit "* ]] && docker image inspect "$(env_get SLANDR_REGISTRY "$DEFAULT_REGISTRY")/slandr-livekit:$tag" >/dev/null 2>&1; then
    say "Slandr's LiveKit $tag is on this machine already, so it isn't built again (SLANDR_BUILD=always builds it too)."
    for s in "${services[@]}"; do [ "$s" = livekit ] || builds+=("$s"); done
    compose build "${builds[@]}"
  else
    compose build
  fi
}

# Starts (or updates) everything, with the release's images or built here. The images come first, so a download or a
# build that fails leaves what's running alone (0.9.18; before, a network that had to be made again was taken down
# first).
# START_STAGE says how far it got, for what setup and update.sh say when it fails: images, then up.
START_STAGE=
start_slandr() {
  local why
  # The server's memory limit, before anything is touched (0.10.2), then Docker's version (1.0.0)
  why=$(server_memory_refusal)
  [ -n "$why" ] || why=$(docker_version_refusal)
  [ -z "$why" ] || { printf 'Error: %s\n' "$why" >&2; return 1; }
  ensure_voice_env
  make_folders
  START_STAGE=images
  prepare_images || return 1
  START_STAGE=up
  recreate_network
  # The server's own database role before it starts (0.10.0, S92)
  ensure_db_app_role
  caddy_volumes_owned
  compose up -d --no-build --wait "$@" || return 1
  livekit_trusts_network || return 1
  # Whom nginx believes X-Forwarded-For from, for how this machine is reached (0.10.0, S94)
  web_trusts_network
  # The machine's own addresses, for the backup service to refuse copies to (0.10.0, D12)
  ensure_host_addresses
  # shellcheck disable=SC2034 # (read by setup.sh and update.sh, which source this)
  START_STAGE=
  # Started: what the web server's page says of an update is over (a restore after one that didn't finish, say)
  clear_update_status
}

# Caddy's two volumes given to its own user (0.10.0), once: before, Caddy ran as root and made them root's, and as its
# own user it couldn't read its certificates (it would ask Let's Encrypt again, within its limits) or save its settings.
# A one-off container of the new image, as root with only what changing owners needs, looks and changes them only when
# something there isn't the image's caddy user's; with an image that has no such user (an older one), it leaves them.
caddy_volumes_owned() {
  [[ ,$(env_get COMPOSE_PROFILES), == *,caddy,* ]] || return 0
  # shellcheck disable=SC2016
  compose run --rm --no-deps -T --user 0 --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --entrypoint sh caddy -c '
    id -u caddy > /dev/null 2>&1 || exit 0
    u=$(id -u caddy):$(id -g caddy)
    for d in /data /config; do
      if [ -n "$(find "$d" ! -user caddy -print -quit 2>/dev/null)" ]; then chown -R "$u" "$d"; echo "Gave $d to Caddy'"'"'s own user."; fi
    done' || say "Couldn't give Caddy's volumes to its own user; Caddy may not start (deploy/slandr logs caddy)."
}

# The web server's page about an update (update.sh writes helper/public/update-status.json) told it's over: removed.
clear_update_status() { rm -f helper/public/update-status.json 2>/dev/null || true; }

# The Compose network made again when this version's settings differ (network_needs_recreate). A container of another
# project on it (a program run beside Slandr that joined it as an external network) would keep Docker from removing
# it, and the start after would fail: each is taken off first, with its names there remembered, and put back with
# them once the network is made again by `up --no-start` (which makes the containers too, without starting them, so
# whichever start follows finds the network as this version wants it). One that can't be put back is said so and
# left; Slandr's own start goes on. Otherwise (1.0.0) each network with no way out whose isolated gateway differs
# from compose.yml (internal_network_needs_recreate) is made again alone (recreate_internal_network), and the website
# stays up.
recreate_network() {
  local key
  if network_needs_recreate; then
    say "The network's settings changed with this version, so everything stops for a moment while it's made again."
    FOREIGNERS=()
    recreate_whole_project
    return 0
  fi
  for key in $INTERNAL_NETWORKS; do
    internal_network_needs_recreate "$key" || continue
    recreate_internal_network "$key" || return 0
  done
  return 0
}

# Everything stopped and removed with the project's networks (Compose's down, never its volumes), the foreigners on
# each taken off first (default's, then data's and the tunnel's: one left on any would keep Docker from removing it)
# and put back once they're made again. Adds to FOREIGNERS.
recreate_whole_project() {
  local net default
  default=$(slandr_network)
  foreigners_off "$default"
  while read -r net; do
    [ -z "$net" ] || [ "$net" = "$default" ] || foreigners_off "$net"
  done < <(docker network ls --filter "label=com.docker.compose.project=$(slandr_project)" --format '{{.Name}}' 2>/dev/null)
  compose down --remove-orphans
  [ "${#FOREIGNERS[@]}" != 0 ] || return 0
  compose up --no-start --no-build > /dev/null 2>&1 || say "Couldn't make the network again before starting; the start below makes it."
  foreigners_back
}

# The containers of other projects on a network (its name) taken off it, stopped ones too (a stopped one left on would
# no longer start once it's made again), each added to FOREIGNERS with the network and its names there; and put back
# with them.
FOREIGNERS=()
foreigners_off() {
  local net=$1 own id project aliases names
  own=$(slandr_project)
  while read -r id; do
    [ -n "$id" ] || continue
    project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$id" 2>/dev/null) || continue
    [ "$project" != "$own" ] || continue
    aliases=$(docker inspect -f "{{with index .NetworkSettings.Networks \"$net\"}}{{range .Aliases}}{{.}} {{end}}{{end}}" "$id" 2>/dev/null) || aliases=
    names=$(docker inspect -f '{{.Name}}' "$id" 2>/dev/null) || names=$id
    if docker network disconnect -f "$net" "$id" > /dev/null 2>&1; then
      say "Took ${names#/} (not Slandr's) off the network while it's made again."
      FOREIGNERS+=("$net $id ${names#/} $aliases")
    else
      say "Couldn't take ${names#/} (not Slandr's) off the network; making it again may fail: docker network disconnect $net ${names#/}"
    fi
  done < <(docker ps -aq --no-trunc --filter "network=$net" 2>/dev/null)
}
foreigners_back() {
  local entry net id name aliases alias args
  for entry in "${FOREIGNERS[@]}"; do
    read -r net id name aliases <<<"$entry"
    args=()
    for alias in $aliases; do args+=(--alias "$alias"); done
    if docker network connect "${args[@]}" "$net" "$id" > /dev/null 2>&1; then
      say "Put $name back on the network."
    else
      say "Couldn't put $name back on Slandr's network, so it can't reach Slandr until it is: docker network connect ${args[*]} $net $name"
    fi
  done
  FOREIGNERS=()
}

# One network with no way out made again alone (1.0.0), as compose.yml on disk has it: what of Slandr's is on it
# (Postgres, Redis, the server and the backup service on data; the server and cloudflared on tunnel) stopped, given
# thirty seconds as stop_server gives the server (a busy Postgres finishes its shutdown rather than being killed into
# crash recovery), and removed without its volumes; a one-off container of Slandr's on it removed; another project's
# taken off; then the network removed. Whichever start follows makes the rest again on it, while the web
# server (the updating page), Caddy, LiveKit, the meter and the video service go on running, and the default network
# keeps its range (no change to whom LiveKit or nginx trust, nor to the firewall rule). Postgres and Redis's is made
# again at once, by starting the two of them (up --no-deps: nothing else is made again); the tunnel's only when a
# foreigner is to be put back (`up --no-start --no-deps` of the server). When Docker won't remove it, everything stops
# instead (recreate_whole_project); returns 1 then.
recreate_internal_network() {
  local key=$1 id net own c project service oneoff services=() oneoffs=() first
  id=$(project_network_id "$key")
  [ -n "$id" ] || return 0
  net=$(docker network inspect -f '{{.Name}}' "$id" 2>/dev/null) || net=$(slandr_project)_$key
  case $key in
    data) say "Postgres and Redis's network is made again as this version has it (from 1.0.0 the machine itself is kept off it), so Postgres, Redis, the server and the backup service stop for a moment; the website stays up."; first=postgres ;;
    tunnel) say "The tunnel's network is made again as this version has it (from 1.0.0 the machine itself is kept off it), so the server and cloudflared stop for a moment; the website stays up."; first=server ;;
    *) say "Slandr's $key network is made again as this version has it, so what's on it stops for a moment; the website stays up."; first=server ;;
  esac
  own=$(slandr_project)
  while read -r c; do
    [ -n "$c" ] || continue
    IFS='|' read -r project service oneoff < <(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.oneoff"}}' "$c" 2>/dev/null) || continue
    [ "$project" = "$own" ] || continue
    if [ "$oneoff" = True ]; then oneoffs+=("$c")
    elif [ -n "$service" ] && [[ " ${services[*]} " != *" $service "* ]]; then services+=("$service"); fi
  done < <(docker ps -aq --no-trunc --filter "network=$id" 2>/dev/null)
  FOREIGNERS=()
  foreigners_off "$net"
  if [ "${#services[@]}" != 0 ]; then
    compose stop -t 30 "${services[@]}" > /dev/null 2>&1 < /dev/null || true
    compose rm -f "${services[@]}" > /dev/null 2>&1 < /dev/null || true
  fi
  [ "${#oneoffs[@]}" = 0 ] || docker rm -f "${oneoffs[@]}" > /dev/null 2>&1 || true
  if ! docker network rm "$id" > /dev/null 2>&1; then
    say "Docker wouldn't remove the $net network (docker network inspect $net shows what's still on it), so everything stops for a moment while it's made again."
    recreate_whole_project
    return 1
  fi
  if [ "$key" = data ]; then
    # Postgres and Redis started again at once, on the network made again, and healthy before anything else starts: the
    # web container, made again by the start that follows, waits for the server, which waits for both, so it would
    # otherwise refuse visitors for as long as their first health checks take, rather than show the updating page
    compose up -d --no-build --wait --no-deps postgres redis > /dev/null 2>&1 < /dev/null || say "Postgres and Redis didn't start again by themselves; the start below starts them."
  elif [ "${#FOREIGNERS[@]}" != 0 ]; then
    compose up --no-start --no-build --no-deps "$first" > /dev/null 2>&1 < /dev/null || say "Couldn't make the network again before starting; the start below makes it."
  fi
  [ "${#FOREIGNERS[@]}" = 0 ] || foreigners_back
}

# ---- Releases (0.9.18): what update.sh moves to, and what the host helper checks a request against.

# Whether this copy of Slandr is a git checkout (0.9.18): a DigitalOcean 1-Click image made from files holds them
# without git (deploy/templates/digitalocean), so nothing can fetch a release into it; said so in plain words
# rather than as a failed fetch.
has_checkout() { [ -e ../.git ]; }
# shellcheck disable=SC2034 # (read by update.sh and helper.sh, which source this)
NO_CHECKOUT_WORDS="This install has no git checkout (a one-click image made from files, or files copied over), so it can't fetch a release. Give it one to update from: docs/self-hosting/updates.md (Where updates come from)."

# A release's tag: v and three numbers, no leading zeros, nothing else (never a branch, a ref expression or a
# suffix).
RELEASE_TAG_RE='^v(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,5})$'
# The newest of the release tags this checkout knows (after git fetch --tags), or nothing.
newest_release_tag() {
  git -C .. tag --list 'v*' 2>/dev/null | grep -E "$RELEASE_TAG_RE" | sort -V | tail -n 1 || true
}
# The deployers' server (0.9.18): its invite, or nothing. The newest release's notes name it, in the release feed the
# instance's check for a newer Slandr asks (SLANDR_RELEASES_URL: from the environment, else deploy/.env, else
# deploy/.env.example, which Slandr's public build fills in; the first that has it wins even when it's empty, so an
# empty line in deploy/.env means no feed, as it does for the server), on a line `slandr-deployers-server: https://<host>/i/<code>` that GitHub shows
# as nothing (apps/server/src/lib/versionCheck.ts reads the same line; the release workflow writes it). Nothing, and no
# error, when no feed is named, it isn't https, it doesn't answer within 5 seconds, or its notes name none (or say
# `none`): only what the newest notes say, where an instance keeps the last invite it was told.
deployers_invite() {
  local url
  if [ -n "${SLANDR_RELEASES_URL+set}" ]; then url=$SLANDR_RELEASES_URL
  elif grep -qE '^SLANDR_RELEASES_URL=' .env 2>/dev/null; then url=$(env_get SLANDR_RELEASES_URL)
  else url=$(grep -E '^SLANDR_RELEASES_URL=' .env.example 2>/dev/null | tail -n 1 | cut -d= -f2- || true)
  fi
  case $url in https://*) ;; *) return 0 ;; esac
  { curl -fsSL --proto '=https' --proto-redir '=https' --max-time 5 --max-filesize 1048576 -H "User-Agent: Slandr/$SLANDR_TAG" -- "$url" 2>/dev/null || true; } \
    | sed 's#\\/#/#g' | grep -oE 'slandr-deployers-server:[[:blank:]]*https://[a-z0-9.-]+/i/[A-Za-z0-9-]{3,64}' \
    | head -n 1 | sed 's/^slandr-deployers-server:[[:blank:]]*//' || true
}

# Whether version $1 is later than $2 (0.9.9 < 0.9.10), both numbers only.
newer_version() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]
}

# A query to Slandr's database, one value per line, or a failure (Postgres down). As the superuser (it reads every
# session's, update.sh ends the old server's), in a session whose settings are put back first (pg_session_sql: the
# role owns that database; 0.10.0).
db_query() {
  { pg_session_sql; printf '%s;\n' "$1"; } | pg_superuser_psql "$(env_get POSTGRES_DB slandr)" 2>/dev/null
}

# The migrations the database has applied, every journal in the schema drizzle (the core's, drizzle.__drizzle_migrations,
# and each module's own, which modules apply after it in transactions of their own), as table:count pairs, or
# nothing when that can't be read (Postgres down, or never set up). update.sh reads it before and after the new
# server's start, with that server stopped first: the core applies all of a release's migrations in one transaction,
# so the same answer after a failed start means the database wasn't changed.
migrations_applied() {
  local out
  out=$(db_query "select coalesce(string_agg(table_name || ':' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from drizzle.%I', table_name), false, true, '')))[1]::text, ',' order by table_name), 'none')
    from information_schema.tables where table_schema = 'drizzle' and table_type = 'BASE TABLE'") || return 0
  if [[ $out =~ ^[A-Za-z0-9_:,]+$ ]]; then printf '%s' "$out"; fi
}

# ---- Checks before setting up or when something's off (0.9.1): each prints
# a line starting ✓ or ✗ (or ! for a warning) and returns 0 unless it failed.
ok()   { say "✓ $*"; }
bad()  { say "✗ $*"; return 1; }
warn() { say "! $*"; }

# Docker's version, memory and disk, for a machine about to run Slandr.
check_machine() {
  local mem_mb free_gb failed=0
  docker_version_check || failed=1
  mem_mb=$(awk '/MemTotal/ { printf "%d", $2 / 1024 }' /proc/meminfo 2>/dev/null || echo 0)
  if [ "$mem_mb" -ge 1900 ]; then ok "Memory: $((mem_mb / 1024)) GB"
  elif [ "$mem_mb" -gt 0 ]; then warn "Memory: ${mem_mb} MB. Slandr runs in under 1 GB, but Postgres, Redis and voice want 2 GB or more; a swap file helps."
  fi
  free_gb=$(df -BG --output=avail "$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /)" 2>/dev/null | tail -n 1 | tr -dc 0-9)
  if [ -z "$free_gb" ]; then :
  elif [ "$free_gb" -ge 5 ]; then ok "Disk: ${free_gb} GB free for Docker"
  else bad "Disk: only ${free_gb} GB free where Docker keeps its data; the images alone take about 2 GB." || failed=1; fi
  # cron isn't needed since 0.9.18: the nightly backup runs in the backup service (Debian's cloud images ship without
  # cron, the OS drill of 2026-10-17). Only a nightly backup into another folder (backup.sh --schedule <folder>) uses it.
  return "$failed"
}

# The backup service (0.9.18) is running: deploy/backup.sh hands it the work, and the nightly backup is its own.
backup_service_up() { compose ps --status running --services 2>/dev/null | grep -qx backup; }

# The nightly backup's line in your crontab (backup.sh --schedule, before 0.9.18), or nothing.
NIGHTLY_MARK='# slandr nightly backup'
nightly_cron_line() { command -v crontab >/dev/null && crontab -l 2>/dev/null | grep -F "$NIGHTLY_MARK" | tail -n 1 || true; }
# Where that line backs up to (backup.sh's folder argument), or nothing.
nightly_cron_target() { sed -n 's|.*/backup\.sh \([^ ]*\) >>.*|\1|p' <<<"$1"; }
# The crontab without that line: read whole first (crontab - replaces it), nothing installed when there was none, and
# a crontab that held only that line left empty (grep -v finding nothing is not a failure here, under set -e).
remove_nightly_cron() {
  local current
  command -v crontab >/dev/null || return 0
  current=$(crontab -l 2>/dev/null) || return 0
  grep -qF "$NIGHTLY_MARK" <<<"$current" || return 0
  printf '%s\n' "$current" | { grep -vF "$NIGHTLY_MARK" || true; } | sed '/^$/d' | crontab -
}
# A time of day on this machine (03:15) as UTC, for the backup service's schedule.
utc_time() { date -u -d "@$(date -d "$1" +%s)" +%H:%M; }

# The nightly backup moves into the backup service (0.9.18): a crontab line that backs up into deploy/backups becomes
# the service's own schedule at the same time of day (this machine's time, in UTC for the service), and the line goes,
# so there's one nightly backup and Instance admin → Backups shows and changes it. A line into another folder (a USB
# disk) stays: the service only writes to deploy/backups. Quiet when there's nothing to move.
nightly_into_service() {
  local line minute hour target utc
  line=$(nightly_cron_line)
  [ -n "$line" ] && backup_service_up || return 0
  read -r minute hour _ _ _ _ <<<"$line"
  target=$(nightly_cron_target "$line")
  if [ -n "$target" ] && [ "$target" != "$PWD/backups" ]; then
    say "The nightly backup in your crontab goes to $target, which the backup service can't write to, so it stays in cron."
    return 0
  fi
  [[ $minute =~ ^[0-9]+$ && $hour =~ ^[0-9]+$ ]] || return 0
  utc=$(utc_time "$(printf '%02d:%02d' "$((10#$hour))" "$((10#$minute))")" 2>/dev/null) || return 0
  if ! compose exec -T backup slandr-backup schedule on --at "$utc" >/dev/null; then
    say "The nightly backup couldn't be moved into the backup service, so it stays in your crontab (deploy/slandr logs backup says why)."
    return 0
  fi
  remove_nightly_cron
  say "The nightly backup moved into the backup service: every night at $(printf '%d:%02d' "$hour" "$minute") here ($utc UTC), into deploy/backups."
  say "Its line in your crontab is gone. Control panel → Backups shows the backups and changes the time."
}

# How to install cron on this machine's family, for the messages.
cron_install_words() {
  if command -v apt-get >/dev/null; then printf 'sudo apt install cron'
  elif command -v dnf >/dev/null; then printf 'sudo dnf install cronie && sudo systemctl enable --now crond'
  else printf 'install cron'; fi
}

# Nothing else is listening on a port this machine needs (Caddy: 80 and 443).
check_port_free() {
  local port=$1 who
  who=$(ss -Hltnp "sport = :$port" 2>/dev/null | head -n 1)
  if [ -z "$who" ]; then ok "Port $port is free"
  else bad "Port $port is taken: ${who#*users:}"; fi
}

# The domain resolves, and to this machine (for Caddy's certificates).
check_dns() {
  local domain=$1 resolved mine
  resolved=$(ipv4_of "$domain")
  [ -n "$resolved" ] || { bad "$domain doesn't resolve yet. Caddy can't get a certificate until it points here."; return; }
  mine=$(curl -4 -fsS -m 5 https://api.ipify.org 2>/dev/null || true)
  if [ -z "$mine" ]; then ok "$domain resolves to $resolved (couldn't check this machine's public address)"
  elif [ "$resolved" = "$mine" ]; then ok "$domain points at this machine ($resolved)"
  else warn "$domain resolves to $resolved, but this machine's public address is $mine. Behind a tunnel or a proxy that's fine; for Caddy it must point here."; fi
}

# A setting from deploy/.env as Compose reads it for the containers (0.9.18): inside a pair of matching quotes, or
# unquoted up to a " #" comment, with the spaces around it trimmed. For values that must match what the server got
# (the host helper's key); env_get, below, gives the line as written.
env_value() {
  local line value
  line=$(grep -E "^$1=" .env 2>/dev/null | tail -n 1) || true
  value=${line#*=}
  if [[ $value =~ ^\"([^\"]*)\"([[:space:]]+#.*)?[[:space:]]*$ ]] || [[ $value =~ ^\'([^\']*)\'([[:space:]]+#.*)?[[:space:]]*$ ]]; then
    value=${BASH_REMATCH[1]}
  else
    value=${value%%[[:space:]]#*}
    value=${value%"${value##*[![:space:]]}"}
  fi
  printf '%s' "$value"
}

# A setting from deploy/.env (the last one wins, as in Compose), or a default.
env_get() {
  local value
  value=$(grep -E "^$1=" .env 2>/dev/null | tail -n 1 | cut -d= -f2-)
  printf '%s' "${value:-${2:-}}"
}

require_docker() {
  command -v docker >/dev/null || die "Docker isn't installed (see docs/self-hosting/requirements.md)."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 isn't available ('docker compose')."
  docker info >/dev/null 2>&1 || die "Can't reach Docker. Is it running, and are you in the docker group (or root)?"
}

require_env() {
  [ -f .env ] || die "deploy/.env is missing. Run deploy/setup.sh first."
  ensure_secrets
}

# A deploy/.env value as Docker Compose reads it, from what follows the = (read round 5): inside its quotes when quoted;
# otherwise up to a comment (` #…`: a space before the #, as Compose 2.40 has it; a tab before one isn't, read N1) and
# without the whitespace around it
compose_value() {
  local raw=$1 value
  case "$raw" in
    \"*\"*) value=${raw#\"}; value=${value%%\"*} ;;
    \'*\'*) value=${raw#\'}; value=${value%%\'*} ;;
    *)
      value=${raw%%" #"*}
      value=${value#"${value%%[![:space:]]*}"}
      value=${value%"${value##*[![:space:]]}"} ;;
  esac
  printf '%s' "$value"
}
# A size like 768m or 2g, in MiB (nothing if it isn't one: a whole number of at most seven digits, then m or g).
mib_of() {
  local n=${1%[mMgG]}
  [[ $1 =~ ^[0-9]{1,7}[mMgG]$ ]] || return 0
  n=$((10#$n))
  case ${1: -1} in g|G) echo $((n * 1024)) ;; *) echo "$n" ;; esac
}

# The server's memory limit (0.10.2): SERVER_MEMORY, which compose.yml gives the server's container as its mem_limit
# (768m without it). What's wrong with it, in one sentence, or nothing: no line, or an empty one, is fine; otherwise a
# number with m or g, 512m at least. Docker Compose itself (2.40) takes 1gb, 1.5g, "1 g" and 64m as they are, reads 768
# as 768 bytes and 0 as no limit, and stops at every command with abc or -1g, so the scripts ask here before they
# start or stop anything. Read as Compose reads it (compose_setting).
server_memory_refusal() {
  local value where='in deploy/.env' mib fix='(for example 768m or 1g), or take the line out for 768m'
  compose_setting SERVER_MEMORY
  value=$setting_value
  [ -z "$setting_shell" ] || where="in this shell's environment (which comes before deploy/.env's)" fix='(for example 768m or 1g), or unset it'
  [ -n "$value" ] || return 0
  mib=$(mib_of "$value")
  if [ -z "$mib" ]; then
    printf '%s' "SERVER_MEMORY $where isn't a size Slandr takes: write a number with m or g, at least 512m $fix."
  elif [ "$mib" -lt 512 ]; then
    printf '%s' "SERVER_MEMORY $where is $value, and the server needs at least 512m: write a number with m or g $fix."
  fi
}
# A setting as Compose reads it (0.10.2): this shell's own variable first, then deploy/.env's last line for it, however
# that line is written (export, spaces, "NAME: value", quotes, a comment). Sets setting_value, and setting_shell to 1
# when it came from the shell.
compose_setting() {
  local line
  setting_value='' setting_shell=''
  if [ -n "${!1+set}" ]; then
    setting_value=${!1} setting_shell=1
    return 0
  fi
  line=$(grep -E "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*[=:]" .env 2>/dev/null | tail -n 1) || true
  line=${line%$'\r'}
  setting_value=${line#*"$1"}
  setting_value=${setting_value#"${setting_value%%[![:space:]]*}"}
  setting_value=${setting_value#[=:]}
  setting_value=$(compose_value "${setting_value#"${setting_value%%[![:space:]]*}"}")
}
# New live connections a minute from one address (0.10.2, connect-flood round 4): the server and Slandr's nginx stop at
# start on anything but a whole number from 1 to 1000000 written plainly, where 0.10.1 took 2000000, 1e3 or 0120 and its
# nginx never read it; nginx stopping takes the whole site down, so an update asks first. What's wrong with it, in one
# sentence, or nothing: no line, or an empty one, is 120.
socket_connects_refusal() {
  local where='in deploy/.env' fix='or take the line out for 120'
  compose_setting SOCKET_CONNECTS_PER_MINUTE
  [ -n "$setting_value" ] || return 0
  [[ $setting_value =~ ^[1-9][0-9]{0,6}$ ]] && [ "$setting_value" -le 1000000 ] && return 0
  [ -z "$setting_shell" ] || where="in this shell's environment (which comes before deploy/.env's)" fix='or unset it'
  printf '%s' "SOCKET_CONNECTS_PER_MINUTE $where is \"$setting_value\", and from 0.10.2 the server and the web container stop at start on anything but a whole number from 1 to 1000000, written plainly (600, not 0600, 6e2 or 600.0): write one, $fix."
}
# Docker's version (1.0.0): Slandr needs Docker 28 or newer, whose isolated gateway keeps the machine itself off
# Postgres and Redis's network and the tunnel's (compose.yml). Docker 27 refuses to make those networks, and Compose
# stops there; 26 makes them and ignores the setting. get.sh has its own copy of the floor, the reading and the words
# (templates.test.sh keeps the floors the same, setup.test.sh the verdicts). No setting turns it off.
DOCKER_FLOOR=28
# The daemon's version as it gives it (docker version's Server.Version: 29.1.3, 27.5.1+dfsg, 28.0.0-rc.1), or nothing
# when it doesn't say. Asked once in a process when it answers (a call in the script itself keeps it for the
# command substitutions after it); one that didn't answer is asked again.
docker_server_version() {
  [ -n "${docker_version_seen:-}" ] || docker_version_seen=$(timeout 20 docker version -f '{{.Server.Version}}' 2>/dev/null < /dev/null) || docker_version_seen=
  docker_version_seen=${docker_version_seen%%$'\n'*}
  printf '%s\n' "$docker_version_seen"
}
# The major number of a release's version string (28 of 28.0.0-rc.1, 27 of 27.5.1+dfsg), or nothing: no version, a
# development build (major 0: 0.0.0-20250101…, dev, master) or one that isn't a version at all.
docker_major_of() {
  [[ ${1:-} =~ ^([0-9]{1,6})\.[0-9]{1,6}([^0-9]|$) ]] || return 0
  [ "$((10#${BASH_REMATCH[1]}))" -gt 0 ] || return 0
  printf '%s' "$((10#${BASH_REMATCH[1]}))"
}
# How to update Docker on this machine, by how it came: Docker's own packages (apt or dnf), the snap, or the
# distribution's own (docker.io, moby-engine), which the guide says how to swap; for the messages, like cron_install_words.
# A package installed reads "install ok installed", or "hold ok installed" when it's held (apt-mark hold, as people
# who pin Docker do); one removed with its settings kept ("deinstall ok config-files") isn't there.
docker_update_words() {
  local guide='docs/self-hosting/requirements.md#updating-docker'
  if [[ $(dpkg-query -W -f='${Status}' docker-ce 2>/dev/null) == *' ok installed' ]]; then
    printf '%s' 'sudo apt-get update && sudo apt-get install --only-upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin'
  elif rpm -q docker-ce > /dev/null 2>&1; then
    printf '%s' 'sudo dnf upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin'
  elif snap list docker > /dev/null 2>&1; then
    printf '%s' "sudo snap refresh docker (if it's still older than $DOCKER_FLOOR after that, Docker's own packages: $guide)"
  elif [[ $(dpkg-query -W -f='${Status}' docker.io 2>/dev/null) == *' ok installed' ]]; then
    printf '%s' "this is your distribution's own Docker (docker.io), older than Docker's own packages; $guide says how to swap it for them"
  elif rpm -q moby-engine > /dev/null 2>&1; then
    printf '%s' "this is your distribution's own Docker (moby-engine), older than Docker's own packages; $guide says how to swap it for them"
  else
    printf '%s' "$guide says how"
  fi
}
# What's wrong with Docker's version, in one sentence, or nothing (like server_memory_refusal): a release older than
# DOCKER_FLOOR is refused; 28 and newer, a development build and a version that couldn't be read go on (doctor warns of
# the last two). Of the version given, or the daemon's.
docker_version_refusal() {
  local v=${1-$(docker_server_version)} major
  major=$(docker_major_of "$v")
  [ -n "$major" ] && [ "$major" -lt "$DOCKER_FLOOR" ] || return 0
  v=${v//[^0-9A-Za-z.+~_-]/}
  printf '%s' "Docker ${v:0:40} is on this machine, and from 1.0.0 Slandr needs Docker $DOCKER_FLOOR or newer: it keeps the machine itself off Postgres and Redis's network and the tunnel's with a setting older Docker refuses or ignores. Update Docker first: $(docker_update_words). Docker restarts as it updates, and Slandr's containers with it."
}
# Doctor's and setup's line for it (check_machine): ✓ the version, ✗ the refusal, ! when it can't be told.
docker_version_check() {
  local v why
  v=$(docker_server_version)
  why=$(docker_version_refusal "$v")
  if [ -n "$why" ]; then bad "$why"
  elif [ -n "$(docker_major_of "$v")" ]; then ok "Docker ${v//[^0-9A-Za-z.+~_-]/}"
  elif [ -n "$v" ]; then warn "Docker's version reads as \"${v//[^0-9A-Za-z.+~_-]/}\", not a release: Slandr needs Docker $DOCKER_FLOOR or newer, and can't tell."
  else warn "Couldn't read Docker's version (docker version -f '{{.Server.Version}}' gave nothing): Slandr needs Docker $DOCKER_FLOOR or newer."; fi
}
# The same as a script's first step, before it writes deploy/.env: the sentence, and nothing changed (0.10.2, read S1:
# voice.sh, tunnel.sh, deploy/slandr rotate-secret); Docker's version too (1.0.0)
server_memory_or_die() {
  local why
  why=$(server_memory_refusal)
  [ -n "$why" ] || { docker_server_version > /dev/null; why=$(docker_version_refusal); }
  [ -z "$why" ] || die "Nothing changed: $why"
}
# A secret deploy/.env has no value for (0.10.0), made now, no question asked: name, what it is for what's said, and
# the fewest characters the server takes (none if not given). Only for one nothing kept depends on (Redis keeps nothing
# that needs its old password; nothing keeps the video meter's). One shorter than that, set by hand, is made again, said
# so: the server would refuse to start with it (0.10.0, K11, read round 4).
ensure_secret() {
  local value
  value=$(compose_value "$(env_get "$1")")
  if [ -n "$value" ]; then
    [ "${#value}" -ge "${3:-0}" ] && return 0
    env_put "$1" "$(secret)"
    say "Made $2 again ($1 in deploy/.env): the one there was shorter than $3 characters, which the server refuses."
    return 0
  fi
  env_put "$1" "$(secret)"
  say "Made $2 ($1 in deploy/.env)."
}
# Every such secret, before any script's first Compose call (compose.yml refuses to start without them): Redis's
# password (0.10.0), for a deploy/.env from before it, or with its line emptied to have a new one made
ensure_secrets() {
  ensure_secret REDIS_PASSWORD 'a password for Redis'
  # The video meter's (0.10.0, K11): the server and the meter read it at their start; nothing keeps it
  ensure_secret VIDEO_METER_SECRET 'a secret for the video meter' 32
}

# ---- Slandr's own database role (0.10.0, S92). The server connects to Postgres as POSTGRES_APP_USER (slandr_app), a
# role that owns Slandr's database and everything in it but is no superuser: what the server's SQL could do as Postgres's
# superuser (COPY … TO PROGRAM, ALTER SYSTEM, reading the machine's files, making roles) it can't. The backup service,
# backup.sh and restore.sh connect as it too, so the superuser runs nothing in that database that the role's own
# triggers, views, functions or settings could act on; what only the superuser may do (the role itself, the database's
# owner and its settings) runs from the postgres database, and the one step that must run in Slandr's (giving it what
# another role still owns, after an update or a restore) in a session that first puts its own settings back. Made, and
# given the database, before every start (cheap when nothing changed), so an update, a restore and a move to a new
# machine all end the same way.

# psql as Postgres's superuser in database $1, the SQL on standard input (CI's step and deploy/test/db-role.test.sh
# replace it with their own Postgres)
pg_superuser_psql() {
  compose exec -T postgres psql -U "$(env_get POSTGRES_USER slandr)" -d "$1" -X -q -t -A -v ON_ERROR_STOP=1
}

# A superuser session's first statements: whatever settings the role put on its database (a search_path naming its own
# functions first, read-only sessions, another role, short timeouts) or on itself are undone for this session before it
# runs anything else. Postgres's own functions first, the session's own role, writable, no trigger or rule fired
# (session_replication_role), no view or foreign table read (restrict_nonsystem_relation_kind), and a statement that's
# refused isn't written to Postgres's log (with a password in it).
pg_session_sql() {
  cat <<'SQL'
\set ON_ERROR_STOP on
SET SESSION AUTHORIZATION DEFAULT;
SET ROLE NONE;
SET search_path = pg_catalog, pg_temp;
SET default_transaction_read_only = off;
SET session_replication_role = replica;
SET restrict_nonsystem_relation_kind = 'view, foreign-table';
SET standard_conforming_strings = on;
SET lock_timeout = '20s';
SET statement_timeout = '120s';
SET idle_in_transaction_session_timeout = '120s';
SET log_min_error_statement = panic;
SET log_statement = none;
SQL
}

# The role's part, from the postgres database (which the role can't make anything in), with the psql variables app (the
# role), pw (its password) and db (Slandr's database): the role made or brought back to exactly this, a member of no
# other role, the database its own, and every setting it may have put on itself or on its database cleared (but the
# time zone Slandr's migrations set). One transaction; slandr-app-role-ready last.
app_role_cluster_sql() {
  pg_session_sql
  cat <<'SQL'
BEGIN;
SELECT pg_catalog.format('CREATE ROLE %I', :'app') WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = :'app') \gexec
ALTER ROLE :"app" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT CONNECTION LIMIT -1 PASSWORD :'pw';
-- A member of no other role (pg_execute_server_program and its kind would give back what this takes away)
SELECT pg_catalog.format('REVOKE %I FROM %I', r.rolname, :'app') FROM pg_catalog.pg_auth_members m
  JOIN pg_catalog.pg_roles r ON r.oid = m.roleid WHERE m.member = :'app'::pg_catalog.regrole \gexec
-- The database its own
SELECT pg_catalog.format('ALTER DATABASE %I OWNER TO %I', :'db', :'app') FROM pg_catalog.pg_database
  WHERE datname = :'db' AND datdba <> :'app'::pg_catalog.regrole \gexec
-- Its own settings, everywhere (nothing of Slandr's sets any)
ALTER ROLE :"app" RESET ALL;
SELECT pg_catalog.format('ALTER ROLE %I IN DATABASE %I RESET ALL', :'app', d.datname) FROM pg_catalog.pg_db_role_setting s
  JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase WHERE s.setrole = :'app'::pg_catalog.regrole \gexec
-- The database's: only the time zone kept (migration 0111 sets it to UTC)
SELECT EXISTS (SELECT FROM pg_catalog.pg_db_role_setting s CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) c
  WHERE s.setrole = 0 AND s.setdatabase = (SELECT oid FROM pg_catalog.pg_database WHERE datname = :'db')
    AND pg_catalog.lower(c) = 'timezone=utc') AS utc \gset
ALTER DATABASE :"db" RESET ALL;
ALTER DATABASE :"db" WITH ALLOW_CONNECTIONS true CONNECTION LIMIT -1;
\if :utc
ALTER DATABASE :"db" SET timezone TO 'UTC';
\endif
COMMIT;
SELECT 'slandr-app-role-ready';
SQL
}

# The database's part, in Slandr's database, with the psql variable app: every schema, table, sequence, view, type and
# function in it (but an extension's own) given to the role, in one transaction that ends with
# slandr-app-role-ok or keeps nothing. Only catalogs are read and only ALTER … OWNER run (no row of the role's tables
# touched), every call qualified, after pg_session_sql.
app_role_db_sql() {
  pg_session_sql
  cat <<'SQL'
BEGIN;
SET LOCAL slandr.app_role = :'app';
DO $$
DECLARE
  app pg_catalog.text := pg_catalog.current_setting('slandr.app_role');
  me pg_catalog.oid := app::pg_catalog.regrole;
  r record;
  left_over pg_catalog.int8;
BEGIN
  -- Schemas (public stays pg_database_owner's, which the database's owner is)
  FOR r IN SELECT n.nspname FROM pg_catalog.pg_namespace n
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND n.nspowner <> me
      AND NOT (n.nspname = 'public' AND n.nspowner = 'pg_database_owner'::pg_catalog.regrole)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_namespace'::pg_catalog.regclass AND d.objid = n.oid AND d.deptype = 'e')
  LOOP
    EXECUTE pg_catalog.format('ALTER SCHEMA %I OWNER TO %I', r.nspname, app);
  END LOOP;
  -- Tables (their indexes and their columns' sequences follow), views, sequences of their own, composite types
  FOR r IN SELECT c.oid::pg_catalog.regclass AS name, c.relkind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relowner <> me
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S', 'c')
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e')
      AND NOT (c.relkind = 'S' AND EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid
        AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype IN ('a', 'i')))
  LOOP
    EXECUTE pg_catalog.format('ALTER %s %s OWNER TO %I', CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
      WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'S' THEN 'SEQUENCE' WHEN 'c' THEN 'TYPE' ELSE 'TABLE' END, r.name, app);
  END LOOP;
  -- Sequences tied to a column whose table this role owns already (they follow a table only as its owner changes)
  FOR r IN SELECT c.oid::pg_catalog.regclass AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid
      AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype = 'a' JOIN pg_catalog.pg_class t ON t.oid = d.refobjid
    WHERE c.relkind = 'S' AND c.relowner <> me AND t.relowner = me
  LOOP
    EXECUTE pg_catalog.format('ALTER SEQUENCE %s OWNER TO %I', r.name, app);
  END LOOP;
  -- Enums, domains and ranges (a table's row type and an array type follow what they belong to)
  FOR r IN SELECT t.oid::pg_catalog.regtype AS name, t.typtype FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND t.typowner <> me AND t.typtype IN ('e', 'd', 'r')
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE pg_catalog.format('ALTER %s %s OWNER TO %I', CASE r.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, r.name, app);
  END LOOP;
  -- Functions, procedures and aggregates
  FOR r IN SELECT p.oid::pg_catalog.regprocedure AS name FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND p.proowner <> me
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE pg_catalog.format('ALTER ROUTINE %s OWNER TO %I', r.name, app);
  END LOOP;
  -- Nothing left another role's, or nothing of this is kept
  SELECT (SELECT pg_catalog.count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relowner <> me
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e'))
    + (SELECT pg_catalog.count(*) FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND t.typowner <> me
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass AND d.objid = t.oid AND d.deptype = 'e'))
    + (SELECT pg_catalog.count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND p.proowner <> me
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.objid = p.oid AND d.deptype = 'e'))
    INTO left_over;
  IF left_over > 0 THEN
    RAISE EXCEPTION '% objects in the database are still another role''s', left_over;
  END IF;
END
$$;
COMMIT;
SELECT 'slandr-app-role-ok';
SQL
}

# Both parts: role, password, database. Prints what psql said; slandr-app-role-ok last when it's all done. The password
# goes to psql on standard input, never in a command's arguments.
app_role_steps() {
  local out
  out=$({ printf '\\set app %s\n\\set pw %s\n\\set db %s\n' "$1" "$2" "$3"; app_role_cluster_sql; } | pg_superuser_psql postgres 2>&1) || true
  if [ "$(printf '%s\n' "$out" | tail -n 1)" != slandr-app-role-ready ]; then printf '%s\n' "$out"; return 1; fi
  { printf '\\set app %s\n' "$1"; app_role_db_sql; } | pg_superuser_psql "$3" 2>&1
}

# Whether the role is there: yes, no, or nothing when Postgres doesn't say (asked of the postgres database)
app_role_exists() {
  local out
  out=$({ printf '\\set app %s\n' "$1"; pg_session_sql; printf '%s\n' "SELECT CASE WHEN EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = :'app') THEN 'yes' ELSE 'no' END;"; } \
    | pg_superuser_psql postgres 2> /dev/null) || return 0
  case $(printf '%s\n' "$out" | tail -n 1) in yes) echo yes ;; no) echo no ;; esac
}

# Who the scripts' own database commands connect as (pg_dump, pg_restore, psql in Postgres's container, over its
# socket): the role once it's there, so the superuser reads nothing of what it owns; the superuser before (an
# instance whose role step has never worked).
db_owner_user() {
  local app
  app=$(env_value POSTGRES_APP_USER); app=${app:-slandr_app}
  if [[ $app =~ ^[a-z_][a-z0-9_]{0,62}$ ]] && [ "$app" != "$(env_get POSTGRES_USER slandr)" ] && [ "$(app_role_exists "$app")" = yes ]; then
    printf '%s' "$app"
  else env_get POSTGRES_USER slandr
  fi
}

# The role made and given the database, before the server starts (Postgres started first when it isn't). Its password
# is made the first time and written to deploy/.env (POSTGRES_APP_USER, POSTGRES_APP_PASSWORD) only once the role has
# it; then each start sets it again from there (a new machine, a restored backup). When any of it fails, nothing of
# that part is kept and deploy/.env is left as it was, and then:
# - the role there and its password in deploy/.env: the server connects as it with that password, as at the last
#   start. Nothing the database does can choose the superuser (a lock held on the role's row, say, which the role
#   itself can hold). SLANDR_DB_ROLE_STEP=failed tells the server, which says so in Instance admin, Health.
# - never made (the first start of 0.10.0, before any slandr_app session can exist): the server connects as the
#   superuser this time, as before 0.10.0 (POSTGRES_APP_USER and POSTGRES_APP_PASSWORD set empty for Compose here,
#   which compose.yml reads as "use POSTGRES_USER"; SLANDR_DB_ROLE_STEP=superuser): a server that can't migrate is
#   worse than one with more rights than it needs.
# SLANDR_DB_ROLE_STEP is written to deploy/.env too (removed when a step succeeds), so every later Compose call that
# makes the server again (the host helper applying an Instance admin change, rotate-secret) passes the same word on,
# and Health keeps saying it until a step succeeds (read F8 round 2 S2).
# Returns 0 either way.
ensure_db_app_role() {
  local su db app pw fresh='' out why there=''
  su=$(env_get POSTGRES_USER slandr)
  db=$(env_get POSTGRES_DB slandr)
  app=$(env_value POSTGRES_APP_USER); app=${app:-slandr_app}
  pw=$(env_value POSTGRES_APP_PASSWORD)
  export SLANDR_DB_ROLE_STEP=''
  if ! [[ $app =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || [ "$app" = "$su" ]; then
    why="POSTGRES_APP_USER in deploy/.env must be a role name of its own (small letters, digits and _), not POSTGRES_USER."
  elif [ -n "$pw" ] && ! [[ $pw =~ ^[A-Za-z0-9._~-]{16,256}$ ]]; then
    why="POSTGRES_APP_PASSWORD in deploy/.env must be 16 to 256 letters, digits and . _ ~ - (empty it to have one made)."
  else
    [ -n "$pw" ] || { pw=$(secret); fresh=1; }
    if ! compose up -d --wait postgres > /dev/null 2>&1 < /dev/null; then
      why="Postgres didn't start."
      [ -n "$fresh" ] || there=yes
    else
      # Asked before the step: a step that fails half way mustn't count as the role having been there
      if [ -z "$fresh" ]; then there=$(app_role_exists "$app"); [ "$there" = no ] || there=yes; fi
      out=$(app_role_steps "$app" "$pw" "$db") || true
      if [ "$(printf '%s\n' "$out" | tail -n 1)" = slandr-app-role-ok ]; then
        if [ -n "$fresh" ]; then
          env_put POSTGRES_APP_USER "$app"
          env_put POSTGRES_APP_PASSWORD "$pw"
          say "Made $app, the database role Slandr's server now connects as (no Postgres superuser; POSTGRES_APP_USER and POSTGRES_APP_PASSWORD in deploy/.env)."
        elif [ "$(env_value POSTGRES_APP_USER)" != "$app" ]; then
          env_put POSTGRES_APP_USER "$app"
        fi
        env_drop SLANDR_DB_ROLE_STEP
        return 0
      fi
      why=$(printf '%s\n' "$out" | grep -m 1 -E 'ERROR|FATAL|error' | sed 's/^psql:[^ ]* //') || true
      [ -n "$why" ] || why="Postgres didn't say why."
    fi
  fi
  if [ "$there" = yes ]; then
    say "! Slandr's own database role couldn't be checked, so its server connects as $app with the password it had (deploy/update.sh --no-pull tries again): $why"
    export POSTGRES_APP_USER="$app" SLANDR_DB_ROLE_STEP=failed
    env_put SLANDR_DB_ROLE_STEP failed
    return 0
  fi
  say "! Slandr's own database role couldn't be set up, so its server connects as Postgres's superuser this time: $why"
  export POSTGRES_APP_USER='' POSTGRES_APP_PASSWORD='' SLANDR_DB_ROLE_STEP=superuser
  env_put SLANDR_DB_ROLE_STEP superuser
  return 0
}

# Removes a setting's lines from deploy/.env, when it has any (the file untouched otherwise).
env_drop() {
  [ -f .env ] && grep -qE "^$1=" .env || return 0
  sed -i "/^$1=/d" .env
}

# Sets a setting in deploy/.env: replaces its line, or adds one.
env_put() {
  if grep -qE "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env
  else
    # On a line of its own when the file doesn't end with one (edited by hand)
    [ ! -s .env ] || [ -z "$(tail -c 1 .env)" ] || printf '\n' >> .env
    printf '%s=%s\n' "$1" "$2" >> .env
  fi
}

# Where this machine's LiveKit listens for the containers (0.9.0): the host's
# address on Docker's default bridge, which the Compose network reaches
# (host-gateway). 172.17.0.1 unless Docker is set up otherwise.
host_gateway() {
  local ip
  ip=$(docker network inspect bridge -f '{{ (index .IPAM.Config 0).Gateway }}' 2>/dev/null || true)
  [[ $ip =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && printf '%s' "$ip" || printf '172.17.0.1'
}

# LiveKit's settings an older deploy/.env (before 0.9.0) doesn't have, so
# an update keeps voice working on the host network. VOICE_ENV_UPGRADED says
# it just added them (the first update to 0.9.0: the firewall may need a rule).
VOICE_ENV_UPGRADED=
ensure_voice_env() {
  [ -f .env ] || return 0
  # shellcheck disable=SC2034 # (VOICE_ENV_UPGRADED is read by update.sh, which sources this)
  grep -qE '^LIVEKIT_BIND=.' .env || { env_put LIVEKIT_BIND "$(host_gateway)"; VOICE_ENV_UPGRADED=1; }
  grep -qE '^LIVEKIT_UDP_PORT=' .env || env_put LIVEKIT_UDP_PORT 7882
  # TURN on 443 is on exactly when it has a name (0.9.19, compose.yml): a name left from turning it off goes
  if [ "$(env_get TURN false)" != true ] && [ -n "$(env_get TURN_DOMAIN)" ]; then env_put TURN_DOMAIN ''; fi
  # The video meter off unless turned on (0.10.0), before the last step, whose answer is this one's
  ensure_meter_env
  ensure_turn_relay
  ensure_turn_port
}

# The video meter (0.10.0): off unless turned on (deploy/voice.sh meter on), on a new machine and through every
# update, its secret made ahead (ensure_secrets) so turning it on is one step, and a secret alone never "on". On
# (VIDEO_METER=on or watch, as someone set it) with LiveKit here or elsewhere, it has its own profile, so an instance
# where it was turned on keeps it through an update; off, VIDEO_METER=off is written (an update from 0.9.21 or from a
# an earlier 0.10.0 build, where it ran with voice unless turned off) and its profile and any container of it go. The
# scripts' old note that a LiveKit elsewhere turned it off (VIDEO_METER_ELSEWHERE) is dropped: off is the default.
meter_on() { case $(env_get VIDEO_METER) in on|watch) return 0 ;; *) return 1 ;; esac; }
ensure_meter_env() {
  [ -f .env ] || return 0
  local p before=
  p=$(env_get COMPOSE_PROFILES)
  # A deploy/.env from before the meter was off by default: 0.9.21's has no VIDEO_METER, an earlier 0.10.0 build's has this note
  grep -qE '^VIDEO_METER_ELSEWHERE=' .env && { before=1; env_drop VIDEO_METER_ELSEWHERE; }
  if meter_on; then
    if [[ ,$p, == *,voice,* ]] || [ -n "$(env_get LIVEKIT_URL)" ]; then
      [[ ,$p, == *,meter,* ]] || env_put COMPOSE_PROFILES "${p:+$p,}meter"
    fi
    return 0
  fi
  [[ ,$p, == *,meter,* ]] && env_put COMPOSE_PROFILES "$(tr ',' '\n' <<< "$p" | grep -vx meter | paste -sd, -)"
  [ "$(env_get VIDEO_METER)" = off ] || { before=1; env_put VIDEO_METER off; }
  # Off for the first time here, after an update from before the meter was off by default (when it ran with the voice profile, idling when
  # turned off): a meter container from then goes, as Compose leaves one whose profile is off
  [ -z "$before" ] || compose rm -sf meter >/dev/null 2>&1 || true
}

# ---- Whom LiveKit's TURN relays to, and whom it believes (0.10.0)

# An IPv4 address on the internet: four numbers to 255, outside the ranges a relay must never reach (this network's
# 0/8, private, shared 100.64/10 (Tailscale's), loopback, link-local, multicast and reserved).
public_ipv4() {
  local a b
  [[ ${1:-} =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  for a in "${BASH_REMATCH[@]:1}"; do [ $((10#$a)) -le 255 ] || return 1; done
  a=$((10#${BASH_REMATCH[1]})); b=$((10#${BASH_REMATCH[2]}))
  case $a in 0|10|127) return 1 ;; esac
  [ "$a" -lt 224 ] || return 1
  [ "$a" = 100 ] && [ "$b" -ge 64 ] && [ "$b" -le 127 ] && return 1
  [ "$a" = 169 ] && [ "$b" = 254 ] && return 1
  [ "$a" = 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ] && return 1
  [ "$a" = 192 ] && [ "$b" = 168 ] && return 1
  return 0
}
# Every IPv4 address but the few given, as the fewest prefixes that cover them exactly, comma-separated: the address
# space halved down to each one given, and every half on the way that holds none of them (32 prefixes for one address,
# at most 62 for two).
ipv4_all_but() {
  local a b c d nums=()
  for a in "$@"; do
    IFS=. read -r a b c d <<<"$a"
    nums+=($(( (10#$a << 24) | (10#$b << 16) | (10#$c << 8) | 10#$d )))
  done
  ipv4_cover 0 0 "${nums[@]}" | paste -sd, -
}
ipv4_cover() { # the prefix's first address and length, then the addresses inside it to leave out
  local base=$1 len=$2 half n lo=() hi=()
  shift 2
  if [ $# -eq 0 ]; then printf '%s/%s\n' "$((base >> 24 & 255)).$((base >> 16 & 255)).$((base >> 8 & 255)).$((base & 255))" "$len"; return 0; fi
  [ "$len" -lt 32 ] || return 0
  half=$(( 1 << (31 - len) ))
  for n in "$@"; do if (( n & half )); then hi+=("$n"); else lo+=("$n"); fi; done
  ipv4_cover "$base" $((len + 1)) "${lo[@]}"
  ipv4_cover $((base | half)) $((len + 1)) "${hi[@]}"
}
# This machine's public IPv4 address as LiveKit finds it. LiveKit (rtc.use_external_ip, on the host's network) asks
# its default STUN servers, Google's stun.l.google.com and stun1.l.google.com and Twilio's global.stun.twilio.com
# (1.13.11; Slandr sets no others), what address its packets come from, and offers browsers that address for media: so
# a relay through TURN on 443 is asked for that one. Asked here the same way (a STUN Binding request over UDP, from the
# same machine and network, the same servers in turn) the answer is the same. Nothing a caller does can steer it: the
# request goes from this machine to those servers, the socket takes answers from the server asked alone, and an answer
# counts only with the request's random 12-byte ID. The network's path could still forge one (a Binding request has no
# integrity), so turn_stun and turn_peers believe it only as they say. Nothing when none answers (UDP out blocked) or
# the answer isn't a public address. The request's 20 bytes go out in one write, so in one datagram (printf alone sent
# one whose ID held a newline byte in two). SLANDR_STUN: other servers (the tests).
# One server's answer ($1, host:port): "<address> <the server's IPv4>:<port>", or nothing
stun_ask() {
  local host=${1%:*} port=${1##*:} ip tid hex found
  if [[ $host =~ ^[0-9.]+$ ]]; then ip=$host; else ip=$(ipv4_of "$host"); fi
  [ -n "$ip" ] || return 0
  tid=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
  hex=$( { exec 3<>"/dev/udp/$ip/$port" || exit 0
    printf "\\x00\\x01\\x00\\x00\\x21\\x12\\xa4\\x42$(sed 's/../\\x&/g' <<<"$tid")" | dd bs=20 count=1 iflag=fullblock status=none >&3
    timeout 2 dd bs=576 count=1 <&3 2>/dev/null | od -An -v -tx1 | tr -d ' \n'; } 2>/dev/null ) || true
  found=$(stun_mapped "$hex" "$tid")
  if public_ipv4 "$found"; then printf '%s %s:%s' "$found" "$ip" "$port"; fi
  return 0
}
# The servers' answers as stun_ask gives them, one a line: the first that comes, or with $1 = all every server's
stun_answers() {
  local server a
  for server in ${SLANDR_STUN:-stun.l.google.com:19302 stun1.l.google.com:19302 global.stun.twilio.com:3478}; do
    a=$(stun_ask "$server")
    [ -n "$a" ] || continue
    printf '%s\n' "$a"
    [ "${1:-}" = all ] || return 0
  done
  return 0
}
stun_ipv4() { local a; a=$(stun_answers); printf '%s' "${a%% *}"; }
# The address this machine's packets to $1 leave from, by the kernel's route (no packet sent, so nothing on the
# network can answer for it): where LiveKit's to a STUN server leave from
route_src() { ip -4 route get "$1" 2>/dev/null | awk '{ for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit } }' || true; }
# What STUN finds at a start or a check, into the caller's turn_found (the address), turn_src (route_src toward the
# server that answered) and turn_why. With split-horizon DNS ($1, the name's LAN address here) no A record can vouch
# for an answer, so every server is asked and one counts only when two of them give it and none gives another: a false
# DNS answer for one server's name, or one forged answer, then buys nothing. Else turn_why says why nothing counted.
turn_stun() {
  local answers addrs s
  turn_found='' turn_src='' turn_why=''
  if [ -z "$1" ]; then
    answers=$(stun_answers)
    [ -n "$answers" ] || return 0
    turn_found=${answers%% *}; s=${answers#* }; turn_src=$(route_src "${s%:*}")
    return 0
  fi
  answers=$(stun_answers all | sort -u)
  [ -n "$answers" ] || return 0
  addrs=$(awk '{ print $1 }' <<<"$answers" | sort -u | paste -sd, -)
  if [[ $addrs == *,* ]]; then turn_why="STUN's servers disagree at this start on this machine's public address (${addrs//,/ or })"
  elif [ "$(wc -l <<<"$answers")" -lt 2 ]; then turn_why="Only one STUN server answered at this start ($addrs)"
  else turn_found=$addrs; fi
  return 0
}
# The address a STUN Binding success answer (hex) to the request with ID $2 gives: XOR-MAPPED-ADDRESS, else
# MAPPED-ADDRESS (RFC 5389), IPv4 only, each inside the message's own length; nothing for anything else.
stun_mapped() {
  local h=$1 at end type len v mapped=''
  [ "${#h}" -ge 40 ] && [ "${h:0:4}" = 0101 ] && [ "${h:8:8}" = 2112a442 ] && [ "${h:16:24}" = "$2" ] || return 0
  end=$(( 40 + 2 * 16#${h:4:4} )); [ "$end" -le "${#h}" ] || return 0
  at=40
  while [ $((at + 8)) -le "$end" ]; do
    type=${h:at:4} len=$((16#${h:at+4:4})); v=${h:at+8:len*2}
    [ $((at + 8 + len * 2)) -le "$end" ] || break
    if [ "$len" = 8 ] && [ "${v:2:2}" = 01 ]; then
      if [ "$type" = 0020 ]; then v=$(( 16#${v:8:8} ^ 0x2112A442 )); printf '%s' "$((v >> 24 & 255)).$((v >> 16 & 255)).$((v >> 8 & 255)).$((v & 255))"; return 0; fi
      [ "$type" != 0001 ] || { v=$((16#${v:8:8})); mapped="$((v >> 24 & 255)).$((v >> 16 & 255)).$((v >> 8 & 255)).$((v & 255))"; }
    fi
    at=$(( at + 8 + (len + 3) / 4 * 8 ))
  done
  printf '%s' "$mapped"
}
# Whom TURN on 443 relays to, comma-separated: the name's address, and this machine's own as LiveKit finds it ($2,
# turn_stun) when that differs and is believed. They differ on a droplet with a Reserved IP or a floating address, where
# the name points at the reserved one and LiveKit's packets leave from the machine's own. The STUN answer is believed
# when it's one of the name's A records (a home, 1:1 NAT as on AWS or GCP) or the address this machine's packets to that
# STUN server leave from ($3, route_src: that droplet); and with split-horizon DNS (split_horizon: a home router or
# Pi-hole answering the name with the server's LAN address) it's the only public one, alone, once two STUN servers agree
# on it (turn_stun). Any other answer (forged on the network's path, or a false DNS answer for a STUN server's name)
# buys nothing: the name's address alone (stun_refused says so). Nothing when the name gives no public IPv4 address
# here and isn't split horizon (or STUN found nothing then). A name with several A records: the one LiveKit finds, if
# it's among them, else the lowest public one.
turn_peers() {
  local all ip='' a
  all=$(ipv4s_of "$1")
  if [ -n "$2" ] && grep -qxF "$2" <<<"$all"; then ip=$2
  else while read -r a; do if public_ipv4 "$a"; then ip=$a; break; fi; done <<<"$all"; fi
  if [ -z "$ip" ]; then
    if [ -n "$2" ] && split_horizon "$1" > /dev/null; then printf '%s' "$2"; fi
    return 0
  fi
  printf '%s' "$ip"
  if [ -n "$2" ] && [ "$2" != "$ip" ] && [ "$2" = "${3:-}" ]; then printf ',%s' "$2"; fi
}
# This machine's own IPv4 addresses on its network interfaces, one a line, for split_horizon: not loopback's, nor
# those of the bridges and links containers and virtual machines get (Docker's docker0, br-<its 12 hex digits> and
# veth…; Podman's, CNI's, Flannel's, Calico's, Kubernetes' kube-… and libvirt's virbr…). A bridge of the machine's own
# (br0, OpenWrt's br-lan), eth…, en… and wl… count.
own_ipv4s() {
  ip -4 -o addr show 2>/dev/null \
    | awk '$2 !~ /^(lo|docker[0-9]*|br-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]|veth.*|podman.*|cni.*|flannel.*|cali.*|kube-.*|virbr.*)$/ { sub("/.*", "", $4); print $4 }' \
    | sort -u || true
}
# Split-horizon DNS: the name has no public IPv4 address here, and one of its private ones (10/8, 172.16/12,
# 192.168/16) is on one of this machine's interfaces (own_ipv4s). Prints that one (status 1, nothing printed, when not).
split_horizon() {
  local a all mine
  all=$(ipv4s_of "$1")
  while read -r a; do if public_ipv4 "$a"; then return 1; fi; done <<<"$all"
  mine=$(own_ipv4s)
  while read -r a; do
    if [[ $a =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]] && grep -qxF "$a" <<<"$mine"; then printf '%s' "$a"; return 0; fi
  done <<<"$all"
  return 1
}
# Said when STUN finds this machine at an address ($2) turn_peers doesn't believe: neither the name's ($1) nor the one
# this machine's packets to the STUN server leave from. TURN on 443 relays to the name's alone ($3).
stun_refused() {
  say "! STUN finds this machine at $2, but that's neither $1's address nor the one this machine sends from, so TURN on 443 doesn't relay to it (only to ${3//,/ and })."
  say "  If $1 should point at $2, change its DNS record, then: deploy/update.sh --no-pull"
}
# Whom LiveKit's TURN relays to. It's always on, on UDP, as the browsers' STUN server (0.9.19), and anyone in a call
# gets its credentials: left open, it relayed their traffic to any public address on the internet. With TURN on 443
# off it relays to nobody (compose.yml's default: LIVEKIT_TURN_DENY and LIVEKIT_TURN_PEER cleared). With it on, only to
# this machine's own public IPv4 addresses (LIVEKIT_TURN_PEER, turn_peers): TURN_DOMAIN's, and the one LiveKit finds for
# itself over STUN and offers, where the calls it carries end (rtc.node_ip doesn't change what it offers, 1.13.11).
# LIVEKIT_TURN_DENY lists every other address. A name with no public IPv4 address yet relays to nobody, said so, until
# a start after it points here (deploy/update.sh --no-pull). A name that doesn't resolve at all during a start (a
# resolver's bad moment) keeps the addresses of the last one, said so; so does a start where STUN gets no answer (UDP
# lost at that moment) while the name gives the address the last start used, or is still split horizon; and with
# split-horizon DNS a start where STUN's servers don't agree (turn_stun) writes nothing new.
ensure_turn_relay() {
  local name peers last first lan keep='' turn_found='' turn_src='' turn_why=''
  [ -f .env ] || return 0
  name=$(env_get TURN_DOMAIN)
  if [ "$(env_get TURN false)" != true ] || [ -z "$name" ]; then
    grep -qE '^LIVEKIT_(TURN_PEER|TURN_DENY)=.' .env || return 0
    env_put LIVEKIT_TURN_PEER ''; env_put LIVEKIT_TURN_DENY ''
    return 0
  fi
  last=$(env_get LIVEKIT_TURN_PEER)
  if [ -n "$last" ] && [ -z "$(getent ahosts "$name" 2>/dev/null)" ]; then
    say "! $name doesn't resolve right now: TURN on 443 keeps relaying to ${last//,/ and }, as at the last start."
    return 0
  fi
  lan=$(split_horizon "$name" || true)
  [ -z "$(ipv4s_of "$name")" ] || turn_stun "$lan"
  if [ -n "$turn_why" ]; then
    say "! $turn_why: with split-horizon DNS ($name points at $lan here) an address counts only when two of them give it."
    if [ -n "$last" ]; then say "  TURN on 443 keeps relaying to ${last//,/ and }, as at the last start."; return 0; fi
    env_put LIVEKIT_TURN_PEER ''; env_put LIVEKIT_TURN_DENY ''
    say "  TURN on 443 relays nothing for now. Once they agree: deploy/update.sh --no-pull"
    return 0
  fi
  peers=$(turn_peers "$name" "$turn_found" "$turn_src")
  if [ -z "$turn_found" ] && [ -n "$last" ] && [ "$last" != "$peers" ]; then
    if [ -n "$lan" ] && [ -z "$peers" ]; then keep="$name still answers here with this machine's LAN address"
    elif grep -qxF "${last%%,*}" <<<"$(ipv4s_of "$name")"; then keep="$name's address is the same"; fi
  fi
  if [ -n "$keep" ]; then
    say "! STUN got no answer at this start: TURN on 443 keeps relaying to ${last//,/ and }, as at the last start ($keep)."
    return 0
  fi
  if [ -n "$peers" ]; then
    [ "$last" = "$peers" ] || [ -z "$last" ] || say "TURN on 443's address changed from ${last//,/ and } to ${peers//,/ and } ($name)."
    if [ -n "$lan" ] && [ "$last" != "$peers" ]; then
      say "TURN on 443: $name points at $lan here, this machine's address on its own network (split-horizon DNS), so it relays to $peers, this machine's public address as STUN finds it."
    fi
    [ -z "$turn_found" ] || [[ ,$peers, == *,$turn_found,* ]] || stun_refused "$name" "$turn_found" "$peers"
    env_put LIVEKIT_TURN_PEER "$peers"
    env_put LIVEKIT_TURN_DENY "$(ipv4_all_but ${peers//,/ })"
    return 0
  fi
  env_put LIVEKIT_TURN_PEER ''; env_put LIVEKIT_TURN_DENY ''
  first=$(ipv4_of "$name")
  if [ -n "$lan" ]; then
    say "! TURN on 443 relays nothing for now: $name points at $lan here, this machine's address on its own network (split-horizon DNS), and STUN found no public address for this machine (UDP out to Google's and Twilio's STUN servers blocked?)."
    say "  Once STUN answers here: deploy/update.sh --no-pull"
    return 0
  fi
  if [ -n "$first" ]; then say "! TURN on 443 relays nothing for now: $name points at $first, not a public address of this machine."
  elif [ -n "$(getent ahosts "$name" 2>/dev/null)" ]; then say "! TURN on 443 relays nothing for now: $name has no IPv4 address (calls run on IPv4)."
  else say "! TURN on 443 relays nothing for now: $name doesn't resolve here."; fi
  say "  Once it points at this machine: deploy/update.sh --no-pull"
}

# What else a relay to this machine's own address reaches (0.10.0): LiveKit filters only by address, so with TURN on
# 443 its relay can send to any UDP port open at that address, past the machine's firewall (it comes from the machine
# itself). The ports something listens on there (bound to every address, or to $1), but those LiveKit itself holds
# and Caddy's 443 (HTTP/3, open to everyone anyway), comma-separated; from /proc/net (SLANDR_PROC_NET in the tests).
udp_open_besides_livekit() {
  local a b c d hex id held='' port inode out=''
  public_ipv4 "$1" || return 0
  IFS=. read -r a b c d <<<"$1"
  a=$((10#$a)); b=$((10#$b)); c=$((10#$c)); d=$((10#$d))
  hex=$(printf '%02X%02X%02X%02X' "$d" "$c" "$b" "$a")
  id=$(compose ps -q livekit 2>/dev/null < /dev/null | head -n 1)
  [ -z "$id" ] || held=$(docker exec "$id" sh -c 'ls -l /proc/[0-9]*/fd 2>/dev/null' 2>/dev/null < /dev/null | sed -n 's/.*socket:\[\([0-9]*\)\].*/\1/p' | paste -sd' ' -)
  while read -r port inode; do
    port=$((16#$port))
    [[ " $held " == *" $inode "* ]] && continue
    [ "$port" = 443 ] && [[ ,$(env_get COMPOSE_PROFILES), == *,caddy,* ]] && continue
    [[ ,$out, == *,$port,* ]] || out+="${out:+,}$port"
  done < <(awk -v ip="$hex" 'FNR > 1 && $4 == "07" { n = split($2, la, ":"); addr = la[1]
      if (addr == "00000000" || addr == ip || addr == "00000000000000000000000000000000") print la[n], $10 }' \
      "${SLANDR_PROC_NET:-/proc/net}/udp" "${SLANDR_PROC_NET:-/proc/net}/udp6" 2>/dev/null)
  printf '%s' "${out//,/, }"
}

# The IPv4 range Docker gave Compose's default network (Caddy's, the server's and the web container's), or nothing.
compose_network_range() {
  local net
  net=$(docker network ls -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-$(compose_project)}" \
    --filter label=com.docker.compose.network=default 2>/dev/null | head -n 1)
  [ -n "$net" ] || return 0
  docker network inspect "$net" -f '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' 2>/dev/null \
    | grep -m 1 -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$' || true
}
# Whom LiveKit's TURN on 443 believes when a PROXY header says who a connection is from: Caddy, its one sender, from
# Compose's default network. Docker chooses that network's range; it's read after each start and kept as
# LIVEKIT_PROXY_TRUSTED (172.16.0.0/12 until it's known), also the firewall rule's only source (livekit_firewall).
# Changed, LiveKit starts again to read it (once, the first time), and LIVEKIT_TRUST_CHANGED says so.
LIVEKIT_TRUST_CHANGED=
livekit_trusts_network() {
  local range
  [ -f .env ] || return 0
  range=$(compose_network_range)
  [ -n "$range" ] && [ "$range" != "$(env_get LIVEKIT_PROXY_TRUSTED)" ] || return 0
  env_put LIVEKIT_PROXY_TRUSTED "$range"
  LIVEKIT_TRUST_CHANGED=1
  [[ ,$(env_get COMPOSE_PROFILES), == *,voice,* ]] || return 0
  compose up -d --no-build --wait livekit < /dev/null
}
# After a start that changed the range, or while a rule left open is marked (LIVEKIT_FIREWALL, below; 0.10.0, S95), with
# voice here: the firewall's rule for the containers follows it. At the keyboard sudo may ask, as setup's does; through
# the host helper (no terminal, and no sudo: Update now) it can't, the commands are printed into the update's log, and
# the mark stays for Health and the next start.
# (The starts that run it: deploy/slandr update, deploy/update.sh --no-pull, deploy/slandr restart, and voice.sh's turn
# on; not Instance admin's restart or a reboot, which have no root and no terminal.)
livekit_firewall_follows() {
  [[ ,$(env_get COMPOSE_PROFILES), == *,voice,* ]] || return 0
  [ -n "$LIVEKIT_TRUST_CHANGED" ] || [ -n "$(env_get LIVEKIT_FIREWALL)" ] || return 0
  if [ -t 0 ]; then
    # Why sudo asks, said before it does (L's read, N4)
    case $(ufw_state) in none|off) ;; *)
      if [ "$(id -u)" != 0 ] && [ -z "${SLANDR_NO_SUDO:-}" ] && ! sudo -n true 2>/dev/null; then
        say "This machine's firewall (ufw) needs its rule for LiveKit's ports 7880 and 7883 put right, so sudo asks for your password. Ctrl-C skips it; deploy/slandr firewall does it later."
      fi ;;
    esac
    livekit_firewall bridge ask
  else livekit_firewall bridge; fi
}
# What's known of the firewall's rule for LiveKit (0.10.0, S95), kept in deploy/.env as LIVEKIT_FIREWALL: open (a rule
# still lets more than Compose's network reach 7880 and 7883, and it couldn't be changed here) or unknown (ufw is on and
# its rules couldn't be read here, as through the host helper); removed when the rule is read back as Compose's network
# alone. Only the scripts read it (doctor's line, which Health shows; each start tries again); the server's environment
# blanks it (compose.yml), so writing it never makes the server again.
firewall_mark() {
  if [ -z "${1:-}" ]; then env_drop LIVEKIT_FIREWALL
  elif [ "$(env_get LIVEKIT_FIREWALL)" != "$1" ]; then env_put LIVEKIT_FIREWALL "$1"; fi
}

# Docker's ranges for Compose's default network, one line each: the range and its gateway (IPv4, then IPv6 when the
# network has it; compose.yml turns it on). Nothing when the network isn't there (Slandr not started).
compose_network_gateways() {
  local net range gw
  net=$(docker network ls -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-$(compose_project)}" \
    --filter label=com.docker.compose.network=default 2>/dev/null | head -n 1)
  [ -n "$net" ] || return 0
  docker network inspect "$net" -f '{{range .IPAM.Config}}{{.Subnet}} {{.Gateway}}{{println}}{{end}}' 2>/dev/null \
    | while read -r range gw; do
        [[ $range =~ ^[0-9.]+/[0-9]+$ || $range =~ ^[0-9a-fA-F:]+/[0-9]+$ ]] || continue
        # (Docker names the gateway; were it to leave it out, its own choice is the range's first address)
        if [ -z "$gw" ]; then
          case $range in
            *::/*) gw=${range%/*}1 ;;
            *.0/*) gw=${range%.0/*}.1 ;;
            *) continue ;;
          esac
        fi
        printf '%s %s\n' "$range" "$gw"
      done
}
# Whom the web server believes X-Forwarded-For from (0.10.0, S94), for how this machine is reached: with Caddy or a
# tunnel, from Compose's network (where they are), but Docker's gateway on it, which is how the machine itself arrives
# (a program on it, through the published port; a visitor over IPv6 that docker-proxy hands on); with a proxy on this
# machine (HTTP_BIND=127.0.0.1), only that gateway, which is how that proxy arrives. With a proxy elsewhere, nothing:
# REAL_IP_FROM is yours to set (setup asks; empty, every private address).
real_ip_wanted() {
  local profiles range gw out=''
  profiles=,$(env_get COMPOSE_PROFILES),
  if [[ $profiles == *,caddy,* || $profiles == *,tunnel,* ]]; then
    while read -r range gw; do out="$out $range !$gw"; done < <(compose_network_gateways)
  elif [ "$(env_get HTTP_BIND 0.0.0.0)" = 127.0.0.1 ]; then
    while read -r range gw; do [[ $range == *.* ]] && { out=" $gw"; break; }; done < <(compose_network_gateways)
  fi
  printf '%s' "${out# }"
}
# Whether a REAL_IP_FROM value is one the web container takes (0.10.0): by the web image's own check, where this copy
# of Slandr has it (a checkout, a 1-Click image's files), else only that it's addresses, ranges and !addresses
good_real_ip() {
  local dir rc=0
  [[ $1 =~ ^[0-9A-Fa-f.:/!,\ ]+$ && $1 =~ [0-9] ]] || return 1
  [ -f ../docker/nginx/18-slandr-real-ip.sh ] || return 0
  dir=$(mktemp -d) || return 0
  REAL_IP_FROM=$1 NGINX_ENVSUBST_OUTPUT_DIR=$dir sh ../docker/nginx/18-slandr-real-ip.sh > /dev/null 2>&1 || rc=1
  rm -rf "$dir"
  return $rc
}
# After each start: REAL_IP_FROM written for how this machine is reached (real_ip_wanted), and the web container
# started again to read it when that changed (the first start of 0.10.0, Docker giving the network another range, a
# tunnel turned on). Unknown (the network not there), what's written stays. Doesn't fail a start: said, and what was
# written before put back, so the next start tries again.
web_trusts_network() {
  local want before
  [ -f .env ] || return 0
  want=$(real_ip_wanted)
  before=$(env_get REAL_IP_FROM)
  [ -n "$want" ] && [ "$want" != "$before" ] || return 0
  env_put REAL_IP_FROM "$want"
  compose up -d --no-build --wait web < /dev/null && return 0
  env_put REAL_IP_FROM "$before"
  say "! The web container didn't start again with REAL_IP_FROM=$want: deploy/slandr logs web says why."
}

# This machine's own addresses (0.10.0, D12), which the backup service never sends a copy to, whatever "This address is
# on my own network" says (a copy there wouldn't leave the machine, and would reach whatever else listens on it): each
# global address it has (`ip -o addr`: its LAN and, on a VPS, public addresses, IPv4 and IPv6), with Caddy the
# addresses DOMAIN points at (at home, the router's, which forwards to here), and TURN's public address as STUN found
# it (LIVEKIT_TURN_PEER). One line, spaces between; nothing when none can be read.
host_addresses() {
  local list domain
  if command -v ip > /dev/null; then
    list=$(ip -o addr show scope global 2> /dev/null | awk '{ sub(/\/.*/, "", $4); print $4 }' || true)
  else
    list=$(hostname -I 2> /dev/null | tr ' ' '\n' || true)
  fi
  # (Unknown: nothing, so what was written stays)
  grep -q '[.:]' <<< "$list" || return 0
  domain=$(env_get DOMAIN)
  if [[ ,$(env_get COMPOSE_PROFILES), == *,caddy,* ]] && [ -n "$domain" ]; then list="$list"$'\n'"$(ipv4s_of "$domain")"; fi
  list="$list"$'\n'"$(env_get LIVEKIT_TURN_PEER | tr ',' '\n')"
  grep -E '^[0-9A-Fa-f.:]*[.:][0-9A-Fa-f.:]*$' <<< "$list" | awk '!seen[$0]++' | paste -sd' ' - || true
}
# HOST_ADDRESSES written for the backup service (it reads deploy/.env for each copy), at each start, update, voice.sh
# and tunnel.sh run: a home machine's address that DHCP changed is picked up at the next. Unknown (none read), what's
# written stays.
ensure_host_addresses() {
  local want
  [ -f .env ] || return 0
  want=$(host_addresses)
  [ -n "$want" ] && [ "$want" != "$(env_get HOST_ADDRESSES)" ] || return 0
  env_put HOST_ADDRESSES "$want"
}

# Whether a program on this machine listens on a UDP port (any user's: ss lists them without sudo). Its blind spots: a
# machine without ss (iproute2) says nothing is taken, and a port Docker publishes only through its own NAT rules (no
# docker-proxy listening, `"userland-proxy": false`) isn't seen; LiveKit failing to start then says so in its log.
udp_port_taken() { ss -Hlun 2>/dev/null | awk '{ print $4 }' | grep -qE "[:.]$1\$"; }
# Whether the program holding a UDP port is this instance's own LiveKit (0.9.19, part eleven): the socket's inode, from
# /proc/net/udp and udp6 (SLANDR_PROC_NET in the tests), among the open files of the livekit container's processes.
our_livekit_holds_udp() {
  local id hex inodes fds i
  id=$(compose ps -q livekit 2>/dev/null < /dev/null | head -n 1)
  [ -n "$id" ] || return 1
  hex=$(printf ':%04X' "$1")
  inodes=$(awk -v p="$hex" 'FNR > 1 && toupper(substr($2, length($2) - 4)) == p { print $10 }' "${SLANDR_PROC_NET:-/proc/net}/udp" "${SLANDR_PROC_NET:-/proc/net}/udp6" 2>/dev/null)
  [ -n "$inodes" ] || return 1
  fds=$(docker exec "$id" sh -c 'ls -l /proc/[0-9]*/fd 2>/dev/null' 2>/dev/null < /dev/null) || return 1
  for i in $inodes; do [[ $fds == *"socket:[$i]"* ]] && return 0; done
  return 1
}
# LiveKit's TURN on UDP (0.9.19), the STUN server browsers in calls are given: its port, LIVEKIT_TURN_UDP_PORT, chosen
# the first time this release starts, while voice runs here (the voice profile; a LiveKit elsewhere has its own): 3478,
# or the next free one up to 3499 when another program has it (coturn, Nextcloud Talk, a UniFi controller), said so. A
# port this instance's own LiveKit already holds counts as free (an install whose LiveKit has TURN on UDP from before
# the setting was written keeps it). None free: stops, saying what to do, rather than leave LiveKit failing to start.
# Once chosen it's kept (LiveKit itself holds it from then on). LiveKit 1.13.7's own default is 0: no TURN on UDP.
ensure_turn_port() {
  local p
  grep -qE '^LIVEKIT_TURN_UDP_PORT=.' .env && return 0
  [[ ,$(env_get COMPOSE_PROFILES), == *,voice,* ]] || return 0
  for p in $(seq 3478 3499); do
    if ! udp_port_taken "$p" || our_livekit_holds_udp "$p"; then
      env_put LIVEKIT_TURN_UDP_PORT "$p"
      [ "$p" = 3478 ] || say "UDP 3478 is taken by another program here, so LiveKit's STUN server for calls uses UDP $p (LIVEKIT_TURN_UDP_PORT in deploy/.env)."
      return 0
    fi
  done
  say "✗ UDP 3478 to 3499 are all taken by other programs here, and LiveKit needs one for calls' STUN server."
  say "  Set LIVEKIT_TURN_UDP_PORT in deploy/.env to a free UDP port, then run this again."
  return 1
}

# Whether ufw is on (0.9.18): from its own settings file, which anyone can read, so without sudo. none (no ufw here),
# on, off (DigitalOcean's Ubuntu ships it so) or unknown (the file can't be read).
ufw_state() {
  local conf=${SLANDR_UFW_CONF:-/etc/ufw/ufw.conf}
  command -v ufw >/dev/null || { printf none; return 0; }
  [ -r "$conf" ] || { printf unknown; return 0; }
  if grep -qE '^ENABLED=yes' "$conf"; then printf on; else printf off; fi
}
# The containers reach LiveKit at the host's bridge address (0.9.0), which a
# host firewall (ufw) sees as incoming and blocks by default. The rule that
# lets them, for 7880 (signaling) and 7883 (TURN) at that address, from
# Compose's network only (0.10.0: LIVEKIT_PROXY_TRUSTED; before, from anywhere).
ufw_rule_for_livekit() { printf 'sudo ufw allow proto tcp from %s to %s port 7880,7883 comment "Slandr: the containers reach LiveKit"' "$(env_get LIVEKIT_PROXY_TRUSTED 172.16.0.0/12)" "$(env_get LIVEKIT_BIND 172.17.0.1)"; }
# The rule before 0.10.0, from anywhere, to remove by hand
ufw_open_rule_gone() { printf 'sudo ufw delete allow proto tcp to %s port 7880,7883' "$(env_get LIVEKIT_BIND 172.17.0.1)"; }
# The rules in `ufw status` ($1) that let something reach LiveKit's port 7880 or 7883 at the bridge address ($2), one a
# line, tab-separated: whose, the source, and the rule as ufw shows it (0.10.0, S95; L's read, N5). Whose is slandr
# (the containers' rule: to exactly that address and 7880,7883/tcp, with Slandr's comment, or from anywhere as setup and
# the DigitalOcean image wrote it before 0.10.0), anyone (another rule from anywhere: on the port alone, on the address
# alone, a range of ports, …) or named (another rule, from an address or a range, or on Docker's own interfaces, which
# only containers reach). Only the rules that let something in are read (ALLOW, LIMIT); IPv6 ones (v6) never reach an
# IPv4 address, and a rule for a program by name (OpenSSH) or for another address isn't for these ports.
livekit_ufw_rules() {
  awk -v b="$2" '
    function ip4(s,   p) { if (split(s, p, ".") != 4) return -1; return ((p[1] * 256 + p[2]) * 256 + p[3]) * 256 + p[4] }
    function holds(net, a,   q, size) {
      if (net == "Anywhere") return 1
      if (split(net, q, "/") == 1) q[2] = 32
      if (q[1] !~ /^[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+$/ || q[2] !~ /^[0-9]+$/ || q[2] > 32) return 0
      size = 2 ^ (32 - q[2])
      return int(ip4(q[1]) / size) == int(ip4(a) / size)
    }
    function covers(ports,   items, n, i, r) {
      n = split(ports, items, ",")
      for (i = 1; i <= n; i++) {
        if (split(items[i], r, ":") == 2) { if ((r[1] <= 7880 && 7880 <= r[2]) || (r[1] <= 7883 && 7883 <= r[2])) return 1 }
        else if (items[i] == 7880 || items[i] == 7883) return 1
      }
      return 0
    }
    /[(]v6[)]/ { next }
    match($0, / (ALLOW|LIMIT)( IN)? /) {
      to = substr($0, 1, RSTART - 1); from = substr($0, RSTART + RLENGTH); comment = ""
      if ((c = index(from, "#")) > 0) { comment = substr(from, c + 1); from = substr(from, 1, c - 1) }
      gsub(/^ +| +$/, "", to); gsub(/^ +| +$/, "", from); gsub(/^ +| +$/, "", comment)
      iface = ""
      if (match(to, / on [^ ]+$/)) { iface = substr(to, RSTART + 4); to = substr(to, 1, RSTART - 1) }
      n = split(to, t, " "); proto = ""
      if (n == 1 && t[1] ~ /^[0-9]+([,:][0-9]+)*([/](tcp|udp))?$/) { t[2] = t[1]; t[1] = "Anywhere" }
      if (t[1] ~ /[/](tcp|udp)$/) { proto = t[1]; sub(/.*[/]/, "", proto); sub(/[/](tcp|udp)$/, "", t[1]) }
      ports = t[2]
      if (ports ~ /[/](tcp|udp)$/) { proto = ports; sub(/.*[/]/, "", proto); sub(/[/](tcp|udp)$/, "", ports) }
      if (proto == "udp" || !holds(t[1], b) || (ports != "" && !covers(ports))) next
      split(from, f, " "); src = f[1]
      rule = $0; sub(/ +#.*$/, "", rule); sub(/ +$/, "", rule); gsub(/ +/, " ", rule)
      if (t[1] == b && t[2] == "7880,7883/tcp" && iface == "" && (comment ~ /^Slandr: the containers reach LiveKit/ || src == "Anywhere")) whose = "slandr"
      else if (src == "Anywhere" && iface !~ /^(docker0|br-)/) whose = "anyone"
      else whose = "named"
      printf "%s\t%s\t%s\n", whose, src, rule
    }' <<<"$1"
}
# Adds it when ufw is on and it's missing: with `ask`, sudo may prompt
# (setup, voice.sh on); otherwise only if sudo needs no password (or was
# given at the start and kept fresh), else the command is printed to run by
# hand. Nothing at all when ufw is off or missing (0.9.18).
# With `bridge`, only the rule for the containers (update.sh, when the network's range changed); both may be given.
# What it found is kept as LIVEKIT_FIREWALL (firewall_mark, above).
livekit_firewall() {
  local bind range status state sources src sudo_cmd="sudo -n" failed='' ask='' bridge='' a
  for a in "$@"; do case $a in ask) ask=1 ;; bridge) bridge=1 ;; esac; done
  state=$(ufw_state)
  case $state in none|off) firewall_mark; return 0 ;; esac
  [ -n "$ask" ] && [ -z "${SLANDR_NO_SUDO:-}" ] && sudo_cmd=sudo
  [ "$(id -u)" != 0 ] || sudo_cmd=
  bind=$(env_get LIVEKIT_BIND 172.17.0.1)
  range=$(env_get LIVEKIT_PROXY_TRUSTED 172.16.0.0/12)
  status=$($sudo_cmd ufw status 2>/dev/null || true)
  if ! grep -q 'Status: active' <<<"$status"; then
    grep -q 'Status: inactive' <<<"$status" && { firewall_mark; return 0; }
    # On, and its rules unreadable here: unknown, unless an open one was already found
    if [ "$state" = on ] && [ "$(env_get LIVEKIT_FIREWALL)" != open ]; then firewall_mark unknown; fi
    if [ "$state" = on ]; then say "This machine's firewall (ufw) is on. Let the containers reach LiveKit (sudo):"
    else say "If this machine's firewall (ufw) is on, let the containers reach LiveKit:"; fi
    say "  $(ufw_rule_for_livekit)"
    say "and, if an older rule lets anyone reach them (before 0.10.0), remove it: $(ufw_open_rule_gone)"
    return 0
  fi
  # Where Slandr's own rules for 7880 and 7883 at the bridge address let connections come from: Anywhere (before
  # 0.10.0), or a range. Only those are replaced: a rule Slandr didn't write stays (doctor and deploy/slandr firewall
  # name it)
  sources=$(livekit_ufw_rules "$status" "$bind" | awk -F'\t' '$1 == "slandr" { print $2 }')
  if [ "$sources" != "$range" ]; then
    say "This machine's firewall (ufw) is on: letting the containers ($range), and nothing else, reach LiveKit (7880 and 7883 at $bind)…"
    if ! grep -qxF "$range" <<<"$sources"; then
      $sudo_cmd ufw allow proto tcp from "$range" to "$bind" port 7880,7883 comment 'Slandr: the containers reach LiveKit' >/dev/null 2>&1 || failed=1
    fi
    for src in $sources; do
      [ "$src" != "$range" ] && [ -z "$failed" ] || continue
      if [ "$src" = Anywhere ]; then $sudo_cmd ufw delete allow proto tcp to "$bind" port 7880,7883 >/dev/null 2>&1 || failed=1
      else $sudo_cmd ufw delete allow proto tcp from "$src" to "$bind" port 7880,7883 >/dev/null 2>&1 || failed=1; fi
    done
    if [ -z "$failed" ]; then
      say "✓ Allowed."
      firewall_mark
    else
      say "✗ That didn't work. Run it by hand: $(ufw_rule_for_livekit)"
      grep -qx Anywhere <<<"$sources" && say "  and remove the rule that lets anyone reach them: $(ufw_open_rule_gone)"
      # A source other than Compose's network still there: open, for doctor and the next start
      if grep -vxF "$range" <<<"$sources" | grep -q .; then firewall_mark open; fi
    fi
  else
    firewall_mark
  fi
  [ -z "$bridge" ] || return 0
  # LiveKit's STUN server for browsers (0.9.19): open from the internet, optional (calls connect without it)
  local turn; turn=$(env_get LIVEKIT_TURN_UDP_PORT 3478)
  grep -qE "^$turn/udp " <<<"$status" && return 0
  say "Opening UDP $turn for LiveKit's STUN server (better open; calls connect without it)…"
  if $sudo_cmd ufw allow "$turn/udp" comment "Slandr: LiveKit's STUN for calls" >/dev/null 2>&1; then
    say "✓ Allowed."
  else
    say "✗ That didn't work. Run it by hand: sudo ufw allow $turn/udp"
  fi
}

# doctor's line (deploy/slandr): whether this machine's firewall still lets anyone reach LiveKit's ports for the
# containers (0.10.0, S95). With voice here and ufw on, from `ufw status` when it can be read (as root, or sudo without
# a password), which also sets or clears LIVEKIT_FIREWALL (firewall_mark); otherwise from that mark, which the last start
# left (Update now, through the host helper, can't change or read ufw). A ✗ in an area of its own, so Instance admin →
# Health shows it. The ✓ only when no rule but Slandr's lets anything reach those ports (L's read, N5): another rule
# from anywhere is a ✗ too, and one from a named address a ! that names it; neither is Slandr's to remove.
firewall_check() {
  local bind range status rules sources anyone named sudo_cmd="sudo -n" failed=''
  [[ ",$(env_get COMPOSE_PROFILES)," == *,voice,* ]] && [ "$(ufw_state)" = on ] || return 0
  export SLANDR_AREA=firewall
  [ "$(id -u)" != 0 ] || sudo_cmd=
  bind=$(env_get LIVEKIT_BIND 172.17.0.1)
  range=$(env_get LIVEKIT_PROXY_TRUSTED 172.16.0.0/12)
  status=$($sudo_cmd ufw status 2>/dev/null < /dev/null || true)
  if grep -q 'Status: active' <<<"$status"; then
    rules=$(livekit_ufw_rules "$status" "$bind")
    sources=$(awk -F'\t' '$1 == "slandr" { print $2 }' <<<"$rules")
    anyone=$(awk -F'\t' '$1 == "anyone" { print $3 }' <<<"$rules" | paste -sd ';' - | sed 's/;/; /g')
    named=$(awk -F'\t' '$1 == "named" { print $2 " (" $3 ")" }' <<<"$rules" | paste -sd ';' - | sed 's/;/; /g')
    if grep -vxF "$range" <<<"$sources" | grep -q .; then firewall_mark open
    else firewall_mark; fi
    if [ -n "$sources" ] && [ -z "$(env_get LIVEKIT_FIREWALL)" ] && [ -z "$anyone$named" ]; then
      ok "This machine's firewall lets only Slandr's containers ($range) reach LiveKit's ports 7880 and 7883 at $bind"
    fi
    [ -z "$anyone" ] || bad "This machine's firewall has a rule Slandr didn't write that lets anyone reach LiveKit's port 7880 or 7883 at $bind: $anyone. Slandr leaves it; if nothing needs it, remove it on the machine: sudo ufw status numbered, then sudo ufw delete <its number>." || failed=1
    [ -z "$named" ] || warn "This machine's firewall also lets these reach LiveKit's port 7880 or 7883 at $bind, by rules Slandr didn't write, left as they are: $named"
  elif grep -q 'Status: inactive' <<<"$status"; then
    firewall_mark
  fi
  case $(env_get LIVEKIT_FIREWALL) in
    open) bad "This machine's firewall still lets anyone reach LiveKit's ports 7880 and 7883 at $bind. On the machine: deploy/slandr firewall (sudo asks for your password)." || failed=1 ;;
    unknown) bad "This machine's firewall (ufw) is on, and whether it still lets anyone reach LiveKit's ports 7880 and 7883 at $bind couldn't be read here. On the machine: deploy/slandr firewall (sudo asks for your password)." || failed=1 ;;
  esac
  export SLANDR_AREA=voice
  [ -z "$failed" ]
}

# deploy/slandr firewall (0.10.0, S95): the rule doctor's line asks for, at the keyboard. Lets only Compose's network reach
# LiveKit's ports 7880 and 7883 at the bridge address by Slandr's own rule, removes Slandr's older ones (from anywhere,
# before 0.10.0, or from a range Docker no longer gives), says what it did, and clears LIVEKIT_FIREWALL once the rule
# reads back so. A rule Slandr didn't write is never removed: it's named (doctor's lines). Without voice here, or with
# ufw off or missing, it changes nothing.
firewall_cmd() {
  require_env
  [ -z "${1:-}" ] || die "deploy/slandr firewall"
  local bind range
  bind=$(env_get LIVEKIT_BIND 172.17.0.1)
  range=$(env_get LIVEKIT_PROXY_TRUSTED 172.16.0.0/12)
  if ! [[ ",$(env_get COMPOSE_PROFILES)," == *,voice,* ]]; then say "Voice isn't on this machine: LiveKit has no ports here for the firewall. Nothing changed."; return 0; fi
  case $(ufw_state) in
    none) say "This machine has no firewall of its own (ufw isn't installed). Nothing changed."; firewall_mark; return 0 ;;
    off) say "This machine's firewall (ufw) is off. Nothing changed."; firewall_mark; return 0 ;;
  esac
  livekit_firewall bridge ask
  if [ -n "$(env_get LIVEKIT_FIREWALL)" ]; then
    bad "LiveKit's ports 7880 and 7883 at $bind may still be open to anyone: run the commands above by hand, then deploy/slandr doctor."
    return 1
  fi
  # The rules Slandr didn't write, named and left as they are (sudo was just given, so ufw's rules read)
  local status rules anyone named sudo_cmd="sudo -n"
  [ "$(id -u)" != 0 ] || sudo_cmd=
  status=$($sudo_cmd ufw status 2>/dev/null < /dev/null || true)
  rules=$(livekit_ufw_rules "$status" "$bind")
  anyone=$(awk -F'\t' '$1 == "anyone" { print $3 }' <<<"$rules" | paste -sd ';' - | sed 's/;/; /g')
  named=$(awk -F'\t' '$1 == "named" { print $2 " (" $3 ")" }' <<<"$rules" | paste -sd ';' - | sed 's/;/; /g')
  if [ -z "$anyone$named" ]; then ok "Only Slandr's containers ($range) can reach LiveKit's ports 7880 and 7883 at $bind."; return 0; fi
  ok "Slandr's rule lets only its containers ($range) reach LiveKit's ports 7880 and 7883 at $bind."
  [ -z "$named" ] || warn "These also reach them, by rules Slandr didn't write, left as they are: $named"
  [ -z "$anyone" ] || bad "A rule Slandr didn't write still lets anyone reach LiveKit's port 7880 or 7883 at $bind, left as it is: $anyone. If nothing needs it: sudo ufw status numbered, then sudo ufw delete <its number>."
}

# Another install of Slandr on this machine (0.9.18): compose.yml names Compose's project slandr, so a copy set up
# here without its own deploy/.env would take over that instance's containers and volumes (and couldn't open its
# database). Fails when Docker has no volumes of that project; otherwise prints why setting up here must stop, and
# where that install likely is (its containers' folder), for $1, this copy's deploy/ folder. get.sh says the same.
existing_install() {
  local here=$1 project=${COMPOSE_PROJECT_NAME:-slandr} where
  [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$project" 2>/dev/null)" ] || return 1
  where=$(docker ps -a --filter "label=com.docker.compose.project=$project" --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | grep . | head -n 1 || true)
  if [ -n "$where" ] && [ "$where" -ef "$here" ]; then
    printf '%s' "This copy was set up before: its data is still in Docker's volumes, but deploy/.env, whose secrets open it, is gone. Put it back from a backup (cp deploy/backups/<time>/env deploy/.env), then start it: deploy/update.sh --no-pull. To start over and lose that data: docker compose -f deploy/compose.yml down -v, then run this again."
  elif [ -n "$where" ]; then
    printf '%s' "Slandr is already installed on this machine, in ${where%/deploy} (Docker's project $project), and a second copy set up here would take over its containers and data. To update it: $where/slandr update; to check it: $where/slandr doctor."
  else
    printf '%s' "Slandr's data from an earlier install is still in Docker's volumes on this machine (project $project), without its containers, and a new install couldn't open its database. Set that install up again with its deploy/.env (from its backup), or, to lose that data: docker volume rm \$(docker volume ls -q --filter label=com.docker.compose.project=$project)"
  fi
}

# Every IPv4 address a name resolves to here, lowest first, one a line; and the first of them, or nothing. Sorted, so a
# name with several gives the same one each time (a resolver hands them out in turn).
ipv4s_of() { getent ahostsv4 "$1" 2>/dev/null | awk '{ print $1 }' | sort -u -t. -k1,1n -k2,2n -k3,3n -k4,4n || true; }
ipv4_of() { ipv4s_of "$1" | head -n 1; }

# The site's own name, from PUBLIC_URL.
site_domain() { local d; d=$(env_get PUBLIC_URL); d=${d#https://}; printf '%s' "${d%%/*}"; }

# ---- A domain of your own (0.9.18): the one-click image's temporary address, and the name Instance admin moves to.

# A domain a person can own and get a certificate for: lowercase letters, digits and hyphens in each label (1 to 63,
# no hyphen at either end), two labels or more, the last starting with a letter (so never an IP address), 100
# characters at most, no trailing dot. Not a wildcard-DNS service's name (sslip.io, nip.io: shared by everyone, and
# what the temporary address already is) or a name no public certificate is issued for (localhost, .local, .test and
# the like). DOMAIN_TEST_SUFFIX in deploy/.env allows the names under that one suffix (nip.io, say): for a drill on a
# machine with no DNS of its own, never for an instance people use.
PUBLIC_DOMAIN_RE='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
good_public_domain() {
  local d=$1 test
  [ "${#d}" -le 100 ] && [[ $d =~ $PUBLIC_DOMAIN_RE ]] || return 1
  test=$(env_value DOMAIN_TEST_SUFFIX)
  if [ -n "$test" ] && [ "${#test}" -le 40 ] && [[ $test =~ $PUBLIC_DOMAIN_RE ]] && [[ $d == *."$test" ]]; then return 0; fi
  case $d in
    sslip.io|*.sslip.io|nip.io|*.nip.io|localhost|*.localhost|*.local|*.test|*.example|*.invalid|*.internal|*.lan|*.home|*.arpa) return 1 ;;
  esac
}

# The temporary address a one-click image starts on (deploy/templates/digitalocean): PUBLIC_URL is https://<this
# machine's IPv4, dashed or dotted>.sslip.io, Caddy serves it (the caddy profile, DOMAIN the same name). Prints that
# IPv4 address, or fails when the instance is anywhere else (a domain of its own already, a tunnel, a proxy).
temporary_ip() {
  local url host
  url=$(env_value PUBLIC_URL); host=${url#https://}
  [ "$url" = "https://$host" ] && [ "$(env_value DOMAIN)" = "$host" ] || return 1
  [[ ,$(env_value COMPOSE_PROFILES), == *,caddy,* ]] || return 1
  [[ $host =~ ^([0-9]{1,3})[.-]([0-9]{1,3})[.-]([0-9]{1,3})[.-]([0-9]{1,3})\.sslip\.io$ ]] || return 1
  printf '%s.%s.%s.%s' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}"
}

# A name's IPv6 (AAAA) addresses as this machine resolves them, sorted, one a line (getent's IPv4 written as IPv6,
# ::ffff:…, aren't AAAA records); its IPv4 (A) ones are ipv4s_of's, above
ipv6s_of() { getent ahostsv6 "$1" 2>/dev/null | awk '$1 !~ /^::ffff:/ { print $1 }' | sort -u || true; }
# This machine's own public IPv6 addresses, one a line
own_ipv6s() { ip -6 -o addr show scope global 2>/dev/null | awk '{ sub("/.*", "", $4); print $4 }' | sort -u || true; }

# A fresh random secret (64 hex characters).
secret() {
  if command -v openssl >/dev/null; then openssl rand -hex 32
  else head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}

# ---- The host helper (0.9.18, deploy/helper.sh): what Instance admin asks of this machine that needs Docker.

# The server image's user (node), who writes the requests: the inbox is shared with it through its group.
HELPER_SERVER_UID=1000

# The helper's systemd units are named for the Compose project (slandr-helper, unless COMPOSE_PROJECT_NAME says
# otherwise), so a second instance on one machine gets its own.
compose_project() {
  local p
  p=$(env_get COMPOSE_PROJECT_NAME slandr)
  [[ $p =~ ^[a-z0-9][a-z0-9_-]{0,40}$ ]] || p=slandr
  printf '%s' "$p"
}
helper_unit() { printf '%s-helper' "$(compose_project)"; }

# Whether systemd runs this machine (it starts the helper when a request arrives).
has_systemd() { command -v systemctl >/dev/null && [ -d /run/systemd/system ]; }

# Installed: its path unit is there, for the system or for you (deploy/slandr helper install --user).
helper_installed() {
  local unit
  unit=$(helper_unit)
  [ -f "/etc/systemd/system/$unit.path" ] || [ -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$unit.path" ]
}

# HMAC-SHA256 (RFC 2104) of what comes in, under a key of up to 64 bytes given as hex, printed as hex. Only bash's own
# printf and sha256sum, so the key is never on a command line, where any user on the machine could read it with ps
# (openssl dgst -hmac takes it as an argument).
hmac_sha256() {
  local key=$1 i b x ipad='' opad='' inner esc=''
  [[ $key =~ ^[0-9a-f]*$ ]] && [ ${#key} -le 128 ] || return 1
  while [ ${#key} -lt 128 ]; do key+='0'; done
  for ((i = 0; i < 128; i += 2)); do
    b=$((16#${key:i:2}))
    printf -v x '\\x%02x' $((b ^ 0x36)); ipad+=$x
    printf -v x '\\x%02x' $((b ^ 0x5c)); opad+=$x
  done
  inner=$({ printf '%b' "$ipad"; cat; } | sha256sum)
  inner=${inner%% *}
  for ((i = 0; i < 64; i += 2)); do esc+="\\x${inner:i:2}"; done
  inner=$({ printf '%b' "$opad"; printf '%b' "$esc"; } | sha256sum)
  printf '%s\n' "${inner%% *}"
}

# The key requests are signed with: HKDF-SHA256 of deploy/.env's BETTER_AUTH_SECRET (no salt, "slandr host helper"),
# made the same way by the server (lib/hostHelper.ts), so there is no secret of its own to keep. Fails when the secret
# is missing.
helper_key() {
  local secret
  secret=$(env_value BETTER_AUTH_SECRET)
  [ -n "$secret" ] || return 1
  helper_key_of "$secret"
}
helper_key_of() {
  local prk
  prk=$(printf '%s' "$1" | hmac_sha256 "")
  printf 'slandr host helper\001' | hmac_sha256 "$prk"
}
# …and the keys a request's signature is checked with (0.10.0, S97): the current secret's first, then, in the 15 minutes
# after a rotation (BETTER_AUTH_ROTATED_AT, seconds), each earlier one's still listed in BETTER_AUTH_PREVIOUS_SECRETS
# (comma-separated; deploy/slandr rotate-secret writes both), one a line, so a request the server signed just before the
# rotation is still taken, and a leaked secret left listed signs nothing after. Fails when the current secret is missing.
SIGNATURE_GRACE_S=900
helper_keys() {
  local current earlier e at now
  current=$(env_value BETTER_AUTH_SECRET)
  [ -n "$current" ] || return 1
  helper_key_of "$current"
  at=$(env_value BETTER_AUTH_ROTATED_AT) now=$(date +%s)
  [[ $at =~ ^[0-9]{1,12}$ ]] && [ "$now" -ge $((10#$at - 60)) ] && [ "$now" -lt $((10#$at + SIGNATURE_GRACE_S)) ] || return 0
  earlier=$(env_value BETTER_AUTH_PREVIOUS_SECRETS)
  local IFS=,
  for e in $earlier; do
    e=${e#"${e%%[![:space:]]*}"}; e=${e%"${e##*[![:space:]]}"}
    [ -n "$e" ] && [ "$e" != "$current" ] || continue
    helper_key_of "$e"
  done
}

# Asked at setup, and once on the first update run at a keyboard after the helper came (0.9.18): HOST_HELPER in
# deploy/.env remembers the answer (on, or off when it was declined or uninstalled), so it isn't asked again.
offer_helper() {
  [ -t 0 ] && [ -z "$(env_get HOST_HELPER)" ] || return 0
  if helper_installed; then env_put HOST_HELPER on; return 0; fi
  has_systemd || return 0
  say ""
  say "The Control panel can update Slandr, restart its services and check this machine for you, through a small"
  say "helper that systemd starts when the server asks (it runs as you, and does only those few things)."
  say "Installing it asks for your password once (sudo)."
  read -r -p "Let the Control panel update and restart Slandr? (y/n) [y] " REPLY || REPLY=n
  case $REPLY in
    [Nn]*)
      env_put HOST_HELPER off
      say "Not installed. Turn it on later with: deploy/slandr helper install" ;;
    *)
      ./slandr helper install || say "The helper isn't installed; Slandr runs all the same. Try again later: deploy/slandr helper install" ;;
  esac
}

HELPER_LINGER_HINT=
# Installed by setup.sh without a question (0.9.18): with --yes or no keyboard, by default, and with --helper on. As
# root, or with sudo that needs no password (a cloud image's first user), the units are the system's; as uid 1000, the
# server's user, with no sudo, they're yours (install --user); otherwise it says how, and HOST_HELPER stays unset so
# the next update run at the keyboard offers it. "on" (it was asked for) says more when it can't.
install_helper_unattended() {
  local asked=${1:-}
  if helper_installed; then env_put HOST_HELPER on; return 0; fi
  say ""
  if ! has_systemd; then
    [ -n "$asked" ] && say "The host helper needs systemd, which this machine doesn't run: updating and restarting stay on the command line (deploy/slandr update, deploy/slandr restart)."
    return 0
  fi
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then
    say "The host helper runs as whoever installs it, so it isn't installed under sudo. As yourself: deploy/slandr helper install"
    return 0
  fi
  say "Installing the host helper, so the Control panel can update and restart Slandr (deploy/slandr helper uninstall takes it away)…"
  if [ "$(id -u)" = 0 ] || { [ -n "$asked" ] && [ -t 0 ] && [ -z "${SLANDR_YES:-}" ]; } || sudo -n true 2>/dev/null; then
    ./slandr helper install && return 0
  elif [ "$(id -u)" = "$HELPER_SERVER_UID" ] && systemctl --user show-environment >/dev/null 2>&1; then
    if ./slandr helper install --user; then
      # Your own units run only while you're logged in, unless systemd keeps them going (helper install asks for that);
      # when it couldn't, setup says so again at the end, where it's seen, and deploy/slandr doctor goes on saying so
      # shellcheck disable=SC2034 # (HELPER_LINGER_HINT is read by setup.sh, which sources this)
      [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ] || HELPER_LINGER_HINT=1
      return 0
    fi
  else
    say "It needs sudo once, which asks for a password here. Install it at the keyboard: deploy/slandr helper install"
    return 0
  fi
  say "The helper isn't installed; Slandr runs all the same. Try again later: deploy/slandr helper install"
}

# ---- The login message (0.9.18): until first-run setup is done, logging in to this machine says where to finish it,
# and gives the setup code to whoever can run Docker here (who could read it anyway). A snippet in /etc/profile.d that
# asks the web container at each interactive login whether setup is still waiting. Once it isn't, it says nothing, and
# it's removed by the first thing run as root that notices: a root login (the snippet itself), deploy/update.sh,
# deploy/slandr doctor, or deploy/slandr login-message off. (Not the host helper: its unit keeps /etc read-only.)
# Written as root (setup.sh does when it runs as root: cloud-init, a first boot), or through sudo with
# deploy/slandr login-message on.
login_message_file() { printf '/etc/profile.d/%s-setup.sh' "$(compose_project)"; }
# The snippet, for this folder, domain and port (POSIX sh: /etc/profile reads it with whatever sh is)
login_message_text() { # dir, domain, port, file
  cat <<SH
# Written by deploy/setup.sh (Slandr $SLANDR_TAG): until first-run setup is done, each login says where to finish it.
# Removed once it's done, by the first root login, or deploy/update.sh or deploy/slandr doctor run as root;
# or now: $1/slandr login-message off
case \$- in *i*)
  if command -v curl >/dev/null 2>&1; then
    slandr_state=\$(curl -fsS -m 2 http://127.0.0.1:$3/api/instance 2>/dev/null)
    case \$slandr_state in
      *'"setupComplete":false'*)
        printf '\nSlandr at https://%s is waiting for its first-run setup.\n' '$2'
        if slandr_code=\$(docker compose -f '$1/compose.yml' exec -T server node dist/scripts/setup-code.js 2>/dev/null); then
          printf 'Open it and enter this setup code: %s\n\n' "\$slandr_code"
        else
          printf 'Open it and enter the setup code that %s/slandr setup-code prints.\n\n' '$1'
        fi ;;
      *'"setupComplete":true'*) [ "\$(id -u)" != 0 ] || rm -f '$4' ;;
    esac
    unset slandr_state slandr_code
  fi ;;
esac
SH
}
login_message_on() {
  local dir domain port tmp
  dir=$PWD; domain=$(site_domain); port=$(env_get HTTP_PORT 80)
  [[ $dir =~ ^/[A-Za-z0-9/._-]+$ ]] || { say "! No login message: Slandr's folder has spaces or unusual characters in its path ($dir)."; return 1; }
  [[ $domain =~ ^[A-Za-z0-9.-]+$ && $port =~ ^[0-9]+$ ]] || { say "! No login message: PUBLIC_URL or HTTP_PORT in deploy/.env isn't set."; return 1; }
  [ -d /etc/profile.d ] || { say "! No login message: this machine has no /etc/profile.d."; return 1; }
  tmp=$(mktemp)
  login_message_text "$dir" "$domain" "$port" "$(login_message_file)" > "$tmp"
  if as_root install -m 0644 "$tmp" "$(login_message_file)"; then rm -f "$tmp"; return 0; fi
  rm -f "$tmp"
  say "! The login message couldn't be written to $(login_message_file)."
  return 1
}
login_message_off() {
  [ -e "$(login_message_file)" ] || return 0
  as_root rm -f -- "$(login_message_file)"
}
# Removed when it's no longer needed, by whatever runs as root and notices (update.sh, doctor, the helper): quiet, and
# only once the instance says setup is done.
login_message_tidy() {
  [ "$(id -u)" = 0 ] && [ -e "$(login_message_file)" ] || return 0
  curl -fsS -m 3 "http://127.0.0.1:$(env_get HTTP_PORT 80)/api/instance" 2>/dev/null | grep -q '"setupComplete":true' || return 0
  rm -f -- "$(login_message_file)"
}
# sudo kept fresh in the background while this runs (0.9.18), once it has been given: sudo's cache lasts 15 minutes,
# and an image build takes about as long, so what needs sudo at the end needs no password then. Stopped at exit (the
# caller's EXIT trap calls stop_keeping_sudo).
SUDO_KEEPER=
keep_sudo() {
  [ -z "$SUDO_KEEPER" ] || return 0
  ( while sleep 60; do kill -0 "$$" 2>/dev/null || exit 0; sudo -n -v 2>/dev/null || exit 0; done ) > /dev/null 2>&1 < /dev/null &
  SUDO_KEEPER=$!
}
stop_keeping_sudo() { [ -z "$SUDO_KEEPER" ] || kill "$SUDO_KEEPER" 2>/dev/null || true; }

# Run as root: itself when it is root, otherwise through sudo (which asks for your password).
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

# ---- What the host helper and deploy/slandr report hand back (0.9.18; here since 0.10.0, K9): cleaned of secrets.

# deploy/.env's settings that aren't secret, left in what the helper and deploy/slandr report hand back (every other value of 8 characters or more is
# taken out wherever it shows); a new setting is treated as a secret until it's named here
PUBLIC_SETTINGS='PUBLIC_URL DOMAIN MOVED_FROM DOMAIN_TEST_SUFFIX TURN TURN_DOMAIN COMPOSE_PROFILES COMPOSE_PROJECT_NAME HTTP_BIND HTTP_PORT HOST_HELPER
  STORAGE_DRIVER POSTGRES_USER POSTGRES_DB POSTGRES_APP_USER SLANDR_REGISTRY SLANDR_BUILD LOG_MAX_SIZE LOG_MAX_FILE RATE_LIMITS API_REQUESTS_PER_ADDRESS SOCKET_CONNECTS_PER_MINUTE SOCKETS_PER_ADDRESS SIGN_UP_CHECK_PROVIDER REAL_IP_FROM OIDC_PRIVATE_ISSUERS BETTER_AUTH_ROTATED_AT SLANDR_INSTALL
  LIVEKIT_URL LIVEKIT_HOST LIVEKIT_CSP LIVEKIT_BIND LIVEKIT_UDP_PORT LIVEKIT_PORT_RANGE_START LIVEKIT_PORT_RANGE_END
  LIVEKIT_TURN_DENY LIVEKIT_TURN_PEER LIVEKIT_PROXY_TRUSTED
  SERVER_MEMORY MALLOC_ARENA_MAX VIPS_CONCURRENCY LIVEKIT_MEMORY LIVEKIT_GOMEMLIMIT CALL_PEOPLE_PER_SERVER CALL_CAMERAS_PER_SERVER CALL_SCREENS_PER_SERVER CALL_PEOPLE
  CALL_CAMERAS CALL_SCREENS CALL_TALKING CALL_CHANNEL_PEOPLE CALL_SIZED_CORES CAMERA_QUALITY SCREEN_QUALITY VOICE_QUALITY MINIO_ENDPOINT MINIO_PORT MINIO_USE_SSL
  MINIO_BUCKET'

# Every value in deploy/.env of 8 characters or more (but the public settings above), replaced as written; then
# tokens wherever they show (Bearer and Basic, JWTs, Better Auth's cookies and Slandr's device pass, token=, password=, TURN's credential= and
# the like, a bot's token, an Anthropic key and other services' keys by their shapes as the shared rules have them
# (packages/shared/src/logScrub.ts; a private key here to the line's end), query strings whole, a webhook's token, the codes in reset, invite, friend and verification links, a password inside an
# address, the values in Postgres's "Key (…)=(…)" errors and those it quotes back, what a failed query was given, an
# attachment's file name, what JSON.parse was given), email addresses, and control characters. An Authorization value
# keeps its scheme (Bearer, Basic, Bot) to read; one with none is taken whole, unless it starts with a B (sed has no
# look-ahead to tell "Bearer" from a value; the server's own cleaning, lib/logClean.ts, takes it again).
clean_secrets() {
  # (bytes, whatever the locale: a value's percent-encoded forms are its UTF-8 bytes')
  LC_ALL=C awk -v envfile=.env -v public="$PUBLIC_SETTINGS" '
    # The forms a value takes in a line, as the server has them (lib/logClean.ts, formsOf; 0.10.0 K9, fix round 1): as
    # written, inside a JSON string (a backslash, a quote, a control character escaped), URL-encoded, form-encoded (a
    # space as +), and each percent-encoded one with its hex in lower case too. Only forms of 8 characters or more.
    function json(v,   o, i, c) {
      o = ""
      for (i = 1; i <= length(v); i++) {
        c = substr(v, i, 1)
        if (c == "\\") o = o "\\\\"; else if (c == "\"") o = o "\\\""
        else if (c == "\n") o = o "\\n"; else if (c == "\t") o = o "\\t"; else if (c == "\r") o = o "\\r"
        else if (ord[c] < 32) o = o sprintf("\\u%04x", ord[c]); else o = o c
      }
      return o
    }
    function pct(v, form, lower,   o, i, c, keep) {
      o = ""; keep = form ? "[A-Za-z0-9*._-]" : "[A-Za-z0-9_.!~*\047()-]"
      for (i = 1; i <= length(v); i++) {
        c = substr(v, i, 1)
        if (c ~ keep) o = o c; else if (form && c == " ") o = o "+"; else o = o sprintf(lower ? "%%%02x" : "%%%02X", ord[c])
      }
      return o
    }
    function add(f) { if (length(f) >= 8 && !(f in seen)) { seen[f] = 1; secret[++m] = f } }
    BEGIN {
      for (i = 1; i < 256; i++) ord[sprintf("%c", i)] = i
      n = split(public, p, /[ \n]+/); for (i = 1; i <= n; i++) if (p[i] != "") pub[p[i]] = 1
      while ((getline line < envfile) > 0) {
        eq = index(line, "="); if (line ~ /^[ \t]*#/ || eq < 2) continue
        k = substr(line, 1, eq - 1); raw = substr(line, eq + 1); v = raw
        # As Compose reads it: inside matching quotes, or unquoted up to a " #" comment, trimmed
        q = substr(v, 1, 1)
        if ((q == "\"" || q == "\047") && (e = index(substr(v, 2), q)) > 0) v = substr(v, 2, e - 1)
        else { if (match(v, /[ \t]#/)) v = substr(v, 1, RSTART - 1); sub(/[ \t]+$/, "", v) }
        if (k in pub) continue
        if (length(v) >= 8) value[++nv] = v
        if (raw != v && length(raw) >= 8) value[++nv] = raw
        # The earlier root secrets (0.10.0, S97): each on its own too, wherever one shows without the others
        if (k == "BETTER_AUTH_PREVIOUS_SECRETS") { np = split(v, part, /[ \t]*,[ \t]*/); for (x = 1; x <= np; x++) if (length(part[x]) >= 8) value[++nv] = part[x] }
      }
      for (x = 1; x <= nv; x++) {
        v = value[x]
        add(v); add(json(v)); add(pct(v, 0, 0)); add(pct(v, 0, 1)); add(pct(v, 1, 0)); add(pct(v, 1, 1))
      }
      # Longest first, so one inside another leaves nothing of the longer showing
      for (x = 2; x <= m; x++) { f = secret[x]; for (y = x - 1; y >= 1 && length(secret[y]) < length(f); y--) secret[y + 1] = secret[y]; secret[y + 1] = f }
    }
    {
      for (i = 1; i <= m; i++) {
        out = ""; rest = $0
        while ((j = index(rest, secret[i])) > 0) { out = out substr(rest, 1, j - 1) "‹secret›"; rest = substr(rest, j + length(secret[i])) }
        $0 = out rest
      }
      print
    }' | sed -E -f <(cat <<'SED'
s/\x1b\[[0-9;?]*[A-Za-z]//g
s/[\x01-\x08\x0b-\x1f\x7f]//g
s/(authorization["']?[[:space:]]*[=:][[:space:]]*["']?)(Bot|Bearer|Basic)[[:space:]]+[^[:space:]"',;}]+/\1\2 ‹secret›/Ig
s/((Bearer|Basic)[[:space:]]+)[A-Za-z0-9._~+\/=-]{8,}/\1‹secret›/Ig
s/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/‹token›/g
s/\bslandr_[A-Za-z0-9_-]{20,}/‹token›/g
s/\bsk-ant-[A-Za-z0-9_-]{16,}/‹secret›/g
s/\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/‹token›/g
s/\b(AKIA|ASIA)[A-Z0-9]{16}\b/‹secret›/g
s/\b([sr]k_(live|test)|whsec)_[A-Za-z0-9]{16,}/‹secret›/g
s/\bdo[por]_v1_[a-f0-9]{32,}/‹token›/g
s/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/‹secret›/
s/(better-auth\.[A-Za-z_.]+=)[^;[:space:]"]+/\1‹secret›/g
s/(slandr\.known=)[^;[:space:]"]+/\1‹secret›/g
s#(://[^:/@[:space:]]*:)[^@[:space:]]+@#\1‹secret›@#g
s#(/api/webhooks/[^/[:space:]]+/)[^/?[:space:]"]+#\1‹secret›#g
s/\?[^[:space:]"'<>]*=[^[:space:]"'<>]*/?‹query›/g
s/(["']?(token|secret|password|passwd|api[_-]?key|apikey|(secret|private|access)[_-]?key|cookie|signature|credentials?)["']?[[:space:]]*[=:][[:space:]]*["']?)[^"'&[:space:],;}]+/\1‹secret›/Ig
s/(authorization["']?[[:space:]]*[=:][[:space:]]*["']?)([^Bb‹"'&[:space:],;}][^"'&[:space:],;}]*)/\1‹secret›/Ig
s#(/(invite|invites|i|links|reset-password|verify-email)/)[A-Za-z0-9_-]+#\1‹code›#g
s#(/api/attachments/[^/[:space:]?"]+/)[^/?[:space:]"]+#\1‹name›#g
s/(Key \([^)]*\)=\()[^)]*/\1‹value›/g
s/(params: ).*/\1‹values›/
s/(invalid input (syntax|value) for (type )?[[:alnum:]_ ]+: )"[^"]*"/\1‹value›/g
s/"([^"\\]|\\.)*"(\.\.\.)? is not valid JSON/"‹input›" is not valid JSON/g
s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/‹email›/g
SED
)
}

# …and for logs, addresses too: IPv4 to its /24, IPv6 to its /48 (0.10.0's Data item may settle on less).
clean_log() {
  clean_secrets | sed -E -f <(cat <<'SED'
s/\b([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})\.[0-9]{1,3}\b/\1.0\/24/g
s/\b([0-9a-fA-F]{1,4}):([0-9a-fA-F]{1,4}):([0-9a-fA-F]{0,4}):[0-9a-fA-F:]*[0-9a-fA-F]\b/\1:\2:\3::\/48/g
s/:::\/48/::\/48/g
SED
)
}

# Errors and warnings only: pino's level 40 and up, and the words the others use (nginx's [error], Postgres's ERROR:
# and FATAL:, LiveKit's WARN and ERROR, Caddy's "level":"error", cloudflared's ERR and WRN, Redis's warnings).
only_problems() {
  grep -aiE '"level":(4|5|6)0|"level":"(warn|warning|error|fatal|panic)"|\b(warn|warning|error|err|wrn|fatal|panic|crit|critical|alert|emerg|failed)\b' || true
}

# A service's log for the last day (0.9.18): its last 5,000 lines, each with Docker's time first. The web service's own
# errors are in a file in its container (0.9.19, docker/nginx/20-slandr-logs.sh), yesterday's and today's, read first:
# Docker's log has only nginx starting. Exits as docker compose logs does.
service_log() { # service
  if [ "$1" = web ]; then
    # Every file of the two days, early cuts too ("2026-10-25-031500.error.log", cut past the size cap): they sort
    # before the day's own, as they came
    # shellcheck disable=SC2016
    timeout 30 docker compose -f compose.yml exec -T web sh -c 'd=/var/log/nginx/slandr; cat "$d/$(date -u -d "@$(( $(date -u +%s) - 86400 ))" +%Y-%m-%d)"*.error.log "$d/$(date -u +%Y-%m-%d)"*.error.log "$d/error.log" 2>/dev/null' < /dev/null 2>/dev/null || true
  fi
  timeout 60 docker compose -f compose.yml logs --no-color --no-log-prefix --timestamps --since 24h --tail 5000 "$1" < /dev/null 2>&1
}
