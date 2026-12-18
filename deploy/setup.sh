#!/usr/bin/env bash
# Sets up Slandr on this machine: the domain, how HTTPS is handled, whether
# voice is on and the nightly backup, then writes deploy/.env with fresh
# secrets, starts it and prints the first-run setup code.
#   deploy/setup.sh                       asks what it needs to know
#   deploy/setup.sh --yes --domain chat.example.com    asks nothing (0.9.18)
#   deploy/setup.sh --help                every answer as a flag or a setting
# Every check of a value below is by bytes, whatever this machine's language: a pattern's ranges then mean ASCII only
export LC_ALL=C
# The arguments as given, for get.sh when it's asked to install Docker first (0.9.19)
setup_args=("$@")
source "$(dirname "$0")/lib.sh"
source ./sizing.sh   # lib.sh has moved into deploy/ by now; a relative $0 would miss

usage() {
  cat <<'EOF'
deploy/setup.sh [options]

Sets up Slandr on this machine and starts it. Every answer can be given as an
option or as a setting in the environment (the option wins). At a keyboard,
setup asks only what wasn't given; with --yes, or with no keyboard (a script,
cloud-init, CI), it asks nothing, takes the default for what has one, and stops
with a message when an answer it needs is missing. Without Docker, at a keyboard,
it offers to install it (deploy/get.sh --ask, then setup carries on).

  --yes, -y                 ask nothing                          SLANDR_YES=1
  --domain NAME             the address people open (needed)     SLANDR_DOMAIN
  --https caddy|tunnel|outside                                    SLANDR_HTTPS
                            caddy: Caddy here gets certificates (ports 80 and
                            443 open; the default); tunnel: a Cloudflare Tunnel
                            here; outside: a proxy or tunnel you run forwards
                            plain HTTP to a port here
  --tunnel-token TOKEN      the Cloudflare Tunnel's token (needed with tunnel)
                                                                  SLANDR_TUNNEL_TOKEN
  --http-port PORT          outside: the port it forwards to (8080)
                                                                  SLANDR_HTTP_PORT
  --proxy here|elsewhere    outside: is that proxy on this machine? (here)
                                                                  SLANDR_PROXY
  --proxy-from ADDRESS      elsewhere: the address (or range) it connects
                            from, the only one whose X-Forwarded-For is
                            believed (any private address if not given)
                                                                  SLANDR_PROXY_FROM
  --voice here|elsewhere|off
                            voice channels: LiveKit here (the default with
                            caddy), a LiveKit elsewhere, or off (the default
                            behind a tunnel or proxy)              SLANDR_VOICE
  --livekit-url wss://…     elsewhere: its address for browsers   SLANDR_LIVEKIT_URL
  --livekit-key KEY         elsewhere: its API key                SLANDR_LIVEKIT_KEY
  --livekit-secret SECRET   elsewhere: its API secret             SLANDR_LIVEKIT_SECRET
  --upload measure|MBIT     voice here: the upload speed calls are sized to,
                            measured with Cloudflare's speed test (the default)
                            or given in Mbit/s                    SLANDR_UPLOAD
  --udp one|range           voice here: UDP 7882 for every call (the default),
                            or a port for each connection from 40000-49999
                                                                  SLANDR_UDP
  --turn [on|off]           calls through strict networks on port 443, as
                            turn.<domain> (caddy and voice here; on by default
                            when that name already points here)   SLANDR_TURN
  --backup on|off           the nightly backup at 3:15, in the backup service
                            (on)                                  SLANDR_BACKUP
  --helper on|off           the host helper, for the Control panel's updates and
                            restarts (on where it can be installed without a
                            question; asked at a keyboard)        SLANDR_HELPER
  --no-start                write deploy/.env, start nothing      SLANDR_NO_START=1
  (a setting only)          never: use the images on this machine SLANDR_BUILD
                            (a 1-Click image's) or download them,
                            never build them here; always: build
  --help, -h                this

Secrets on the command line can be seen by other users of the machine (ps): give
the tunnel's token and LiveKit's secret as settings instead.
EOF
}

