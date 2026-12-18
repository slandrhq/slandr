# syntax=docker/dockerfile:1
# Slandr's images, for x86-64 and ARM64 (a Raspberry Pi 5):
#   docker build --target server     the API (Fastify + Socket.IO), migrating on start
#   docker build --target web        nginx with the built client, in front of the API
#   docker build --target backup     the backup service (0.9.18): backups, their schedule, how many are kept, copies off the machine
#   docker build --target video      the video service (0.10.0): ffmpeg and ffprobe, as a user of their own, for the server
# deploy/compose.yml builds and runs them with Postgres and Redis.
# Every image they start from is named by its exact version and its digest (0.10.0), the multi-platform one that serves
# both x86-64 and ARM64, so every machine builds on the same bytes; CONTRIBUTING.md says how to move one.

FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate
WORKDIR /repo

# Dependencies first, so a code change doesn't reinstall them.
FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/client/package.json apps/client/
COPY packages/shared/package.json packages/shared/
COPY packages/interface/package.json packages/interface/
COPY packages/plugin/package.json packages/plugin/
COPY apps/backup/package.json apps/backup/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @slandr/shared build \
 && pnpm --filter @slandr/client build \
 && pnpm --filter @slandr/server build
# The ready-made lists a filter can start from (0.9.12). The slurs list isn't in the repository: it is fetched
# here from its public source at a pinned commit, checked against the checksum it had when it was chosen, and
# put beside the app with its licence.
RUN node apps/server/scripts/fetch-lists.mjs
# The server with its production dependencies only (shared included), and the showcase seeds `deploy/slandr showcase`
# builds from (0.9.19, apps/server/showcase: Slandr Tour's seed and its pictures). Its dist carries the language
# catalogs (0.9.20: the server's build copies packages/shared/locales to dist/locales, read by lib/i18n.ts), and the
# release's Public Interface manifest as /app/PUBLIC-INTERFACE.json (0.9.21: GET /api/instance/interface serves it).
# Without drizzle-kit and what only it brings (0.10.0 K6: two esbuilds and their Go binaries), which Better Auth names as
# an optional peer and so pnpm deploys; the build stops if anything Slandr imports needs them (prune-deploy.mjs).
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter @slandr/server deploy --prod --legacy /out/server \
 && cp -r apps/server/dist /out/server/dist \
 && rm -rf /out/server/lists && cp -r apps/server/lists /out/server/lists \
 && rm -rf /out/server/fonts && cp -r apps/server/fonts /out/server/fonts \
 && rm -rf /out/server/showcase && cp -r apps/server/showcase /out/server/showcase \
 && cp interface/manifest.json /out/server/PUBLIC-INTERFACE.json \
 && node apps/server/scripts/prune-deploy.mjs /out/server
# The backup service (0.9.18): one file, its dependencies bundled in.
RUN pnpm --filter @slandr/backup build

