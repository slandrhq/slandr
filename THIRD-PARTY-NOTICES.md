# Third-party notices

Slandr's images carry some programs and data from other projects, each under its own licence. The npm packages it depends on are listed by `pnpm licenses list --prod` and checked by `scripts/check-licenses.mjs`; what's below is everything else.

## FFmpeg (ffmpeg and ffprobe)

Since 0.9.18 Slandr runs `ffmpeg` and `ffprobe` as separate programs for videos (in the server image until 0.10.0, and since then in the video image, `slandr-video`, a service of their own): each video is copied without its metadata (MP4 and WebM since 0.9.18, the other supported containers listed below since 0.9.19; nothing re-encoded) and one frame is taken as its cover. Slandr doesn't link to them.

- **Version:** FFmpeg 9.0.2, built by the `ffmpeg` stage of the [Dockerfile](Dockerfile) with only the containers videos come in (MP4 and WebM, and since 0.9.19 QuickTime, 3GP, Matroska, AVI, MPEG-TS, ASF and FLV, read and written to copy them without their metadata), the H.264, H.265, VP8, VP9 and AV1 decoders (and since 0.9.19 the AAC, AC-3, MP3 and FLV ones, to read those containers), the PNG encoder and no network. The exact configure line is in the Dockerfile and in the image.
- **Licence:** GNU Lesser General Public License, version 2.1 or later. The build enables nothing under the GPL.
- **Source:** <https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz> (SHA-256 `8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e`, signed with FFmpeg's release key, fingerprint `FCF9 86EA 15E6 E293 A564 4F10 B432 2F04 D676 58D8`). FFmpeg's project: <https://ffmpeg.org>.

Built into it:

- **dav1d 1.5.4**, the AV1 decoder, BSD-2-Clause, by VideoLAN and dav1d's authors. Source: <https://download.videolan.org/pub/videolan/dav1d/1.5.4/dav1d-1.5.4.tar.xz> (SHA-256 `686616b7c69eb88d44459391ab25cac13b6647a3b288835c5784e71c1514a5c5`).
- **zlib 1.3.2**, for the PNG encoder, under the zlib licence, by Jean-loup Gailly and Mark Adler. Source: <https://github.com/madler/zlib/releases/download/v1.3.2/zlib-1.3.2.tar.gz> (SHA-256 `bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16`, signed by Mark Adler, fingerprint `5ED4 6A67 21D3 6558 7791 E2AA 783F CD8E 58BC AFBA`).

**Each release publishes these three exact source tarballs beside its images**, attached to the release on GitHub with a `SHA256SUMS` file (`.github/workflows/release.yml`, from the versions and checksums the Dockerfile pins). In the video image (0.10.0; the server image's `/app/licenses/ffmpeg/` before it), their licence texts and a list of these sources are in `/licenses/ffmpeg/`: `COPYING.LGPLv2.1`, `LICENSE.md`, `dav1d-COPYING`, `zlib-LICENSE` and `SOURCES.txt`.

## LiveKit (the calls server)

Since 0.10.0 Slandr's LiveKit image (`slandr-livekit`, [docker/livekit](docker/livekit)) is LiveKit's own server, built from
its published source with one change Slandr made for its video meter ([PATCHES.md](docker/livekit/PATCHES.md),
`meter.patch`). Before 0.10.0 Slandr ran LiveKit's own image unchanged.

- **Version:** LiveKit 1.13.11, tag `v1.13.11`, commit `385aa40f9292fe1db8caad87301e4b285b7c198a`, fetched as the Go module
  `github.com/livekit/livekit-server` and checked against Go's checksum database (`docker/livekit/go.sum`).
- **Licence:** Apache License 2.0, by LiveKit, Inc. Its `LICENSE` and `NOTICE`, `PATCHES.md` and `meter.patch` are in
  the image at `/usr/share/doc/livekit-server/`. The modified files say so beside each change ("Slandr").
- **Source:** <https://github.com/livekit/livekit> (tag `v1.13.11`), and the change in this repository.
- **The Go modules it's built from:** 123 besides LiveKit's own, at the versions `docker/livekit/source.sh` leaves in its
  `go.mod` (LiveKit's own, and three moved past advisories): 63 under MIT, 35 under the Apache License 2.0, 20 under a
  BSD licence and 5 under the Mozilla Public License 2.0 (HashiCorp's go-cleanhttp, go-retryablehttp, go-version and
  golang-lru, unchanged, their source at their own repositories on GitHub at the versions the list names). Three are
  LiveKit's own forks of Pion's (dtls, ice and webrtc, MIT), listed under the forks' names and versions. Each one's
  licence, and its `NOTICE` where it has one (11 do), is in the image at `/usr/share/doc/livekit-server/modules/`, with
  `modules.txt` listing every module, its version and licence. The build refuses a module whose licence isn't one of
  those, or that has none (`docker/livekit/go-licenses.sh`), and CI checks every module listed has its licence in the
  image (`scripts/image-licenses.sh`), as it does the video meter's.

## Go

Slandr's LiveKit and the video meter are Go programs, and each links Go's standard library (Go 1.27.5, the
`golang:1.27.5-bookworm` image they're built in), under Go's BSD-3-Clause licence, Copyright 2009 The Go Authors. Its
`LICENSE` is in each image: `/usr/share/doc/livekit-server/modules/go/LICENSE` and `/usr/share/doc/slandr-meter/go/LICENSE`.
CI checks it's there (`scripts/image-licenses.sh`). Source: <https://go.dev/dl/> (`go1.27.5.src.tar.gz`).

## The video meter's Go modules

Since 0.10.0 the video meter's image (`slandr-meter`, [apps/meter](apps/meter)) is a Go program built from 75 modules
besides its own: LiveKit's Go server SDK and protocol (Apache-2.0, LiveKit, Inc.), Pion's WebRTC stack (MIT), and what
they bring. 28 are under the Apache License 2.0, 31 under MIT and 16 under a BSD licence (golang.org/x, protobuf among
them). Their versions are `apps/meter/go.sum`'s. Each one's licence, and its `NOTICE` where it has one, is in the image
at `/usr/share/doc/slandr-meter/`, with `licenses.txt` listing every module, its version and licence. The build and CI
refuse a module whose licence isn't one of those or MPL-2.0, or that has none (`docker/livekit/go-licenses.sh`), and CI
checks every module listed has its licence in the image (`scripts/image-licenses.sh`).

Since 1.0.0 one of them is changed: LiveKit's Go server SDK (`github.com/livekit/server-sdk-go/v2`, Apache-2.0) is built
so that the meter links none of its end-to-end encryption code ([PATCHES.md](apps/meter/patches/PATCHES.md):
`server-sdk-go.patch`, applied at build by `apps/meter/patches/sdk.sh` to the SDK's packages the meter imports, which
also removes its `e2ee` packages, its files `e2ee.go` and `encryption.go`, and `pkg/media`'s sample encryptor and
decryptor where they're vendored). The modified files say so beside each change ("Slandr"). `licenses.txt` marks it "changed by Slandr",
and `PATCHES.md` and the patch are in the image beside it, at `/usr/share/doc/slandr-meter/`. Its source: the SDK at
the version `apps/meter/go.mod` names, with that change.

## The desktop app's English dictionary

Since 0.10.0 the desktop app spells with Chromium's English (United States) Hunspell dictionary, shipped in the app (`apps/desktop/dictionaries/en-US-10-1.bdic`, Chromium's own build of it, as its spell checker would otherwise download it from Google's servers; SHA-256 `a075b01d9b015c616511a9e87da77da3d9881621db32f584e4606ddabf1c1100`). It's built from SCOWL (Spell Checker Oriented Word Lists) by Kevin Atkinson and others, by way of the en_US Hunspell dictionary.

- **Licence:** SCOWL's, a permissive licence: "Copyright 2000-2011 by Kevin Atkinson. Permission to use, copy, modify, distribute and sell these word lists, the associated scripts, the output created from the scripts, and its documentation for any purpose is hereby granted without fee, provided that the above copyright notice appears in all copies and that both that copyright notice and this permission notice appear in supporting documentation. Kevin Atkinson makes no representations about the suitability of this array for any purpose. It is provided "as is" without express or implied warranty." Its other sources (the Moby word lists, the UK English Wordlist with Frequency Classification, 12Dicts, ENABLE, Ispell's lists) are in the public domain or under similar terms, listed in SCOWL's README. Chromium's conversion to its `.bdic` format is under Chromium's BSD-style licence.
- **Source:** SCOWL, <http://wordlist.aspell.net/>; Chromium's dictionaries, <https://chromium.googlesource.com/chromium/deps/hunspell_dictionaries/>.

## The slurs word list

Fetched when the image is built (`apps/server/scripts/fetch-lists.mjs`) from its public source at a pinned commit and checksum: MIT, © 2021 David Sojevic. Its licence is in the image at `/app/lists/slurs-en.LICENSE.txt`.

## sharp's libvips

The `sharp` package's prebuilt libvips, which the server loads to read and write pictures, is LGPL-3.0-or-later. It comes with the package (`@img/sharp-libvips-*`) and its licence ships beside it; `scripts/check-licenses.mjs` names it.

## Google's woff2, compiled to WebAssembly (wawoff2)

Since 0.9.18 every font a theme brings (an Admin's install, a server's own theme, a theme in an imported server archive) is decoded from WOFF2 and encoded again on the server before it's kept, with the `wawoff2` package, version 2.0.1, pinned exactly in `apps/server/package.json`: Google's [woff2](https://github.com/google/woff2) library and the [Brotli](https://github.com/google/brotli) compression it uses, compiled to WebAssembly by the [fontello](https://github.com/fontello/wawoff2) project and shipped inside the package's JavaScript, so nothing native is built for the image or for arm64.

- **Licence:** MIT for the package (its `LICENSE`, "Copyright (c) 2013-2017 by the WOFF2 Authors"), for woff2 (© 2013–2017 the WOFF2 Authors) and for Brotli (© 2009, 2010, 2013–2016 the Brotli Authors). The package's licence ships beside it in the image's `node_modules/wawoff2/`.
- **Source:** <https://github.com/fontello/wawoff2> (npm `wawoff2@2.0.1`), built from woff2 and Brotli's own sources.

## Fonts for the card image

Since 0.9.18 the server draws a card image for each public server (its icon and name), with these fonts:

- **Newsreader** (SemiBold) and **Public Sans** (Medium and SemiBold), the fonts the app itself uses, in `apps/server/fonts/` beside their licence files (`Newsreader-OFL.txt`, `PublicSans-OFL.txt`): the SIL Open Font License 1.1, © 2020 The Newsreader Project Authors and © 2015 The Public Sans Project Authors. In the image at `/app/fonts/`.
- **Noto Color Emoji** (Debian's `fonts-noto-color-emoji`, SIL Open Font License 1.1, © Google) and **DejaVu Sans** (Debian's `fonts-dejavu-core`, the Bitstream Vera and DejaVu licence), installed into the server's image from Debian; their licences are in `/usr/share/doc/` there.

## Fonts for the docs site

docs.slandr.dev, built from `docs/`, serves three fonts from `docs/public/fonts/`, each beside its licence file:

- **Newsreader** (`Newsreader-OFL.txt`): the SIL Open Font License 1.1, © 2020 The Newsreader Project Authors.
- **Public Sans** (`PublicSans-OFL.txt`): the SIL Open Font License 1.1, © 2015 The Public Sans Project Authors.
- **IBM Plex Mono** (`IBMPlexMono-OFL.txt`): the SIL Open Font License 1.1, © 2017 IBM Corp., with the Reserved Font Name "Plex".