# ---- The answers given: settings first, options over them (0.9.18)
flag() { case ${1:-} in ''|0|no|off|false) ;; *) printf 1 ;; esac; }
yes=$(flag "${SLANDR_YES:-}")
no_start=$(flag "${SLANDR_NO_START:-}")
domain=${SLANDR_DOMAIN:-}
https=${SLANDR_HTTPS:-}
tunnel_token=${SLANDR_TUNNEL_TOKEN:-}
http_port=${SLANDR_HTTP_PORT:-}
proxy=${SLANDR_PROXY:-}
proxy_from=${SLANDR_PROXY_FROM:-}
voice_in=${SLANDR_VOICE:-}
lk_url_in=${SLANDR_LIVEKIT_URL:-}
lk_key=${SLANDR_LIVEKIT_KEY:-}
lk_secret=${SLANDR_LIVEKIT_SECRET:-}
upload=${SLANDR_UPLOAD:-}
udp=${SLANDR_UDP:-}
turn_in=${SLANDR_TURN:-}
backup=${SLANDR_BACKUP:-}
helper=${SLANDR_HELPER:-}
build=${SLANDR_BUILD:-}
while [ $# -gt 0 ]; do
  opt=$1; shift
  value=; given=
  case $opt in --*=*) value=${opt#*=}; opt=${opt%%=*}; given=1 ;; esac
  case $opt in
    -y|--yes) yes=1 ;;
    --no-start) no_start=1 ;;
    -h|--help) usage; exit 0 ;;
    --turn)
      if [ -n "$given" ]; then turn_in=$value
      elif [ "${1:-}" = on ] || [ "${1:-}" = off ]; then turn_in=$1; shift
      else turn_in=on; fi ;;
    --no-turn) turn_in=off ;;
    --domain|--https|--tunnel-token|--http-port|--proxy|--proxy-from|--voice|--livekit-url|--livekit-key|--livekit-secret|--upload|--udp|--backup|--helper)
      if [ -z "$given" ]; then
        [ $# -gt 0 ] || die "$opt needs a value (deploy/setup.sh --help)"
        value=$1; shift
      fi
      case $opt in
        --domain) domain=$value ;;
        --https) https=$value ;;
        --tunnel-token) tunnel_token=$value ;;
        --http-port) http_port=$value ;;
        --proxy) proxy=$value ;;
        --proxy-from) proxy_from=$value ;;
        --voice) voice_in=$value ;;
        --livekit-url) lk_url_in=$value ;;
        --livekit-key) lk_key=$value ;;
        --livekit-secret) lk_secret=$value ;;
        --upload) upload=$value ;;
        --udp) udp=$value ;;
        --backup) backup=$value ;;
        --helper) helper=$value ;;
      esac ;;
    *) die "Unknown option: $opt (deploy/setup.sh --help)" ;;
  esac
done

# Asking only with someone at the keyboard, and never with --yes. SLANDR_YES is set (1) or unset from here on, whatever
# it was given as (SLANDR_YES=no is unset): lib.sh's and sizing.sh's own questions and sudo read it too.
interactive=
if [ -t 0 ] && [ -z "$yes" ]; then interactive=1; unset SLANDR_YES; else export SLANDR_YES=1; fi

# ---- Each answer given checked before anything else happens
one_of() { # what, value, choices…
  local what=$1 v=$2 c; shift 2
  [ -z "$v" ] && return 0
  for c in "$@"; do [ "$v" = "$c" ] && return 0; done
  die "$what must be $(printf '%s|' "$@" | sed 's/|$//'), not \"$v\" (deploy/setup.sh --help)"
}
one_of --https "$https" caddy tunnel outside
one_of --voice "$voice_in" here elsewhere off
one_of --proxy "$proxy" here elsewhere
one_of --udp "$udp" one range
one_of --turn "$turn_in" on off
one_of --backup "$backup" on off
one_of --helper "$helper" on off
one_of SLANDR_BUILD "$build" always never

clean_domain() { local d=${1#http://}; d=${d#https://}; printf '%s' "${d%%/*}"; }
good_domain() { [[ $1 =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ && $1 == *.* ]]; }
good_token() { [[ $1 =~ ^[A-Za-z0-9+/=_-]{60,}$ ]]; }
good_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]; }
# What LiveKit issues, and nothing deploy/.env could mangle or be split by (no space, quote, $, # or line break)
good_lk_key() { [[ $1 =~ ^[A-Za-z0-9_-]{1,128}$ ]]; }
good_lk_secret() { [[ $1 =~ ^[A-Za-z0-9+/=_-]{32,256}$ ]]; }
if [ -n "$domain" ]; then
  domain=$(clean_domain "$domain")
  good_domain "$domain" || die "\"$domain\" doesn't look like a domain name (--domain chat.example.com)."
fi
[ -z "$tunnel_token" ] || good_token "$tunnel_token" || die "That doesn't look like a Cloudflare Tunnel token (a long line of letters and digits)."
[ -z "$http_port" ] || good_port "$http_port" || die "--http-port must be a port number, 1 to 65535, not \"$http_port\"."
[ -z "$proxy_from" ] || good_real_ip "$proxy_from" \
  || die "--proxy-from must be the address or range your proxy connects from (192.168.1.5, 10.0.0.0/24), not \"$proxy_from\"."