# ffmpeg and ffprobe for videos (0.9.18, apps/server/src/lib/video.ts): built here from FFmpeg's own release, pinned and
# checked, with only what Slandr asks of them: the MP4 and WebM containers, the decoders for one cover frame (H.264,
# H.265, VP8, VP9, and AV1 through dav1d), PNG out, and no network. Static, about 16 MB for the two. Debian's package
# would add about 640 MB (170 MB compressed: Mesa, LLVM, hundreds of libraries) and every codec there is to parse
# untrusted files with; a full static build about 270 MB. LGPL 2.1 or later (no --enable-gpl, nothing GPL linked in);
# dav1d is BSD-2-Clause, zlib its own licence. Their texts, the sources' addresses and checksums and this configure line
# go in the video image's /licenses/ffmpeg (THIRD-PARTY-NOTICES.md), and each release publishes these exact source tarballs beside its
# images (.github/workflows/release.yml reads the versions and checksums below).
# The checksums were taken from tarballs whose signatures were checked: FFmpeg's release key (FCF9 86EA 15E6 E293 A564
# 4F10 B432 2F04 D676 58D8) and zlib's author's (5ED4 6A67 21D3 6558 7791 E2AA 783F CD8E 58BC AFBA); dav1d's is the
# one VideoLAN publishes beside it. A newer release: check its signature, then change a version and its checksum
# together. The builder is Debian bookworm, pinned by digest. filter_units (0.9.19, part twelve) takes H.264's SEI out of
# each copy (a camcorder's date and GPS); h264_metadata is enabled only so H.264's coded-bitstream reader, which
# filter_units needs, is built in.
FROM debian:bookworm-slim@sha256:7c7b2c966bc9ee8cedfeef67e0e279108992c77681fa595db4a9d65c06ccc587 AS ffmpeg
ARG FFMPEG_VERSION=9.0.2
ARG FFMPEG_SHA256=8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e
ARG DAV1D_VERSION=1.5.4
ARG DAV1D_SHA256=686616b7c69eb88d44459391ab25cac13b6647a3b288835c5784e71c1514a5c5
ARG ZLIB_VERSION=1.3.2
ARG ZLIB_SHA256=bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils build-essential nasm pkg-config meson ninja-build \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN curl -fsSLO --retry 4 --retry-all-errors --connect-timeout 30 https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz \
 && curl -fsSLO --retry 4 --retry-all-errors --connect-timeout 30 https://download.videolan.org/pub/videolan/dav1d/${DAV1D_VERSION}/dav1d-${DAV1D_VERSION}.tar.xz \
 && curl -fsSLO --retry 4 --retry-all-errors --connect-timeout 30 https://github.com/madler/zlib/releases/download/v${ZLIB_VERSION}/zlib-${ZLIB_VERSION}.tar.gz \
 && echo "${FFMPEG_SHA256}  ffmpeg-${FFMPEG_VERSION}.tar.xz" | sha256sum -c - \
 && echo "${DAV1D_SHA256}  dav1d-${DAV1D_VERSION}.tar.xz" | sha256sum -c - \
 && echo "${ZLIB_SHA256}  zlib-${ZLIB_VERSION}.tar.gz" | sha256sum -c - \
 && tar xf dav1d-${DAV1D_VERSION}.tar.xz && tar xf ffmpeg-${FFMPEG_VERSION}.tar.xz && tar xf zlib-${ZLIB_VERSION}.tar.gz
RUN cd zlib-${ZLIB_VERSION} && ./configure --static --prefix=/opt/zlib && make -j"$(nproc)" install
RUN cd dav1d-${DAV1D_VERSION} \
 && meson setup build --buildtype=release --default-library=static --prefix=/opt/dav1d --libdir=lib -Denable_tools=false -Denable_tests=false \
 && ninja -C build install
