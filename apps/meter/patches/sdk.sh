#!/bin/sh
# LiveKit's Go server SDK as the video meter builds it (1.0.0, 100-meter-cut): the version apps/meter/go.mod names
# (downloaded and checked against go.sum here), in a vendor folder made at build, with server-sdk-go.patch applied and
# its end-to-end encryption code removed, so the meter's binary carries none of it (PATCHES.md says what and why;
# check.sh proves it on the binary). Run in the Go image, in a writable copy of apps/meter (the image's /src, or a copy
# of it: it writes vendor/ beside go.mod):
#   sh patches/sdk.sh
# Then build, test or list with GOFLAGS=-mod=vendor. go.mod and go.sum are unchanged, so Go's build info names the SDK
# by its own path and version (v2.19.0, no replacement) for image scanners, and Dependabot moves it as before.
# Stops, naming why, if the patch doesn't apply cleanly to the new version, if a path it removes isn't there, if any of
# the SDK's code left in the vendor folder still names its encryption packages, or if the patched SDK brings a module
# the published one doesn't.
set -eu
# Its own surroundings can't steer it: no -modfile, -mod or workspace from outside, and no git repository around the
# vendor folder (git apply in a repository applies relative to its root, and skips what isn't there)
export GOFLAGS='' GOWORK=off
here=$(cd "$(dirname "$0")" && pwd)
sdk=github.com/livekit/server-sdk-go/v2
cd "$here/.."
go mod download && go mod verify
version=$(go list -mod=readonly -m -f '{{.Version}}' "$sdk")
[ -n "$version" ] || { echo "sdk.sh: go.mod doesn't name $sdk" >&2; exit 1; }
go mod vendor
dir="$here/../vendor/$sdk"
[ -d "$dir" ] || { echo "sdk.sh: go mod vendor left no $sdk (does the meter still import it?)" >&2; exit 1; }
dir=$(cd "$dir" && pwd)
GIT_CEILING_DIRECTORIES=$(dirname "$dir")
export GIT_CEILING_DIRECTORIES
cd "$dir"
! git rev-parse --is-inside-work-tree > /dev/null 2>&1 || { echo "sdk.sh: $dir is inside a git work tree; git apply would apply elsewhere" >&2; exit 1; }
# The change, or nothing: a hunk that doesn't apply to this version stops here (re-cut it: PATCHES.md)
git apply --verbose "$here/server-sdk-go.patch" || { echo "sdk.sh: server-sdk-go.patch doesn't apply to $sdk $version; re-cut it (apps/meter/patches/PATCHES.md)" >&2; exit 1; }
# The end-to-end encryption code itself: its packages, and the two root files that wrap them (frame encryptors, the
# audio cipher)
for f in e2ee e2ee.go encryption.go; do
  [ -e "$f" ] || { echo "sdk.sh: $sdk $version has no $f; its end-to-end encryption code moved: re-cut the patch (PATCHES.md)" >&2; exit 1; }
  rm -r "$f"
done
# pkg/media's sample encryptor and decryptor (AES-GCM), when go mod vendor brought pkg/media (only if the meter
# imports it; it doesn't today). Without them, and without encryption.go, pkg/media doesn't compile: the build stops.
rm -f pkg/media/encryptor.go pkg/media/decryptor.go
# vendor/modules.txt no longer lists the removed packages
sed -i "\\|^$sdk/e2ee\\(/.*\\)\\{0,1\\}\$|d" "$here/../vendor/modules.txt"
# Nothing left in the vendor folder still reaches for them (go mod vendor brings no tests or examples)
left=$(grep -rlE "$sdk/e2ee|EncryptGCMAudioSample|DecryptGCMAudioSample|DeriveKeyFrom" --include='*.go' . || true)
[ -z "$left" ] || { echo "sdk.sh: $sdk $version still names its encryption in: $left; re-cut the patch (PATCHES.md)" >&2; exit 1; }
cd "$here/.."
# The patch takes packages out and brings no module in, so the licence list the image makes from go.mod's own graph
# (Dockerfile: GOFLAGS=-mod=readonly) names every module the meter is built from
mods='{{with .Module}}{{if not .Main}}{{.Path}}{{end}}{{end}}'
published=$(go list -mod=readonly -deps -f "$mods" . | sort -u)
patched=$(go list -mod=vendor -deps -f "$mods" . | sort -u)
new=$(printf '%s\n' "$patched" | grep -vxF "$published" || true)
[ -z "$new" ] || { echo "sdk.sh: the patched SDK brings modules the published one doesn't: $new" >&2; exit 1; }
echo "sdk.sh: $sdk $version, patched, in vendor/$sdk (build with GOFLAGS=-mod=vendor)"