if [ -n "$proxy_from" ] && { [ "$proxy" != elsewhere ] || { [ -n "$https" ] && [ "$https" != outside ]; }; }; then
  die "--proxy-from is for a proxy elsewhere (--https outside --proxy elsewhere): with Caddy, a tunnel or a proxy here, Slandr knows the address."
fi
if [ -n "$lk_url_in" ] && ! [[ $lk_url_in =~ ^wss://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]]; then
  die "--livekit-url must be a LiveKit address for browsers, like wss://example.livekit.cloud, not \"$lk_url_in\"."
fi
[ -z "$lk_key" ] || good_lk_key "$lk_key" || die "--livekit-key must be a LiveKit API key: letters, digits, - and _ only (up to 128)."
[ -z "$lk_secret" ] || good_lk_secret "$lk_secret" || die "--livekit-secret must be a LiveKit API secret: 32 to 256 letters, digits and + / = _ - (no spaces, quotes, \$ or #)."
[ -z "$upload" ] || [ "$upload" = measure ] || { [[ $upload =~ ^[0-9]+$ ]] && [ "$upload" -ge 1 ]; } \
  || die "--upload must be measure or a whole number of Mbit/s, not \"$upload\"."

# Without anyone to ask: the defaults filled in now, and what has none must have been given
if [ -z "$interactive" ]; then
  missing() { die "$1 With --yes, or with no keyboard, setup asks nothing (deploy/setup.sh --help)."; }
  [ -n "$domain" ] || missing "No domain given: pass --domain chat.example.com (or SLANDR_DOMAIN)."
  https=${https:-caddy}
  if [ "$https" = caddy ]; then voice_in=${voice_in:-here}; else voice_in=${voice_in:-off}; fi
  [ "$https" != tunnel ] || [ -n "$tunnel_token" ] || missing "--https tunnel needs the tunnel's token: SLANDR_TUNNEL_TOKEN (or --tunnel-token)."
  if [ "$voice_in" = elsewhere ]; then
    [ -n "$lk_url_in" ] || missing "--voice elsewhere needs that LiveKit's address: --livekit-url wss://… (or SLANDR_LIVEKIT_URL)."
    [ -n "$lk_key" ] || missing "--voice elsewhere needs its API key: --livekit-key (or SLANDR_LIVEKIT_KEY)."
    [ -n "$lk_secret" ] || missing "--voice elsewhere needs its API secret: SLANDR_LIVEKIT_SECRET (or --livekit-secret)."
  fi
fi
# TURN on 443 goes through Caddy to this machine's LiveKit
if [ "$turn_in" = on ] && { { [ -n "$https" ] && [ "$https" != caddy ]; } || { [ -n "$voice_in" ] && [ "$voice_in" != here ]; }; }; then
  die "--turn on needs Caddy (--https caddy) and voice here (--voice here)."
fi

# Stopped by anything from here on: where to ask, the deployers' server (it opens later), once the release feed names it
# (lib.sh); until then nothing is said
ask_deployers() {
  local invite
  invite=$(deployers_invite)
  [ -z "$invite" ] || printf '\n%s\n%s\n' "Stuck? People who run Slandr help each other in the deployers' server:" "  $invite" >&2
}
# Stopped while starting (0.9.18): deploy/.env is written by then, so what to do next isn't "run setup again"
start_failed() {
  say ""
  case $START_STAGE in
    images) say "✗ Slandr's images didn't download or build (Docker's error is above), so nothing was started." ;;
    up) say "✗ Slandr's containers didn't all start (Docker's error is above)." ;;
    # Stopped before Docker was asked (a SERVER_MEMORY start_slandr refuses, 0.10.2, read N4): its own line is above
    *) say "✗ Slandr wasn't started: what's wrong is said above." ;;
  esac
  say "deploy/.env is written, so setup won't run again. Once it's fixed, start Slandr with: deploy/update.sh --no-pull"
  say "deploy/slandr doctor checks the machine and the containers; deploy/slandr logs <service> shows what one said."
}
starting=
trap 'code=$?; stop_keeping_sudo; if [ "$code" != 0 ]; then [ -z "$starting" ] || start_failed; ask_deployers; fi; exit "$code"' EXIT
# …and when it's done: the same server, for themes, release news and help
join_deployers() {
  local invite
  invite=$(deployers_invite)
  [ -z "$invite" ] || { say ""; say "Join the deployers' server, where people who run Slandr share themes and help each other:"; say "  $invite"; }
}

