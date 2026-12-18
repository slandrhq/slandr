#!/usr/bin/env bash
# Voice channels (LiveKit) on an installed Slandr.
#   deploy/voice.sh on       turn voice on: keys in deploy/.env, start LiveKit
#   deploy/voice.sh off      turn it off (voice channels stay, nobody can join)
#   deploy/voice.sh check    is it running, and can people reach it?
#   deploy/voice.sh turn on [name]   calls through strict networks, on port 443
#                                    (name: turn.<your domain> by default)
#   deploy/voice.sh turn off
#   deploy/voice.sh memory [size]    LiveKit's memory cap (1g by default), e.g. 2g
#   deploy/voice.sh elsewhere [wss://address]   use a LiveKit on another machine or
#                                    LiveKit Cloud (0.7.4): for homes that can't open
#                                    the voice ports; asks for its key and secret
#   deploy/voice.sh ports range [40000-49999]   a UDP port for each connection (0.9.0),
#                                    for more people in calls; the range must be open
#   deploy/voice.sh ports one        back to the one port, 7882 (the default)
#   deploy/voice.sh size             work out the call limits, video quality and
#                                    LiveKit's memory for this machine again (0.9.0)
#   deploy/voice.sh meter on|off     the video meter (0.10.0): off unless turned on, beside
#                                    this machine's LiveKit or one elsewhere. On, it takes down
#                                    video sent past the call's limits within seconds, at a
#                                    cost in CPU in every call (fewer camera places here) and,
#                                    elsewhere, in participants
source "$(dirname "$0")/lib.sh"
source ./sizing.sh   # lib.sh has moved into deploy/ by now; a relative $0 would miss

# The server's memory limit (0.10.2, lib.sh) and Docker's version (1.0.0), before anything below writes deploy/.env:
# each of these makes containers again (the server too, when deploy/.env changes), so a bad one ends it here with
# nothing changed
case ${1:-} in
  on|off|turn|ports|size|elsewhere|meter) server_memory_or_die ;;
  memory) [ -z "${2:-}" ] || server_memory_or_die ;;
esac
require_docker
require_env

