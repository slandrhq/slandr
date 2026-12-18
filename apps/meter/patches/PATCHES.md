# The video meter's LiveKit SDK: what differs from LiveKit's own

The video meter (`apps/meter`) is built with [LiveKit's Go server SDK](https://github.com/livekit/server-sdk-go)
(`github.com/livekit/server-sdk-go/v2`, Apache-2.0, by LiveKit, Inc.) at the version `apps/meter/go.mod` names, fetched
as the Go module and checked against `go.sum`, with one change made by Slandr (1.0.0): **the meter links none of its
end-to-end encryption code.** 1.0.0 ships without end-to-end encryption code, and the SDK's was linked into the meter
even though the meter never turns it on. The SDK's transport encryption (TLS for signalling, DTLS-SRTP for media,
through pion and Go's own libraries) is unchanged. The SDK's `LICENSE` is in the meter's image with every module's
(`/usr/share/doc/slandr-meter/github.com/livekit/server-sdk-go/v2/`), and this file and the patch beside them
(`/usr/share/doc/slandr-meter/`). Everything else is LiveKit's own.

## The change
`server-sdk-go.patch` changes four files (each change has a `Slandr:` comment beside it), then `sdk.sh` removes three
paths, and pkg/media's two sample-encryption files:

- **`engine.go`:** the data channel's cryptor (`dataCryptor`) is gone. An encrypted data packet that arrives is
  dropped with the error the SDK already logged when no key provider was set; outgoing packets are sent as they are.
- **`room.go`:** `WithDataEncryption` and the hookup that made a cryptor from its key provider are gone.
- **`signalling/interfaces.go`:** the connection's `DataEncryptionKeyProvider` field is gone.
- **`localtrack.go`:** `WithFrameEncryptor` and the frame encryption in `WriteSample` are gone (the meter publishes
  nothing).
- **Removed by `sdk.sh`:** the `e2ee` packages (`e2ee/`, with `e2ee/types/`) and the root files `e2ee.go` (the frame
  encryptor and decryptor constructors) and `encryption.go` (the audio frame cipher and key derivation).
- **`pkg/media/encryptor.go` and `decryptor.go`** (an AES-GCM sample encryptor and decryptor) are removed too wherever
  the vendor folder has them. It doesn't today: the meter doesn't import `pkg/media`, so Go doesn't vendor it. If the
  meter ever did, `pkg/media` wouldn't compile without them and without `encryption.go`, and the build would stop (and
  it needs cgo for Opus anyway, which the meter's build leaves off).

Only the SDK's packages the meter imports are in the vendor folder (`go mod vendor` brings no tests, examples or
unused packages), and the change is made there. The SDK's `examples/` folder, its tests and its other packages aren't
built into the meter, and aren't changed.

The meter never set a key provider, so nothing it does changes. Before the change, `go tool nm` found five of the
`e2ee` package's functions (the data cryptor's `Encrypt`, `Decrypt` and `getCipherBlock`, and two payload conversions)
and four error values from `e2ee/types` in the meter, and the release binary's bytes named `server-sdk-go/v2/e2ee` on
three lines. After it, none, and no name of the SDK's that says encrypt, decrypt, cryptor or key provider either
(`check.sh`, on amd64 and arm64).

## How it's built
In the root `Dockerfile`'s `meter-build` stage, and in CI's meter tests (in a copy of `apps/meter`, since CI mounts it
read-only):