RUN cd ffmpeg-${FFMPEG_VERSION} && PKG_CONFIG_PATH=/opt/dav1d/lib/pkgconfig:/opt/zlib/lib/pkgconfig ./configure --prefix=/opt/ffmpeg \
   --pkg-config-flags=--static --extra-cflags=-I/opt/zlib/include --extra-ldflags="-static -L/opt/zlib/lib" --enable-static --disable-shared \
   --disable-debug --disable-doc --disable-ffplay --disable-autodetect --disable-network --disable-everything --enable-small \
   --enable-protocol=file,pipe --enable-demuxer=mov,matroska,avi,mpegts,asf,flv --enable-muxer=mp4,webm,image2pipe,mov,3gp,matroska,avi,mpegts,asf,flv \
   --enable-decoder=h264,hevc,vp8,vp9,libdav1d,aac,ac3,mp3,flv --enable-parser=h264,hevc,vp8,vp9,av1,aac,opus,vorbis,mpegaudio,ac3 \
   --enable-bsf=aac_adtstoasc,vp9_superframe,extract_extradata,filter_units,h264_metadata --enable-encoder=png --enable-zlib --enable-libdav1d \
   --enable-filter=buffer,buffersink,format,scale,null,transpose,hflip,vflip,rotate \
 && make -j"$(nproc)" && make install && strip /opt/ffmpeg/bin/ffmpeg /opt/ffmpeg/bin/ffprobe \
 && mkdir -p /opt/licenses && cp COPYING.LGPLv2.1 LICENSE.md /opt/licenses/ && cp ../dav1d-${DAV1D_VERSION}/COPYING /opt/licenses/dav1d-COPYING \
 && cp ../zlib-${ZLIB_VERSION}/LICENSE /opt/licenses/zlib-LICENSE \
 && { echo "ffmpeg and ffprobe ${FFMPEG_VERSION}, LGPL-2.1-or-later (COPYING.LGPLv2.1, LICENSE.md)"; \
      echo "  source: https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz  sha256 ${FFMPEG_SHA256}"; \
      echo "  $(/opt/ffmpeg/bin/ffmpeg -hide_banner -version | grep '^configuration:')"; \
      echo "dav1d ${DAV1D_VERSION}, BSD-2-Clause (dav1d-COPYING)"; \
      echo "  source: https://download.videolan.org/pub/videolan/dav1d/${DAV1D_VERSION}/dav1d-${DAV1D_VERSION}.tar.xz  sha256 ${DAV1D_SHA256}"; \
      echo "zlib ${ZLIB_VERSION}, the zlib licence (zlib-LICENSE)"; \
      echo "  source: https://github.com/madler/zlib/releases/download/v${ZLIB_VERSION}/zlib-${ZLIB_VERSION}.tar.gz  sha256 ${ZLIB_SHA256}"; \
      echo "The same three source tarballs are published with each Slandr release, beside its images."; \
      echo "Built by Slandr's Dockerfile (the ffmpeg stage); see THIRD-PARTY-NOTICES.md in Slandr's source."; } > /opt/licenses/SOURCES.txt
# The video service's runner (0.10.0, S104, docker/video/runner.c): one static program, after ffmpeg so changing it
# doesn't build ffmpeg again. The work volume's folder as the server lays it out: the server's (uid 1000, node in the
# server image), group slandr-video (990, this service's), mode 2750; the image whose container mounts the empty volume
# first gives it these, and both images have the same.
COPY docker/video/runner.c /src/runner.c
RUN gcc -O2 -Wall -Wextra -Werror -static -o /opt/ffmpeg/bin/slandr-video /src/runner.c && strip /opt/ffmpeg/bin/slandr-video \
 && mkdir -p /opt/video-volume/video && chown 1000:990 /opt/video-volume/video && chmod 2750 /opt/video-volume/video

# The video service (0.10.0, S104): ffmpeg and ffprobe run here, not in the server's container. Nothing else is in the
# image (no shell, no libraries: all three programs are static), it runs as slandr-video (uid and gid 990), and
# deploy/compose.yml gives it no network, no secrets, none of Linux's capabilities and only the work volume it shares
# with the server (/video). A decoder bug in ffmpeg then reaches neither the server's secrets nor the uploads, Postgres,
# Redis or anything on a network.
FROM scratch AS video
COPY --from=ffmpeg /opt/ffmpeg/bin/ffmpeg /opt/ffmpeg/bin/ffprobe /opt/ffmpeg/bin/slandr-video /usr/local/bin/
COPY --from=ffmpeg /opt/licenses /licenses/ffmpeg
COPY --from=ffmpeg /opt/video-volume/ /
USER 990:990
ENV VIDEO_DIR=/video
# Checked every 2 s while it starts (deploy/update.sh waits for every service healthy), then every half minute
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 CMD ["/usr/local/bin/slandr-video", "health"]
ENTRYPOINT ["/usr/local/bin/slandr-video"]

# The video meter (0.10.0, K11, apps/meter): Go, built on the builder's own platform for the target's (no emulation)
FROM --platform=$BUILDPLATFORM golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS meter-build
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY apps/meter/go.mod apps/meter/go.sum ./
RUN go mod download && go mod verify
COPY apps/meter/ ./
# LiveKit's Go server SDK without its end-to-end encryption code (1.0.0; apps/meter/patches/PATCHES.md): patched in a
# vendor folder made here, and every go command below builds from it. go.mod is unchanged, so the binary's build info
# names the SDK by its own version for image scanners. sdk.sh stops the build if the patch doesn't apply to the SDK
# go.mod names (a Dependabot move), and check.sh stops it if the built program still links any of that code.
RUN sh patches/sdk.sh
ENV GOFLAGS=-mod=vendor
# Stamped with Slandr's version, package.json's, as the server's image says its own (read round 4: it said "dev")
COPY package.json /slandr/package.json
RUN version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' /slandr/package.json) && [ -n "$version" ] \
 && CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w -X main.version=$version" -o /out/slandr-meter . \
 && GOOS=$TARGETOS GOARCH=$TARGETARCH sh patches/check.sh /out/slandr-meter
