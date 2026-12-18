#!/usr/bin/env bash
# The advisories in what the desktop app ships (0.10.2): OSV-Scanner over the lockfile npm wrote for the packaged app's
# own install (scripts/package.mjs keeps it as <out>/desktop-lock/package-lock.json), read against the root
# osv-scanner.toml the way CI's check job reads pnpm-lock.yaml: any advisory not accepted there fails.
#   apps/desktop/scripts/scan-staged.sh [apps/dist/desktop-lock/package-lock.json]
# OSV_CACHE: a folder for OSV's database, kept (default: a fresh one under the system's temporary folder, removed on exit).
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
lock="${1:-$root/apps/dist/desktop-lock/package-lock.json}"
[ -f "$lock" ] || { echo "No staged lockfile at $lock: package the app first (apps/desktop/scripts/package.mjs)" >&2; exit 1; }
lockdir="$(cd "$(dirname "$lock")" && pwd)"
cache=${OSV_CACHE:-}
cleanup=
if [ -z "$cache" ]; then cache=$(mktemp -d "${TMPDIR:-/tmp}/slandr-osv.XXXXXX"); cleanup=$cache; fi
trap '[ -z "$cleanup" ] || rm -rf "$cleanup"' EXIT
mkdir -p "$cache"
docker run --rm --user "$(id -u):$(id -g)" --security-opt no-new-privileges --cap-drop ALL \
  -v "$root/osv-scanner.toml:/config/osv-scanner.toml:ro" -v "$lockdir:/lock:ro" -v "$cache:/cache" \
  -e OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY=/cache \
  ghcr.io/google/osv-scanner:v2.7.0@sha256:4f3b7e2c64b9d38a5febc5a7e4a3dfef1d1362f726dea7a2ef4762b46469fcd0 \
  scan source --offline-vulnerabilities --download-offline-databases \
    --config /config/osv-scanner.toml --lockfile "/lock/$(basename "$lock")"
