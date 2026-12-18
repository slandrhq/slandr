#!/bin/sh
# The video meter links no end-to-end encryption code from LiveKit's Go server SDK (1.0.0, 100-meter-cut). Run in the
# Go image, from apps/meter, with the same GOFLAGS, GOOS and GOARCH as the build (GOFLAGS=-mod=vendor after sdk.sh):
#   sh patches/check.sh <the built binary>
# Three looks, each failing on any name from the SDK (github.com/livekit/server-sdk-go/v2) that is its e2ee packages or
# says encrypt, decrypt, cryptor or key provider, wherever in the SDK it lives (pkg/media's sample encryptor, a cryptor
# moved out of e2ee/ by a later version):
#   1. Go's list of the packages the meter is built from;
#   2. `go tool nm` on the same program linked with its symbols (the release binary has none: -s -w);
#   3. the release binary's own bytes (Go keeps each function's name in it for stack traces, stripped or not).
# Each look also has to find the SDK itself, so none passes on the wrong program or an empty file.
set -eu
bin=${1:?usage: check.sh <binary>}
[ -s "$bin" ] || { echo "check.sh: no binary at $bin" >&2; exit 1; }
mark='server-sdk-go/v2[A-Za-z0-9_/.()*]*(e2ee|[Ee]ncrypt|[Dd]ecrypt|[Cc]ryptor|KeyProvider)'
sdk='github.com/livekit/server-sdk-go/v2'
bad=0
deps=$(go list -deps .)
n=$(printf '%s\n' "$deps" | grep -cE "$mark" || true)
printf '%s\n' "$deps" | grep -qx "$sdk" || { echo "check.sh: the meter isn't built from $sdk (wrong folder?)" >&2; exit 1; }
[ "$n" -eq 0 ] || { echo "✗ go list -deps: $n package(s) of the SDK's encryption"; printf '%s\n' "$deps" | grep -E "$mark"; bad=1; }
syms=$(mktemp -d "${TMPDIR:-/tmp}/meter-syms.XXXXXX")
trap 'rm -rf "$syms"' EXIT
CGO_ENABLED=0 go build -trimpath -o "$syms/meter" .
go tool nm "$syms/meter" > "$syms/nm.txt"
grep -q "$sdk\.(\*Room)" "$syms/nm.txt" || { echo "check.sh: go tool nm found none of the SDK's symbols" >&2; exit 1; }
n=$(grep -cE "$mark" "$syms/nm.txt" || true)
[ "$n" -eq 0 ] || { echo "✗ go tool nm: $n symbol(s) of the SDK's encryption"; grep -E "$mark" "$syms/nm.txt" | head -20; bad=1; }
grep -aq "$sdk" "$bin" || { echo "check.sh: $bin doesn't name the SDK at all (not the meter?)" >&2; exit 1; }
n=$(grep -acE "$mark" "$bin" || true)
[ "$n" -eq 0 ] || { echo "✗ $bin: $n line(s) naming the SDK's encryption"; bad=1; }
[ "$bad" -eq 0 ] || { echo "check.sh: the meter links end-to-end encryption code from LiveKit's Go SDK (apps/meter/patches/PATCHES.md)" >&2; exit 1; }
echo "check.sh: none of the SDK's end-to-end encryption code in the meter (go list -deps, go tool nm, the binary's bytes)"
