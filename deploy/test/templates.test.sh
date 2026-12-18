#!/usr/bin/env bash
# The one-click templates (0.9.18, deploy/templates) against deploy/compose.yml, so the two can't drift apart silently.
# deploy/.env is the one deploy/setup.sh --yes --no-start writes (on a copy of deploy/, with stand-ins for docker and
# the network, as setup.test.sh has them), and every Compose file is read by `docker compose config` with the same
# values (each platform's names for its secrets given setup's), and then:
#  - each one is valid, builds nothing, publishes no port for Postgres, Redis, the server or the backup service;
#  - the images-only base (deploy/templates/compose.yml) runs deploy/compose.yml's services, less Caddy and the
#    tunnel, each with the same image and tag, command, health check, memory limit, restrictions,
#    temporary folders, dependencies, logging, restart policy and published ports, every setting deploy/compose.yml
#    gives it with the same value (but the few it says differ, and why), the same volumes (read-only where they are)
#    where deploy/compose.yml uses a volume, and a volume of its own where it used a folder of deploy/; nothing mounted
#    from the machine; LiveKit's settings the same but its TURN and where its webhooks go; its TURN relaying to
#    nobody in every file (deploy/compose.yml's with TURN on 443 off), and believing PROXY headers from one range only;
#  - each platform's file runs every service of the base (but LiveKit, for a LiveKit elsewhere) the same way, and
#    nothing else but the tunnel, its own proxy or CasaOS's first-start helper, with every setting the base gives each
#    service and LiveKit's settings the same; BETTER_AUTH_SECRET reaches the backup service as well as the server;
#  - CasaOS's first-start helper, run for real in a container on folders here: secrets made once, kept on a second
#    start, taken from the app's settings when given first, kept when edited by hand or when a setting differs later,
#    refused when the database exists without its password or a value is unusable, given to uid 1000 with mode 600;
#  - umbrelOS's Redis after an update from 0.9.21, run for real: its folder left to uid 999 by 0.9.21's Redis, given
#    back to uid 1000 by the template's redis-folder helper, then its Redis healthy with what it held;
#  - the server's memory limit (0.10.2) is SERVER_MEMORY in deploy/compose.yml, the base, Coolify, Dokploy and umbrelOS:
#    768m without it and with it empty, 1g when it says so (CasaOS's the base's default, written in); between unset and
#    1g nothing but the server differs in deploy/compose.yml; the Dockerfile's server stage sets MALLOC_ARENA_MAX=2 and
#    VIPS_CONCURRENCY=1, no other stage does, no Compose file sets either, and a deploy/.env line for one reaches the server;
#  - the video service (0.10.0) in every file: no network, no secrets, only the work volume it shares with the server;
#  - cloudflared's metrics (1.0.0) in deploy/compose.yml: on the tunnel's network (internal, its gateway isolated: no
#    address on the machine), which only the server and cloudflared join, at cloudflared's name there, and the same
#    address in its --metrics, its health check, deploy/tunnel.sh and the server's Health (hostHealth.ts); the
#    templates' services on no such network; Docker's floor (28, which the isolated gateway needs) the same in lib.sh,
#    get.sh and the DigitalOcean build, and get.sh's copy of lib.sh's reading and words the same as lib.sh's;
#  - Postgres and Redis's network (1.0.0) in deploy/compose.yml with the isolated gateway too (internal), and in each
#    one-click template without it; lib.sh's reading of each network's option from the raw file the same as Compose's;
#  - the calls harness's LiveKit (apps/server/test/calls) restricted as deploy/compose.yml's;
#  - every template names this release's images (package.json's version), and the manifests their files;
#  - Caddy's build giving its binary no file capability (every image's version and digest: scripts/check-pins.mjs).
#   bash deploy/test/templates.test.sh      (CI; TEMPLATES_TEST_DIR=<folder> to work somewhere else than mktemp's)
set -uo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d "${TEMPLATES_TEST_DIR:-${TMPDIR:-/tmp}}/slandr-templates.XXXXXX") || { echo "templates.test.sh: no work folder (mktemp failed); stopping before anything runs" >&2; exit 1; }
[ -d "$work" ] || exit 1
trap "[ -n \"\${KEEP_WORK:-}\" ] || rm -rf \"\$work\" 2>/dev/null" EXIT
command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || { echo "docker compose is needed"; exit 1; }
command -v python3 >/dev/null || { echo "python3 is needed"; exit 1; }
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$repo/package.json")
fails=0
ok() { echo "✓ $*"; }
bad() { echo "✗ $*"; fails=$((fails + 1)); }

# ---- deploy/.env as setup.sh writes it: a copy of deploy/ and package.json, with stand-ins on PATH for what setup asks
# of the machine (docker, ss, getent, curl), as setup.test.sh has them; voice here, sized for 100 Mbit/s up
co="$work/slandr"
mkdir -p "$co/deploy" "$work/bin"
cp -r "$repo"/deploy/*.sh "$repo/deploy/slandr" "$repo/deploy/compose.yml" "$co/deploy/"
cp "$repo/package.json" "$co/"
cat > "$work/bin/docker" <<'SH'
#!/bin/bash
case "$*" in
  info|"compose version") exit 0 ;;
  "info -f {{.DockerRootDir}}") echo /; exit 0 ;;
  "network inspect bridge -f "*) echo 172.17.0.1; exit 0 ;;
esac
exit 3
SH
printf '#!/bin/bash\nexit 0\n' > "$work/bin/ss"
printf '#!/bin/bash\n[ "$2" = chat.example.com ] && echo "203.0.113.7  STREAM chat.example.com"\nexit 0\n' > "$work/bin/getent"
printf '#!/bin/bash\ncase "$*" in *api.ipify.org*) echo 203.0.113.7; exit 0 ;; esac\nexit 7\n' > "$work/bin/curl"
chmod +x "$work/bin"/*
if (cd "$co" && env -i HOME="$work" PATH="$work/bin:/usr/bin:/bin" bash deploy/setup.sh --yes --domain chat.example.com \
    --https outside --voice here --upload 100 --backup on --helper off --no-start) > "$work/setup.out" 2>&1 < /dev/null; then
  ok "setup.sh --yes --no-start wrote deploy/.env"
else
  bad "setup.sh --yes --no-start failed:"; sed 's/^/    /' "$work/setup.out"
fi
env_of() { sed -n "s/^$1=//p" "$co/deploy/.env" | tail -n 1; }
# Every profile on, so every service of deploy/compose.yml is read
echo 'COMPOSE_PROFILES=voice,meter,caddy,tunnel' >> "$co/deploy/.env"
echo 'CLOUDFLARE_TUNNEL_TOKEN=stand-in-tunnel-token' >> "$co/deploy/.env"
# …and a bot's two (an Anthropic key and its token), for the check that the server's container never gets them (0.10.0, S57)
printf 'ANTHROPIC_API_KEY=stand-in-anthropic-key\nCLAUDE_BOT_TOKEN=stand-in-bot-token\n' >> "$co/deploy/.env"

# ---- The templates' settings: setup's values, under every name a platform gives them
{
  grep -v '^#' "$co/deploy/.env" | grep .
  cat <<EOF
SLANDR_TAG=$version
SERVICE_URL_WEB=$(env_of PUBLIC_URL)
SERVICE_FQDN_WEB=$(env_of PUBLIC_URL | sed 's|^https://||')
SERVICE_PASSWORD_POSTGRES=$(env_of POSTGRES_PASSWORD)
SERVICE_PASSWORD_64_AUTH=$(env_of BETTER_AUTH_SECRET)
SERVICE_USER_LIVEKIT=$(env_of LIVEKIT_API_KEY)
SERVICE_PASSWORD_64_LIVEKIT=$(env_of LIVEKIT_API_SECRET)
SERVICE_PASSWORD_64_REDIS=$(env_of REDIS_PASSWORD)
SERVICE_PASSWORD_64_METER=$(env_of VIDEO_METER_SECRET)
AppID=slandr
APP_DATA_DIR=/stand-in/app-data
DEVICE_DOMAIN_NAME=umbrel.local
APP_SLANDR_DB_PASSWORD=$(env_of POSTGRES_PASSWORD)
APP_SLANDR_AUTH_SECRET=$(env_of BETTER_AUTH_SECRET)
APP_SLANDR_REDIS_PASSWORD=$(env_of REDIS_PASSWORD)
EOF
} > "$work/settings.env"

configs=()
read_config() { # name, folder, file[, env file]
  if (cd "$2" && docker compose -f "$3" --env-file "${4:-$work/settings.env}" config --format json) > "$work/$1.json" 2> "$work/$1.err"; then
    configs+=("$1=$work/$1.json")
  else
    bad "$1: docker compose config refused it:"; sed 's/^/    /' "$work/$1.err"
  fi
}
# SLANDR_TAG: lib.sh exports it from package.json for every Compose command, as here
SLANDR_TAG=$version read_config compose "$co/deploy" compose.yml "$co/deploy/.env"
read_config base "$repo/deploy/templates" compose.yml
# Redis's most from deploy/.env (0.10.0, F7 fix round 1): REDIS_MAXMEMORY, 192mb without it, so a change kept there
# survives an update (deploy/compose.yml is replaced by each one)
{ cat "$co/deploy/.env"; echo REDIS_MAXMEMORY=320mb; } > "$work/maxmemory.env"
redis_most() { (cd "$co/deploy" && SLANDR_TAG=$version docker compose -f compose.yml --env-file "$1" config --format json) | python3 -c 'import json,re,sys; c="\n".join(json.load(sys.stdin)["services"]["redis"]["command"]); print(re.search(r"--maxmemory (\S+)", c).group(1))'; }
most_default=$(redis_most "$co/deploy/.env" 2>/dev/null) most_set=$(redis_most "$work/maxmemory.env" 2>/dev/null)
if [ "$most_default $most_set" = "192mb 320mb" ]; then ok "Redis's most: 192mb, or REDIS_MAXMEMORY from deploy/.env"; else bad "Redis's most: expected [192mb 320mb], got [$most_default $most_set]"; fi
# The base with nothing but what it requires: its own defaults, which CasaOS's file writes out as plain values (CasaOS
# doesn't fill in ${VAR:-default})
grep -E '^(PUBLIC_URL|POSTGRES_PASSWORD|BETTER_AUTH_SECRET|REDIS_PASSWORD|VIDEO_METER_SECRET|LIVEKIT_API_KEY|LIVEKIT_API_SECRET)=' "$work/settings.env" > "$work/required.env"
read_config base-defaults "$repo/deploy/templates" compose.yml "$work/required.env"
for t in coolify dokploy casaos; do
  read_config "$t" "$repo/deploy/templates/$t" docker-compose.yml
done
# Umbrel's app_proxy names umbrelOS's own proxy, with no image: Compose alone refuses that, so it's read without it
mkdir -p "$work/umbrel"
awk '/^  app_proxy:/ { skip = 1; next } skip && /^  [a-z]/ { skip = 0 } !skip' "$repo/deploy/templates/umbrel/docker-compose.yml" > "$work/umbrel/docker-compose.yml"
grep -q '^  app_proxy:' "$repo/deploy/templates/umbrel/docker-compose.yml" || bad "umbrel: no app_proxy service"
read_config umbrel "$work/umbrel" docker-compose.yml

# The server's memory limit (0.10.2): SERVER_MEMORY from deploy/.env or the platform's settings, 768m without it and
# with it empty (805306368 bytes; 1g is 1073741824), in deploy/compose.yml, the base, Coolify, Dokploy and umbrelOS, so
# a change kept in deploy/.env survives an update. (CasaOS's is written in: checked against the base's default below.)
# Between unset and 1g, nothing in deploy/compose.yml's resolved config differs but the server's mem_limit and the
# variable its env_file hands it, so applying the setting (deploy/update.sh --no-pull) makes no other container again.
# And the image's two defaults (the Dockerfile's server stage: MALLOC_ARENA_MAX, VIPS_CONCURRENCY) are in no Compose
# file, where they would beat deploy/.env: a line there for either reaches the server.
# deploy/compose.yml is read in a copy of deploy/ whose own .env carries the lines, as on a machine: the server's
# env_file is the .env beside compose.yml, whatever --env-file says
mkdir -p "$work/memco" && cp -r "$co/deploy" "$work/memco/deploy"
mem_config() { # name, folder, file, env file, the env file's extra lines…
  local name=$1 folder=$2 file=$3 env=$4; shift 4
  { cat "$env"; [ $# -eq 0 ] || printf '%s\n' "$@"; } > "$work/$name.env"
  [ "$folder" != "$work/memco/deploy" ] || cp "$work/$name.env" "$folder/.env"
  (cd "$folder" && SLANDR_TAG=$version docker compose -f "$file" --env-file "$work/$name.env" config --format json) > "$work/$name.json" 2> "$work/$name.err" \
    || { bad "$name: docker compose config refused it:"; sed 's/^/    /' "$work/$name.err"; }
}
for pair in "compose|$work/memco/deploy|compose.yml|$co/deploy/.env" "base|$repo/deploy/templates|compose.yml|$work/settings.env" \
  "coolify|$repo/deploy/templates/coolify|docker-compose.yml|$work/settings.env" "dokploy|$repo/deploy/templates/dokploy|docker-compose.yml|$work/settings.env" \
  "umbrel|$work/umbrel|docker-compose.yml|$work/settings.env"; do
  IFS='|' read -r t folder file env <<< "$pair"
  mem_config "mem-$t-unset" "$folder" "$file" "$env"
  mem_config "mem-$t-empty" "$folder" "$file" "$env" 'SERVER_MEMORY='
  mem_config "mem-$t-1g" "$folder" "$file" "$env" 'SERVER_MEMORY=1g'
done
mem_config mem-compose-image "$work/memco/deploy" compose.yml "$co/deploy/.env" 'MALLOC_ARENA_MAX=8' 'VIPS_CONCURRENCY=4'
python3 - "$work" <<'PY' || fails=$((fails + 1))
import json, sys
work = sys.argv[1]
failed = []
def check(name, ok, detail=''):
    print(('✓ ' if ok else '✗ ') + name + ('' if ok else f'\n    {detail}'))
    if not ok: failed.append(name)
def cfg(name):
    try: return json.load(open(f'{work}/{name}.json'))
    except Exception: return {'services': {}}
def limit(c): return str((c['services'].get('server') or {}).get('mem_limit'))
for t in ('compose', 'base', 'coolify', 'dokploy', 'umbrel'):
    got = [limit(cfg(f'mem-{t}-{k}')) for k in ('unset', 'empty', '1g')]
    check(f'{t} server: 768m with no SERVER_MEMORY and with an empty one, 1g with SERVER_MEMORY=1g', got == ['805306368', '805306368', '1073741824'], got)
    c = cfg(f'mem-{t}-unset')
    named = sorted(f'{s}: {k}' for s, v in c['services'].items() for k in (v.get('environment') or {}) if k in ('MALLOC_ARENA_MAX', 'VIPS_CONCURRENCY'))
    check(f'{t}: no service is given MALLOC_ARENA_MAX or VIPS_CONCURRENCY by the file (the image\'s defaults stand)', bool(c['services']) and not named, named)
a, b = cfg('mem-compose-unset'), cfg('mem-compose-1g')
others = sorted(s for s in set(a['services']) | set(b['services']) if s != 'server' and a['services'].get(s) != b['services'].get(s))
rest = {k: v for k, v in a.items() if k != 'services'} == {k: v for k, v in b.items() if k != 'services'}
sa, sb = a['services'].get('server') or {}, b['services'].get('server') or {}
keys = sorted(k for k in set(sa) | set(sb) if sa.get(k) != sb.get(k))
envs = sorted(k for k in set(sa.get('environment') or {}) | set(sb.get('environment') or {}) if (sa.get('environment') or {}).get(k) != (sb.get('environment') or {}).get(k))
check('deploy/compose.yml, SERVER_MEMORY unset against 1g: the server\'s mem_limit and its own SERVER_MEMORY differ, nothing else anywhere',
      len(a['services']) > 5 and not others and rest and keys == ['environment', 'mem_limit'] and envs == ['SERVER_MEMORY'], f'other services {others}; networks and volumes the same: {rest}; the server\'s {keys}, its settings {envs}')
env = (cfg('mem-compose-image')['services'].get('server') or {}).get('environment') or {}
check('deploy/compose.yml: MALLOC_ARENA_MAX and VIPS_CONCURRENCY in deploy/.env reach the server (over the image\'s defaults)',
      [env.get('MALLOC_ARENA_MAX'), env.get('VIPS_CONCURRENCY')] == ['8', '4'], [env.get('MALLOC_ARENA_MAX'), env.get('VIPS_CONCURRENCY')])
sys.exit(1 if failed else 0)
PY

APP_USER=$(env_of POSTGRES_APP_USER) APP_PW=$(env_of POSTGRES_APP_PASSWORD) \
  python3 - "$version" "$repo/Dockerfile" "$(env_of REDIS_PASSWORD)" "${configs[@]}" <<'PY' || fails=$((fails + 1))
import json, os, re, sys
version, dockerfile, redis_password, pairs = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:]
cfg = {k: json.load(open(v)) for k, v in (p.split('=', 1) for p in pairs)}
failed = []
def check(name, ok, detail=''):
    print(('✓ ' if ok else '✗ ') + name + ('' if ok else f'\n    {detail}'))
    if not ok: failed.append(name)

def image(img):  # (name without its registry, tag): ('slandr-server', '0.9.18'), ('postgres', '16.15-alpine'), its digest aside
    img = (img or '').split('@')[0]
    name, tag = (img.rsplit(':', 1) if ':' in img.split('/')[-1] else (img, ''))
    return re.sub(r'^.*/(slandr-[a-z-]+)$', r'\1', name), tag