# Each Go module it's built from with a licence Slandr may ship, or no image; each one's licence and notice go in it
# (THIRD-PARTY-NOTICES.md)
COPY docker/livekit/go-licenses.sh /usr/local/bin/go-licenses.sh
# Listed from the module cache (-mod=readonly: each module's own folder, with its licence; sdk.sh checked the patched SDK
# brings no module of its own), so the SDK is listed by its own path and version, marked as changed (apps/meter/patches;
# its patch is beside the list)
RUN GOFLAGS=-mod=readonly GOOS=$TARGETOS GOARCH=$TARGETARCH sh /usr/local/bin/go-licenses.sh . /out/licenses > /out/licenses.txt \
 && sed -i 's|^\(github\.com/livekit/server-sdk-go/v2 v[^ ]* Apache-2\.0\)$|\1, changed by Slandr (server-sdk-go.patch, beside this list)|' /out/licenses.txt \
 && grep -q '^github\.com/livekit/server-sdk-go/v2 .*changed by Slandr' /out/licenses.txt

# A hidden listener in each call that counts what video and sound a call really carries and tells the server. Nothing
# else is in the image (no shell, no libraries: the program is static) but the CA roots, which a LiveKit elsewhere over
# wss:// needs for the TLS handshake (deploy/voice.sh elsewhere wss://…; round 1, S1). It runs as nobody (65534), and
# deploy/compose.yml gives it a read-only filesystem, no capability and no disk: it keeps no payload and writes nothing.
FROM scratch AS meter
COPY --from=meter-build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=meter-build /out/slandr-meter /usr/local/bin/slandr-meter
COPY --from=meter-build /out/licenses.txt /out/licenses /usr/share/doc/slandr-meter/
COPY apps/meter/patches/PATCHES.md apps/meter/patches/server-sdk-go.patch /usr/share/doc/slandr-meter/
USER 65534:65534
ENTRYPOINT ["/usr/local/bin/slandr-meter"]

FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS server
# HOME in /tmp (0.10.0): the rest of the container is read-only in deploy/compose.yml, /tmp its volume, and fontconfig
# keeps its caches in the home folder (~/.cache/fontconfig, ~/.fontconfig); without one it can write, the first card
# drawn after a start logged "Fontconfig error: No writable cache directories"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 STORAGE_DRIVER=disk UPLOADS_DIR=/data/uploads HOME=/tmp
# The card a public server draws itself (0.9.18, apps/server/src/lib/serverCard.ts): Newsreader and Public Sans come
# with the server (apps/server/fonts), and these two give it emoji (Noto Color Emoji) and the icon editor's symbols
# (DejaVu Sans), about 14 MB, so a card looks the same in every app. Both are Debian's, under the OFL and DejaVu's
# licence (THIRD-PARTY-NOTICES.md). fontconfig's settings (68 KB) let the emoji, a bitmap font, be drawn at the text's
# size; without them it comes out at its own 109 px, and every drawing logs that there are none.
# npm and npx out (0.10.0 K6): the image starts node itself and never runs them, and npm's own packages carried the
# image's fixable advisories (Trivy, scripts/scan-image.sh)
# PAM, zstd and zlib from Debian's fixed releases (0.10.2): the pinned node image, and node's newest bookworm digests
# too (24.22.3 and 24.23.0, 2026-12-01), carry 1.5.2-6+deb12u2, 1.5.4+dfsg2-5 and 1:1.2.13.dfsg-1, with three fixable
# Highs between them (CVE-2025-6020, CVE-2026-124851, CVE-2026-85091; Trivy, scripts/scan-image.sh). Drop the upgrade
# once the image's own are the fixed ones. util-linux, glibc and shadow too (1.0.0's release run, 2026-12-18: CVE-2026-53613
# fixed in 2.38.1-5+deb12u4, CVE-2026-136270 in 2.36-9+deb12u15, CVE-2026-150246 in 1:4.13.1+dfsg1-0+deb12u1).
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig-config fonts-noto-color-emoji fonts-dejavu-core \
 && apt-get install -y --no-install-recommends --only-upgrade libpam-modules libpam-modules-bin libpam-runtime libpam0g libzstd1 zlib1g \
    bsdutils libblkid1 libmount1 libsmartcols1 libuuid1 mount util-linux util-linux-extra libc6 libc-bin login passwd \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