say "Slandr $SLANDR_TAG setup"
say ""
# deploy/ must be yours to write deploy/.env and the folders Compose mounts (a checkout made as root isn't)
[ -w . ] || die "Can't write to $PWD (it belongs to $(stat -c %U . 2>/dev/null || echo another user)). Run setup as that user, or make the checkout yours: sudo chown -R $(id -un): $(dirname "$PWD")"
# Docker not installed (0.9.19): at a keyboard, offered with Docker's own script through get.sh, which installs it (and
# git, and gives you the docker group) and then carries on with setup here, with the same arguments and asking the
# rest; with --yes or no keyboard, refused, naming get.sh. Never from setup that get.sh started (SLANDR_FROM_GET), so
# the two can't send each other round
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  if [ -n "$interactive" ] && [ -z "${SLANDR_FROM_GET:-}" ]; then
    read -r -p "Docker isn't installed. Install it now with Docker's own script (get.docker.com), then carry on here? (y/n) [y] " REPLY || REPLY=n
    case ${REPLY:-y} in
      y|Y|yes|Yes) trap - EXIT; exec env -u SLANDR_REPO -u SLANDR_DIR bash ./get.sh --ask "${setup_args[@]}" ;;
    esac
    die "Docker isn't installed. Install it (docs/self-hosting/requirements.md), or let get.sh install it and carry on: bash deploy/get.sh"
  fi
  die "Docker isn't installed. bash deploy/get.sh installs it with Docker's own script and sets Slandr up, or install it yourself (docs/self-hosting/requirements.md), then run this again."
fi
require_docker
# The machine, before anything is written (0.9.1).
check_machine || die "Fix that first, then run setup again."

if [ -f .env ]; then
  say "deploy/.env already exists, so this machine is set up."
  say "- To change a setting, edit deploy/.env, then: deploy/update.sh --no-pull"
  say "- If its first start failed (the images didn't build, say), fix that, then: deploy/update.sh --no-pull"
  say "- To start over on a fresh install, losing its data: docker compose -f deploy/compose.yml down -v, delete"
  say "  deploy/.env and run this again. (Its secrets unlock the existing database: keep a copy if there's data.)"
  trap - EXIT
  exit 1
fi
# Another install here already (0.9.18): this copy would take it over (lib.sh, existing_install)
if words=$(existing_install "$PWD"); then die "$words"; fi

ask() { # ask "Question" default -> REPLY
  local answer
  read -r -p "$1${2:+ [$2]}: " answer
  REPLY=${answer:-${2:-}}
}

# ---- The address
while [ -z "$domain" ]; do
  ask "Domain people will open (for example chat.example.com)"
  domain=$(clean_domain "$REPLY")
  good_domain "$domain" && break
  say "That doesn't look like a domain name. Try again."
  domain=
done

# ---- HTTPS
if [ -z "$https" ]; then
  say ""
  say "How is HTTPS handled?"
  say "  1) Caddy, here: gets certificates by itself. $domain must point at this"
  say "     machine, with ports 80 and 443 open to the internet (port forwarding at home)."
  say "  2) A Cloudflare Tunnel, here: for homes that can't forward ports. $domain is"
  say "     on Cloudflare; this asks only for the tunnel's token."
  say "  3) Outside: another tunnel (Tailscale Funnel) or a proxy you run already"
  say "     handles HTTPS and forwards to a port on this machine."
  while :; do
    ask "Choose 1, 2 or 3" 1
    case $REPLY in 1) https=caddy; break ;; 2) https=tunnel; break ;; 3) https=outside; break ;; esac
  done
fi
case $https in caddy) tls=1 ;; tunnel) tls=2 ;; *) tls=3 ;; esac

if [ "$tls" = 1 ]; then
  profiles=caddy; caddy_domain=$domain; http_port=8080; http_bind=127.0.0.1
  # Caddy needs both ports to itself, and the name pointing here.
  ports_ok=1
  check_port_free 80 || ports_ok=
  check_port_free 443 || ports_ok=
  [ -n "$ports_ok" ] || die "Stop what's using those ports (or choose another way to handle HTTPS), then run setup again."
  check_dns "$domain" || die "Point $domain at this machine (an A record), then run setup again."
elif [ "$tls" = 2 ]; then
  profiles=tunnel; caddy_domain=; http_port=8080; http_bind=127.0.0.1
  if [ -z "$tunnel_token" ]; then
    say ""
    say "In Cloudflare: Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared."
    say "Name it (slandr), then copy its token: the long text after --token in the"
    say "install command it shows (you don't run it). Under Public hostnames, add"
    say "$domain with service HTTP, URL web:80."
    while :; do
      read -r -s -p "Tunnel token (hidden as you paste it): " tunnel_token; say ""
      good_token "$tunnel_token" && break
      say "That doesn't look like a tunnel token (a long line of letters and digits). Try again."
    done
  fi