def digest(img):  # the digest an image is pinned to ('' for none)
    return (img or '').split('@', 1)[1] if '@' in (img or '') else ''

def unescape(v):  # Compose prints a literal $ as $$
    return v.replace('$$', '$') if isinstance(v, str) else v

SAME = ['command', 'entrypoint', 'healthcheck', 'mem_limit', 'cap_add', 'cap_drop', 'security_opt', 'read_only',
        'network_mode', 'logging', 'restart', 'user', 'tmpfs', 'pids_limit', 'sysctls']
def volumes(svc):
    return {v['target']: v for v in svc.get('volumes') or []}
def ports(svc):
    return sorted((str(p.get('host_ip', '')), str(p.get('published', '')), str(p.get('target')), p.get('protocol', 'tcp')) for p in svc.get('ports') or [])

def compare(a_name, b_name, a, b, svc, env_skip=(), env_differ=(), same_skip=(), extra_deps=(), nets_extra=()):
    sa, sb = a['services'][svc], b['services'][svc]
    check(f'{b_name} {svc}: the image, tag and digest are {a_name}\'s ({":".join(image(sa.get("image")))})',
          image(sa.get('image')) == image(sb.get('image')) and digest(sa.get('image')) == digest(sb.get('image')),
          f'{sb.get("image")} for {sa.get("image")}')
    for k in SAME:
        if k in same_skip: continue
        va, vb = sa.get(k), sb.get(k)
        check(f'{b_name} {svc}: {k} as in {a_name}', va == vb, f'{json.dumps(vb)} for {json.dumps(va)}')
    da = {k: v.get('condition') for k, v in (sa.get('depends_on') or {}).items()}
    db = {k: v.get('condition') for k, v in (sb.get('depends_on') or {}).items() if k not in extra_deps}
    check(f'{b_name} {svc}: depends on what it does in {a_name}', da == db, f'{db} for {da}')
    # (nets_extra: networks a has on purpose that b doesn't, and b mustn't either)
    na, nb = set(sa.get('networks') or {}) - set(nets_extra), set(sb.get('networks') or {})
    check(f'{b_name} {svc}: on the networks it is on in {a_name}' + (f' (but {", ".join(nets_extra)})' if nets_extra else ''), na == nb, f'{sorted(nb)} for {sorted(na)}')
    ea, eb = sa.get('environment') or {}, sb.get('environment') or {}
    missing = sorted(set(ea) - set(eb) - set(env_skip))
    check(f'{b_name} {svc}: every setting {a_name} gives it', not missing, f'missing {missing}')
    wrong = sorted(k for k in set(ea) & set(eb) if k not in env_differ and k != 'LIVEKIT_CONFIG' and ea[k] != eb[k])
    check(f'{b_name} {svc}: each with the same value', not wrong, '; '.join(f'{k}={eb[k]!r} for {ea[k]!r}' for k in wrong))
    va, vb = volumes(sa), volumes(sb)
    for target, v in va.items():
        if target in vb:
            check(f'{b_name} {svc}: {target} read-only as in {a_name}', bool(vb[target].get('read_only')) == bool(v.get('read_only')), json.dumps(vb[target]))
    check(f'{b_name} {svc}: nothing built', 'build' not in sb, json.dumps(sb.get('build')))
    return sa, sb

def lk(c, svc='livekit'):  # LiveKit's settings, but TURN, where its webhooks go and how it gets its keys
    lines = [l for l in c['services'][svc]['environment']['LIVEKIT_CONFIG'].split('\n') if not l.strip().startswith('#')]
    text = '\n'.join(lines) + '\n'
    text = re.sub(r'\nturn:\n(  .*\n)+', '\nturn: …\n', text)
    # TURN's own address as a STUN server where TURN on 443 has a name (0.9.19): TURN too
    text = re.sub(r'\n  turn_servers: .*', '', text)
    text = re.sub(r'\nkeys:\n(  .*\n)+', '\nkeys: …\n', text)
    text = re.sub(r'\nkey_file: .*\n', '\nkeys: …\n', text)
    text = re.sub(r'api_key: .*', 'api_key: …', text)
    return re.sub(r"urls: \[.*\]", "urls: […]", text).strip()

# Whom LiveKit's TURN relays to (0.10.0): nobody, in every file (deploy/compose.yml with TURN on 443 off, as here)
DENY_ALL = "deny_peer_cidrs: [0.0.0.0/0, '::/0']"
def turn_lines(c, key):
    return [l.strip() for l in c['services']['livekit']['environment']['LIVEKIT_CONFIG'].split('\n') if l.strip().startswith(key + ':')]
for name, c in cfg.items():
    if 'livekit' in c['services']:
        check(f'{name} livekit: its TURN relays to nobody', turn_lines(c, 'deny_peer_cidrs') == [DENY_ALL], f'{turn_lines(c, "deny_peer_cidrs")}')