profiles() { env_get COMPOSE_PROFILES; }
# A LiveKit elsewhere (0.7.4): its address for browsers is set.
elsewhere() { [ -n "$(env_get LIVEKIT_URL)" ]; }
voice_on() { [ -n "$(env_get LIVEKIT_API_SECRET)" ] && { [[ ",$(profiles)," == *,voice,* ]] || elsewhere; }; }
without_voice() { tr ',' '\n' <<< "$(profiles)" | grep -vx voice | paste -sd, -; }
# The video meter's own profile (0.10.0; beside this machine's LiveKit too)
without_meter() { tr ',' '\n' <<< "$(profiles)" | grep -vx meter | paste -sd, -; }
with_meter() { local p; p=$(profiles); [[ ",$p," == *,meter,* ]] || env_put COMPOSE_PROFILES "${p:+$p,}meter"; }
# Camera places for the video meter (0.10.0 K11): fewer with it on (`on` or `watch`) beside this machine's LiveKit
# (sizing.sh, meter_places: a fixed cut), put back with it off. Only the numbers the scripts set move (deploy/.env's
# CALL_CAMERAS_PER_SERVER and CALL_CAMERAS, which setup and deploy/voice.sh size write). deploy/.env keeps what they'd
# be without the meter (CALL_CAMERAS_WITHOUT_METER) and which of the instance's limits the scripts moved
# (CALL_CAMERAS_MOVED_FOR_METER). Only those go back with it off: a number an Admin set in Instance admin → Voice and
# video is left as it is, with what fits said, even one that equals the meter's. While CALL_CAMERAS_WITHOUT_METER is
# set, turning it on sends the instance's move again (moving nothing that's there already), so a move cut short (a
# failed start) is finished the next time; turning it off writes deploy/.env's numbers back only once the instance's
# have moved.
places_swap=() places_mode=
meter_places_env() { # on|off: deploy/.env's numbers, and the instance's to move (places_swap, KEY=from:to)
  places_swap=(); places_mode=$1
  local c a w moved
  c=$(env_get CALL_CAMERAS_PER_SERVER); a=$(env_get CALL_CAMERAS); w=$(env_get CALL_CAMERAS_WITHOUT_METER)
  [[ $c =~ ^[0-9]+$ && $a =~ ^[0-9]+$ ]] || return 0
  if [ "$1" = on ]; then
    if [[ $w =~ ^([0-9]+),([0-9]+)$ ]]; then
      places_swap=("CALL_CAMERAS_PER_SERVER=${BASH_REMATCH[1]}:$c" "CALL_CAMERAS=${BASH_REMATCH[2]}:$a")
      return 0
    fi
    local mc ma; read -r mc ma <<< "$(meter_places "$c" "$a")"
    env_put CALL_CAMERAS_WITHOUT_METER "$c,$a"; env_drop CALL_CAMERAS_MOVED_FOR_METER
    places_swap=("CALL_CAMERAS_PER_SERVER=$c:$mc" "CALL_CAMERAS=$a:$ma")
    env_put CALL_CAMERAS_PER_SERVER "$mc"; env_put CALL_CAMERAS "$ma"
  else
    [[ $w =~ ^([0-9]+),([0-9]+)$ ]] || { env_drop CALL_CAMERAS_WITHOUT_METER; env_drop CALL_CAMERAS_MOVED_FOR_METER; return 0; }
    moved=",$(env_get CALL_CAMERAS_MOVED_FOR_METER),"
    # One the scripts moved goes back; any other is only asked about (from and to the same, which moves nothing)
    if [[ $moved == *,CALL_CAMERAS_PER_SERVER,* ]]; then places_swap+=("CALL_CAMERAS_PER_SERVER=$c:${BASH_REMATCH[1]}")
    else places_swap+=("CALL_CAMERAS_PER_SERVER=${BASH_REMATCH[1]}:${BASH_REMATCH[1]}"); fi
    if [[ $moved == *,CALL_CAMERAS,* ]]; then places_swap+=("CALL_CAMERAS=$a:${BASH_REMATCH[2]}")
    else places_swap+=("CALL_CAMERAS=${BASH_REMATCH[2]}:${BASH_REMATCH[2]}"); fi
  fi
}
meter_places_apply() { # with the server running: the instance's places moved (meter_places_env's), or what fits said
  [ ${#places_swap[@]} -gt 0 ] || return 0
  local out key how n want from label sw moved
  if ! out=$(compose exec -T server node dist/scripts/call-sizes.js --swap "${places_swap[@]}" 2>&1); then
    say "! The instance's camera places weren't changed: $out"
    [ "$places_mode" = on ] && say "  deploy/voice.sh meter on tries again."
    return 0
  fi
  moved=$(env_get CALL_CAMERAS_MOVED_FOR_METER)
  while read -r key how n; do
    for sw in "${places_swap[@]}"; do [ "${sw%%=*}" = "$key" ] && { from=${sw#*=}; want=${from#*:}; from=${from%:*}; }; done
    case $key in CALL_CAMERAS_PER_SERVER) label="in one server's calls" ;; *) label="on the whole instance" ;; esac
    case $how in
      set)
        say "Cameras $label: $n (from $from)."
        [ "$places_mode" = on ] && [[ ,$moved, != *,$key,* ]] && moved=${moved:+$moved,}$key ;;
      already) [ "$places_mode" = off ] || say "Cameras $label: $n, as they were." ;;
      *) say "! Cameras $label: $n, set by hand in Control panel → Voice and video, so left as it is; with the video meter $places_mode, about $want fit this machine." ;;
    esac
  done <<< "$out"
  if [ "$places_mode" = on ]; then
    [ -z "$moved" ] || env_put CALL_CAMERAS_MOVED_FOR_METER "$moved"
  else
    env_put CALL_CAMERAS_PER_SERVER "${places_swap[0]##*:}"; env_put CALL_CAMERAS "${places_swap[1]##*:}"
    env_drop CALL_CAMERAS_WITHOUT_METER; env_drop CALL_CAMERAS_MOVED_FOR_METER
  fi
}