else
  profiles=; caddy_domain=
  if [ -z "$http_port" ]; then
    if [ -n "$interactive" ]; then
      ask "Port for the tunnel or proxy to reach" 8080
      http_port=$REPLY
      good_port "$http_port" || die "Not a port number: $http_port"
    else http_port=8080; fi
  fi
  if [ -z "$proxy" ]; then
    proxy=here
    if [ -n "$interactive" ]; then
      ask "Is the tunnel or proxy on this same machine? (y/n)" y
      case $REPLY in [Nn]*) proxy=elsewhere ;; esac
    fi
  fi
  if [ "$proxy" = elsewhere ]; then
    http_bind=0.0.0.0
    # Whom nginx believes the visitor's address from (X-Forwarded-For, 0.10.0): only that proxy, so nobody else on the
    # network can choose the address Slandr's limits count. Not given: any private address, as before
    if [ -z "$proxy_from" ] && [ -n "$interactive" ]; then
      while :; do
        ask "The address your proxy connects from (Enter: any private address)" ""
        proxy_from=$REPLY
        [ -z "$proxy_from" ] || good_real_ip "$proxy_from" && break
        say "That isn't an address or a range (192.168.1.5, 10.0.0.0/24, fd00::5). Try again."
      done
    fi
  else http_bind=127.0.0.1; fi
fi

# ---- Voice
if [ -z "$voice_in" ]; then
  say ""
  say "Voice channels let people talk live. The audio needs two ports reaching the"
  say "LiveKit that carries it: UDP 7882 and TCP 7881 (at home, forwarded in your router), and UDP 3478"
  say "is better open too, its STUN server for browsers (optional)."
  say "  1) Here: this machine runs LiveKit, with those ports open to it."
  say "  2) Elsewhere: a LiveKit on another machine, or LiveKit Cloud (livekit.io),"
  say "     so this machine needs no voice ports."
  say "  3) Off for now (deploy/voice.sh turns it on later)."
  if [ "$tls" = 1 ]; then default_voice=1
  else
    say "A tunnel carries only the website, so voice here would still need those ports."
    default_voice=3
  fi
  while :; do
    ask "Choose 1, 2 or 3" "$default_voice"
    case $REPLY in 1) voice_in=here; break ;; 2) voice_in=elsewhere; break ;; 3) voice_in=off; break ;; esac
  done
fi
voice=; lk_url=; lk_host=; lk_csp=
if [ "$voice_in" = here ]; then
  voice=1; profiles=${profiles:+$profiles,}voice; lk_key=slandr; lk_secret=$(secret)
elif [ "$voice_in" = elsewhere ]; then
  while ! [[ $lk_url_in =~ ^wss://([A-Za-z0-9.-]+(:[0-9]+)?)/?$ ]]; do
    [ -z "$lk_url_in" ] || say "That doesn't look like a LiveKit address (wss://example.livekit.cloud). Try again."
    ask "The LiveKit's address for browsers (wss://…)"
    lk_url_in=$REPLY
  done
  lk_host=${BASH_REMATCH[1]}
  lk_url=wss://$lk_host; lk_csp="wss://$lk_host https://$lk_host"; lk_host=https://$lk_host
  while ! good_lk_key "$lk_key"; do
    [ -z "$lk_key" ] || say "That doesn't look like a LiveKit API key (letters, digits, - and _). Try again."
    ask "Its API key"; lk_key=$REPLY
  done
  while ! good_lk_secret "$lk_secret"; do
    [ -z "$lk_secret" ] || say "That doesn't look like a LiveKit API secret (32 or more letters and digits, no spaces). Try again."
    read -r -s -p "Its API secret (hidden): " lk_secret; say ""
  done
  voice=2
else
  lk_key=; lk_secret=
fi
[ "$turn_in" != on ] || { [ "$tls" = 1 ] && [ "$voice" = 1 ]; } || die "--turn on needs Caddy (--https caddy) and voice here (--voice here)."

# ---- Sizing calls to the machine (0.9.0), and the ports they use
size_lines=; udp_port=7882; range_start=40000; range_end=49999
if [ "$voice" = 1 ]; then
  say ""
  say "This machine: $(machine_words)."
  if [ "$upload" = measure ] || { [ -z "$upload" ] && [ -z "$interactive" ]; }; then
    say "Measuring the upload with a few seconds of data to Cloudflare's speed test (speed.cloudflare.com)…"
    if measure_upload; then say "About $size_upload Mbit/s up."
    elif [ -n "$interactive" ]; then say "The measurement didn't work."; ask_upload
    else size_upload=100; say "The measurement didn't work, so calls are sized for 100 Mbit/s up (deploy/voice.sh size measures again)."; fi
  elif [ -n "$upload" ]; then size_upload=$upload
  else gather_upload; fi
  propose_size
  say ""
  show_size
  [ -z "$interactive" ] || confirm_size
  size_lines=$(size_env_lines)
  if [ "$udp" = range ]; then udp_port=
  elif [ -z "$udp" ] && [ -n "$interactive" ] && [ -z "$size_at_home" ]; then
    say ""
    say "Calls can use a UDP port for each connection (40000-49999) instead of the one"
    say "port, 7882, which carries more people in calls (about twice as many in voice"
    say "channels on a Pi). The whole range must then be open in the firewall; at home"
    say "it would all have to be forwarded, so one port is the default there."
    ask "Use a range of ports? (y/n)" n
    case $REPLY in [Yy]*) udp_port= ;; esac
  fi
fi

# ---- TURN on port 443 (Caddy only)
turn=false; turn_domain=
if [ "$voice" = 1 ] && [ "$tls" = 1 ]; then
  turn_domain=turn.$domain
  site_ip=$(ipv4_of "$domain"); turn_ip=$(ipv4_of "$turn_domain")
  if [ -n "$turn_ip" ] && [ "$turn_ip" = "$site_ip" ]; then default_turn=y; else default_turn=n; fi
  if [ -z "$turn_in" ] && [ -n "$interactive" ]; then
    say ""
    say "Some networks (many offices, schools, hotel Wi-Fi) block those ports. Calls"
    say "from them can come in on port 443 instead, with a second name for this"
    say "machine: $turn_domain, a DNS record like the one for $domain (with"
    say "Cloudflare, DNS only: the grey cloud). deploy/voice.sh turn on does it later."
    [ "$default_turn" = y ] || say "($turn_domain doesn't point here yet.)"
    ask "Carry calls on port 443 too? (y/n)" "$default_turn"
    case $REPLY in [Yy]*) turn_in=on ;; *) turn_in=off ;; esac
  fi
  if [ -z "$turn_in" ]; then
    if [ "$default_turn" = y ]; then turn_in=on; else turn_in=off; fi
  fi
  if [ "$turn_in" = on ]; then
    turn=true
    [ "$default_turn" = y ] || say "! $turn_domain doesn't point here yet: calls on port 443 work once it does (deploy/voice.sh check says)."
  else turn_domain=; fi