COPY --from=build --chown=node:node /out/server ./
# ffmpeg and ffprobe aren't here since 0.10.0 (S104): videos are handed to the video service (the video stage) through
# the work volume at /video (VIDEO_SERVICE_DIR, lib/video.ts), which node reaches as a member of slandr-video (990)
RUN mkdir -p /data/uploads && chown node:node /data/uploads \
 && groupadd --system --gid 990 slandr-video && usermod -aG slandr-video node
COPY --from=ffmpeg /opt/video-volume/ /
ENV VIDEO_SERVICE_DIR=/video
# The server's memory outside Node's heap (0.10.2). Two defaults, the system's own settings, not Slandr's:
#  - MALLOC_ARENA_MAX=2: glibc gives each thread that allocates an arena of its own (up to eight per core), and what an
#    arena has freed stays the process's. Image work (sharp's libvips, on libuv's four threads) leaves a dozen or more
#    of them, each holding tens of megabytes it no longer uses. Two arenas hold it all.
#  - VIPS_CONCURRENCY=1: sharp keeps libvips to one thread per image on glibc only while MALLOC_ARENA_MAX is unset;
#    set, it would use every core (sharp 0.35.5, dist/utility.cjs). One thread per image is what every instance ran
#    before 0.10.2, so this keeps it: the arena cap alone would turn a 32-core machine's images into 32 threads each.
# On slandr.app (0.10.1, 2 cores, 4 GB) the server stood at 724 of its 768 MiB after three days, with Node's heap limit
# at 432 MB and the process at 780 MB; with MALLOC_ARENA_MAX=2 in its deploy/.env since 2026-11-26 it stood at 233 MiB
# four days later (peak 320). Measured for 0.10.2 (one machine, five runs each, 60 rounds of eight images at once in
# this image's base): 354 to 359 MB with nothing set and 176 to 209 MB with both on two cores, 340 to 345 and 203 to 227
# on eight, in the same seconds; the cap alone on eight cores, 271 to 292 MB with eight threads an image.
# A line for either in deploy/.env, or in a platform's environment for the server, overrides it (no Compose file
# sets them: deploy/test/templates.test.sh). The video and backup images get neither: the video service's programs are
# static and short-lived, and the backup image is Alpine, whose allocator has no arenas.
ENV MALLOC_ARENA_MAX=2 VIPS_CONCURRENCY=1
# Where the check for a newer Slandr asks (0.9.14, apps/server/src/lib/versionCheck.ts): in Slandr's released images,
# GitHub's list of Slandr's releases; empty, the check isn't available unless the host helper can ask instead.
# SLANDR_RELEASES_URL in deploy/.env (Compose's env_file), or a platform's environment, wins over it, even empty.
ENV SLANDR_RELEASES_URL="https://api.github.com/repos/slandrhq/slandr/releases/latest"
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
# Migrations first (safe to repeat), then the server.
CMD ["sh", "-c", "node dist/db/migrate.js && exec node dist/app.js"]

