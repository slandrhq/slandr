# Caddy with the layer-4 plugin (caddy-l4), for calls through strict
# networks (0.5.0): TLS for turn.<domain> on port 443 goes to LiveKit's TURN
# server, everything else to the website as before. Both versions are
# pinned; rebuild for each Caddy security release (docs/self-hosting/voice.md, TURN on port 443).
# Caddy's two images by version and digest (0.10.0), both naming the same version (scripts/check-pins.mjs checks it).
# xcaddy builds the builder image's own version (its CADDY_VERSION), so moving the two FROM lines moves Caddy itself:
# Dependabot's one PR does it.
# Compiled on the building machine for the target (Go cross-compiles), so an
# ARM64 image doesn't compile under emulation.
FROM --platform=$BUILDPLATFORM caddy:2.11.9-builder@sha256:1e0eafbcb473de84e6f1a7878dc44db8063ff1f52ff1c8974d7f06f2ff67c182 AS build
ARG TARGETOS TARGETARCH
# XCADDY_SETCAP=0: the builder image would give the binary the file capability cap_net_bind_service, which a
# container with no capabilities and no-new-privileges (0.10.0) refuses to run ("exec /usr/bin/caddy: operation not
# permitted"); deploy/compose.yml lets it have ports 80 and 443 without one
# golang.org/x/net at 0.64.0 (0.10.0 K6 at 0.62.0; 0.64.0 for GO-2026-7051 and GO-2026-7052, 2026-12-08): the one Caddy 2.11.9 brings, 0.60.0, has CVE-2026-78661. Named by one of its
# packages (http2), since xcaddy imports what --with names and the module's root has none. It sets that exact version,
# so a newer Caddy that brings a later x/net could be held back by it: when moving Caddy, drop the line if the new
# release brings 0.64.0 or later (Trivy on the image prints which it has)
# github.com/klauspost/compress at 1.20.2 (1.0.0's release run, 2026-12-18): Caddy 2.11.9 brings 1.20.1, with
# CVE-2026-116591 in zstd. Named by the module's root package; drop it when Caddy brings 1.20.2 or later
# GOTOOLCHAIN=go1.27.5: the builder image's Go is 1.27.3, and Go 1.27.5 fixes GO-2026-7051 and GO-2026-7052 in net/http
# (2026-12-08); Go fetches that release and checks it against its checksum database. Drop it when the builder has 1.27.5 or later
RUN GOTOOLCHAIN=go1.27.5 XCADDY_SETCAP=0 GOOS=$TARGETOS GOARCH=$TARGETARCH xcaddy build --with github.com/mholt/caddy-l4@v0.1.2 \
 --with golang.org/x/net/http2@v0.64.0 --with github.com/klauspost/compress@v1.20.2

FROM caddy:2.11.9-alpine@sha256:71d41fe4b1ae92a058abc87afe614178b996d8a6b96d0f4c71ae30606e5927e3
COPY --from=build /usr/bin/caddy /usr/bin/caddy
# As a user of its own (0.10.0), never root: uid 1001 (not the server's 1000), owning its certificates (/data) and its
# saved settings (/config). deploy/compose.yml lets it have ports 80 and 443 without a capability, and deploy/lib.sh
# gives an older install's two volumes, made as root's, to it once. BusyBox and OpenSSL from Alpine's fixed releases
# (found by 0.10.2's release run): the pinned caddy image carries 3.24.4's busybox 1.37.0-r31 (CVE-2026-140044, fixed
# in 1.37.0-r32: busybox, busybox-binsh, ssl_client) and libcrypto3 and libssl3 3.5.9-r0 (CVE-2026-124709 and
# CVE-2026-107494, fixed in 3.5.10-r0). Drop the upgrade once the image's own are the fixed ones.
RUN apk upgrade --no-cache busybox busybox-binsh ssl_client libcrypto3 libssl3 \
 && addgroup -S -g 1001 caddy && adduser -S -D -H -u 1001 -G caddy -h /data caddy \
 && mkdir -p /data/caddy /config/caddy && chown -R caddy:caddy /data /config
USER caddy
