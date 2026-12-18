#!/usr/bin/env bash
# A Cloudflare Tunnel (0.7.4) on an installed Slandr: for homes that can't
# forward ports 80 and 443. It reaches out to Cloudflare, which sends the
# site's visitors back through it, with HTTPS done by Cloudflare.
#   deploy/tunnel.sh on [token]   run the tunnel here (asks for its token)
#   deploy/tunnel.sh off          stop it
#   deploy/tunnel.sh check        is it connected, and does the site answer through it?
source "$(dirname "$0")/lib.sh"

# The server's memory limit (0.10.2, lib.sh) and Docker's version (1.0.0), before deploy/.env is written: on and off
# make the containers again
case ${1:-} in on|off) server_memory_or_die ;; esac
require_docker
require_env

profiles() { env_get COMPOSE_PROFILES; }
without() { tr ',' '\n' <<< "$(profiles)" | grep -vx "$1" | paste -sd, -; }
tunnel_on() { [[ ",$(profiles)," == *,tunnel,* ]] && [ -n "$(env_get CLOUDFLARE_TUNNEL_TOKEN)" ]; }

token_help() {
  say "In Cloudflare: Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared."
  say "Name it (slandr), then copy its token: the long text after --token in the"
  say "install command it shows (any of them; you don't run it)."
  say "Then, under Public hostnames (Published application routes), add:"
  say "  Hostname  $(site_domain)"
  say "  Service   HTTP, URL web:80"
}

check() {
  local domain code
  if ! tunnel_on; then say "The tunnel is off. Turn it on with: deploy/tunnel.sh on"; return 1; fi
  if ! compose ps --status running --services 2>/dev/null | grep -qx cloudflared; then
    say "✗ The tunnel isn't running. Its log: docker compose -f deploy/compose.yml logs cloudflared"; return 1
  fi
  if compose exec -T cloudflared cloudflared tunnel --metrics cloudflared-metrics:2000 ready >/dev/null 2>&1; then
    say "✓ The tunnel is connected to Cloudflare."
  else
    say "✗ The tunnel is running but not connected. A wrong token shows in its log:"
    say "  docker compose -f deploy/compose.yml logs cloudflared"; return 1
  fi
  domain=$(site_domain)
  code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "https://$domain/nginx-health" 2>/dev/null || true)
  if [ "$code" = 200 ]; then
    say "✓ https://$domain answers through it."
  else
    say "✗ https://$domain doesn't answer through the tunnel yet (got ${code:-nothing})."
    say "  In Cloudflare, the tunnel's public hostname should be $domain → HTTP, web:80."
    return 1
  fi
}

case ${1:-} in
  on)
    token=${2:-}
    if [ -z "$token" ]; then
      token_help
      say ""
      read -r -s -p "Tunnel token (hidden as you paste it): " token; say ""
    fi
    [[ $token =~ ^[A-Za-z0-9+/=_-]{60,}$ ]] || die "That doesn't look like a tunnel token (a long line of letters and digits)."
    env_put CLOUDFLARE_TUNNEL_TOKEN "$token"
    current=$(profiles)
    if [[ ",$current," == *,caddy,* ]]; then
      say "Cloudflare does HTTPS now, so Caddy stops; ports 80 and 443 can be closed."
      current=$(without caddy)
      env_put DOMAIN ""
    fi
    [[ ",$current," == *,tunnel,* ]] || current=${current:+$current,}tunnel
    env_put COMPOSE_PROFILES "$current"
    # Only the tunnel needs the web container now.
    env_put HTTP_BIND 127.0.0.1
    say "Starting the tunnel…"
    compose rm -sf caddy >/dev/null 2>&1 || true
    # Slandr's networks as this version has them first (1.0.0, lib.sh's recreate_network): a checkout of 1.0.0 not yet
    # started finds Postgres and Redis's made before, and Compose 2.33 stops at one that differs, leaving them stopped
    recreate_network
    compose up -d --wait --remove-orphans
    # nginx believes the tunnel's X-Forwarded-For from Compose's network (0.10.0, lib.sh)
    web_trusts_network
    ensure_host_addresses
    say ""
    check || true
    ;;
  off)
    env_put COMPOSE_PROFILES "$(without tunnel)"
    env_put CLOUDFLARE_TUNNEL_TOKEN ""
    compose rm -sf cloudflared >/dev/null 2>&1 || true
    recreate_network
    compose up -d --wait --remove-orphans
    web_trusts_network
    ensure_host_addresses
    say "The tunnel is off. Without another way in (Caddy, or your own proxy), the site"
    say "is only reachable on this machine, at http://$(env_get HTTP_BIND 127.0.0.1):$(env_get HTTP_PORT 80)."
    ;;
  check)
    check
    ;;
  *)
    say "Usage: deploy/tunnel.sh on [token] | off | check"
    exit 1
    ;;
esac