# The backup service (0.9.18) on the Postgres image itself, so its pg_dump is always the database's own version (a
# newer Postgres in deploy/compose.yml moves this line with it). No Docker socket, no host access: the database over
# the Compose network, the uploads read-only, deploy/backups to write into (deploy/compose.yml). It runs as root to
# read deploy/.env (the deploying user's, mode 600) and everyone's uploads, and gives each backup to the owner of
# deploy/backups. GNU tar for the uploads, as deploy/backup.sh used; restic and OpenSSH's client for copies off the
# machine (a bucket over HTTPS, or a server over SFTP; ssh-keygen makes its key, ssh-keyscan reads a host's).
# The same Postgres, version and digest, as deploy/compose.yml's (deploy/test/templates.test.sh checks they match).
FROM postgres:16.15-alpine@sha256:aa6cb33cf4c19c765cefcf48d96176258800870a9a1e930ad126200f9d825139 AS backup
# gosu out (0.10.0 K6): the Postgres image starts its database through it, this image never does (its entrypoint is
# slandr-backup), and it was built with an old Go that Trivy reads advisories in
# krb5-libs and libxslt from Alpine's fixed releases (0.10.0 K6): the pinned postgres image carries 3.24.4's, with 18
# fixable Highs between them (Trivy, scripts/scan-image.sh), and no newer digest of the tag has them yet. libxml2 too
# (CVE-2026-86144, fixed in 2.13.9-r3, found by 0.10.0's release run). OpenSSL's libcrypto3 and libssl3 too
# (CVE-2026-124709, fixed in 3.5.9-r2; 16.16-alpine's digest of 2026-11-22 carries 3.5.9-r0 as well, 0.10.2). Drop the
# upgrade once the image's own are the fixed ones. BusyBox too (CVE-2026-140044, fixed in 1.37.0-r32: busybox,
# busybox-binsh and ssl_client; found by 0.10.2's release run). SQLite too, and the newer BusyBox, krb5 and Node.js that
# 1.0.0's release run found (2026-12-18: CVE-2026-119586 fixed in sqlite-libs 3.54.1-r1, CVE-2026-124747 in BusyBox
# 1.37.0-r35, CVE-2026-137717 in krb5 1.22.4-r0, CVE-2026-143941 in nodejs 24.24.0-r0): naming them also builds this
# layer again instead of taking an earlier build's from the cache.
RUN apk add --no-cache nodejs tar restic openssh-client openssh-keygen && apk upgrade --no-cache krb5-libs libxslt libxml2 libcrypto3 libssl3 busybox busybox-binsh ssl_client sqlite-libs nodejs \
 && rm /usr/local/bin/gosu
WORKDIR /app
COPY --from=build /repo/apps/backup/dist/main.js ./main.js
RUN printf '#!/bin/sh\nexec node /app/main.js "$@"\n' > /usr/local/bin/slandr-backup && chmod 755 /usr/local/bin/slandr-backup
ENV BACKUPS_DIR=/backups UPLOADS_DIR=/uploads ENV_FILE=/deploy/.env STATE_DIR=/state
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=5 CMD ["slandr-backup", "health"]
ENTRYPOINT ["slandr-backup"]
CMD ["run"]

FROM nginx:1.30.7-alpine@sha256:caf4e1e032a20f9c3c5e28fc7f25ffd768ad8677b4975c54193075997b3a97e3 AS web
COPY docker/nginx/nginx.conf /etc/nginx/nginx.conf
# As nginx's own user (0.10.0), never root: what it writes is its own (the generated settings, its cache, its logs; its
# process id goes in /tmp, nginx.conf), and the image's sample site, which nginx.conf never reads, is gone so the
# entrypoint doesn't try to edit it. deploy/compose.yml lets it have port 80 (net.ipv4.ip_unprivileged_port_start).
# libxslt from Alpine's fixed release (0.10.0 K6): the pinned nginx image, and its newest digest too, carry 3.24.4's
# 1.1.43-r3, with two fixable Highs (Trivy, scripts/scan-image.sh). libxml2 too (CVE-2026-86144, fixed in 2.13.9-r3,
# found by 0.10.0's release run). OpenSSL's libcrypto3 and libssl3 too (CVE-2026-124709, fixed in 3.5.9-r2; 1.30.8-alpine's
# digest of 2026-11-26 carries 3.5.9-r1, 0.10.2). BusyBox too (CVE-2026-140044, fixed in 1.37.0-r32: busybox,
# busybox-binsh and ssl_client; found by 0.10.2's release run). Drop the upgrade once the image's own are fixed.
RUN apk upgrade --no-cache libxslt libxml2 libcrypto3 libssl3 busybox busybox-binsh ssl_client \
 && rm -f /etc/nginx/conf.d/default.conf \
 && mkdir -p /etc/nginx/generated /var/cache/nginx/media /var/log/nginx/slandr \
 && chown -R nginx:nginx /etc/nginx/generated /var/cache/nginx /var/log/nginx