not_elsewhere() { ! elsewhere || die "Voice uses a LiveKit elsewhere ($(env_get LIVEKIT_URL)); that's set up there."; }
clear_elsewhere() { env_put LIVEKIT_URL ""; env_put LIVEKIT_HOST ""; env_put LIVEKIT_CSP ""; }
caddy_on() { [[ ",$(profiles)," == *,caddy,* ]]; }
turn_on() { [ "$(env_get TURN false)" = true ] && [ -n "$(env_get TURN_DOMAIN)" ]; }
# A range of UDP ports (0.9.0): LIVEKIT_UDP_PORT empty, the range set.
range_on() { grep -qE '^LIVEKIT_UDP_PORT=$' .env 2>/dev/null; }
range_words() { printf 'UDP %s-%s' "$(env_get LIVEKIT_PORT_RANGE_START 40000)" "$(env_get LIVEKIT_PORT_RANGE_END 49999)"; }
udp_words() { if range_on; then range_words; else printf 'UDP 7882'; fi; }
ufw_udp() { if range_on; then printf '%s:%s/udp' "$(env_get LIVEKIT_PORT_RANGE_START 40000)" "$(env_get LIVEKIT_PORT_RANGE_END 49999)"; else printf '7882/udp'; fi; }

turn_help() {
  say "Calls through strict networks (TURN) need a second name for this machine."
  say "Add a DNS record like the one for $(site_domain):"
  say "  $1  A  $(ipv4_of "$(site_domain)")"
  say "With Cloudflare, set it to DNS only (the grey cloud): its proxy carries only websites."
}

# TURN on port 443: the name points here, and a TLS handshake with it gets
# a valid certificate (Caddy's, for that name) through to LiveKit.
check_turn() {
  local name ip site_ip
  name=$(env_get TURN_DOMAIN)
  ip=$(ipv4_of "$name"); site_ip=$(ipv4_of "$(site_domain)")
  if [ -z "$ip" ]; then
    say "✗ $name doesn't resolve yet."; turn_help "$name"; return 1
  elif [ -n "$site_ip" ] && [ "$ip" != "$site_ip" ]; then
    say "? $name points at $ip, but $(site_domain) at $site_ip. Both should be this machine."
  fi
  if ! command -v openssl >/dev/null; then
    say "? openssl isn't installed, so TURN on 443 can't be tried from here."; return 0
  fi
  if openssl s_client -connect "$ip:443" -servername "$name" -verify_return_error </dev/null >/dev/null 2>&1; then
    say "✓ $name answers on port 443 with a valid certificate (calls through strict networks)."
  else
    say "✗ $name on port 443 has no valid certificate yet. Caddy gets one within a minute"
    say "  of the name pointing here; its log: docker compose -f deploy/compose.yml logs caddy"
    return 1
  fi
}

