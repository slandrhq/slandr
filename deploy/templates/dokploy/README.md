# Slandr on Dokploy

A [Dokploy](https://dokploy.com) template (0.9.18): `docker-compose.yml` (the images-only base, `../compose.yml`, without published ports), `template.toml` (the domain and the secrets) and `meta.json` (the listing; the logo is `../slandr.svg`, copied in as `slandr.svg` when submitted to Dokploy's templates repository as `blueprints/slandr/`). **Built, not yet in Dokploy's templates repository.**

## Deploying it

1. In Dokploy: a project → **Create Service** → **Compose**, then **Advanced → Import**, and paste the template (Dokploy's import takes `docker-compose.yml` and `template.toml` together, base64-encoded as its templates repository shows), or paste `docker-compose.yml` as the compose file and add `template.toml`'s variables under **Environment**.
2. On the domain Dokploy made for the web service (port 80), turn on **HTTPS** (Let's Encrypt): `PUBLIC_URL` is `https://` that domain.
3. Open UDP 7882 and TCP 7881 on the machine (LiveKit, on the host network), and UDP 3478 for its STUN server (calls connect without it). **UDP 3478 taken?** A UniFi Network controller, Nextcloud Talk's TURN or coturn on this machine already uses it: set **`LIVEKIT_TURN_UDP_PORT`** to a free port (3479, say) in the app's environment, and open that one instead ([Troubleshooting](../../../docs/self-hosting/troubleshooting.md#calls)).
4. **Deploy.** Open the domain and finish first-run setup with the setup code from the **server** service's log.

## What it does

- **Secrets:** `template.toml` makes them once, at import, with `${hash:N}` (hex from a cryptographic source, safe in `DATABASE_URL` as it is). Never `${password:N}`: Dokploy makes it with `Math.random`. `BETTER_AUTH_SECRET` goes to the backup service too, and `REDIS_PASSWORD` (0.10.0) to Redis and the server's `REDIS_URL`.
- **`isolated = false`:** an isolated deployment adds a network to every service, which Compose refuses for LiveKit's `network_mode: host`; so the web service joins the shared `dokploy-network` for Traefik instead. There another app's `server` could answer to that name, so the server has a name of Slandr's own on its project's network (`slandr-server`) and nginx reaches it by that (`API_UPSTREAM`).
- **Docker's bridge address:** `LIVEKIT_BIND` (172.17.0.1 unless Docker was set up otherwise; `ip -4 addr show docker0`) in the environment if it differs.
- **Voice, backups, updating and restarting:** as on Coolify (see `../coolify/README.md`): LiveKit on the host network with its webhooks to the site's address, backups in the `backups` volume, Dokploy updating and restarting Slandr, no host helper.

**Tried** on a DigitalOcean droplet with Dokploy 0.30.8, imported through Dokploy's own API (2026-10-19): `template.toml` gave the secrets (hex) and the domain, HTTPS on that domain got a Let's Encrypt certificate, every service started healthy, the first-run page answered over https; the web container was on its project network and `dokploy-network`, the server answered to `slandr-server` on the project network only, and nginx used that name. docker0 stayed `172.17.0.1` there.

## Trying it with images that aren't published

As for Coolify: the images loaded on the Dokploy machine and pushed to a registry on it (`127.0.0.1:5000`), and `SLANDR_REGISTRY=127.0.0.1:5000` added to the environment.
