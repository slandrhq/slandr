# Slandr's LiveKit (0.10.0, K11, k11d-lk): LiveKit's own server, built from its published source with one change for
# Slandr's video meter (meter.patch; what it changes and why: PATCHES.md). LiveKit is Apache-2.0: its LICENSE and NOTICE
# are in the image beside the change, in /usr/share/doc/livekit-server.
# The source is LiveKit v1.13.11 (tag v1.13.11, commit 385aa40f9292fe1db8caad87301e4b285b7c198a), fetched as the Go
# module and checked against go.sum, so the build stops if it isn't exactly that release. Moving LiveKit: repatch.sh.
# Compiled on the building machine for the target (Go cross-compiles), so an ARM64 image doesn't compile under emulation.
FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS build
ARG TARGETOS TARGETARCH
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-mod=mod
WORKDIR /pin
COPY go.mod go.sum meter.patch source.sh go-licenses.sh ./
# LiveKit's source with the change and the modules moved past their advisories (source.sh, which CI's advisories step
# reads too)
RUN mkdir /src && sh source.sh /src
WORKDIR /src
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/livekit-server ./cmd/server
# Each Go module the program is built from (for the target's platform) with a licence Slandr may ship, or no image; each
# one's licence and notice go in it, with modules.txt listing them (THIRD-PARTY-NOTICES.md; read round 4, S1)
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH sh /pin/go-licenses.sh ./cmd/server /out/modules > /out/modules.txt \
 && mv /out/modules.txt /out/modules/

# Nothing but the program, its CA roots, LiveKit's licence and notice with Slandr's change beside them, and its modules'
# licences and notices (/usr/share/doc/livekit-server/modules, modules.txt the list). As nobody
# (65534), as deploy/compose.yml runs LiveKit; every port it opens is above 1024.
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/livekit-server /livekit-server
COPY --from=build /src/LICENSE /src/NOTICE /usr/share/doc/livekit-server/
COPY --from=build /out/modules /usr/share/doc/livekit-server/modules/
COPY PATCHES.md meter.patch /usr/share/doc/livekit-server/
USER 65534:65534
ENTRYPOINT ["/livekit-server"]