# Whom TURN on 443 relays to (0.10.0, lib.sh): this machine's addresses as its name and LiveKit's STUN servers gave
# them at the last start. Changed since (a home's address, a move to another machine), it relays only to the old ones,
# so calls through 443 fail until a start writes the new ones; never written, it relays to nobody. The name pointing at
# one address while LiveKit finds this machine at another (a Reserved IP) is said too: both are allowed, but a check
# by hand of the name alone would miss the second. So is the name answering here with this machine's LAN address
# (split-horizon DNS), and a STUN answer that isn't this machine's (stun_refused). And what else at those addresses a
# relay reaches.
check_turn_relay() {
  local name ip node peers lan others='' a o turn_found='' turn_src='' turn_why=''
  name=$(env_get TURN_DOMAIN); node=$(env_get LIVEKIT_TURN_PEER); lan=$(split_horizon "$name" || true)
  if [ -z "$node" ] && [ -n "$lan" ]; then
    say "! TURN on 443 relays nothing: $name points at $lan here, this machine's address on its own network (split-horizon DNS), and STUN found no public address for this machine when Slandr last started. Once STUN answers here: deploy/update.sh --no-pull"
    return 0
  elif [ -z "$node" ]; then
    say "! TURN on 443 relays nothing: $name didn't point at this machine when Slandr last started. Once it does: deploy/update.sh --no-pull"
    return 0
  fi
  turn_stun "$lan"; peers=$(turn_peers "$name" "$turn_found" "$turn_src"); ip=${peers%%,*}
  [ -z "$turn_why" ] || say "! $turn_why: with split-horizon DNS ($name points at $lan here) an address counts only when two of them give it, so this check can't tell whether ${node//,/ and } is still this machine's."
  for a in ${peers//,/ }; do
    [[ ,$node, == *,$a,* ]] || { say "! TURN on 443's address changed: ${node//,/ and } to $a. Run deploy/update.sh --no-pull"; break; }
  done
  # (a line saying TURN on 443 allows the address only when it's one written at the last start: else the change line
  # above has said it isn't)
  if [ -z "$lan" ] && [ -n "$turn_found" ] && [ "$ip" != "$turn_found" ] && [[ ,$peers, == *,$turn_found,* ]] && [[ ,$node, == *,$turn_found,* ]]; then
    say "! $name points at $ip, but LiveKit finds this machine at $turn_found (a Reserved or floating IP, or a second address): calls through 443 are relayed to $turn_found, which TURN on 443 allows as well as $ip."
  fi
  if [ -n "$lan" ] && [ -n "$turn_found" ] && [[ ,$node, == *,$turn_found,* ]]; then
    say "$name points at $lan here, this machine's address on its own network (split-horizon DNS): calls through 443 are relayed to $turn_found, this machine's public address as STUN finds it, which TURN on 443 allows."
  fi
  [ -z "$turn_found" ] || [ -z "$peers" ] || [[ ,$peers, == *,$turn_found,* ]] || stun_refused "$name" "$turn_found" "$peers"
  for a in ${node//,/ }; do
    for o in $(udp_open_besides_livekit "$a" | tr -d ' ' | tr , ' '); do [[ ,$others, == *,$o,* ]] || others+="${others:+,}$o"; done
  done
  [[ $node == *,* ]] && a=addresses || a=address
  [ -z "$others" ] || say "! TURN on 443 relays to this machine's own $a (${node//,/ and }), so past its firewall to the other UDP ports open there: ${others//,/, }."
}

memory() {
  local size=${1:-} mib id used
  if [ -z "$size" ]; then
    say "LiveKit may use up to $(env_get LIVEKIT_MEMORY 1g); it starts cleaning up at $(env_get LIVEKIT_GOMEMLIMIT 870MiB)."
    id=$(compose ps -q livekit 2>/dev/null || true)
    used=$([ -n "$id" ] && docker stats --no-stream --format '{{.MemUsage}}' "$id" 2>/dev/null | cat || true)
    [ -z "$used" ] || say "In use now: ${used%% /*}."
    say "A call takes about 5 MB per person in it. Change the cap with: deploy/voice.sh memory <size> (for example 2g)"
    return
  fi
  # (mib_of: lib.sh, shared with the server's SERVER_MEMORY since 0.10.2)
  mib=$(mib_of "$size")
  [ -n "$mib" ] || die "Not a size: $size (use m or g, for example 768m or 2g)"
  [ "$mib" -ge 256 ] || die "LiveKit needs at least 256m."
  env_put LIVEKIT_MEMORY "$size"
  env_put LIVEKIT_GOMEMLIMIT "$((mib * 85 / 100))MiB"
  if voice_on; then
    say "Restarting LiveKit with up to $size (calls in progress end; people rejoin with one click)…"
    compose up -d --wait livekit
  fi
  say "LiveKit may now use up to $size; it starts cleaning up at $((mib * 85 / 100))MiB."
}

ports_help() {
  say "Voice needs these ports reaching this machine from the internet:"
  if range_on; then say "  $(range_words)  the audio (a port for each connection)"
  else say "  UDP 7882  the audio"; fi
  say "  TCP 7881  the audio, for networks that block UDP"
  say "  UDP $(env_get LIVEKIT_TURN_UDP_PORT 3478)  this machine's STUN server for browsers in calls (optional: better open; calls connect without)"
  say "At home, forward them in your router to this machine, as for 80 and 443."
  case $(ufw_state) in
    on) say "This machine's firewall (ufw) is on: sudo ufw allow 7881/tcp && sudo ufw allow $(ufw_udp) && sudo ufw allow $(env_get LIVEKIT_TURN_UDP_PORT 3478)/udp" ;;
    unknown) say "If this machine's firewall (ufw) is on: sudo ufw allow 7881/tcp && sudo ufw allow $(ufw_udp) && sudo ufw allow $(env_get LIVEKIT_TURN_UDP_PORT 3478)/udp" ;;
  esac
  say "A VPS provider's own firewall (a cloud firewall or security group) needs them too."
}