# The security headers are a template, filled in as the container starts
# (a LiveKit elsewhere, 0.7.4); empty LIVEKIT_CSP adds nothing.
COPY docker/nginx/security-headers.conf.template docker/nginx/livekit-upstream.conf.template docker/nginx/api-upstream.conf.template /etc/nginx/templates/
ENV NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx/generated LIVEKIT_CSP="" LIVEKIT_UPSTREAM=172.17.0.1:7880 API_UPSTREAM=server:3000
# API_UPSTREAM checked as the container starts, before the templates are filled in (0.9.18)
COPY docker/nginx/15-slandr-api-upstream.sh /docker-entrypoint.d/
RUN chmod 0755 /docker-entrypoint.d/15-slandr-api-upstream.sh
# Who may fetch the desktop app's packages (0.9.21): DESKTOP_DOWNLOADS, signed-in (the default) or open, checked and
# written into the generated folder as the container starts
ENV DESKTOP_DOWNLOADS=signed-in
COPY docker/nginx/16-slandr-desktop.sh /docker-entrypoint.d/
RUN chmod 0755 /docker-entrypoint.d/16-slandr-desktop.sh
# Live connections one address may hold open (0.10.0): SOCKETS_PER_ADDRESS, checked and written into sockets.conf as
# the container starts; and the handshakes it may start (0.10.2), from the API's SOCKET_CONNECTS_PER_MINUTE
ENV SOCKETS_PER_ADDRESS=1000
ENV SOCKET_CONNECTS_PER_MINUTE=120
COPY docker/nginx/17-slandr-sockets.sh /docker-entrypoint.d/
RUN chmod 0755 /docker-entrypoint.d/17-slandr-sockets.sh
# Whom nginx believes X-Forwarded-For from (0.10.0, S94): REAL_IP_FROM, checked and written into real-ip.conf as the
# container starts; empty, every private address
ENV REAL_IP_FROM=""
COPY docker/nginx/18-slandr-real-ip.sh /docker-entrypoint.d/
RUN chmod 0755 /docker-entrypoint.d/18-slandr-real-ip.sh
# The sign-up check's outside provider (0.10.0 k4d): SIGN_UP_CHECK_PROVIDER, hcaptcha or empty, checked as the container
# starts; not offered in 0.10.0, so hcaptcha is accepted and ignored (k4e: 'self' in frame-src and the frame page's headers)
ENV SIGN_UP_CHECK_PROVIDER=""
COPY docker/nginx/19-slandr-sign-up-check.envsh /docker-entrypoint.d/
RUN chmod 0755 /docker-entrypoint.d/19-slandr-sign-up-check.envsh
# nginx's logs (0.9.19): a folder of files, cut each day and kept 30 days at most, by this script, started before nginx
COPY docker/nginx/20-slandr-logs.sh /docker-entrypoint.d/
RUN chmod 0755 /docker-entrypoint.d/20-slandr-logs.sh
COPY --from=build /repo/apps/client/dist /usr/share/nginx/html
# The page shown while the server is down for an update or a restart (0.9.18), and the one asking to sign in for the
# desktop app's packages (0.9.21), readable by nginx's workers whatever the checkout's modes were
COPY docker/nginx/updating.html docker/nginx/updating.js docker/nginx/desktop-sign-in.html /usr/share/nginx/html/
RUN chmod 0644 /usr/share/nginx/html/updating.html /usr/share/nginx/html/updating.js /usr/share/nginx/html/desktop-sign-in.html
USER nginx
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1/nginx-health || exit 1