fi

# ---- The nightly backup (0.9.18): on unless told not to, so a new instance is never without one. The backup service
# keeps the schedule, in UTC; the server puts this on it when it first starts (BACKUP_NIGHTLY in deploy/.env).
if [ -z "$backup" ]; then
  backup=on
  if [ -n "$interactive" ]; then
    say ""
    ask "Back up every night at 3:15 (into deploy/backups)? (y/n)" y
    case $REPLY in [Nn]*) backup=off ;; esac
  fi
fi
backup_utc=$(utc_time 03:15)

# ---- The host helper (0.9.18): asked here with the rest, at a keyboard, so nothing is asked after the build
if [ -z "$helper" ] && [ -n "$interactive" ] && has_systemd && ! helper_installed; then
  say ""
  say "The Control panel can update Slandr, restart its services and check this machine for you, through a small"
  say "helper that systemd starts when the server asks (it runs as you, and does only those few things)."
  ask "Let the Control panel update and restart Slandr? (y/n)" y
  case $REPLY in [Nn]*) helper=off ;; *) helper=on ;; esac
fi

# ---- Secrets: made here, on this machine, as it's set up; no image or template holds any

umask 077
cat > .env <<EOF
# Slandr production settings, written by deploy/setup.sh on $(date -u +%Y-%m-%d).
# Keep this file private and back it up: its secrets unlock the data.
# deploy/.env.example explains each setting.

PUBLIC_URL=https://$domain

# HTTPS: COMPOSE_PROFILES=caddy runs Caddy for DOMAIN; tunnel runs a
# Cloudflare Tunnel (deploy/tunnel.sh); neither means a tunnel or proxy
# outside forwards to HTTP_BIND:HTTP_PORT.
COMPOSE_PROFILES=$profiles
DOMAIN=$caddy_domain
HTTP_PORT=$http_port
HTTP_BIND=$http_bind
# Whom the web server believes the visitor's address from (X-Forwarded-For, 0.10.0): each start writes it for Caddy, a
# tunnel or a proxy on this machine; for a proxy elsewhere it's the address that proxy connects from (empty: any private)
REAL_IP_FROM=$proxy_from
# This machine's own addresses (0.10.0): each start writes them, and the backup service never copies to them
HOST_ADDRESSES=

