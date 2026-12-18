# DigitalOcean 1-Click

A Droplet image for DigitalOcean's Marketplace (0.9.18): Ubuntu 24.04 with Docker, Slandr in `/opt/slandr` and its images loaded, the firewall on, and a first-boot script that sets up each Droplet on its own. **Built, not yet published** on DigitalOcean's Marketplace.

## What a Droplet does on its first boot

`files/var/lib/cloud/scripts/per-instance/001_onboot`, run once by cloud-init as root, logging to `/var/log/slandr-first-boot.log`:

1. Finds the Droplet's public IPv4 address (DigitalOcean's metadata service) and makes a temporary address from it, `203-0-113-7.sslip.io`, which sslip.io answers with that IP.
2. Runs `deploy/setup.sh --yes` with `SLANDR_BUILD=never`, so everything is the guide's ordinary setup:
   - **the secrets** (`POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `REDIS_PASSWORD`, LiveKit's) made on this Droplet into `deploy/.env`, never in the image, so no two Droplets share them;
   - **HTTPS** by Caddy, with a Let's Encrypt certificate for the temporary address;
   - **calls sized** to this Droplet (its memory and CPUs, and its upload measured), voice on, TURN on 443 as `turn.<the address>` (which resolves here too);
   - **the nightly backup** on, in the backup service;
   - **the host helper** installed (as root, the Droplet's login), so the Control panel can restart, check and update Slandr;
   - **the setup code** in the login message (`/etc/profile.d/slandr-setup.sh`) until first-run setup is done, and in the server's log.
3. While it runs, logging in says Slandr is still being set up and where to watch. If it was cut off (a reboot), logging in says so and how to finish: `sudo /var/lib/cloud/scripts/per-instance/001_onboot`, which picks up where it stopped (with `deploy/.env` already written, it starts Slandr with it). Its log is root's alone: it holds the setup code.

The login message (`files/etc/update-motd.d/99-one-click`) says where Slandr is, how to move to your own domain, and the everyday commands. The firewall (ufw) allows SSH (rate-limited: six connections in 30 seconds from one address, then a pause; a script that logs in many times should keep one connection open), 80, 443 (TCP and UDP) and voice's 7881/tcp, 7882/udp and 3478/udp (its STUN server, since 0.9.19), plus the containers' way to LiveKit at Docker's bridge address.

**Your own domain:** point its A record (and `turn.<domain>`'s, for calls on port 443) at the Droplet, then in Slandr: Control panel → Health → **Use your own domain** checks the DNS and moves Slandr there through the host helper, going back to the temporary address by itself if the new one doesn't answer over HTTPS within 5 minutes; everyone signs in again at the new address, and the temporary one forwards to it ([Use your own domain](../../../docs/admins/health.md#use-your-own-domain)). The login message says so. Once moved, the domain is changed on the machine (`deploy/.env`'s `PUBLIC_URL`, `DOMAIN`, `TURN_DOMAIN`, then `deploy/update.sh --no-pull`).

**The temporary address and Let's Encrypt:** `sslip.io` isn't on the Public Suffix List, so every sslip.io certificate counts against one registered domain; Let's Encrypt has raised sslip.io's limit to 250,000 a week, so it normally works, but a busy week can refuse one. Caddy keeps trying; moving to your own domain ends it.

## How the images get in

Two ways, `slandr_images`. **`pull`** downloads a release's published images on the build Droplet. **`archive`** (the default) is for images that aren't published, a commit of your own, since an image must never carry a registry sign-in: they're built on your machine and **loaded** into the image: `prepare.sh` builds them from a commit (or takes ones already built), `docker save`s them with a copy of the repository's files, and the Packer build uploads both, checks them against `prepare.sh`'s manifest (each file's SHA-256, and each image there by name) and loads them. `SLANDR_BUILD=never` on the Droplet then runs them as they are. Building on the build Droplet instead was rejected: the image is built on DigitalOcean's smallest disk so every size can use it, which is too small a machine to build Slandr on, and no build tools or caches end up in the image this way.

With `slandr_source = "archive"` (the default) the repository goes in as files, not a git checkout: no `.git` (no history, nothing that could hold a credential), and without the folders a checkout's `.private-paths` lists. So such a Droplet can't `deploy/update.sh` from git until it's given a checkout. `slandr_source = "clone"` clones the public repository at the release's tag instead, and updating works as on any install: for a release, build with `slandr_images = "pull"` and `slandr_source = "clone"`.

## Building it

```bash
deploy/templates/digitalocean/prepare.sh --ref v1.0.0       # into deploy/templates/digitalocean/out/ (ignored by git)
read -rs DIGITALOCEAN_TOKEN && export DIGITALOCEAN_TOKEN    # paste it; never on a command line
cd deploy/templates/digitalocean
packer init .
packer build .
```

The token needs: droplet create, read and delete; tag create (the build Droplet is tagged); image create, read and delete (the snapshot); regions and sizes read. Packer uploads a throwaway SSH key to the account for the build (`ssh_key` create) unless given `ssh_key_id` (a key already on the account), `ssh_private_key_file` and `ssh_public_key` (that private key's public half, put on the build Droplet by cloud-init). Variables: `region` (`sfo3`), `size` (`s-1vcpu-1gb`, the smallest disk; in a region that offers only Intel's, as sfo3 did on 2026-10-19, `s-1vcpu-1gb-intel`), `base_image` (`ubuntu-24-04-x64`), `inputs` (`out`), `slandr_images` (`archive`, or `pull`), `slandr_source` (`archive`, or `clone`), `snapshot_name`, `tags`.

The build: cloud-init finished (only then are the first-boot script and the login message put in place, so the build Droplet never runs them), the system upgraded, Docker from Docker's apt repository, Slandr's files and images checked and loaded, Postgres, Redis, cloudflared and LiveKit pulled as `deploy/compose.yml` pins them (so the first boot downloads nothing), the firewall, then `scripts/cleanup.sh`.

## The Marketplace's requirements

`scripts/cleanup.sh` runs DigitalOcean's own scripts from [marketplace-partners](https://github.com/digitalocean/marketplace-partners) (Apache-2.0), fetched at pinned commits and checked by SHA-256:

- **Before them**, each Droplet's own machine id (`/etc/machine-id` emptied, D-Bus's copy removed) and no journal from the build.
- **`90-cleanup.sh`**: the system up to date, apt's caches, `/tmp`, shell history, recent logs, cloud-init's record of the build Droplet, root's `authorized_keys` and the SSH host keys removed (cloud-init makes new ones per Droplet), free space zeroed.
- **`99-img-check.sh`**: the review's checks, failing the build on any FAIL: a supported OS, cloud-init, the firewall active, no pending security updates, no password, keys or history for any user, and no DigitalOcean agent (`/opt/digitalocean`; the template sets `droplet_agent = false`).

Before them, Slandr's own checks: no `deploy/.env`, no saved registry sign-in, the first-boot script in place (anything else the base image runs once is listed in the build's log). The other requirements are met by the layout: the login message in `/etc/update-motd.d/99-one-click`, the first-boot script in `/var/lib/cloud/scripts/per-instance/`, secrets made at first boot, built on the smallest disk.

**Publishing:** apply as a vendor at marketplace.digitalocean.com/vendors, then submit the snapshot through the Vendor Portal (cloud.digitalocean.com/vendorportal) with a listing (what's installed and its versions, the minimum size: **2 GB of memory**, the getting-started text from the login message, and a support contact); DigitalOcean reviews it. Updates go through the portal or its API with a new snapshot. The listing must say DigitalOcean doesn't build or support Slandr.

## Tried (2026-10-19)

A real build in sfo3 (`s-1vcpu-1gb-intel`, 4 minutes 47 seconds): DigitalOcean's image check passed 8 of 8 with one warning (`/var/log/kern.log` written after the cleanup), and listed the base image's own first-boot scripts (`machine_id.sh`, `systemd_automount.sh`) beside Slandr's; a 4.9 GB snapshot. Two Droplets from it (`s-1vcpu-2gb-intel`), set up by themselves in about a minute: their own secrets, machine ids, SSH host keys and setup codes (all different between the two); `https://<ip>.sslip.io` with a Let's Encrypt certificate, and TURN's `turn.<ip>.sslip.io` too; calls sized to the measured upload (600 Mbit/s); the first-run page; the setup code in the login message; `deploy/slandr doctor` all good; the host helper installed and answering; the first boot's log root's alone.

## Testing it

- `shellcheck` covers the scripts in CI. `packer validate -syntax-only .` checks the template before anything is prepared; a full `packer validate .` needs `prepare.sh`'s `out/` and the token.
- **A real build and a Droplet from it:** build with a token as above, create a Droplet from the snapshot (`s-1vcpu-2gb` is enough), and check: `/var/log/slandr-first-boot.log` ends with "Done (0)"; `https://<ip with dashes>.sslip.io` serves the first-run page; logging in shows the setup code; `deploy/slandr doctor` and `deploy/slandr helper status` are fine; `deploy/.env`'s secrets differ from a second Droplet's. Destroy the Droplets and delete the snapshot afterwards.
