# Slandr on Coolify

`docker-compose.yml` here is Slandr for [Coolify](https://coolify.io) v4 (0.9.18): the images-only base (`../compose.yml`) with Coolify's generated secrets and its proxy in front. **Built, not in Coolify's own template list**, which asks for a project with 1,000 GitHub stars: it's deployed as a custom Compose file.

## Deploying it

1. In Coolify: a project → **+ New** → **Docker Compose Empty** → paste `docker-compose.yml` → **Save**.
2. On the **web** service, set its domain with `https://` (`https://chat.example.com`): Coolify's proxy gets the certificate and sends it to the web container's port 80 (`SERVICE_URL_WEB_80`). The default `http://…sslip.io` name works for a look, but sign-in and calls need HTTPS.
3. Open UDP 7882 and TCP 7881 on the machine's firewall (LiveKit, on the host network), and UDP 3478 for its STUN server (calls connect without it). **UDP 3478 taken?** A UniFi Network controller, Nextcloud Talk's TURN or coturn on this machine already uses it: set **`LIVEKIT_TURN_UDP_PORT`** to a free port (3479, say) in the app's environment, and open that one instead ([Troubleshooting](../../../docs/self-hosting/troubleshooting.md#calls)). If Docker's bridge on this machine isn't `172.17.0.1` (Coolify's installer can give Docker another address range; `ip -4 addr show docker0` says), set **`LIVEKIT_BIND`** to its address in the service's environment: LiveKit listens there, and the server and nginx reach it there.
4. **Deploy.** Open the domain and finish first-run setup with the setup code from the **server** service's log ("First-run setup code: …").

## What it does

- **Secrets:** Coolify makes them on the first deploy and keeps them in the service's environment: `SERVICE_PASSWORD_POSTGRES` (Postgres), `SERVICE_PASSWORD_64_AUTH` (`BETTER_AUTH_SECRET`, given to the backup service too, which checks the server's jobs with it), `SERVICE_USER_LIVEKIT` and `SERVICE_PASSWORD_64_LIVEKIT` (LiveKit's key and secret), `SERVICE_PASSWORD_64_REDIS` (Redis's password, 0.10.0, in the server's `REDIS_URL`). Back them up with your data: `BETTER_AUTH_SECRET` unlocks the backups' secrets.
- **Voice:** LiveKit runs on the host network, as `deploy/compose.yml` runs it, so Coolify gives it no domain; the server and nginx reach it at Docker's bridge address (`LIVEKIT_BIND`, 172.17.0.1 by default), and its webhooks go to the site's own address.
- **Its own network:** Coolify gives each stack a network of its own, so the web container reaches the server by its plain name; Dokploy's template gives the server a name of Slandr's own (`slandr-server`), because its web container shares Dokploy's network with other apps. A LiveKit elsewhere: set `LIVEKIT_URL` and `LIVEKIT_HOST` on the server, `LIVEKIT_CSP` on web, its key and secret, and delete the livekit service.
- **Backups** go into the `backups` volume, nightly at 03:15 UTC (Control panel → Backups changes it); a copy off the machine is set up there too. No `deploy/.env` exists, so a backup holds the data, not the settings: Coolify keeps those.
- **Updating and restarting are Coolify's** (a new version: change the three images' tag and redeploy). There's no host helper, and Control panel → Health says the platform manages Slandr.

**Tried** on a DigitalOcean droplet with Coolify 4.4.6, through Coolify's API as Docker Compose Empty does (2026-10-19): Coolify took `SERVICE_URL_WEB_80` and made its secrets, every service started healthy, the first-run page answered on Coolify's `http://web-<id>.<ip>.sslip.io`, the backup service published its key. Coolify's installer had given Docker `10.0.0.0/8`, so docker0 was `10.0.0.1`, not 172.17.0.1: with `LIVEKIT_BIND=10.0.0.1` LiveKit listened there and the server and nginx reached it.

## Trying it with images that aren't published

For a change of your own, the Coolify machine gets them without a registry sign-in: `docker save` them on a machine that has them, copy the file over and `docker load` it, then `docker run -d --restart unless-stopped -p 127.0.0.1:5000:5000 registry:2`, tag and push the three images to `127.0.0.1:5000/slandr-<name>:<version>`, and set `SLANDR_REGISTRY=127.0.0.1:5000` in the service's environment before deploying.