if cfg.get('compose'):
    check('deploy/compose.yml livekit: PROXY headers believed from one range, LIVEKIT_PROXY_TRUSTED (172.16.0.0/12 until read)',
          turn_lines(cfg['compose'], 'proxy_protocol_trusted_cidrs') == ["proxy_protocol_trusted_cidrs: ['172.16.0.0/12']"], f'{turn_lines(cfg["compose"], "proxy_protocol_trusted_cidrs")}')

NO_PORTS = ('postgres', 'redis', 'server', 'backup', 'secrets')
for name, c in cfg.items():
    published = [s for s in NO_PORTS if s in c['services'] and c['services'][s].get('ports')]
    check(f'{name}: no port published for Postgres, Redis, the server or the backup service', not published, f'{published}')

# ---- Whom the server believes the client's address from (0.10.0, S123): Slandr's web container, by a name nothing else on
# the server's networks has; never 'true' (anything that reaches its port). Dokploy's web also joins Dokploy's shared
# network for its domain, so there it's a name of Slandr's own on the project's network (slandr-web)
for name, c in cfg.items():
    sv, web = c['services'].get('server') or {}, c['services'].get('web') or {}
    tp = str((sv.get('environment') or {}).get('TRUST_PROXY', ''))
    want = 'slandr-web' if name == 'dokploy' else 'web'
    check(f'{name} server: TRUST_PROXY is the web container ({want})', tp == want, f'TRUST_PROXY {tp!r}')
    if want != 'web':
        aliases = ((web.get('networks') or {}).get('default') or {}).get('aliases') or []
        check(f'{name} web: {want} on the project\'s network', want in aliases, json.dumps(web.get('networks')))
    others = [svc for svc, s in c['services'].items() if svc != 'web' and (svc == tp or any(tp in ((n or {}).get('aliases') or []) for n in (s.get('networks') or {}).values() if isinstance(n, dict)))]
    check(f'{name}: no other service answers to {tp}', not others, f'{others}')

compose, base = cfg.get('compose'), cfg.get('base')
if compose and base:
    want = set(compose['services']) - {'caddy', 'cloudflared'}
    check('base: deploy/compose.yml\'s services, less Caddy and the tunnel', set(base['services']) == want,
          f'{sorted(base["services"])} for {sorted(want)}')
    # What the base gives differently, and why: TURN needs Caddy; COMPOSE_PROFILES tells the server it's under Compose
    # with voice here (deploy/.env's names deploy/compose.yml's profiles); the base's server connects as Postgres's
    # superuser (0.10.0, S92: a platform has no deploy/ script to make Slandr's own database role)
    differ = {'server': ['TURN', 'TURN_DOMAIN', 'COMPOSE_PROFILES', 'DATABASE_URL'], 'backup': ['DATABASE_URL']}
    # What deploy/.env gives the server (env_file) that the base doesn't, and why: the helper's folders (no helper on a
    # platform); PUBLIC_URL (the server's is BETTER_AUTH_URL and CLIENT_URL) and Caddy's name; settings for Compose,
    # Postgres, the web container, the tunnel, LiveKit and the host helper that the server never reads; and a bot's
    # Anthropic key and token, blanked for the server there (0.10.0, S57: the base has no deploy/.env to blank);
    # Slandr's own database role's name and password (0.10.0, S92), which the base doesn't make; the machine's own
    # addresses (0.10.0, D12), which only the backup service reads (from deploy/.env itself), LiveKit's trusted range and
    # the firewall's mark (S95; blanked with them, as each start writes them after the server is up: f8e); and what the scripts' last
    # start made of that role (SLANDR_DB_ROLE_STEP, for Health), which a platform's start doesn't run. The server's and
    # the backup service's DATABASE_URL differ on purpose: the role here, the superuser on a platform (one-click.md)
    skip = {'server': ['HELPER_DIR', 'PUBLIC_URL', 'DOMAIN', 'HTTP_PORT', 'HTTP_BIND', 'REAL_IP_FROM', 'HOST_ADDRESSES', 'POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'POSTGRES_USER', 'POSTGRES_DB',
                       'POSTGRES_APP_USER', 'POSTGRES_APP_PASSWORD', 'SLANDR_DB_ROLE_STEP',
                       'CLOUDFLARE_TUNNEL_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_BOT_TOKEN', 'LIVEKIT_BIND', 'LIVEKIT_CSP', 'HOST_HELPER', 'LIVEKIT_MEMORY',
                       'LIVEKIT_GOMEMLIMIT', 'LIVEKIT_PROXY_TRUSTED', 'LIVEKIT_FIREWALL',
                       # the scripts' own note that a LiveKit elsewhere turned the video meter off (deploy/voice.sh, 0.10.0)
                       'VIDEO_METER_ELSEWHERE']}
    for svc in sorted(want & set(base['services'])):
        same_skip = ('tmpfs',) if svc == 'backup' else ()
        # The server's one network more in deploy/compose.yml: the tunnel's (1.0.0), for cloudflared's metrics; no
        # template has cloudflared
        nets_extra = ('tunnel',) if svc == 'server' else ()
        sa, sb = compare('deploy/compose.yml', 'base', compose, base, svc, skip.get(svc, ()), differ.get(svc, ()), same_skip, (), nets_extra)
        va, vb = volumes(sa), volumes(sb)
        for target, v in va.items():
            if v['type'] == 'volume':
                check(f'base {svc}: the volume at {target} as in deploy/compose.yml', vb.get(target, {}).get('source') == v['source'], json.dumps(vb.get(target)))
            elif target == '/backups':
                check(f'base {svc}: a backups volume where deploy/compose.yml has deploy/backups', vb.get(target, {}).get('type') == 'volume', json.dumps(vb.get(target)))
        binds = [t for t, v in vb.items() if v['type'] == 'bind']
        check(f'base {svc}: nothing mounted from the machine', not binds, f'{binds}')
        check(f'base {svc}: the same published ports', ports(sa) == ports(sb), f'{ports(sb)} for {ports(sa)}')
    # The backup service's temporary folders: deploy/compose.yml's, but the empty one over deploy/helper (no deploy/ here)
    tc = [t for t in compose['services']['backup'].get('tmpfs') or [] if not t.startswith('/deploy/helper')]
    check('base backup: deploy/compose.yml\'s temporary folders, but the one over deploy/helper', base['services']['backup'].get('tmpfs') == tc,
          f'{base["services"]["backup"].get("tmpfs")} for {tc}')
    check('base livekit: LiveKit\'s settings as in deploy/compose.yml (but TURN and the webhook\'s address)', lk(compose) == lk(base),
          f'\n{lk(base)}\n  for\n{lk(compose)}')
    check('base: the backup service gets BETTER_AUTH_SECRET', base['services']['backup'].get('environment', {}).get('BETTER_AUTH_SECRET') == compose['services']['server']['environment'].get('BETTER_AUTH_SECRET'))
    for svc in ('server', 'web', 'backup', 'video'):
        check(f'base {svc}: this release\'s image ({version})', image(base['services'][svc]['image'])[1] == version, base['services'][svc]['image'])

# ---- The sign-up check's outside provider (0.10.0 k4d): one line, SIGN_UP_CHECK_PROVIDER, read by the server (Access
# offers only what it allows) and the web container (its policies admit that provider for the frame page), so both get
# it, the same way, in every compose file; deploy/compose.yml's server reads it from deploy/.env (env_file)
if compose and base:
    want_web = (compose['services']['web'].get('environment') or {}).get('SIGN_UP_CHECK_PROVIDER')
    check('deploy/compose.yml web: SIGN_UP_CHECK_PROVIDER from deploy/.env, empty while it isn\'t set', want_web == '', f'{want_web!r}')
    for t, cc in [('base', base)] + [(t, cfg.get(t)) for t in ('coolify', 'dokploy', 'casaos', 'umbrel') if cfg.get(t)]:
        web_svc = 'slandr-web' if t == 'dokploy' and 'slandr-web' in cc['services'] else 'web'
        pair = [((cc['services'][svc].get('environment') or {}).get('SIGN_UP_CHECK_PROVIDER')) for svc in ('server', web_svc)]
        check(f'{t}: the server and the web container both get SIGN_UP_CHECK_PROVIDER, the same way', pair[0] is not None and pair[0] == pair[1], f'{pair}')
# (deploy/.env.example says how to apply it: deploy/update.sh --no-pull, as its other entries do; deploy/slandr restart
# keeps each container's old environment, read round 1's S2)
env_example = open(dockerfile.rsplit('/', 1)[0] + '/deploy/.env.example').read()
provider_entry = env_example[env_example.find("# ---- The sign-up check's outside provider"):env_example.find('# SIGN_UP_CHECK_PROVIDER=')]
# (while hCaptcha isn't offered, 0.10.0 k4d-hide, the line changes nothing, and the entry says that instead)
check('deploy/.env.example: the sign-up check\'s line is applied with deploy/update.sh --no-pull, or said to change nothing while hCaptcha isn\'t offered; never deploy/slandr restart',
      ('deploy/update.sh --no-pull' in provider_entry or "hCaptcha isn't offered in 0.10.0" in provider_entry) and 'slandr restart' not in provider_entry, provider_entry[-200:])

# ---- deploy/.env's secrets the server never reads (0.10.0, S57): blanked in the server's container, which gets all of
# deploy/.env (env_file), and kept by the containers that use them; the database's role and password only inside
# DATABASE_URL: Slandr's own role's (0.10.0, S92) for the server, the superuser's for the backup service
if compose:
    se, pg = compose['services']['server'].get('environment') or {}, compose['services']['postgres'].get('environment') or {}
    blank = ('ANTHROPIC_API_KEY', 'CLAUDE_BOT_TOKEN', 'CLOUDFLARE_TUNNEL_TOKEN', 'POSTGRES_PASSWORD', 'POSTGRES_APP_PASSWORD')
    given = [k for k in blank if se.get(k) != '']
    check('deploy/compose.yml server: a bot\'s Anthropic key and token, the tunnel\'s token and Postgres\'s password blanked', not given,
          f'given {given}' if all(k in se for k in blank) else f'not blanked: {[k for k in blank if k not in se]}')
    app_user, app_pw = os.environ.get('APP_USER', ''), os.environ.get('APP_PW', '')
    check('deploy/compose.yml server: setup\'s deploy/.env names Slandr\'s own database role, with a password of its own',
          app_user == 'slandr_app' and len(app_pw) == 64 and app_pw != pg.get('POSTGRES_PASSWORD'))
    check('deploy/compose.yml server: DATABASE_URL as that role, with its password',
          se.get('DATABASE_URL', '').startswith(f"postgresql://{app_user}:{app_pw}@postgres:5432/") and pg.get('POSTGRES_PASSWORD', '') not in se.get('DATABASE_URL', ''))
    check('deploy/compose.yml backup: DATABASE_URL as that role too, with its password (0.10.0: the superuser runs nothing in its database)',
          (compose['services']['backup'].get('environment') or {}).get('DATABASE_URL', '').startswith(f"postgresql://{app_user}:{app_pw}@postgres:5432/"))
    check('deploy/compose.yml cloudflared: its token', (compose['services']['cloudflared'].get('environment') or {}).get('TUNNEL_TOKEN') == 'stand-in-tunnel-token')