1. `sh patches/sdk.sh`, in the meter's folder. It clears `GOFLAGS` and `GOWORK`, runs `go mod download && go mod
   verify` (the SDK exactly as `go.sum` names it), then `go mod vendor`. It applies the patch with `git apply` in
   `vendor/github.com/livekit/server-sdk-go/v2`, with `GIT_CEILING_DIRECTORIES` set so no repository around it is used,
   and removes the paths above. It stops if any file left there names `server-sdk-go/v2/e2ee` or the removed audio
   cipher, or if the patched SDK brings a module the published one doesn't.
2. Every Go command after it runs with `GOFLAGS=-mod=vendor`. `apps/meter/go.mod` and `go.sum` are never changed, and
   `vendor/` is made at build (it's in `.gitignore`). Run `sdk.sh` by hand only in a copy of `apps/meter`: left in
   `apps/meter`, `vendor/` makes a plain `go build` there use the patched SDK quietly, `gofmt -l .` list the vendored
   files, and a go.mod move stop with "inconsistent vendoring". Delete `apps/meter/vendor/` if you ran it there.
3. `sh patches/check.sh /out/slandr-meter` after the build. Three looks fail on any name of the SDK's that is its
   `e2ee` packages or says encrypt, decrypt, cryptor or key provider, wherever in the SDK it is:
   - `go list -deps`;
   - `go tool nm` of the same program linked with its symbols;
   - the release binary's bytes.

   Each look must also find the SDK itself, so none passes on the wrong file.

Go's build info in the binary names the SDK as `github.com/livekit/server-sdk-go/v2 v2.19.0` with no replacement
(`go version -m`), so image scanners (Trivy in the release run and the weekly scan, a self-hoster's Grype or Trivy)
match the SDK's advisories by its version as before. The code in the binary is that version with the change above.

CI and the release run also read the image's binary with `scripts/check-no-e2ee.mjs` (its mark "LiveKit's Go SDK's end-to-end
encryption", the same names as `check.sh`). `licenses.txt` is made from the module cache (`GOFLAGS=-mod=readonly`), so
it lists the SDK under its own path and version, which the `Dockerfile` marks "changed by Slandr". `sdk.sh` stops if
the patched SDK would bring a module the published one doesn't, so the list names every module built in.

## Moving the SDK
Dependabot moves the SDK in `apps/meter/go.mod` in a pull request of its own: its configuration leaves it, and
`github.com/livekit/protocol`, out of the meter's monthly group. Protocol moves with the SDK (`go.mod` names the
version the SDK requires: v2.19.0 requires the same protocol pseudo-version the meter names, and v2.20.1 moves it to
v1.54.1). So a move the patch no longer applies to fails alone and holds back none of pion's or the other modules'
moves. The meter's build stops, saying why, when:

- a hunk of the patch doesn't apply to the new version (`sdk.sh`: "server-sdk-go.patch doesn't apply to … re-cut it");
- one of the three paths it removes isn't there ("its encryption code moved");
- a file left in the vendor folder still imports the `e2ee` packages or calls the removed audio cipher, or the SDK
  doesn't compile without them;
- `check.sh` finds any of it in the built program.

Tried on 2026-12-13 with the SDK moved to v2.20.1 (`go get`, as Dependabot does): `sdk.sh` stopped, exit 1. Three of
the four files no longer take the patch (`engine.go:33`, `localtrack.go:88` and `room.go:34`: "patch does not apply").
v2.20.1 also adds a root file, `datatrackcryptor.go`, which imports `e2ee`. A re-cut for it has to cut that file too.
`sdk.sh`'s look for files still naming `e2ee` would name it.

To re-cut it, in the Go image from a copy of `apps/meter` with no `vendor/` folder, with the new version in `go.mod`
and its modules downloaded:

```sh
dir=$(go list -mod=readonly -m -f '{{.Dir}}' github.com/livekit/server-sdk-go/v2)
cp -r "$dir" /work/sdk && chmod -R u+w /work/sdk && cd /work/sdk
git init -q && git add . && git -c user.name=x -c user.email=x@x commit -qm sdk
git apply --3way /src/patches/server-sdk-go.patch   # or make the same cuts by hand where a hunk fails
git diff > /work/new.patch                          # keep the header above the first "diff --git" line
```

Then build the image and run the meter's tests (`go test ./...` and `TestSlandrLiveKit`, as CI does). If LiveKit moves
its encryption into other files, cut it there too: the meter must link none of the SDK's end-to-end encryption code
(`check.sh` looks for its names anywhere in the SDK, not only under `e2ee/`).

## Why a patch applied at build
- **No switch upstream:** the SDK has no build tag or option that leaves its encryption out. Its engine and room import
  the `e2ee` package whatever options are given, so Go links the data cryptor into any program that connects.
- **Not a fork:** a fork is a repository of its own to keep in step, and Dependabot would no longer see LiveKit's
  releases. Here Dependabot moves the SDK as before, and each move proves the patch or stops the build.
- **A vendor folder made at build, not kept:** a committed `vendor/` would put the source of every module the meter
  uses (75) in the repository to change four files.
- **Not a `replace` (in `apps/meter/go.mod`, or a `-modfile` with one):** Go's build info would then name the SDK as a
  local folder with no version (`=> /sdk/server-sdk-go (devel)`), and image scanners read the replacement, so no
  advisory for the SDK would match the meter's image. A committed `replace` would also need the patched folder in the
  repository. With the vendor folder, `go.mod`, the binary's build info and the scanners all name LiveKit's SDK by its
  version.