# Switch between one UDP port and a range (0.9.0).
ports() {
  local mode=${1:-} range=${2:-} start end
  not_elsewhere
  case $mode in
    range)
      range=${range:-$(env_get LIVEKIT_PORT_RANGE_START 40000)-$(env_get LIVEKIT_PORT_RANGE_END 49999)}
      [[ $range =~ ^([0-9]+)-([0-9]+)$ ]] || die "A range like 40000-49999."
      start=${BASH_REMATCH[1]}; end=${BASH_REMATCH[2]}
      [ "$start" -ge 1024 ] && [ "$end" -le 65535 ] && [ $((end - start)) -ge 999 ] || die "The range must lie between 1024 and 65535 and hold at least 1,000 ports."
      env_put LIVEKIT_UDP_PORT ""
      env_put LIVEKIT_PORT_RANGE_START "$start"
      env_put LIVEKIT_PORT_RANGE_END "$end"
      say "Calls take a UDP port each, from $start to $end (one socket per connection"
      say "carries more people; see docs/self-hosting/voice.md). The whole range must"
      say "reach this machine: open it in the firewall, or forward it at home."
      ;;
    one)
      env_put LIVEKIT_UDP_PORT 7882
      say "Calls go through one UDP port, 7882."
      ;;
    *) say "Usage: deploy/voice.sh ports range [start-end] | one"; exit 1 ;;
  esac
  if voice_on; then
    say "Restarting LiveKit (calls in progress end; people rejoin with one click)…"
    compose up -d --wait livekit
  fi
  say ""
  [ "$mode" = range ] && { queue_set; say ""; }
  ports_help
}

# Work out the call sizes for this machine again (0.9.0) and apply them.
size() {
  say "Sizing calls to this machine: $(machine_words)."
  say ""
  gather_upload
  # With the video meter on, camera places are fewer (0.10.0, sizing.sh)
  size_meter=; meter_on && size_meter=1
  propose_size
  say ""
  show_size
  confirm_size
  while IFS='=' read -r k v; do env_put "$k" "$v"; done < <(size_env_lines)
  # The instance's camera places are the scripts' from here (put on it below), so they go back with the meter off
  if [ -n "$size_meter" ]; then env_put CALL_CAMERAS_MOVED_FOR_METER CALL_CAMERAS_PER_SERVER,CALL_CAMERAS
  else env_drop CALL_CAMERAS_WITHOUT_METER; env_drop CALL_CAMERAS_MOVED_FOR_METER; fi
  if ! voice_on; then say "Written to deploy/.env; they apply when voice is on (deploy/voice.sh on)."; return; fi
  say "Applying…"
  # Slandr's networks as this version has them first (1.0.0, lib.sh's recreate_network): a checkout of 1.0.0 not yet
  # started finds Postgres and Redis's made before, and Compose 2.33 stops at one that differs, leaving them stopped
  recreate_network
  compose up -d --wait server livekit
  if out=$(compose exec -T server node dist/scripts/call-sizes.js 2>&1); then
    say "✓ The instance's call limits and video quality are set ($out)."
    say "  Admins can change them any time in Control panel → Voice and video."
    [ -n "$size_meter" ] || { say ""; meter_advice; }
  else
    say "✗ Couldn't apply them to the instance: $out"
  fi
}

# A LiveKit elsewhere: this machine reaches its API, and it knows where to send webhooks.
check_elsewhere() {
  local host code
  host=$(env_get LIVEKIT_HOST)
  say "Voice uses a LiveKit elsewhere: $(env_get LIVEKIT_URL)"
  code=$(curl -s -m 8 -o /dev/null -w '%{http_code}' "$host" 2>/dev/null || true)
  if [ -n "$code" ] && [ "$code" != 000 ]; then
    say "✓ This machine reaches it at $host."
  else
    say "✗ $host doesn't answer from this machine."; return 1
  fi
  say "  Its webhooks must go to $(env_get PUBLIC_URL)/api/voice/webhook, or nobody shows as"
  say "  in a call. To be sure: join a voice channel and see yourself listed under it."
}