# ---- each platform's file against the base
SECRETS_DIR = '/run/slandr'
# What the images run of themselves, from the Dockerfile: CasaOS's wrappers must end with exactly this (the server
# stage's CMD, the backup stage's ENTRYPOINT and CMD), so a change there shows here
def stage(name):
    text = open(dockerfile).read()
    m = re.search(r'^FROM [^\n]* AS ' + name + r'\n(.*?)(?=^FROM |\Z)', text, re.M | re.S)
    found = {k: json.loads(v) for k, v in re.findall(r'^(CMD|ENTRYPOINT) (\[.*\])$', m.group(1) if m else '', re.M)}
    return found
srv, bkp = stage('server'), stage('backup')
SERVER_TAIL = srv['CMD'][-1] if srv.get('CMD', [])[:2] == ['sh', '-c'] else ' '.join(srv.get('CMD', []))
BACKUP_TAIL = 'exec ' + ' '.join(bkp.get('ENTRYPOINT', []) + bkp.get('CMD', []))
check('the Dockerfile names the server\'s command and the backup service\'s', bool(srv.get('CMD')) and bool(bkp.get('ENTRYPOINT')), f'{srv} {bkp}')
# The server image's two defaults for its memory (0.10.2): in its stage's ENV, and in no other stage's
def stage_env(name):  # every NAME=value of a stage's ENV lines
    m = re.search(r'^FROM [^\n]* AS ' + name + r'\n(.*?)(?=^FROM |\Z)', open(dockerfile).read(), re.M | re.S)
    return dict(kv.split('=', 1) for line in re.findall(r'^ENV (.+)$', m.group(1) if m else '', re.M) for kv in line.split() if '=' in kv)
senv = stage_env('server')
check('the Dockerfile\'s server stage sets MALLOC_ARENA_MAX=2 and VIPS_CONCURRENCY=1', [senv.get('MALLOC_ARENA_MAX'), senv.get('VIPS_CONCURRENCY')] == ['2', '1'], [senv.get('MALLOC_ARENA_MAX'), senv.get('VIPS_CONCURRENCY')])
other_stages = [n for n in re.findall(r'^FROM [^\n]* AS (\S+)$', open(dockerfile).read(), re.M) if n != 'server' and {'MALLOC_ARENA_MAX', 'VIPS_CONCURRENCY'} & set(stage_env(n))]
check('…and no other stage sets either (the video service\'s programs are static, the backup image is Alpine)', not other_stages, other_stages)
if base:  # the generic template passes the operator's SLANDR_INSTALL through (0.10.0, K9 fix round 2)
    check('base server: SLANDR_INSTALL passed through from the settings', 'SLANDR_INSTALL' in (base['services']['server'].get('environment') or {}), sorted((base['services']['server'].get('environment') or {}))[:5])
