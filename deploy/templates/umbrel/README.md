# Slandr on umbrelOS

An [umbrelOS](https://umbrel.com) app (0.9.18): `umbrel-app.yml` (the manifest), `docker-compose.yml` (the images-only base, `../compose.yml`, with umbrelOS's conventions) and `exports.sh` (the secrets). **Built, not run, and not yet in umbrelOS's app store.**

**Why not run:** umbrelOS (2.0 since September 2026) is a system of its own, installed on a device or a VM from its image; it can't be installed on top of Debian or Ubuntu, so it couldn't be tried on a droplet. The files follow Umbrel's app framework as its apps repository documents it (`umbrel-apps`, its packaging guide): the manifest's fields in order, `storage.dataRoot: data`, an `app_proxy` service naming the web container (`slandr_web_1`, port 80) with Umbrel's own sign-in turned off (Slandr has accounts of its own), data as bind mounts under `${APP_DATA_DIR}/data` (the folders are in the repository with `.gitkeep`), `restart: on-failure`, no `networks:` block, and secrets from `derive_entropy` in `exports.sh`, so they differ on every device and are never written in a file. `deploy/test/templates.test.sh` reads it with Compose (without `app_proxy`, which has no image) and keeps it in step with the others.

## Before a store would take it

- **Image digests:** Umbrel wants every image pinned as `name:tag@sha256:<digest>` of a public, multi-arch (amd64 and arm64) image. Slandr's images are both; the digests go in when the app is submitted (the release workflow's output), and Umbrel's linter (`npm run lint:apps -- slandr --check-images`) checks them.
- **The store:** in Umbrel's own app store the id stays `slandr`; in a community store of Slandr's (`umbrel-app-store.yml` with its own id) every app id starts with the store's id, so the folder and `id` become `<store>-slandr` and `APP_HOST` `<store>-slandr_web_1`.
- **The port** (8780) must be free in the store it goes to.

## Calls

Off in this app (no LiveKit keys): browsers allow the microphone and camera only over HTTPS, which `http://umbrel.local:8780` isn't, and LiveKit's ports would have to be forwarded from the router to the device. With a tunnel giving the site an https address (Cloudflare Tunnel or Tailscale apps) and a LiveKit elsewhere (LiveKit Cloud, or a small VPS), set `BETTER_AUTH_URL` and `CLIENT_URL` to that address and the server's and web's `LIVEKIT_*` settings as `../casaos/README.md` lists them; until umbrelOS lets an app's settings be changed from its dashboard, that means a copy of the app in a community store.

The address is `http://<device>.local:8780` (`DEVICE_DOMAIN_NAME`): open Slandr by that name, not the device's IP, or sign-in refuses the other address.

**What plain http leaves out:** browsers give a page on plain http (other than localhost) no microphone, camera or screen sharing (so no calls), no Web Crypto (so no encrypted conversations), no service worker (so no installable app and no push notifications). Text, servers, files, roles, moderation and polls work. All of it comes back with an https address in front.

**Locked down as `deploy/compose.yml` is** (0.10.0), but for Postgres, whose data folder umbrelOS makes as uid 1000: it starts as its image starts it (as root, giving the folder to itself, then as `postgres`) with only CHOWN, DAC_READ_SEARCH, SETUID and SETGID, and none once it runs. Redis runs as uid 1000, with no capabilities, on a folder a one-shot helper (`redis-folder`, the backup image with CHOWN and DAC_READ_SEARCH only, no network) gives to uid 1000 before each start: before 0.10.0 Redis started as root and gave its folder to its image's own user (uid 999), and 0.10.0's Redis couldn't open its files there after an update. nginx's cache and logs and the server's temporary files are Docker volumes, not folders under `data/`. Not tried on umbrelOS itself (above).
