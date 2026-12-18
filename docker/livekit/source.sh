#!/bin/sh
# LiveKit's source as Slandr's LiveKit builds it (docker/livekit): the release go.mod and go.sum name (Go's checksum
# database checks it), with meter.patch applied and the modules below moved past their advisories. Run in the Go image,
# from this folder: `sh source.sh <empty folder>`. The Dockerfile builds from it; CI's advisories step reads its go.mod.
set -eu
out=${1:?usage: source.sh <folder>}
here=$(cd "$(dirname "$0")" && pwd)
cd "$here"
go mod download -json github.com/livekit/livekit-server > /tmp/livekit-source.json
dir=$(sed -n 's/^\t"Dir": "\(.*\)",$/\1/p' /tmp/livekit-source.json)
[ -n "$dir" ] || { echo "source.sh: Go didn't say where LiveKit's source is" >&2; exit 1; }
cp -r "$dir/." "$out" && chmod -R u+w "$out"
cd "$out"
# The change, or nothing: a patch that doesn't apply cleanly stops here
git apply --verbose "$here/meter.patch"
# Modules LiveKit 1.13.11 brings with known advisories, each at its first fixed release (0.10.0 K11; OSV-Scanner and
# Trivy say which, and CI's advisories step reads this go.mod): golang.org/x/net 0.59.0 (CVE-2026-78661,
# CVE-2026-78669, and GO-2026-6603 to -6866), golang.org/x/crypto 0.58.0 (GO-2026-5932), klauspost/compress 1.20.1
# (GO-2026-6865), go.opentelemetry.io/otel/sdk 1.46.0 (GHSA-q7gw-24fr-5p69, 2026-11-13; 1.47.0 moves the otel core
# with it). x/net 0.64.0 (and the x/crypto 0.60.0 it requires) for GO-2026-7051 and GO-2026-7052 (2026-12-08). LiveKit's own image has them. Drop each when a LiveKit release brings it or later.
go get golang.org/x/net@v0.64.0 golang.org/x/crypto@v0.60.0 github.com/klauspost/compress@v1.20.2 go.opentelemetry.io/otel/sdk@v1.47.0
go mod download
go mod verify