for t in ('coolify', 'dokploy', 'casaos', 'umbrel'):
    c = cfg.get(t)
    if not (c and base): continue
    services = set(c['services'])
    need = set(base['services']) - {'livekit', 'meter'}
    check(f'{t}: every service of the base (LiveKit may be elsewhere)', need <= services, f'{sorted(need - services)} missing')
    # The video meter (0.10.0, K11) wherever LiveKit runs, and nowhere else (umbrel's has none)
    check(f'{t}: the video meter where LiveKit runs, and only there', ('meter' in services) == ('livekit' in services), f'meter {"meter" in services}, livekit {"livekit" in services}')
    # …and off unless turned on (0.10.0 k11f): the server's VIDEO_METER empty or off, so the meter joins no call
    if 'meter' in services:
        vm = (c['services']['server'].get('environment') or {}).get('VIDEO_METER', '')
        check(f'{t}: the video meter off unless turned on (the server\'s VIDEO_METER empty or off)', vm in ('', 'off', None), f'VIDEO_METER={vm!r}')
    extra = services - set(base['services'])
    check(f'{t}: nothing else but the tunnel, its own proxy or a first-start helper', extra <= {'cloudflared', 'app_proxy', 'secrets', 'redis-folder'}, f'{sorted(extra)}')
    casa = 'secrets' in services
    for svc in sorted(set(base['services']) & services):
        env_skip, differ, same_skip, extra_deps = [], [], [], []
        if svc == 'server': differ.append('SLANDR_INSTALL')  # the base passes the operator's through; each template names itself
        if t == 'dokploy' and svc == 'server': differ.append('TRUST_PROXY')  # web by its own name there (checked above, 0.10.0 S123)
        if t == 'umbrel':  # the device's address; no voice (no LiveKit keys, so not "voice here" to Health)
            differ += ['BETTER_AUTH_URL', 'CLIENT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'COMPOSE_PROFILES']
            same_skip.append('restart')  # umbrelOS asks for on-failure
            if svc == 'server': env_skip += ['VIDEO_METER', 'VIDEO_METER_SECRET', 'VIDEO_METER_SHARES']  # no voice, so no meter
        if t in ('umbrel', 'casaos') and svc == 'redis':  # as uid 1000, who owns the platform's data folder (checked below)
            same_skip.append('user')
        if t == 'umbrel' and svc == 'redis':  # after the helper that gives it that folder (checked below)
            extra_deps.append('redis-folder')
        # Postgres started as its image starts it (root, then its own user) with the four capabilities that start needs:
        # the platform makes its data folder as another user (checked below, and started for real on CasaOS's)
        if t in ('umbrel', 'casaos') and svc == 'postgres':
            same_skip += ['user', 'cap_add']
        if t == 'casaos' and svc in ('livekit', 'meter'):  # as uid 1000, to read its key file or secret in the secrets folder (mode 600)
            same_skip.append('user')
        if casa:  # the secrets come from the helper's folder, read by a command in front of the image's own
            # and every other setting is written out as the base's default (checked against those below)
            differ += ['BETTER_AUTH_URL', 'BACKUP_TIME_UTC', 'GOMEMLIMIT'] + [k for k in (base['services'][svc].get('environment') or {}) if k.startswith('CALL_') or k.endswith('_QUALITY')]
            if svc == 'livekit': same_skip.append('mem_limit')
            extra_deps.append('secrets')
            env_skip += {'postgres': ['POSTGRES_PASSWORD'], 'server': ['DATABASE_URL', 'BETTER_AUTH_SECRET', 'LIVEKIT_API_SECRET', 'CLIENT_URL', 'REDIS_URL', 'VIDEO_METER_SECRET'],
                         'backup': ['DATABASE_URL', 'BETTER_AUTH_SECRET'], 'redis': ['REDISCLI_AUTH'], 'meter': ['VIDEO_METER_SECRET']}.get(svc, [])
            same_skip += {'server': ['command'], 'backup': ['entrypoint'], 'redis': ['command', 'healthcheck']}.get(svc, [])
        sa, sb = compare('base', t, base, c, svc, env_skip, differ, same_skip, extra_deps)
        if svc == 'server':  # how it was installed, for a support report (0.10.0, K9-D4): the template's own name
            check(f'{t} server: SLANDR_INSTALL is {t}', (sb.get('environment') or {}).get('SLANDR_INSTALL') == t, repr((sb.get('environment') or {}).get('SLANDR_INSTALL')))
        if casa and cfg.get('base-defaults'):
            bd = cfg['base-defaults']['services'][svc]
            for k in differ:
                if k in ('BETTER_AUTH_URL', 'SLANDR_INSTALL') or k not in (bd.get('environment') or {}): continue
                check(f'{t} {svc}: {k} is the base\'s default ({bd["environment"][k]!r})', (sb.get('environment') or {}).get(k) == bd['environment'][k], repr((sb.get('environment') or {}).get(k)))
            if svc in ('livekit', 'server'):  # (the server's since 0.10.2: SERVER_MEMORY elsewhere, 768m written in here)
                check(f'{t} {svc}: mem_limit is the base\'s default', sb.get('mem_limit') == bd.get('mem_limit'), f'{sb.get("mem_limit")} for {bd.get("mem_limit")}')
        va, vb = volumes(sa), volumes(sb)
        for target in va:
            check(f'{t} {svc}: something at {target}', target in vb, f'{sorted(vb)}')
        if svc == 'web':
            want_ports = {'casaos': [('', '8780', '80', 'tcp')]}.get(t, [])
            check(f'{t} web: published ports {want_ports or "none (the platform routes to it)"}', ports(sb) == want_ports, f'{ports(sb)}')
        if svc in ('server', 'web', 'backup', 'video'):
            check(f'{t} {svc}: this release\'s image ({version})', image(sb['image'])[1] == version, sb['image'])
    if 'livekit' in services:
        check(f'{t} livekit: LiveKit\'s settings as the base\'s (but how it gets its keys and where its webhooks go)', lk(base) == lk(c),
              f'\n{lk(c)}\n  for\n{lk(base)}')
        lkc = c['services']['livekit']['environment']['LIVEKIT_CONFIG']
        key = c['services']['server']['environment'].get('LIVEKIT_API_KEY')
        if casa:
            check(f'{t} livekit: its keys from the helper\'s file, under the server\'s key', f'key_file: {SECRETS_DIR}/livekit-keys.yaml' in lkc and f'api_key: {key}' in lkc, lkc)
        else:
            check(f'{t} livekit: its keys are the server\'s', f'{key}: {c["services"]["server"]["environment"].get("LIVEKIT_API_SECRET")}' in lkc, lkc)
    else:
        env = c['services']['server']['environment']
        check(f'{t}: without LiveKit here, voice is off or the server is told where one is', bool(env.get('LIVEKIT_URL')) or env.get('LIVEKIT_API_KEY', '') == '', json.dumps(env))
    if casa:
        s, sec = c['services'], c['services']['secrets']
        # CasaOS fills in variables twice (as it stores the app, and as it starts it): after the first pass, nothing in a
        # command, entrypoint or setting may still look like a variable, or the second pass empties it
        left = []
        for n, svc_ in s.items():
            vals = list(svc_.get('command') or []) + list(svc_.get('entrypoint') or []) + list((svc_.get('environment') or {}).values())
            left += [f'{n}: {m}' for v in vals if isinstance(v, str) for m in re.findall(r'\$[A-Za-z_{][A-Za-z0-9_]*', unescape(v))]
        check(f'{t}: nothing a second pass of Compose\'s variables would empty ($name, ${{name}})', not left, f'{left}')
        url = s['server']['environment'].get('BETTER_AUTH_URL', '')
        check(f'{t} server: the address a plain LAN default until it\'s changed', url == 'http://casaos.local:8780', url)
        check(f'{t} secrets: the backup image, this release\'s', image(sec['image']) == ('slandr-backup', version), sec['image'])
        check(f'{t} secrets: runs once, with no network', sec.get('restart') == 'no' and sec.get('network_mode') == 'none', json.dumps([sec.get('restart'), sec.get('network_mode')]))
        for svc in ('postgres', 'redis', 'server', 'backup', 'livekit'):
            dep = (s[svc].get('depends_on') or {}).get('secrets', {}).get('condition')
            check(f'{t} {svc}: starts after the helper has finished', dep == 'service_completed_successfully', json.dumps(s[svc].get('depends_on')))
            v = volumes(s[svc]).get(SECRETS_DIR)
            check(f'{t} {svc}: the secrets folder read-only', bool(v) and v.get('read_only') is True, json.dumps(v))
        sv = volumes(sec).get('/secrets')
        check(f'{t} secrets: the same folder, writable', bool(sv) and not sv.get('read_only') and sv['source'] == volumes(s['server'])[SECRETS_DIR]['source'], json.dumps(sv))
        check(f'{t} postgres: its password from the file', s['postgres']['environment'].get('POSTGRES_PASSWORD_FILE') == f'{SECRETS_DIR}/postgres_password')
        cmd = unescape(' '.join(s['server'].get('command') or []))
        check(f'{t} server: the four secrets read, then the image\'s own command', all(f'{SECRETS_DIR}/{f}' in cmd for f in ('better_auth_secret', 'livekit_api_secret', 'postgres_password', 'redis_password'))
              and cmd.endswith(SERVER_TAIL), f'{cmd}\n    (must end with the server stage\'s CMD: {SERVER_TAIL})')
        check(f'{t} server: REDIS_URL with Redis\'s password from the file', f'REDIS_URL="redis://:$(cat {SECRETS_DIR}/redis_password)@redis:6379"' in cmd, cmd)
        rc, rh = unescape('\n'.join(s['redis'].get('command') or [])), unescape(' '.join(s['redis'].get('healthcheck', {}).get('test') or []))
        check(f'{t} redis: base\'s command, with its password from the file in place of REDISCLI_AUTH, and its health check reading it',
              rc == unescape('\n'.join(base['services']['redis']['command'])).replace('$REDISCLI_AUTH', f'$(cat {SECRETS_DIR}/redis_password)')
              and f'REDISCLI_AUTH="$(cat {SECRETS_DIR}/redis_password)" redis-cli ping | grep -qx PONG' in rh, f'{rc!r}\n    {rh!r}')
        check(f'{t} redis: as uid 1000, the secrets\' owner, on the folder the helper gives it', s['redis'].get('user') == '1000:1000'
              and volumes(sec).get('/redis', {}).get('source') == volumes(s['redis'])['/data']['source'], json.dumps([s['redis'].get('user'), volumes(sec).get('/redis')]))
        ep = unescape(' '.join(s['backup'].get('entrypoint') or []))
        check(f'{t} backup: BETTER_AUTH_SECRET and the database\'s password read, as the server does, then the image\'s own command',
              f'{SECRETS_DIR}/better_auth_secret' in ep and f'{SECRETS_DIR}/postgres_password' in ep and ep.endswith(BACKUP_TAIL), f'{ep}\n    (must end with the backup stage\'s: {BACKUP_TAIL})')
    else:
        check(f'{t}: the backup service gets BETTER_AUTH_SECRET, as the server does', c['services']['backup'].get('environment', {}).get('BETTER_AUTH_SECRET') == c['services']['server']['environment'].get('BETTER_AUTH_SECRET') != None)
    if t == 'umbrel':
        # Redis's folder given to uid 1000 before each start (0.10.0): 0.9.21's Redis started as root and gave it to uid
        # 999 (run for real below)
        s, rf = c['services'], c['services'].get('redis-folder', {})
        check(f'{t} redis-folder: the backup image, this release\'s', bool(rf) and image(rf['image']) == ('slandr-backup', version), rf.get('image'))
        check(f'{t} redis-folder: runs once, with no network', rf.get('restart') == 'no' and rf.get('network_mode') == 'none', json.dumps([rf.get('restart'), rf.get('network_mode')]))
        check(f'{t} redis-folder: gives Redis\'s own folder, and only it, to uid 1000', unescape(' '.join((rf.get('entrypoint') or []) + (rf.get('command') or []))) == '/bin/sh -euc chown -R 1000:1000 /redis'
              and list(volumes(rf)) == ['/redis'] and volumes(rf)['/redis']['source'] == volumes(s['redis'])['/data']['source'], json.dumps([rf.get('command'), rf.get('volumes')]))
        dep = (s['redis'].get('depends_on') or {}).get('redis-folder', {}).get('condition')
        check(f'{t} redis: starts after redis-folder has finished', dep == 'service_completed_successfully', json.dumps(s['redis'].get('depends_on')))
    if 'cloudflared' in services and compose:
        compare('deploy/compose.yml', t, compose, c, 'cloudflared')

# CasaOS's helper, for the shell test below
# Redis's password (0.10.0, K5 S44): REDIS_URL carries it in every file, REDISCLI_AUTH is it (CasaOS: the file, above),
# and no file puts it on a command line (where every process on the machine reads it)
for name, c in cfg.items():
    if name == 'base-defaults' or 'redis' not in c['services']: continue
    r, srv_ = c['services']['redis'], c['services']['server']
    if 'secrets' not in c['services']:
        check(f'{name} server: REDIS_URL carries Redis\'s password', (srv_.get('environment') or {}).get('REDIS_URL') == f'redis://:{redis_password}@redis:6379', (srv_.get('environment') or {}).get('REDIS_URL'))
        check(f'{name} redis: REDISCLI_AUTH is it', (r.get('environment') or {}).get('REDISCLI_AUTH') == redis_password, json.dumps(r.get('environment')))
    on_line = [k for k in ('command', 'entrypoint') if redis_password in json.dumps(r.get(k)) + json.dumps(srv_.get(k))]
    check(f'{name}: Redis\'s password on no command line', not on_line, f'{on_line}')
    check(f'{name} redis: as a user of its own, never root', str(r.get('user', '')) not in ('', 'root', '0', '0:0'), json.dumps(r.get('user')))
if cfg.get('casaos'):
    folder = pairs[0].split('=', 1)[1].rsplit('/', 1)[0]
    open(folder + '/secrets.sh', 'w').write(unescape(cfg['casaos']['services']['secrets']['command'][0]))
    r = cfg['casaos']['services']['redis']
    open(folder + '/casa-redis.cmd', 'w').write('\0'.join(unescape(a) for a in r['command']))
    open(folder + '/casa-redis.health', 'w').write(unescape(r['healthcheck']['test'][1]))

# ---- Every container with the least it needs (0.10.0, K5 S91 S93 S56): no capabilities but those listed here with
# their reason, no gaining more, a read-only filesystem, a cap on its processes, never root once it runs, and Postgres
# and Redis on a network of their own with no way out, which nothing on the website's side joins
def stage_user(text, name):  # the last USER of a Dockerfile's stage (Slandr's own images set theirs)
    m = re.search(r'^FROM [^\n]* AS ' + name + r'\n(.*?)(?=^FROM |\Z)', text, re.M | re.S) if name else re.search(r'^FROM (?!.* AS )[^\n]*\n(.*)', text, re.M | re.S)
    users = re.findall(r'^USER (\S+)$', m.group(1) if m else '', re.M)
    return users[-1] if users else ''
df = open(dockerfile).read()
caddy_df = open(dockerfile.rsplit('/', 1)[0] + '/docker/caddy/Dockerfile').read()
IMAGE_USER = {'server': stage_user(df, 'server'), 'web': stage_user(df, 'web'),
              'video': stage_user(df, 'video'), 'caddy': stage_user(caddy_df, ''), 'cloudflared': '65532 (the image\'s own, nonroot)'}
ADDS = {  # who may add capabilities back, and which, and why
    'backup': ['CHOWN', 'DAC_OVERRIDE', 'FOWNER'],   # root without root's powers: reads deploy/.env, gives backups their owner
    'secrets': ['CHOWN', 'DAC_OVERRIDE', 'FOWNER'],  # CasaOS's helper: gives the platform's folders to their users
    'redis-folder': ['CHOWN', 'DAC_READ_SEARCH'],  # umbrelOS's: gives Redis's folder (0700 folders of uid 999's) to uid 1000
}
ROOT_START = {('casaos', 'postgres'), ('umbrel', 'postgres')}  # the image's own start: root, then postgres (above)
ROOT_START_CAPS = ['CHOWN', 'DAC_READ_SEARCH', 'SETUID', 'SETGID']
def nets(s): return set(s.get('networks') or {})
for name, c in cfg.items():
    if name == 'base-defaults': continue
    for svc, s in c['services'].items():
        if svc == 'app_proxy': continue  # umbrelOS's own
        who = f'{name} {svc}'
        check(f'{who}: no capabilities (cap_drop ALL)', s.get('cap_drop') == ['ALL'], json.dumps(s.get('cap_drop')))
        want_add = ROOT_START_CAPS if (name, svc) in ROOT_START else ADDS.get(svc, [])
        check(f'{who}: adds back {want_add or "none"}', sorted(s.get('cap_add') or []) == sorted(want_add), json.dumps(s.get('cap_add')))
        check(f'{who}: no gaining more (no-new-privileges)', 'no-new-privileges:true' in (s.get('security_opt') or []), json.dumps(s.get('security_opt')))
        check(f'{who}: a read-only filesystem', s.get('read_only') is True, json.dumps(s.get('read_only')))
        check(f'{who}: a cap on its processes', isinstance(s.get('pids_limit'), int) and 0 < s['pids_limit'] <= 1024, json.dumps(s.get('pids_limit')))
        user = str(s.get('user', '')) or IMAGE_USER.get(svc, '')
        if svc in ('backup', 'secrets', 'redis-folder') or (name, svc) in ROOT_START:
            pass  # root by design (above), without root's powers
        else:
            check(f'{who}: never root ({user or "root, the default"})', user not in ('', 'root', '0') and not user.startswith('0:'), json.dumps(user))
        if s.get('network_mode') in ('host', 'none'): continue
        if svc in ('postgres', 'redis'):
            check(f'{who}: on the stores\' network only', nets(s) == {'data'}, json.dumps(s.get('networks')))
        elif svc == 'server' and name == 'compose':
            check(f'{who}: on the stores\' network, the website\'s and the tunnel\'s', nets(s) == {'default', 'data', 'tunnel'}, json.dumps(s.get('networks')))
        elif svc in ('server', 'backup'):
            check(f'{who}: on the stores\' network and the website\'s', nets(s) == {'default', 'data'}, json.dumps(s.get('networks')))
        elif svc == 'cloudflared' and name == 'compose':
            check(f'{who}: on the website\'s network and the tunnel\'s', nets(s) == {'default', 'tunnel'}, json.dumps(s.get('networks')))
        else:
            check(f'{who}: not on the stores\' network', 'data' not in nets(s), json.dumps(s.get('networks')))
        # The tunnel's network (1.0.0): deploy/compose.yml's server and cloudflared, and nothing else anywhere
        if not (name == 'compose' and svc in ('server', 'cloudflared')):
            check(f'{who}: not on the tunnel\'s network', 'tunnel' not in nets(s), json.dumps(s.get('networks')))
    if 'postgres' in c['services']:
        check(f'{name}: the stores\' network has no way out (internal)', (c.get('networks') or {}).get('data', {}).get('internal') is True, json.dumps(c.get('networks')))
        # …and (1.0.0) no address on the machine in deploy/compose.yml (Docker 28's isolated gateway, the deploy/
        # scripts' floor), while the one-click templates keep data without it: their platforms run their own Docker,
        # which nothing of Slandr's checks, and Docker 27 refuses to make a network with it
        # Both families: a Docker set to give every new network IPv6 (daemon.json's default-network-opts) would give
        # the network an IPv6 gateway on the machine unless that one is isolated too
        dopts = ((c.get('networks') or {}).get('data', {}).get('driver_opts') or {})
        dopt = [dopts.get(f'com.docker.network.bridge.gateway_mode_ipv{v}') for v in (4, 6)]
        if name == 'compose':
            check('deploy/compose.yml: the stores\' network has no address on the machine (gateway_mode_ipv4 and gateway_mode_ipv6: isolated)', dopt == ['isolated', 'isolated'], json.dumps((c.get('networks') or {}).get('data')))
        else:
            check(f'{name}: the stores\' network without the isolated gateway (no Docker floor on a one-click platform)', dopt == [None, None], json.dumps((c.get('networks') or {}).get('data')))
# ---- cloudflared's metrics (1.0.0): on the tunnel's network, which has no way out and only the server and cloudflared
# join, at cloudflared's name there; its --metrics, its health check, deploy/tunnel.sh and Health (hostHealth.ts) all
# name that one address, so a later change to one of them fails here, not on a tunnel install's Health
repo_dir = dockerfile.rsplit('/', 1)[0]
if cfg.get('compose') and 'cloudflared' in cfg['compose']['services']:
    c = cfg['compose']
    tn = (c.get('networks') or {}).get('tunnel') or {}
    check('deploy/compose.yml: the tunnel\'s network has no way out (internal)', tn.get('internal') is True, json.dumps(tn))
    # …and no address on the machine (Docker 28's isolated gateway, which needs internal): the machine's programs and
    # users, and LiveKit on the machine's own network, get no answer there
    check('deploy/compose.yml: the tunnel\'s network has no address on the machine (gateway_mode_ipv4 and gateway_mode_ipv6: isolated)',
          [(tn.get('driver_opts') or {}).get(f'com.docker.network.bridge.gateway_mode_ipv{v}') for v in (4, 6)] == ['isolated', 'isolated'], json.dumps(tn))
    # Docker's floor (1.0.0): the isolated gateway needs Docker 28 (27 refuses it, 26 ignores it), so lib.sh's
    # DOCKER_FLOOR, get.sh's copy and the DigitalOcean build's guard all say 28 or more, and the same
    lib_sh = open(repo_dir + '/deploy/lib.sh').read()
    get_sh = open(repo_dir + '/deploy/get.sh').read()
    floors = [re.findall(r'^DOCKER_FLOOR=(\d+)$', t, re.M) for t in (lib_sh, get_sh)]
    floors.append(re.findall(r'"\$\{BASH_REMATCH\[1\]\}" -ge (\d+)', open(repo_dir + '/deploy/templates/digitalocean/scripts/build.sh').read()))
    check('Docker\'s floor: 28 or more, and the same in deploy/lib.sh, deploy/get.sh and the DigitalOcean build',
          all(len(f) == 1 for f in floors) and len({f[0] for f in floors}) == 1 and int(floors[0][0]) >= 28, f'{floors}')
    def fn(text, name):
        m = re.search(r'^' + name + r'\(\) \{\n.*?^\}\n', text, re.M | re.S)
        return m.group(0) if m else None
    differ = [n for n in ('docker_major_of', 'docker_update_words', 'docker_version_refusal') if not fn(lib_sh, n) or fn(lib_sh, n) != fn(get_sh, n)]
    check('deploy/get.sh: its copy of lib.sh\'s Docker version reading, update words and refusal, the same', not differ, f'{differ}')
    on = sorted(svc for svc, s in c['services'].items() if 'tunnel' in nets(s))
    check('deploy/compose.yml: only the server and cloudflared on the tunnel\'s network', on == ['cloudflared', 'server'], f'{on}')
    cf = c['services']['cloudflared']
    aliases = (((cf.get('networks') or {}).get('tunnel')) or {}).get('aliases') or []
    def metrics_of(args):
        args = list(args or [])
        return args[args.index('--metrics') + 1] if '--metrics' in args and args.index('--metrics') + 1 < len(args) else ''
    addr = metrics_of(cf.get('command'))
    host, _, port = addr.rpartition(':')
    check(f'deploy/compose.yml cloudflared: its metrics at its name on the tunnel\'s network ({addr})', bool(port) and aliases == [host] and host not in ('', '0.0.0.0', '127.0.0.1', 'localhost', '[::]', 'cloudflared'),
          f'--metrics {addr!r}, aliases there {aliases}')
    hc = metrics_of((cf.get('healthcheck') or {}).get('test'))
    check('deploy/compose.yml cloudflared: its health check asks the same address', hc == addr, f'{hc!r} for {addr!r}')
    ts = re.findall(r'--metrics (\S+)', open(repo_dir + '/deploy/tunnel.sh').read())
    check('deploy/tunnel.sh: check asks the same address', bool(ts) and set(ts) == {addr}, f'{ts} for {addr!r}')
    hh = open(repo_dir + '/apps/server/src/lib/hostHealth.ts').read()
    urls = re.findall(r'http://cloudflared[^\'"`\s]*', hh)
    check('the server\'s Health asks the same address (hostHealth.ts)', bool(urls) and set(urls) == {f'http://{addr}/ready'}, f'{urls} for http://{addr}/ready')
    others = sorted(f'{name} {svc}' for name, cc in cfg.items() for svc, s in cc['services'].items() if svc != 'cloudflared' and host
                    and any(host in ((n or {}).get('aliases') or []) for n in (s.get('networks') or {}).values() if isinstance(n, dict)))
    check(f'no other service answers to {host}', not others, f'{others}')
    # lib.sh's network_option_wanted (1.0.0) reads each network's isolated gateway from the file as it is, for
    # recreate_network and doctor: what it reads for data and the tunnel's network must be what Compose reads, so a
    # compose.yml written another way fails here, not on an install's update
    import subprocess
    lib_opts = subprocess.run(['bash', '-c', 'cd "$1" && source ./lib.sh && printf %s "$ISOLATED_OPTIONS"', '_', repo_dir + '/deploy'], capture_output=True, text=True).stdout.split()
    check('deploy/lib.sh: recreate_network compares both isolated gateways, IPv4\'s and IPv6\'s (ISOLATED_OPTIONS)',
          sorted(lib_opts) == ['com.docker.network.bridge.gateway_mode_ipv4', 'com.docker.network.bridge.gateway_mode_ipv6'], f'{lib_opts}')
    for key in ('data', 'tunnel'):
        for v in (4, 6):
            opt = f'com.docker.network.bridge.gateway_mode_ipv{v}'
            want = (((c.get('networks') or {}).get(key) or {}).get('driver_opts') or {}).get(opt) or ''
            got = subprocess.run(['bash', '-c', 'cd "$1" && source ./lib.sh && network_option_wanted "$2" "$3"', '_', repo_dir + '/deploy', key, opt],
                                 capture_output=True, text=True)
            check(f'deploy/lib.sh: network_option_wanted reads {key}\'s IPv{v} isolated gateway as Compose does ({want or "none"})', got.returncode == 0 and got.stdout.strip() == want,
                  f'rc {got.returncode}, {got.stdout.strip()!r} for {want!r}')
    # lib.sh's network_needs_recreate reads the first enable_ipv6 under networks: as the website's network's
    raw = open(repo_dir + '/deploy/compose.yml').read().split('\n')
    first = next((l.split(':', 1)[1].strip() for l in raw[next((i for i, l in enumerate(raw) if l.startswith('networks:')), len(raw)):] if 'enable_ipv6:' in l), '')
    want6 = str(((c.get('networks') or {}).get('default') or {}).get('enable_ipv6', False)).lower()
    check('deploy/compose.yml: the first enable_ipv6 under networks: is the website\'s network\'s (lib.sh reads it)', first == want6, f'{first!r} for {want6!r}')

for svc in ('server', 'web', 'video', 'caddy'):
    check(f'the {svc} image runs as a user of its own ({IMAGE_USER[svc] or "none"})', IMAGE_USER[svc] not in ('', 'root', '0'))
# The video service (0.10.0, S104): ffmpeg's own container, in every file, with no network at all, nothing from
# deploy/.env or a platform's secrets (no env_file, and no setting but each run's memory), and one volume, the work
# folder, which only the server mounts besides; a uid of its own (not the server's 1000), the image's work folder the
# server's with the service's group, and no ffmpeg left in the server's image
VIDEO_UID = IMAGE_USER['video'].split(':')[0]
check(f'the video image\'s user isn\'t the server\'s ({IMAGE_USER["video"]})', VIDEO_UID not in ('', '0', '1000', 'node'), IMAGE_USER['video'])
srv_stage = re.search(r'^FROM [^\n]* AS server\n(.*?)(?=^FROM |\Z)', df, re.M | re.S).group(1)
check('the server image carries no ffmpeg (the video service runs it)', 'bin/ffmpeg' not in srv_stage and 'bin/ffprobe' not in srv_stage, '')
check('the server image hands videos to the service (VIDEO_SERVICE_DIR=/video)', re.search(r'^ENV VIDEO_SERVICE_DIR=/video$', srv_stage, re.M) is not None, '')
check('the server image\'s node is in the video service\'s group (990)', re.search(r'groupadd --system --gid 990 slandr-video && usermod -aG slandr-video node', srv_stage) is not None, '')
for name, c in cfg.items():
    if name == 'base-defaults': continue
    s = c['services'].get('video')
    check(f'{name}: a video service', s is not None, f'{sorted(c["services"])}')
    if not s: continue
    check(f'{name} video: no network at all (network_mode none)', s.get('network_mode') == 'none' and not s.get('networks') and not s.get('ports'), json.dumps([s.get('network_mode'), s.get('networks'), s.get('ports')]))
    check(f'{name} video: no env_file, no setting but VIDEO_MEMORY_MB', 'env_file' not in s and set(s.get('environment') or {}) <= {'VIDEO_MEMORY_MB'}, json.dumps([s.get('env_file'), sorted(s.get('environment') or {})]))
    vv = s.get('volumes') or []
    check(f'{name} video: only the work volume, at /video', len(vv) == 1 and vv[0].get('type') == 'volume' and vv[0].get('target') == '/video' and not vv[0].get('read_only'), json.dumps(vv))
    if len(vv) == 1:
        src = vv[0].get('source')
        others = sorted(n for n, o in c['services'].items() if n != 'video' and any(v.get('source') == src for v in o.get('volumes') or []))
        check(f'{name} video: its volume shared with the server only', others == ['server'] and volumes(c['services']['server']).get('/video', {}).get('source') == src, json.dumps(others))
    check(f'{name} server: started after the video service', 'video' in (c['services']['server'].get('depends_on') or {}), json.dumps(c['services']['server'].get('depends_on')))

# The flags docker run takes for a service's restrictions, for the real starts below
def run_args(s):
    a = ['--user', str(s['user'])] if s.get('user') else []
    for k in ('cap_drop', 'cap_add', 'security_opt', 'tmpfs'):
        for v in s.get(k) or []: a += ['--' + k.replace('_', '-'), v]
    if s.get('read_only'): a.append('--read-only')
    if s.get('pids_limit'): a += ['--pids-limit', str(s['pids_limit'])]
    return a
if cfg.get('casaos'):
    folder = pairs[0].split('=', 1)[1].rsplit('/', 1)[0]
    for svc in ('redis', 'postgres'):
        open(f'{folder}/casa-{svc}.args', 'w').write('\0'.join(run_args(cfg['casaos']['services'][svc])))
        open(f'{folder}/casa-{svc}.image', 'w').write(cfg['casaos']['services'][svc]['image'])
# umbrelOS's Redis and the helper before it (when there is one), for the update from 0.9.21 below
if cfg.get('umbrel'):
    folder = pairs[0].split('=', 1)[1].rsplit('/', 1)[0]
    u = cfg['umbrel']['services']
    open(f'{folder}/umb-redis.args', 'w').write('\0'.join(run_args(u['redis'])))
    open(f'{folder}/umb-redis.cmd', 'w').write('\0'.join(unescape(a) for a in u['redis']['command']))
    open(f'{folder}/umb-redis.image', 'w').write(u['redis']['image'])
    open(f'{folder}/umb-redis.health', 'w').write(unescape(u['redis']['healthcheck']['test'][1]))
    open(f'{folder}/umb-base.image', 'w').write(u['postgres']['image'])  # the backup image's own base, for its helper
    rf = u.get('redis-folder')
    open(f'{folder}/umb-folder.args', 'w').write('\0'.join(run_args(rf) + ['--network', 'none', '--entrypoint', rf['entrypoint'][0]]) if rf else '')
    open(f'{folder}/umb-folder.cmd', 'w').write('\0'.join(unescape(a) for a in rf['entrypoint'][1:] + rf['command']) if rf else '')

# ---- Every image from elsewhere by version and digest, one version each wherever it's named (the backup stage's
# Postgres the database's, Caddy's two images one version, CI's and the calls harness's the same as Compose's): since
# 0.10.0 K6 in scripts/check-pins.mjs (pnpm check:pins, CI's check job), which needs no Docker
caddy_build = re.search(r'^RUN [^\n]*xcaddy build[^\n]*$', caddy_df, re.M)
check('Caddy\'s build gives its binary no file capability (XCADDY_SETCAP=0), so it runs with none and no-new-privileges',
      bool(caddy_build) and 'XCADDY_SETCAP=0' in caddy_build.group(0), caddy_build.group(0) if caddy_build else 'no xcaddy build line')

print()
print(f'{len(failed)} failed' if failed else 'All the templates match.')
sys.exit(1 if failed else 0)
PY

# ---- CasaOS's first-start helper, run for real: its script (from the template) in the backup image's own base
# (the template's Postgres: the same busybox, whose grep, for one, takes no interval over 255), under the template's own
# limits for it (no network, a read-only filesystem, no capabilities but CHOWN, DAC_OVERRIDE and FOWNER, no new
# privileges), on folders made as CasaOS makes them: the uploads folder root's, Postgres's data uid 70's with mode 0700
if [ -s "$work/secrets.sh" ]; then
  img=$(cat "$work/casa-postgres.image")
  as_root() { docker run --rm -v "$work:/w" "$img" sh -c "$1" >/dev/null 2>&1; }
  folders() { # name [db]: <name>/secrets, <name>/uploads (root's) and <name>/postgres (uid 70, 0700; with "db", a database in it)
    as_root "mkdir -p /w/$1/secrets /w/$1/uploads /w/$1/redis /w/$1/postgres && chown 70:70 /w/$1/postgres && chmod 0700 /w/$1/postgres${2:+ && echo 16 > /w/$1/postgres/PG_VERSION && chown 70:70 /w/$1/postgres/PG_VERSION}"
  }
  helper() { # folder, settings…: runs it as CasaOS would (what it says in <folder>.out: the folder is root's)
    local d=$1; shift
    docker run --rm --network none --read-only --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER \
      --security-opt no-new-privileges:true -v "$d/secrets:/secrets" -v "$d/postgres:/pgdata:ro" -v "$d/uploads:/uploads" \
      -v "$d/redis:/redis" -v "$work/secrets.sh:/secrets.sh:ro" "${@/#/-e}" "$img" sh -eu /secrets.sh > "$d.out" 2>&1
  }
  peek() { docker run --rm -v "$1/secrets:/s:ro" "$img" sh -c "cat /s/$2" 2>/dev/null; }
  meta() { docker run --rm -v "$1:/d:ro" "$img" stat -c '%u %a' "/d/$2" 2>/dev/null; }
  edit() { as_root "$1"; }
  h="$work/casa1"; folders casa1
  if helper "$h"; then
    p1=$(peek "$h" postgres_password); a1=$(peek "$h" better_auth_secret); l1=$(peek "$h" livekit_api_secret); r1=$(peek "$h" redis_password)
    if [[ $p1 =~ ^[0-9a-f]{64}$ && $a1 =~ ^[0-9a-f]{64}$ && $l1 =~ ^[0-9a-f]{64}$ && $r1 =~ ^[0-9a-f]{64}$ ]] && [ "$(printf '%s\n' "$p1" "$a1" "$l1" "$r1" | sort -u | wc -l)" = 4 ]; then ok "casaos helper, first start: four secrets made (Redis's password too), 64 hex characters each, all different"
    else bad "casaos helper, first start: the secrets aren't four different 64-character hex values"; fi
    [ "$(meta "$h" secrets/postgres_password) $(meta "$h" secrets/redis_password) $(meta "$h" secrets/livekit-keys.yaml)" = "1000 600 1000 600 1000 600" ] \
      && ok "…given to uid 1000, mode 600" || bad "…owner and mode: $(meta "$h" secrets/postgres_password), Redis's $(meta "$h" secrets/redis_password), keys $(meta "$h" secrets/livekit-keys.yaml)"
    [ "$(meta "$h" uploads | cut -d' ' -f1)" = 1000 ] && ok "…the uploads folder, made by root, given to uid 1000" || bad "…the uploads folder is still uid $(meta "$h" uploads | cut -d' ' -f1)'s"
    [ "$(meta "$h" redis | cut -d' ' -f1)" = 1000 ] && ok "…Redis's folder, made by root, given to uid 1000" || bad "…Redis's folder is still uid $(meta "$h" redis | cut -d' ' -f1)'s"
    # CasaOS's Redis for real on that folder: its command and health check from the template, as uid 1000
    rname="slandr-templates-redis-$$"
    mapfile -d '' rcmd < "$work/casa-redis.cmd"
    # (with the template's restrictions: its user, no capabilities, a read-only filesystem, 0.10.0)
    mapfile -d '' rargs < "$work/casa-redis.args"
    docker run -d --name "$rname" "${rargs[@]}" -v "$h/redis:/data" -v "$h/secrets:/run/slandr:ro" "$(cat "$work/casa-redis.image")" "${rcmd[@]}" > /dev/null 2>&1
    for _ in $(seq 20); do docker exec "$rname" sh -c "$(cat "$work/casa-redis.health")" 2>/dev/null && break; sleep 1; done
    if docker exec "$rname" sh -c "$(cat "$work/casa-redis.health")" 2>/dev/null && [ "$(docker exec "$rname" redis-cli ping 2>/dev/null)" = 'NOAUTH Authentication required.' ] \
       && [ "$(docker exec "$rname" sh -c 'REDISCLI_AUTH="$(cat /run/slandr/redis_password)" redis-cli config get appendonly' 2>/dev/null | tail -n 1)" = yes ] \
       && docker top "$rname" -o pid,args > "$work/casa-redis.top" 2>&1 && ! grep -qF "$r1" "$work/casa-redis.top"; then ok "casaos redis: healthy with the helper's password, as uid 1000 on the folder it was given, refusing anyone without it, the password on no command line"
    else bad "casaos redis didn't start as the template has it: $(docker logs "$rname" 2>&1 | tail -n 5)"; fi
    docker rm -f "$rname" > /dev/null 2>&1
    # CasaOS's Postgres for real (0.10.0): started as its image starts it, with the template's four capabilities and
    # nothing else, a read-only filesystem, its password from the helper's file; a database made, and Postgres then
    # running as its own user with no capabilities left
    pname="slandr-templates-postgres-$$"
    mapfile -d '' pargs < "$work/casa-postgres.args"
    docker run -d --name "$pname" "${pargs[@]}" -e POSTGRES_USER=slandr -e POSTGRES_DB=slandr -e POSTGRES_PASSWORD_FILE=/run/slandr/postgres_password \
      -v "$h/postgres:/var/lib/postgresql/data" -v "$h/secrets:/run/slandr:ro" "$img" > /dev/null 2>&1
    # Wait on the query itself over TCP: pg_isready answers on the socket during the image's first-start setup, whose
    # temporary server runs before the database is made (CI saw "database "slandr" does not exist" right after it)
    pq() { docker exec "$pname" sh -c "PGPASSWORD=$p1 psql -h 127.0.0.1 -U slandr -d slandr -tAc 'select 1'" 2>/dev/null | grep -qx 1; }
    for _ in $(seq 60); do pq && break; sleep 1; done
    if pq \
       && [ "$(docker exec "$pname" sh -c "ps -o user,pid | awk '\$2 == 1 { print \$1 }'; grep CapEff /proc/1/status | cut -f2")" = "postgres
0000000000000000" ]; then ok "casaos postgres: a database made with the helper's password, on the four capabilities the template gives it, then as its own user with none"
    else bad "casaos postgres didn't start as the template has it: $(docker logs "$pname" 2>&1 | tail -n 5)"; fi
    docker rm -f "$pname" > /dev/null 2>&1
    [ "$(peek "$h" livekit-keys.yaml)" = "slandr: $l1" ] && ok "…LiveKit's key file names the server's key and secret" || bad "…LiveKit's key file: $(peek "$h" livekit-keys.yaml)"
    helper "$h" && [ "$(peek "$h" postgres_password)$(peek "$h" better_auth_secret)$(peek "$h" livekit_api_secret)$(peek "$h" redis_password)" = "$p1$a1$l1$r1" ] \
      && ok "casaos helper, second start: the same secrets kept" || bad "casaos helper, second start: the secrets changed, or it failed: $(cat "$h.out")"
    if helper "$h" POSTGRES_PASSWORD=a-different-password-123 && [ "$(peek "$h" postgres_password)" = "$p1" ] && grep -q 'differs' "$h.out"; then ok "…a setting that differs later: the kept one stays, and it says so"
    else bad "…a setting that differs later: $(cat "$h.out")"; fi
    edit 'printf hand-set-auth-secret-0123456789 > /w/casa1/secrets/better_auth_secret'
    helper "$h" && [ "$(peek "$h" better_auth_secret)" = hand-set-auth-secret-0123456789 ] && ok "…a secret edited by hand: kept" || bad "…a secret edited by hand: $(cat "$h.out")"
  else
    bad "casaos helper, first start failed: $(cat "$h.out")"
  fi
  h="$work/casa2"; folders casa2
  if helper "$h" POSTGRES_PASSWORD=given-postgres-pass-0123 BETTER_AUTH_SECRET=given-auth-secret-0123456 && [ "$(peek "$h" postgres_password)" = given-postgres-pass-0123 ] \
     && [ "$(peek "$h" better_auth_secret)" = given-auth-secret-0123456 ] && [[ $(peek "$h" livekit_api_secret) =~ ^[0-9a-f]{64}$ ]]; then ok "casaos helper, settings given before the first start: used, the one not given made"
  else bad "casaos helper, settings given before the first start: $(cat "$h.out")"; fi
  h="$work/casa3"; folders casa3 db
  if ! helper "$h" && grep -q 'lock the database out' "$h.out" && [ -z "$(peek "$h" postgres_password)" ]; then ok "casaos helper, a database (uid 70's, 0700) with no password kept: refused, no new one made"
  else bad "casaos helper, a database with no password kept: $(cat "$h.out")"; fi
  h="$work/casa6"; folders casa6 db
  edit 'printf kept-postgres-password-0123 > /w/casa6/secrets/postgres_password'
  if ! helper "$h" && grep -q 'sign everyone out' "$h.out" && [ -z "$(peek "$h" better_auth_secret)" ]; then ok "casaos helper, a database whose BETTER_AUTH_SECRET is gone: refused, saying what a new one would break"
  else bad "casaos helper, a database whose BETTER_AUTH_SECRET is gone: $(cat "$h.out")"; fi
  edit 'printf kept-auth-secret-0123456789 > /w/casa6/secrets/better_auth_secret'
  if helper "$h" && [[ $(peek "$h" livekit_api_secret) =~ ^[0-9a-f]{64}$ ]] && [[ $(peek "$h" redis_password) =~ ^[0-9a-f]{64}$ ]] && [ "$(peek "$h" postgres_password)" = kept-postgres-password-0123 ]; then ok "…its LiveKit secret and Redis's password gone: new ones made (harmless), the others kept"
  else bad "…its LiveKit secret and Redis's password gone: $(cat "$h.out")"; fi
  edit ': > /w/casa6/secrets/redis_password'
  if ! helper "$h" && grep -q 'redis_password is empty' "$h.out" && grep -q 'Remove the file' "$h.out"; then ok "…Redis's password file empty: refused, saying a new one is made once the file is removed"
  else bad "…Redis's password file empty: $(cat "$h.out")"; fi
  h="$work/casa4"; folders casa4
  if ! helper "$h" 'BETTER_AUTH_SECRET=has spaces in it, not usable' && grep -q 'Nothing was saved' "$h.out" && [ -z "$(peek "$h" better_auth_secret)" ]; then ok "casaos helper, an unusable value in the settings: refused before anything is saved"
  else bad "casaos helper, an unusable value: $(cat "$h.out")"; fi
  h="$work/casa5"; folders casa5
  edit ': > /w/casa5/secrets/postgres_password'
  if ! helper "$h" && grep -q 'is empty' "$h.out" && ! grep -q 'Remove the file' "$h.out"; then ok "casaos helper, an empty secret file: refused, not made again, and not offered to be"
  else bad "casaos helper, an empty secret file: $(cat "$h.out")"; fi
  # What the containers wrote as root, removed by a container, so the folder can go
  as_root 'rm -rf /w/casa1 /w/casa2 /w/casa3 /w/casa4 /w/casa5 /w/casa6'
else
  bad "casaos: no first-start helper script found"
fi

# ---- umbrelOS's Redis after an update from 0.9.21, run for real (0.10.0): its folder made as umbrelOS makes it (uid
# 1000's); 0.9.21's Redis on it as that template started it (through the image's root entrypoint, which gives the
# folder to the image's redis user, uid 999, its AOF folder mode 0700), a key written; then the template's redis-folder
# helper (its command in the backup image's own base, the template's Postgres, as CasaOS's above) and its Redis, each
# with the template's own restrictions: healthy, as uid 1000 with no capabilities, the key kept. Without the helper
# Redis can't open its files.
if [ -s "$work/umb-redis.image" ] && [ -s "$work/umb-base.image" ]; then
  rimg=$(cat "$work/umb-redis.image"); img=$(cat "$work/umb-base.image"); u="$work/umb"
  docker run --rm -v "$work:/w" "$img" sh -c 'mkdir -p /w/umb/redis && chown 1000:1000 /w/umb/redis' > /dev/null 2>&1
  oname="slandr-templates-umb-old-$$"
  docker run -d --name "$oname" -v "$u/redis:/data" "$rimg" redis-server --appendonly yes > /dev/null 2>&1
  for _ in $(seq 20); do docker exec "$oname" redis-cli ping 2>/dev/null | grep -qx PONG && break; sleep 1; done
  docker exec "$oname" redis-cli set slandr:umb kept > /dev/null 2>&1
  docker stop -t 10 "$oname" > /dev/null 2>&1; docker rm -f "$oname" > /dev/null 2>&1
  owner=$(docker run --rm -v "$u:/d:ro" "$img" stat -c '%u %a' /d/redis /d/redis/appendonlydir 2>/dev/null | paste -sd' ')
  [ "$owner" = "999 755 999 700" ] && ok "umbrel, 0.9.21's Redis: its folder given to uid 999 (its AOF folder 0700), a key written" \
    || bad "umbrel, 0.9.21's Redis didn't leave its folder as it does on umbrelOS: $owner"
  if [ -s "$work/umb-folder.cmd" ]; then
    mapfile -d '' fargs < "$work/umb-folder.args"; mapfile -d '' fcmd < "$work/umb-folder.cmd"
    if docker run --rm "${fargs[@]}" -v "$u/redis:/redis" "$img" "${fcmd[@]}" > "$u.out" 2>&1; then ok "umbrel redis-folder: done, with the template's restrictions"
    else bad "umbrel redis-folder failed: $(tail -n 3 "$u.out")"; fi
  else
    bad "umbrel: nothing gives Redis's folder to uid 1000 before it starts (redis-folder)"
  fi
  rname="slandr-templates-umb-redis-$$"
  mapfile -d '' rargs < "$work/umb-redis.args"; mapfile -d '' rcmd < "$work/umb-redis.cmd"
  docker run -d --name "$rname" "${rargs[@]}" -e REDISCLI_AUTH=umbrel-redis-test -v "$u/redis:/data" "$rimg" "${rcmd[@]}" > /dev/null 2>&1
  for _ in $(seq 20); do docker exec "$rname" sh -c "$(cat "$work/umb-redis.health")" 2>/dev/null && break; sleep 1; done
  if docker exec "$rname" sh -c "$(cat "$work/umb-redis.health")" 2>/dev/null && [ "$(docker exec "$rname" redis-cli get slandr:umb 2>/dev/null)" = kept ] \
     && [ "$(docker exec "$rname" sh -c "awk '/^Uid:/ { print \$2 } /^CapEff:/ { print \$2 }' /proc/1/status" 2>/dev/null | paste -sd' ')" = "1000 0000000000000000" ]; then
    ok "umbrel redis after an update from 0.9.21: healthy, the key kept, as uid 1000 with no capabilities"
  else bad "umbrel redis after an update from 0.9.21: $(docker inspect -f '{{.State.Status}} exit={{.State.ExitCode}}' "$rname" 2>&1); $(docker logs "$rname" 2>&1 | tail -n 1)"; fi
  docker rm -f "$rname" > /dev/null 2>&1
  docker run --rm -v "$work:/w" "$img" rm -rf /w/umb > /dev/null 2>&1
else
  bad "umbrel: its Redis wasn't read from the template"
fi

# ---- The calls harness's LiveKit (apps/server/test/calls, 0.10.0): restricted as deploy/compose.yml's is, so the
# bad-network suites call through a LiveKit as locked down as an instance's
if (cd "$repo/apps/server/test/calls" && docker compose -f compose.yml config --format json) > "$work/calls.json" 2> "$work/calls.err" && [ -s "$work/compose.json" ]; then
  if why=$(python3 - "$work/compose.json" "$work/calls.json" <<'PY'
import json, sys
a, b = (json.load(open(f))['services']['livekit'] for f in sys.argv[1:3])
diff = [f'{k}: {b.get(k)!r} for {a.get(k)!r}' for k in ('user', 'cap_drop', 'cap_add', 'security_opt', 'read_only', 'tmpfs', 'pids_limit') if a.get(k) != b.get(k)]
print('; '.join(diff))
sys.exit(1 if diff else 0)
PY
  ); then ok "the calls harness's LiveKit: deploy/compose.yml's user, capabilities, no-new-privileges, read-only filesystem, tmpfs and process cap"
  else bad "the calls harness's LiveKit isn't restricted as deploy/compose.yml's: $why"; fi
else
  bad "the calls harness's compose.yml: docker compose config refused it: $(cat "$work/calls.err")"
fi

# ---- The manifests and the version they name
check_version() { # file, pattern (the version is its first group)
  local found
  found=$(sed -n "$2" "$1" | head -n 1)
  if [ "$found" = "$version" ]; then ok "${1#"$repo"/} names $version"
  else bad "${1#"$repo"/} names \"$found\", not package.json's $version"; fi
}
check_version "$repo/deploy/templates/umbrel/umbrel-app.yml" 's/^version: "\([0-9.]*\)"$/\1/p'
check_version "$repo/deploy/templates/casaos/docker-compose.yml" "s/^  version: '\([0-9.]*\)'\$/\1/p"
check_version "$repo/deploy/templates/dokploy/meta.json" 's/^  "version": "\([0-9.]*\)",$/\1/p'
# Dokploy's template.toml gives docker-compose.yml every setting it takes from the environment, the secrets from
# ${hash:N} (never ${password:N}, Math.random)
for v in PUBLIC_URL POSTGRES_PASSWORD BETTER_AUTH_SECRET REDIS_PASSWORD LIVEKIT_API_KEY LIVEKIT_API_SECRET; do
  if grep -q "^$v = " "$repo/deploy/templates/dokploy/template.toml"; then ok "dokploy/template.toml gives $v"
  else bad "dokploy/template.toml doesn't give $v"; fi
done
if grep -v '^[[:space:]]*#' "$repo/deploy/templates/dokploy/template.toml" | grep -q '[$]{password'; then bad "dokploy/template.toml uses \${password:N}"; fi

# The images' build context (0.9.18): .dockerignore keeps out deploy/.env and every copy of an .env anywhere (a backup
# copy before editing put every secret in BuildKit's cache, and rebuilt the server), and keeps the examples. Built for
# real from an empty image (nothing downloaded) on a folder of such files, with the repository's own .dockerignore,
# and the files the image got listed.
ctx="$work/context"
mkdir -p "$ctx/deploy" "$ctx/apps/server"
cp "$repo/.dockerignore" "$ctx/"
for f in .env .env.local .env.example deploy/.env deploy/.env.before-move deploy/.env.bak deploy/.env~ deploy/.env.example apps/server/.env deploy/setup.sh; do
  echo x > "$ctx/$f"
done
printf 'FROM scratch\nCOPY . /c/\n' > "$ctx/Dockerfile"
if docker build -q -t slandr-test-context:latest "$ctx" > /dev/null 2>&1 && cid=$(docker create slandr-test-context:latest /none 2>/dev/null); then
  got=$(docker export "$cid" | tar -t 2>/dev/null | sed -n 's|^c/||p' | grep -v '/$' | grep . | sort | tr '\n' ' ')
  docker rm "$cid" > /dev/null 2>&1; docker rmi slandr-test-context:latest > /dev/null 2>&1
  if [ "$got" = ".dockerignore .env.example Dockerfile deploy/.env.example deploy/setup.sh " ]; then ok ".dockerignore keeps every .env and copy of one out of the build, the examples in"
  else bad ".dockerignore lets in: $got"; fi
else
  bad "the build-context check couldn't build its image"
fi

echo
if [ "$fails" -gt 0 ]; then echo "templates.test.sh: $fails failed"; exit 1; fi
echo "templates.test.sh: all passed"
