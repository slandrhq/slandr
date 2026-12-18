#!/usr/bin/env bash
# docker run, with the restrictions deploy/compose.yml gives a service (0.10.0): CI starts Slandr's server and web images
# through this, so every API suite and the web image's checks run against containers as locked down as an instance's.
# Read from deploy/compose.yml itself (docker compose config), so the two can't drift apart: the service's user, its
# capabilities (none, and any it adds back), no-new-privileges, the read-only filesystem, its tmpfs folders, the cap on
# its processes, its sysctls (not on the host's network, where a container can't set them), and an empty volume of its
# own wherever Compose mounts a named one (the uploads, the server's /tmp, nginx's cache and logs), but the ones two
# services share (RUN_AS_COMPOSE_SHARE, by default video_work, the work volume of the server and the video service,
# 0.10.0): those are the Docker volume of that name, so the two containers started this way share it as under Compose.
# No network where Compose gives none (network_mode: none, the video service). Folders of deploy/ that Compose mounts
# (the host helper's, the desktop packages), the network otherwise, ports and settings are the caller's.
#   scripts/run-as-compose.sh video -d --name video --restart unless-stopped slandr-video:ci
#   scripts/run-as-compose.sh server -d --name slandr --network host -e DATABASE_URL … slandr-server:ci
#   scripts/run-as-compose.sh web --print      (the flags alone, one a line)
set -euo pipefail
svc=${1:?Usage: scripts/run-as-compose.sh <service> [docker run arguments…] (or --print)}
shift
root=$(cd "$(dirname "$0")/.." && pwd)
# deploy/compose.yml reads deploy/.env (env_file) and needs its secrets set: stand-ins, only to read the file
made=
if [ ! -e "$root/deploy/.env" ]; then : > "$root/deploy/.env"; made=1; fi
trap '[ -z "$made" ] || rm -f "$root/deploy/.env"' EXIT
# Every profile, so a service that starts only with one (the video meter's own, since it's off by default) is there too
json=$(REDIS_PASSWORD=stand-in VIDEO_METER_SECRET=stand-in POSTGRES_PASSWORD=stand-in TURN_DOMAIN='' PUBLIC_URL=https://slandr.example COMPOSE_PROFILES=voice,caddy,tunnel,meter \
  docker compose -f "$root/deploy/compose.yml" config --format json)
host_net=
for a in "$@"; do case $a in --network=host | --net=host | host) host_net=1 ;; esac; done
# Into a file first: a service that isn't there stops here, rather than running the image with none of its restrictions
flagfile=$(mktemp)
trap '[ -z "$made" ] || rm -f "$root/deploy/.env"; rm -f "$flagfile"' EXIT
python3 -c '
import json, sys
svc, host_net, share = sys.argv[1], sys.argv[2] == "1", sys.argv[3].split()
s = json.load(sys.stdin)["services"].get(svc)
if s is None: sys.exit(f"deploy/compose.yml has no service {svc}")
a = ["--user", str(s["user"])] if s.get("user") else []
for k in ("cap_drop", "cap_add", "security_opt", "tmpfs"):
    for v in s.get(k) or []: a += ["--" + k.replace("_", "-"), v]
if s.get("read_only"): a.append("--read-only")
if s.get("pids_limit"): a += ["--pids-limit", str(s["pids_limit"])]
if not host_net:
    for k, v in (s.get("sysctls") or {}).items(): a += ["--sysctl", f"{k}={v}"]
if s.get("network_mode") == "none": a += ["--network", "none"]
for v in s.get("volumes") or []:
    if v["type"] == "volume": a += ["--mount", "type=volume," + ("src=" + v["source"] + "," if v.get("source") in share else "") + "dst=" + v["target"]]
print(*a, sep="\0", end="")
' "$svc" "$host_net" "${RUN_AS_COMPOSE_SHARE-video_work}" <<<"$json" > "$flagfile"
mapfile -d '' flags < "$flagfile"
if [ "${1:-}" = --print ]; then printf '%s\n' "${flags[@]}"; exit 0; fi
docker run "${flags[@]}" "$@"
