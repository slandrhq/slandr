#!/usr/bin/env bash
# Trivy over one built image (0.10.0 K6): the release's images before they're pushed (release.yml) and the released
# ones each week (security.yml). Fails on a High or Critical with a fixed package available, or a secret in a layer,
# unless .trivyignore.yaml names it at its path (each with a reason and a date: scripts/check-advisories.mjs). Highs
# and Criticals with no fix yet are printed, not failed. The image is handed to Trivy as a saved tar, so the scanner
# gets neither the Docker socket nor a registry token. Only the image's own platform is scanned (amd64 on GitHub's
# runners): arm64's are the same packages from the same Alpine and Debian releases. FFmpeg, dav1d and zlib are built
# from source in the server image and have no package record, so Trivy can't see them: CONTRIBUTING.md's release
# checklist has a line for their releases.
#   scripts/scan-image.sh <image>      (an image the local Docker has, such as slandr-server:scan)
set -euo pipefail

TRIVY=aquasec/trivy:0.76.1@sha256:790fd66d1697395d8693d1acaa1ea702406a20f109b6fc7bac8db623eca6c06c
image=${1:?usage: scripts/scan-image.sh <image>}
repo=$(cd "$(dirname "$0")/.." && pwd)
cache=${TRIVY_CACHE_DIR:-${HOME}/.cache/trivy}
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/scan-image.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$cache"
cp "$repo/.trivyignore.yaml" "$work/trivyignore.yaml"

docker save -o "$work/image.tar" "$image"
trivy() {
  docker run --rm --user "$(id -u):$(id -g)" --security-opt no-new-privileges --cap-drop ALL \
    -v "$work:/scan:ro" -v "$cache:/cache" -e TRIVY_CACHE_DIR=/cache -e TRIVY_DISABLE_VEX_NOTICE=true \
    "$TRIVY" image --input /scan/image.tar --ignorefile /scan/trivyignore.yaml --scanners vuln,secret \
    --severity HIGH,CRITICAL --no-progress --table-mode detailed "$@"
}

echo "== $image: every High and Critical, fixed or not (printed; only the next list fails)"
trivy --format table --exit-code 0
echo "== $image: fixable Highs and Criticals and secrets (any here fails)"
if ! trivy --skip-db-update --ignore-unfixed --format table --exit-code 1; then
  echo "::error::$image has a fixable High or Critical, or a secret, that .trivyignore.yaml doesn't name. Move the base image or package to the fixed version, or name it in .trivyignore.yaml at its path, with a statement and an expired_at date (CONTRIBUTING.md, Checks and tests)."
  exit 1
fi
echo "$image: no fixable High or Critical."
