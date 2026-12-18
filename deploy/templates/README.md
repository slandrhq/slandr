# One-click templates

Slandr where self-hosters already look (0.9.18). Each one runs Slandr's published images (`ghcr.io/slandrhq/slandr-*`); none is listed in its platform's store yet, so each is used as its folder says.

| Template | What it is | How HTTPS works | Calls | State |
|---|---|---|---|---|
| [`digitalocean/`](digitalocean/) | A DigitalOcean 1-Click Droplet image: Packer, Docker and Slandr's images inside, a first-boot script | Caddy here, first on `<ip>.sslip.io`, then your domain | LiveKit here, ports opened by the image's firewall | Built and tried on DigitalOcean, not published |
| [`coolify/`](coolify/) | A Compose file for Coolify v4 (Docker Compose Empty) | Coolify's proxy, on the domain you give the web service | LiveKit here on the host network (open 7881/tcp, 7882/udp, and 3478/udp for its STUN server, optional; `LIVEKIT_TURN_UDP_PORT` moves it off a port a UniFi controller or Nextcloud Talk holds) | Built and tried on a droplet, not published |
| [`dokploy/`](dokploy/) | A Dokploy template: `docker-compose.yml`, `template.toml`, `meta.json` | Dokploy's Traefik, on the template's domain | LiveKit here on the host network | Built and tried on a droplet, not published |
| [`casaos/`](casaos/) | A CasaOS app (Compose with `x-casaos`; a first-start helper makes the secrets) | A tunnel or proxy in front (the Cloudflared app), at the server's `BETTER_AUTH_URL` | LiveKit here with UDP 7882 and TCP 7881 forwarded from the router (UDP 3478 too, optional), or a LiveKit elsewhere | Built and tried on a Debian droplet, not published |
| [`umbrel/`](umbrel/) | An umbrelOS app: `umbrel-app.yml`, `docker-compose.yml`, `exports.sh` | Not yet (umbrelOS serves apps over plain HTTP) | Off: needs HTTPS and a LiveKit elsewhere | Built, not run (umbrelOS installs only as its own system) |

Then YunoHost, Cloudron and TrueNAS SCALE; Unraid waits for an all-in-one image.

## What they share

- **[`compose.yml`](compose.yml)**, Slandr from its images alone: no build, nothing of the repository mounted (Postgres's first start needs nothing from `docker/postgres` since migration 0111), every setting from the environment. The platforms' files are this file with each platform's way of giving settings and secrets. It runs as it is anywhere that takes a Compose file and an environment:

  ```bash
  cat > slandr.env <<EOF
  PUBLIC_URL=https://chat.example.com
  POSTGRES_PASSWORD=$(openssl rand -hex 32)
  REDIS_PASSWORD=$(openssl rand -hex 32)
  VIDEO_METER_SECRET=$(openssl rand -hex 32)
  BETTER_AUTH_SECRET=$(openssl rand -hex 32)
  LIVEKIT_API_KEY=slandr
  LIVEKIT_API_SECRET=$(openssl rand -hex 32)
  EOF
  docker compose -f compose.yml --env-file slandr.env up -d   # then point your proxy at 127.0.0.1:8080
  ```

- **Secrets are made where Slandr runs, never in a template or an image:** by the platform (Coolify's `SERVICE_PASSWORD_*`, Dokploy's `${hash:N}`, umbrelOS's `derive_entropy`), by a first-start helper that keeps them in a folder (CasaOS, which can't make them), or by `deploy/setup.sh` on the Droplet's first boot.
- **`BETTER_AUTH_SECRET` goes to the backup service as well as the server.** With no `deploy/.env` to read, the backup service takes it from its environment; without it, copies off the machine are refused (it checks the server's word with it).
- **No host helper.** A platform updates and restarts Slandr itself, so Control panel → Health says so, and backups (a Compose service) still work, into a `backups` volume instead of `deploy/backups`. The DigitalOcean image is a normal install and has the helper.
- **The images' version** is this release's (`package.json`), in every file. A release that changes the version changes it here too: `deploy/test/templates.test.sh` fails until they match. Slandr's LiveKit is the exception: it's tagged by its own version (`docker/livekit/TAG`, 0.10.0), so an update makes its container again only when that changes, and `set-version.sh` leaves it; `pnpm check:pins` holds every file to the tag.
- **The video meter is off unless turned on** (0.10.0): its container is in every file that runs LiveKit, idle and in no call until `VIDEO_METER=on` is set in the platform's settings (CasaOS: the server's `VIDEO_METER`). On, it takes down video sent past the call's limits within seconds, at a cost in CPU in every call ([Call limits](../../docs/admins/call-limits.md)).

## Open items

- **LiveKit's webhooks to `127.0.0.1:HTTP_PORT`** (here and in `deploy/compose.yml`) assume the web container's port is published on 127.0.0.1, as it is unless `HTTP_BIND` names one LAN address only; with such a bind, point the webhook at that address in LiveKit's settings.
- **The DigitalOcean image made from files** (`slandr_source = "archive"`, the default) has no git checkout, so `deploy/update.sh` and the Control panel's update say so and change nothing; `slandr_source = "clone"` clones the public repository at the release's tag instead.

## Testing them

- `bash deploy/test/templates.test.sh` (in CI): `deploy/.env` as `setup.sh --yes --no-start` writes it; every file read by `docker compose config` with its values; the base against `deploy/compose.yml` and each platform's file against the base, service by service (images and tags, commands, health checks, limits, restrictions, temporary folders, published ports, every setting, volumes and their read-only flags, LiveKit's settings), so they can't drift apart silently; CasaOS's first-start helper run for real on folders (made once, kept, given, refused); the versions; Dokploy's variables.
- **A release** names its version in every template with `deploy/templates/set-version.sh` (CONTRIBUTING.md's release checklist).
- **The base, locally:** build the images (`docker compose -f deploy/compose.yml build`, or `deploy/templates/digitalocean/prepare.sh`, which builds them), then start the base on a project and port of its own with `SLANDR_REGISTRY` and `SLANDR_TAG` naming them, and open `http://127.0.0.1:8080`; `docker compose … down -v` removes it.
- **Each platform, with images that aren't published** (a change of your own): a test machine gets them without a registry sign-in: `docker save` them here, `docker load` them there, and push them to a registry on that machine only (`docker run -d -p 127.0.0.1:5000:5000 registry:2`), then set `SLANDR_REGISTRY=127.0.0.1:5000` in the platform's settings for the app. Nothing is published, and the machine is destroyed after. Each folder's README has the platform's own steps.
