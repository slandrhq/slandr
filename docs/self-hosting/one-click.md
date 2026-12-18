# One-click templates

For the places self-hosters already look, `deploy/templates/` has Slandr ready-made. They run Slandr's published images, and none is listed in its platform's store yet: each template's folder in `deploy/templates/` says how to use it.

| Template | What it is | HTTPS | Calls |
|---|---|---|---|
| **DigitalOcean 1-Click** | A Droplet image that sets itself up on its first boot | Caddy, first on a temporary `<ip>.sslip.io` address, then your domain | LiveKit here, its ports opened by the image's firewall |
| **Coolify** | A Compose file for Coolify v4 | Coolify's proxy, on the domain you give the web service | LiveKit here; open 7881/tcp and 7882/udp |
| **Dokploy** | A Dokploy template | Dokploy's Traefik, on the template's domain | LiveKit here; open the same ports |
| **CasaOS** | A CasaOS app, for a machine at home | A tunnel or proxy in front, like the Cloudflared app | LiveKit here with the ports forwarded from the router, or a LiveKit elsewhere |
| **umbrelOS** | An umbrelOS app | Not yet: umbrelOS serves apps over plain http | Off: calls need HTTPS and a LiveKit elsewhere |

Then come YunoHost, Cloudron and TrueNAS SCALE. Unraid waits for an all-in-one image: its Community Apps expect one container per app, and Slandr is eight.

For anywhere else that takes a Compose file and an environment, like Portainer or a NAS, `deploy/templates/compose.yml` runs Slandr from its images alone, with every setting from the environment.

## The DigitalOcean 1-Click

The image isn't on DigitalOcean's Marketplace yet: it's built from `deploy/templates/digitalocean/`, whose README says how. Create a Droplet from it, 2 GB of memory or more, and on its first boot it runs the ordinary `setup.sh --yes`: its own secrets made on the Droplet, HTTPS by Caddy on a temporary address made from its IP (`https://203-0-113-7.sslip.io`), calls sized to the Droplet with TURN on, the nightly backup on and the host helper installed. Logging in over SSH shows where Slandr is, the setup code until first-run setup is done, and the everyday commands.

When your domain points at the Droplet, the Creator moves Slandr to it from **Control panel → Health → Use your own domain**: see [Changing the domain](changing-the-domain.md).

## On a platform

**Coolify and Dokploy** run Slandr behind their own proxy, as the [proxy in front](https.md#a-proxy-in-front) way of HTTPS, and make the secrets for you. Open UDP 7882 and TCP 7881 on the machine for calls. If Docker's bridge on that machine isn't `172.17.0.1` (Coolify's installer can give Docker another range; `ip -4 addr show docker0` says), set `LIVEKIT_BIND` to its address in the service's environment.

**CasaOS and umbrelOS** run on a machine at home, where the voice ports are the hard part: see [A home machine behind a router](home-machine.md).

On every platform:

- **Open your address and finish first-run setup** with the setup code from the **server** container's log ("First-run setup code: …").
- **The secrets are made where Slandr runs,** never in a template or an image: by the platform (Coolify's generated passwords, Dokploy's `${hash:N}`, umbrelOS's `derive_entropy`), by a first-start helper that keeps them in a folder (CasaOS, which can't make them), or by `setup.sh` on the Droplet's first boot. Keep them with your backups: `BETTER_AUTH_SECRET` unlocks the backups' secrets. To change it, set the new one and put the old one in `BETTER_AUTH_PREVIOUS_SECRETS` (0.10.0; empty in each template) until the server has written everything again ([Changing BETTER_AUTH_SECRET](setup.md#changing-better_auth_secret)).
- **Redis has a password on every platform (0.10.0),** made the same way, given to Redis and carried by the server's `REDIS_URL`, and never on a command line. On CasaOS and umbrelOS Redis runs as uid 1000, who owns the platform's data folder.
- **The server's memory limit is a setting (0.10.2):** `SERVER_MEMORY`, 768m unless set, in Coolify's or Dokploy's environment for the app, or the environment of whatever runs `deploy/templates/compose.yml`. Write it as a whole number with `m` or `g` (`1g`, `1536m`), 512m at least: nothing on a platform checks it before Docker does. CasaOS's file has 768m written in, as its other settings are. [The server's memory](troubleshooting.md#the-servers-memory) says when raising it helps.
- **The server connects to Postgres as its superuser on every platform for now.** On `deploy/compose.yml` it's a role of its own that can't do what only a superuser can (0.10.0, [The secrets](setup.md#the-secrets)), made by the `deploy/` scripts, which a platform doesn't run. Making it there needs a first-start helper for each platform, which isn't built yet.
- **`BETTER_AUTH_SECRET` goes to the backup service as well as the server.** With no `deploy/.env` to read, the backup service takes it from its environment; without it, copies off the machine are refused.
- **Backups** go into a `backups` volume instead of `deploy/backups`, nightly, and copies off the machine are set up in Control panel → Backups as anywhere else. A backup holds the data, not the settings: the platform keeps those.
- **There's no host helper.** The platform updates and restarts Slandr itself, and Control panel → Health says so. The server still restarts itself when a setting needs it.

## Trying one with images that aren't published

For a change of your own, a test machine gets them without a registry sign-in: `docker save` them where they were built, `docker load` them on the test machine, and push them to a registry on that machine only (`docker run -d -p 127.0.0.1:5000:5000 registry:2`). Then set `SLANDR_REGISTRY=127.0.0.1:5000` in the platform's settings for the app. Each template's README in `deploy/templates/` has the platform's own steps, and `deploy/templates/README.md` how they're tested.