POSTGRES_PASSWORD=$(secret)
BETTER_AUTH_SECRET=$(secret)
# Redis's password (0.10.0): only the server and Redis know it; a new one is made if this line is emptied
REDIS_PASSWORD=$(secret)
POSTGRES_USER=slandr
POSTGRES_DB=slandr
# The role Slandr's server connects as (0.10.0): it owns the database, but isn't Postgres's superuser
POSTGRES_APP_USER=slandr_app
POSTGRES_APP_PASSWORD=$(secret)

# Uploads: disk (the "uploads" volume) or s3 (then MINIO_* as in .env.example)
STORAGE_DRIVER=disk

# A Cloudflare Tunnel's token (COMPOSE_PROFILES=tunnel; deploy/tunnel.sh)
CLOUDFLARE_TUNNEL_TOKEN=$tunnel_token

# Voice channels: LiveKit here (the voice profile), or elsewhere (LIVEKIT_URL
# set). Key and secret empty: voice is off. deploy/voice.sh changes it later.
LIVEKIT_API_KEY=$lk_key
LIVEKIT_API_SECRET=$lk_secret
LIVEKIT_URL=$lk_url
LIVEKIT_HOST=$lk_host
LIVEKIT_CSP=$lk_csp
# The video meter (0.10.0): off unless turned on, here or with a LiveKit elsewhere. On, it
# takes down video sent past the call's limits within seconds, and costs CPU in every call it's
# in (camera places are fewer with it): deploy/voice.sh meter on|off. Its secret, made here so
# turning it on is one step (a secret alone doesn't turn it on).
VIDEO_METER=off
VIDEO_METER_SECRET=$(secret)
# LiveKit on the host network (0.9.0): where the containers reach it, and
# the audio's UDP port (7882) or, with LIVEKIT_UDP_PORT empty, a port for
# each connection from the range. deploy/voice.sh ports changes it.
LIVEKIT_BIND=$(host_gateway)
LIVEKIT_UDP_PORT=$udp_port
LIVEKIT_PORT_RANGE_START=$range_start
LIVEKIT_PORT_RANGE_END=$range_end

# Call sizes for this machine (0.9.0; deploy/voice.sh size works them out
# again): the instance starts with them; Admins change them in Instance
# admin → Voice and video.
$size_lines

# Calls through strict networks: TURN on port 443 through Caddy, as
# TURN_DOMAIN. deploy/voice.sh turn on|off changes it later.
TURN=$turn
TURN_DOMAIN=$turn_domain

# The nightly backup (0.9.18), in the backup service at BACKUP_TIME_UTC (3:15
# on this machine): what the instance starts with, until first-run setup is
# done; then Instance admin → Backups (or deploy/backup.sh --schedule) keeps it.
BACKUP_NIGHTLY=$backup
BACKUP_TIME_UTC=$backup_utc
EOF
# Where the images come from, when it was given (a 1-Click image's first boot: never; deploy/.env.example explains it)
[ -z "$build" ] || env_put SLANDR_BUILD "$build"
say ""
say "Wrote deploy/.env."
if [ "$voice" = 2 ]; then
  say ""
  say "One more step for voice, at that LiveKit: send its webhooks to"
  say "  https://$domain/api/voice/webhook"
  say "(LiveKit Cloud: Settings → Webhooks, with this API key; your own: webhook.urls in its config.)"
fi

# ---- Start
if [ -z "$no_start" ] && [ -n "$interactive" ]; then
  ask "Start Slandr now? (y/n)" y
  case $REPLY in [Nn]*) no_start=1 ;; esac
fi
if [ -n "$no_start" ]; then
  [ "$helper" != off ] || env_put HOST_HELPER off
  say "Nothing started. Start it with: deploy/update.sh"
  [ "$helper" = off ] || say "Then let the Control panel update and restart it: deploy/slandr helper install"
  join_deployers
  exit 0
fi

# ---- sudo, asked for now when something at the end needs it (0.9.18): at a keyboard, before the images download or
# build, so nobody comes back to a bare password prompt; then kept fresh until setup is done (lib.sh, keep_sudo)
sudo_for=()
if [ "$(id -u)" != 0 ] && command -v sudo >/dev/null; then
  { [ "$helper" = on ] || { [ -z "$helper" ] && [ -z "$interactive" ]; }; } && has_systemd && ! helper_installed && sudo_for+=("the host helper's systemd units")
  [ "$voice" != 1 ] || [ "$(ufw_state)" != on ] || sudo_for+=("the firewall rule that lets the containers reach LiveKit")
  [ "$voice" != 1 ] || [ -n "$udp_port" ] || sudo_for+=("a longer network queue for a port per connection")