check() {
  local ok=1 port domain ip
  if ! voice_on; then say "Voice is off. Turn it on with: deploy/voice.sh on"; return 1; fi
  if elsewhere; then check_elsewhere; return; fi
  local lk_up=1
  if compose ps --status running --services 2>/dev/null | grep -qx livekit; then
    say "✓ LiveKit is running."
  else
    say "✗ LiveKit isn't running. Its log: docker compose -f deploy/compose.yml logs livekit"; ok=; lk_up=
  fi
  port=$(env_get HTTP_PORT 80)
  if [ "$(curl -s -m 5 "http://127.0.0.1:$port/livekit/" 2>/dev/null)" = OK ]; then
    say "✓ The app reaches LiveKit at /livekit."
  else
    say "✗ /livekit doesn't answer through the web container (port $port)."
    # On the host network (0.9.0), LiveKit listens where Docker's bridge says.
    if [ -z "$lk_up" ]; then
      say "  LiveKit isn't running (above), so there's nothing to answer."
    elif [ "$(env_get LIVEKIT_BIND)" != "$(host_gateway)" ]; then
      say "  LIVEKIT_BIND in deploy/.env is $(env_get LIVEKIT_BIND), but Docker's bridge is at $(host_gateway):"
      say "  deploy/voice.sh on puts it right."
    elif [ "$(ufw_state)" != off ] && [ "$(ufw_state)" != none ]; then
      say "  A firewall on this machine (ufw) blocks the containers' way to it unless allowed:"
      say "  $(ufw_rule_for_livekit)"
    else
      say "  Is the web container running? deploy/slandr logs web and deploy/slandr logs livekit say more."
    fi
    ok=
  fi
  if range_on; then
    if [ "$(queue_now)" -ge 10000 ] 2>/dev/null; then say "✓ The network queue holds $(queue_now) packets (a port for each connection, $(range_words))."
    else say "? The network queue holds $(queue_now) packets; with a port for each connection it should hold 10,000."; queue_help; fi
  fi
  domain=$(env_get PUBLIC_URL); domain=${domain#https://}; domain=${domain%%/*}
  ip=$(getent ahostsv4 "$domain" 2>/dev/null | awk 'NR==1 { print $1 }' || true)
  if [ -z "$ip" ]; then
    say "? $domain doesn't resolve here, so the ports can't be tried."
  elif timeout 5 bash -c "exec 3<>/dev/tcp/$ip/7881" 2>/dev/null; then
    say "✓ TCP 7881 answers at $ip ($domain)."
  else
    say "? TCP 7881 didn't answer at $ip. At home this can just mean your router doesn't"
    say "  loop back to itself; try from another network. Otherwise, open the ports:"
    ok=
  fi
  # LiveKit's STUN server for calls (0.9.19): another program on its port stops LiveKit starting
  local turn; turn=$(env_get LIVEKIT_TURN_UDP_PORT 3478)
  if [ -z "$lk_up" ] && udp_port_taken "$turn"; then
    say "✗ UDP $turn, LiveKit's STUN server for calls, is taken by another program (coturn, Nextcloud Talk, a UniFi controller?):"
    say "  set LIVEKIT_TURN_UDP_PORT in deploy/.env to a free UDP port, then deploy/update.sh --no-pull."
    ok=
  fi
  say "  $(udp_words) can't be tried from this machine. To be sure: join a voice channel"
  say "  from a phone on mobile data. \"Couldn't connect to voice\" means the ports aren't open."
  [ -n "$ok" ] || { say ""; ports_help; }
  if turn_on; then say ""; check_turn || ok=; check_turn_relay
  elif caddy_on; then say ""; say "Calls through strict networks (TURN on 443) are off. Turn them on: deploy/voice.sh turn on"
  fi
  [ -n "$ok" ]
}

case ${1:-} in
  on)
    if elsewhere; then
      say "Voice used a LiveKit elsewhere; it runs on this machine from now on."
      clear_elsewhere
      env_put LIVEKIT_API_KEY slandr; env_put LIVEKIT_API_SECRET "$(secret)"
    elif voice_on; then say "Voice is already on."; check; exit; fi
    [ -n "$(env_get LIVEKIT_API_SECRET)" ] || { env_put LIVEKIT_API_KEY slandr; env_put LIVEKIT_API_SECRET "$(secret)"; }
    # On the host network (0.9.0): where the containers reach it, and the
    # firewall rule that lets them.
    env_put LIVEKIT_BIND "$(host_gateway)"
    grep -qE '^LIVEKIT_UDP_PORT=' .env || env_put LIVEKIT_UDP_PORT 7882
    # Whom its TURN relays to and believes (0.10.0, lib.sh), before the firewall rule from that network
    ensure_turn_relay
    livekit_trusts_network
    ensure_host_addresses
    livekit_firewall ask
    current=$(profiles)
    [[ ",$current," == *,voice,* ]] || env_put COMPOSE_PROFILES "${current:+$current,}voice"
    # The video meter as it was (from elsewhere, or before voice off): on (or watch), it's started again with voice
    # (its own profile, lib.sh ensure_meter_env), and beside this machine's LiveKit the camera places make room for it
    ensure_meter_env
    places_swap=(); meter_on && meter_places_env on
    say "Turning voice on…"
    recreate_network
    compose up -d --wait --remove-orphans
    meter_places_apply
    # LiveKit takes a moment to answer after it starts.
    port=$(env_get HTTP_PORT 80)
    for _ in $(seq 20); do [ "$(curl -s -m 2 "http://127.0.0.1:$port/livekit/" || true)" = OK ] && break; sleep 1; done
    say ""
    ports_help
    say ""
    check || true
    ;;
  off)
    env_put COMPOSE_PROFILES "$(without_voice)"
    env_put COMPOSE_PROFILES "$(without_meter)"
    clear_elsewhere
    env_put LIVEKIT_API_KEY ""
    env_put LIVEKIT_API_SECRET ""
    compose rm -sf livekit meter >/dev/null 2>&1 || true
    recreate_network
    compose up -d --wait --remove-orphans
    say "Voice is off. Voice channels stay; nobody can join them until it's on again."
    ;;
  check)
    check
    ;;
  turn)
    case ${2:-} in
      on)
        voice_on || die "Turn voice on first: deploy/voice.sh on"
        not_elsewhere
        caddy_on || die "TURN on port 443 goes through Caddy. With a tunnel or your own proxy, set up TURN there (see the guide)."
        name=${3:-turn.$(site_domain)}
        [[ $name =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && $name == *.* ]] || die "Not a domain name: $name"
        [ -n "$(ipv4_of "$name")" ] || { turn_help "$name"; say ""; say "Turning it on anyway. Once the name points here: deploy/update.sh --no-pull"; }
        env_put TURN true
        env_put TURN_DOMAIN "$name"
        say "Turning on calls through strict networks, as $name…"
        start_slandr --remove-orphans
        livekit_firewall_follows
        # Caddy asks Let's Encrypt for the name's certificate as it starts.
        for _ in $(seq 60); do check_turn >/dev/null 2>&1 && break; sleep 2; done
        check_turn || true
        ;;
      off)
        env_put TURN false
        # LiveKit's TURN on 443 listens while it has a name (compose.yml); on UDP it stays, as the browsers' STUN (0.9.19)
        env_put TURN_DOMAIN ''
        # Its relay closed again: to nobody (0.10.0, lib.sh)
        ensure_turn_relay
        ensure_host_addresses
        recreate_network
        compose up -d --wait --remove-orphans
        say "Calls through strict networks are off. Calls still work over UDP 7882 and TCP 7881."
        ;;
      *) say "Usage: deploy/voice.sh turn on [name] | off"; exit 1 ;;
    esac
    ;;
  memory)
    not_elsewhere
    memory "${2:-}"
    ;;
  ports)
    ports "${2:-}" "${3:-}"
    ;;
  size)
    not_elsewhere
    size
    ;;
  elsewhere)
    url=${2:-}
    if [ -z "$url" ]; then
      say "A LiveKit on another machine (with the voice ports open) or LiveKit Cloud"
      say "(livekit.io) carries the calls, so this machine needs no voice ports."
      read -r -p "Its address for browsers (wss://…): " url
    fi
    [[ $url =~ ^wss://([A-Za-z0-9.-]+(:[0-9]+)?)/?$ ]] || die "Not a LiveKit address: $url (it looks like wss://example.livekit.cloud)"
    host=${BASH_REMATCH[1]}
    read -r -p "Its API key: " key
    read -r -s -p "Its API secret (hidden): " secret_in; say ""
    [ -n "$key" ] || die "The API key is needed."
    [ ${#secret_in} -ge 32 ] || die "That secret is too short: LiveKit's are at least 32 characters."
    # On beside this machine's LiveKit (not already elsewhere), the video meter is turned off as voice moves (below)
    meter_was_on=; [[ ",$(profiles)," == *,voice,* ]] && meter_on && meter_was_on=1
    env_put LIVEKIT_URL "wss://$host"
    env_put LIVEKIT_HOST "https://$host"
    env_put LIVEKIT_CSP "wss://$host https://$host"
    env_put LIVEKIT_API_KEY "$key"
    env_put LIVEKIT_API_SECRET "$secret_in"
    # This machine's LiveKit (and its TURN on 443) isn't needed now.
    env_put COMPOSE_PROFILES "$(without_voice)"
    env_put TURN false
    # The video meter is off with a LiveKit elsewhere unless turned on there (0.10.0): there it would be three
    # participants in each call of two or more, billed as anyone's, and each watched camera would send every layer. On
    # beside this machine's LiveKit, it's turned off as voice moves, with the camera places it took put back.
    if [ -n "$meter_was_on" ]; then env_put VIDEO_METER off; env_put COMPOSE_PROFILES "$(without_meter)"; fi
    meter_places_env off
    compose rm -sf livekit >/dev/null 2>&1 || true
    meter_on || compose rm -sf meter >/dev/null 2>&1 || true
    say "Restarting with voice through $host…"
    recreate_network
    compose up -d --wait --remove-orphans
    say ""
    say "One more step, at the LiveKit: send its webhooks to"
    say "  $(env_get PUBLIC_URL)/api/voice/webhook"
    say "(LiveKit Cloud: Settings → Webhooks, with this API key. Your own: webhook.urls in its config.)"
    say ""
    meter_places_apply
    if meter_on; then say "The video meter is on there, as it was."
    else say "The video meter is off$([ -n "$meter_was_on" ] && printf ' (it was on beside this machine'"'"'s LiveKit)'); deploy/voice.sh meter on turns it on there (what it costs: docs/self-hosting/voice.md)."; fi
    check || true
    ;;
  meter)
    case ${2:-} in
      on)
        voice_on || die "Voice is off: turn it on first (deploy/voice.sh on, or elsewhere)."
        env_put VIDEO_METER on
        if elsewhere; then
          say "With a LiveKit elsewhere, the meter is three hidden participants in each call of two or more,"
          say "billed as anyone's there (LiveKit Cloud counts participant minutes), and each camera it watches"
          say "sends every layer (about 770 kbit/s more from each in a call of two). It reaches $(env_get LIVEKIT_URL)."
        else
          say "The video meter takes down video sent past the call's limits within seconds. It costs CPU in every call it's"
          say "in (about a third of a core in 25 calls with video, measured on a Small VPS), so camera places are fewer."
          meter_places_env on
        fi
        with_meter
        recreate_network
        compose up -d --wait --remove-orphans
        meter_places_apply
        say "The video meter is on."
        ;;
      off)
        env_put VIDEO_METER off
        env_put COMPOSE_PROFILES "$(without_meter)"
        meter_places_env off
        compose rm -sf meter >/dev/null 2>&1 || true
        recreate_network
        compose up -d --wait --remove-orphans
        meter_places_apply
        say "The video meter is off: what calls' video really sends isn't checked; their claims still are."
        ;;
      *) die "Usage: deploy/voice.sh meter on | off" ;;
    esac
    ;;
  *)
    say "Usage: deploy/voice.sh on | off | check | turn on [name] | turn off | memory [size] | elsewhere [wss://address] | ports range [start-end] | ports one | size | meter on|off"
    exit 1
    ;;
esac
