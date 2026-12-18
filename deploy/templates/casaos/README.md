# Slandr on CasaOS

A [CasaOS](https://casaos.io) app (0.9.18): `docker-compose.yml`, the images-only base (`../compose.yml`) with CasaOS's `x-casaos` description and a first-start helper for the secrets, data in `/DATA/AppData/slandr`, the website on port 8780. **Built, not yet in CasaOS's app store** (`Apps/Slandr/`), or a store of Slandr's own.

## How a home machine is reached

CasaOS runs on a machine at home, behind a router, which is where Slandr is hardest to reach:

- **The website needs HTTPS** from in front: browsers allow the microphone and camera only on an https address, and sign-in is safest on one. The simplest is a **Cloudflare Tunnel** (the Cloudflared app from CasaOS's store: a public hostname pointed at `http://localhost:8780`), which needs no port forwarded; or a proxy you run (Nginx Proxy Manager) with ports 80 and 443 forwarded. Set the server container's **`BETTER_AUTH_URL`** to that https address.
- **Calls don't go through a tunnel.** LiveKit here (on the host network) needs **UDP 7882 and TCP 7881 forwarded** from the router to this machine (and UDP 3478, its STUN server, is better forwarded too). If a UniFi Network controller, Nextcloud Talk's TURN or coturn on this machine already uses UDP 3478, set the livekit service's **`LIVEKIT_TURN_UDP_PORT`** setting to a free port (3479, say) and forward that one instead ([Troubleshooting](../../../docs/self-hosting/troubleshooting.md#calls)). Where nothing can be forwarded (CGNAT, a router you don't control), use a **LiveKit elsewhere** instead (LiveKit Cloud, or LiveKit on a small VPS): set `LIVEKIT_URL` (`wss://…`), `LIVEKIT_HOST` (`https://…`), `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` on the server and `LIVEKIT_CSP` (`wss://… https://…`) on web, remove the livekit service, and point that LiveKit's webhooks at `https://<your address>/api/voice/webhook`.

## Installing it

1. In CasaOS: **App Store → Custom Install → Import** and paste `docker-compose.yml` (or install it from the store, once it's there), and install.
2. Open `http://<this machine>:8780` and finish first-run setup with the setup code from the **server** container's log ("First-run setup code: …").
3. Once your tunnel or proxy serves it: in the app's settings, on the **server** container, set **`BETTER_AUTH_URL`** to that https address (`https://chat.example.com`). That's the only field to change; the server gives it to `CLIENT_URL` itself.

Nothing else is typed in. The defaults work as they are: `http://casaos.local:8780` until you change the address (the LAN address works for a look and for text; calls, encrypted conversations and the installable app need https).

## The secrets, made on the first start

CasaOS can't make secrets for an app, and a store app's file can't hold them (every install would share them). So the **`secrets`** service, which runs once before the others and exits (the backup image, no network, a read-only filesystem), makes each secret that doesn't exist yet: `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `LIVEKIT_API_SECRET` and Redis's password (0.10.0, `redis_password`), 64 hex characters each, into **`/DATA/AppData/slandr/secrets`** (mode 600, the server's user's), with LiveKit's key file beside them. Postgres reads its password from there (`POSTGRES_PASSWORD_FILE`), Redis reads its own (and runs as uid 1000, the helper giving it its folder), the server and the backup service read theirs through a short command in front of the image's own, and LiveKit reads its key file, so nobody types a password into several containers.

- **Never made again:** a secret that exists stays at every start (a new Postgres password would lock the database out). A setting given in the app's settings later that differs is ignored, and the helper's log says so.
- **Leave the secret fields blank** in CasaOS's settings (the `secrets` container's `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET` and `LIVEKIT_API_SECRET`): a value typed there stays in that container's settings, where `docker inspect` and CasaOS's app page show it, while the ones the helper makes live only in the folder. One given before the first start is used instead of a new one (16 to 256 letters, digits and `- _ . ~`; anything else is refused before it's saved), for moving an instance here with its secrets.
- **For a database that exists**, Postgres's password and `BETTER_AUTH_SECRET` are never made again: without them the helper stops and says why (a new `BETTER_AUTH_SECRET` would sign everyone out, lock out everyone with two-step sign-in, and leave the saved mail, sign-in provider and backup credentials unreadable). Only LiveKit's is made again if it's gone: harmless, since LiveKit and the server both read the new one.
- **Refused, so nothing breaks quietly:** an empty secret file (put it back from a backup; LiveKit's may be removed instead, and a new one is made), a value with other characters.
- **Back the folder up** with the data: `BETTER_AUTH_SECRET` unlocks what backups keep secret.

It also gives the uploads folder, which CasaOS makes as root, to the server's user.

**Locked down as `deploy/compose.yml` is** (0.10.0): no capabilities, no gaining more, read-only filesystems, a cap on processes, and Postgres and Redis on a network of their own. Two differences, since CasaOS makes the data folders as root: Postgres starts as its image starts it (as root, giving its folder to itself, then as `postgres`) with only the four capabilities that start needs (CHOWN, DAC_READ_SEARCH, SETUID, SETGID) and none once it runs; Redis and LiveKit run as uid 1000, who owns the secrets and Redis's folder. nginx's cache and logs and the server's temporary files are Docker volumes, which start out owned by the images' users.

**Written for CasaOS's way with variables.** CasaOS fills in a Compose file's variables twice, once as it stores the app and again as it starts it, so a `${VAR:-default}` and any `$name` in a command come out empty. The file has none: every setting is a plain value (the base's defaults), and the commands use only `$1`, `$?` and `$( )`, which pass through both. `deploy/test/templates.test.sh` checks for it. Docker's bridge address is `172.17.0.1` in three places (LiveKit's settings, the server's `LIVEKIT_HOST`, web's `LIVEKIT_UPSTREAM`); change all three if `ip -4 addr show docker0` says otherwise. Backups go to `/DATA/AppData/slandr/backups`, nightly at 03:15 UTC. Updating and restarting are CasaOS's; there's no host helper.

**Tried** on a Debian 13 droplet with CasaOS 0.4.15, installed through CasaOS's own app API as its Custom Install does (2026-10-19): the helper made the secrets, every service started healthy, the first-run page answered on port 8780; after a reboot everything came back with the same secrets; changing `BETTER_AUTH_URL` through CasaOS re-ran the helper ("kept" ×3) and gave the server the new address as `CLIENT_URL` too. (DigitalOcean has no Debian 12 image, CasaOS's recommended one; 13 worked.)

## Trying it with images that aren't published

For a change of your own: load them on the CasaOS machine (`docker save` here, `docker load` there), run a registry on it (`docker run -d -p 127.0.0.1:5000:5000 registry:2`), push them to it, and change the four `ghcr.io/slandrhq/slandr-…` image names to `127.0.0.1:5000/slandr-…` before importing (CasaOS takes no `${SLANDR_REGISTRY}` setting: see below).