fi
if [ ${#sudo_for[@]} -gt 0 ]; then
  if sudo -n true 2>/dev/null; then keep_sudo
  elif [ -n "$interactive" ]; then
    say ""
    say "At the end, setup uses sudo for $(printf '%s, ' "${sudo_for[@]}" | sed 's/, $//; s/\(.*\), /\1 and /')."
    say "sudo asks for your password now, so nothing waits for you after Slandr's images download or build (15 to 20"
    say "minutes when they build), and it's kept fresh until setup is done."
    if sudo -v; then keep_sudo
    else export SLANDR_NO_SUDO=1; say "Without sudo, setup ends with those commands for you to run by hand."; fi
  fi
fi

starting=1
start_slandr
starting=
say ""
say "Slandr $SLANDR_TAG is running."
if [ "$tls" = 1 ]; then
  say "Caddy is getting a certificate for $domain (it can take a minute)."
elif [ "$tls" = 2 ]; then
  say "The tunnel is starting. Check it reaches $domain: deploy/tunnel.sh check"
else
  say "Point the tunnel or proxy at http://$http_bind:$http_port"
fi
if [ "$voice" = 1 ]; then
  say ""
  if [ -z "$udp_port" ]; then
    say "Voice is on, with a UDP port for each connection: open UDP $range_start-$range_end and TCP 7881 (and UDP $(env_get LIVEKIT_TURN_UDP_PORT 3478), optional)"
    say "in the firewall (ufw: sudo ufw allow 7881/tcp && sudo ufw allow $range_start:$range_end/udp)."
    queue_set
  else
    say "Voice is on. Open UDP 7882 and TCP 7881 to this machine (forward them at home), and UDP $(env_get LIVEKIT_TURN_UDP_PORT 3478)"
    say "for its STUN server if you can (optional)."
  fi
  if [ -n "$interactive" ]; then livekit_firewall ask; else livekit_firewall; fi
  say "Check it can be reached: deploy/voice.sh check, and from your browser after signing in."
  # The video meter, off: recommended plainly on machines above a Small VPS (0.10.0; sizing.sh)
  case ${size_name:-} in Medium|Large) say ""; meter_advice ;; esac
elif [ "$voice" = 2 ]; then
  say ""
  say "Voice goes through $lk_url. Once its webhooks point here: deploy/voice.sh check"
fi
say ""
if [ "$backup" = on ]; then
  say "The nightly backup is on: every night at 3:15 here ($backup_utc UTC), by the backup service into deploy/backups."
  say "Control panel → Backups shows them and changes the time. Keep copies off this machine too: see docs/self-hosting/backups.md."
else
  say "The nightly backup is off. Turn it on in Control panel → Backups, or: deploy/backup.sh --schedule"
fi

# The host helper (0.9.18): Instance admin's restarts, the machine's checks and updates (lib.sh)
case $helper in
  off) env_put HOST_HELPER off; say ""; say "The host helper isn't installed, as you said. Later: deploy/slandr helper install" ;;
  on) if [ -n "${SLANDR_NO_SUDO:-}" ]; then install_helper_unattended; else install_helper_unattended on; fi ;;
  *) if [ -n "$interactive" ]; then offer_helper; else install_helper_unattended; fi ;;
esac

# ---- The first-run setup code, last, where it's seen: here, at each login while it's waiting (root only), and in the
# server's log at every start until it's used
say ""
if code=$(compose exec -T server node dist/scripts/setup-code.js 2>/dev/null); then
  say "Next: open https://$domain and set up your instance with this code:"
  say ""
  say "    $code"
  say ""
  say "The setup page asks for it, so nobody else can claim your instance."
  say "Lost it? deploy/slandr setup-code (it's also in the server's log: deploy/slandr logs server)"
  # As root, or with sudo that needs no password now (given at the start and kept fresh, or a cloud image's first user)
  if [ "$(id -u)" = 0 ] || { [ -z "$interactive" ] && sudo -n true 2>/dev/null; }; then
    login_message_on && say "Until it's used, logging in to this machine says so too; the message goes once setup is done (deploy/slandr login-message off removes it now)."
  else
    say "To be told at each login until it's used: deploy/slandr login-message on (sudo, once)."
  fi
  # For whoever installs it for someone else: a line to paste as it is (1.0.0; deploy/slandr setup-code stays the bare code)
  say ""
  say "Setting it up for someone else? Send them: Open https://$domain and enter the setup code $code."
else
  say "This instance is already set up: open https://$domain and sign in."
fi
# The helper as your own units, which systemd stops when you log out unless it keeps them going (lib.sh)
if [ -n "$HELPER_LINGER_HINT" ]; then
  say ""
  say "! The host helper runs only while you're logged in, so the Control panel can't update or restart Slandr once you log"
  say "  out. To keep it going: loginctl enable-linger $(id -un) (with sudo where that asks for a password)."
  say "  deploy/slandr doctor says so until it's done."
fi
join_deployers
