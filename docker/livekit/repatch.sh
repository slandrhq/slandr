#!/bin/sh
# Moves Slandr's LiveKit to another LiveKit release: docker/livekit/repatch.sh v1.13.12
# It fetches that release's source (the Go module, checked by Go's checksum database), prepares it as the image does
# (source.sh: meter.patch, the modules moved past their advisories) and builds it, in the same Go image the Dockerfile builds with. It stops, saying where, when the patch doesn't apply or
# the build fails: then the change is redone by hand on the new source (PATCHES.md says what it must do) and
# `git diff` of the changed files written back to meter.patch. On success it moves go.mod and go.sum to the release and
# prints the commit to write into the Dockerfile's and go.mod's comments. Then: build the image, and run its test
# (apps/meter, TestSlandrLiveKit; CI's livekit job).
set -eu
tag=${1:?usage: docker/livekit/repatch.sh vX.Y.Z (a LiveKit release tag)}
case $tag in v[0-9]*.[0-9]*.[0-9]*) ;; *) echo "repatch: $tag isn't a release tag (vX.Y.Z)" >&2; exit 2 ;; esac
here=$(cd "$(dirname "$0")" && pwd)
image=$(sed -n 's/^FROM --platform=\$BUILDPLATFORM \(golang:[^ ]*\) AS build$/\1/p' "$here/Dockerfile")
[ -n "$image" ] || { echo "repatch: no Go image found on the Dockerfile's build stage" >&2; exit 1; }
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e GOFLAGS=-mod=mod -e CGO_ENABLED=0 -e GOTOOLCHAIN=local -e TAG="$tag" \
  -v "$here:/pin" -w /pin "$image" sh -ec '
    # go.mod names the release, go.sum its two hashes from the checksum database; nothing else (LiveKit'"'"'s own go.mod
    # pins the rest)
    go mod edit -require="github.com/livekit/livekit-server@$TAG"
    : > go.sum
    go mod download github.com/livekit/livekit-server
    # The commit, from the release'"'"'s record in the module cache (go mod download -json leaves it out)
    commit=$(sed -n "s/.*\"Hash\":\"\([0-9a-f]*\)\".*/\1/p" "$(go env GOMODCACHE)/cache/download/github.com/livekit/livekit-server/@v/$TAG.info")
    mkdir /tmp/src
    if ! sh source.sh /tmp/src; then
      echo "repatch: meter.patch does NOT apply to LiveKit $TAG, or a module source.sh moves no longer moves: redo it by hand (docker/livekit/PATCHES.md)" >&2
      exit 1
    fi
    cd /tmp/src
    go build -o /dev/null ./cmd/server || { echo "repatch: LiveKit $TAG with meter.patch does NOT build" >&2; exit 1; }
    go vet ./pkg/sfu/ ./pkg/rtc/ ./pkg/service/ || { echo "repatch: go vet fails on the patched packages" >&2; exit 1; }
    echo "repatch: meter.patch applies to LiveKit $TAG (commit ${commit:-not recorded}) and builds; go.mod and go.sum name it now."
    echo "repatch: write the commit into the Dockerfile and go.mod comments, then build the image and run its test."'
