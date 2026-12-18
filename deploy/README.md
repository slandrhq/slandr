# Running Slandr

Slandr runs on one machine with Docker Compose: usually a small **Linux VPS**, or a machine at home such as a **Raspberry Pi 5**. Everything runs in containers: Postgres, Redis, the server, nginx serving the app, Caddy for HTTPS if you use it, LiveKit for calls if you turn them on, and a small backup service.

**The guide is in [docs/self-hosting](../docs/self-hosting/index.md)**, a page for each part, which becomes the self-hosting section of docs.slandr.dev. This file has the quick path and a map.

## The quick path

A VPS running Debian or Ubuntu, a domain whose A record points at it (or `<its IP with dashes>.sslip.io` until you have one), ports 80 and 443 open (and 7881/tcp, 7882/udp and 3478/udp for voice), and, as your everyday user with sudo:

```bash
curl -fsSL https://get.slandr.dev | bash
curl -fsSL https://get.slandr.dev | bash -s -- --domain chat.example.com   # asks nothing
```

It asks for sudo once, at the start, installs git and Docker if they're missing (and stops, changing nothing, if the Docker here is older than 28), fetches the newest release of Slandr into `~/slandr`, and runs `deploy/setup.sh` on it with the defaults: Caddy for HTTPS, voice on this machine, calls sized to it, the nightly backup on, and the host helper. Anything after the domain goes to `setup.sh` (`deploy/setup.sh --help`). It downloads Slandr's images for the release; where they can't be downloaded, it builds them on the machine, which takes 15 to 20 minutes. When it's done it prints the **setup code**: open your domain and finish first-run setup with it.

get.slandr.dev serves this release's `deploy/get.sh`, and every copy of Slandr has it too: run from a copy (`git clone https://github.com/slandrhq/slandr.git ~/slandr`, then `bash ~/slandr/deploy/get.sh`), it sets that copy up where it is.

**Check it first** if you'd rather: download it with `curl -fsSL https://get.slandr.dev -o get.sh`, check it, then `bash get.sh`. Its SHA-256 in this release:

```bash
echo "a185a6536dd41bdcaf8c72e7edd24af08bb3e24f4bfd3b97546271f42d785b03  get.sh" | sha256sum -c -   # get.sh: OK
```

To fetch from somewhere else, a fork or a mirror, `SLANDR_REPO` names it (an HTTPS or SSH address, or a git copy's folder), and `SLANDR_TOKEN` gives a GitHub token for one that needs it (used for that download only and never kept). [The quick path](../docs/self-hosting/quick-path.md) has the details, no domain yet, and Fedora, AlmaLinux and Rocky Linux.

## The guide

| Page | What's in it |
|---|---|
| [Requirements and sizing](../docs/self-hosting/requirements.md) | The machine, git and Docker, the firewall, what the machine reaches out to, how many people in calls and what was measured |
| [A domain and DNS](../docs/self-hosting/domain-and-dns.md) | A and AAAA records, `turn.<domain>`, Cloudflare's grey cloud |
| [Setting up](../docs/self-hosting/setup.md) | The clone, `setup.sh`'s questions, every answer as an option, where the setup code is shown, the secrets |
| [HTTPS](../docs/self-hosting/https.md) | Caddy, a Cloudflare Tunnel, or a proxy in front |
| [Voice](../docs/self-hosting/voice.md) | Here, elsewhere or off; the ports; a UDP port per connection; TURN on port 443 |
| [Email](../docs/self-hosting/email.md) | A mail provider and its DNS records |
| [Backups](../docs/self-hosting/backups.md) | `backup.sh`, the nightly backup, copies off the machine, restoring |
| [Updates](../docs/self-hosting/updates.md) | Update now, `deploy/slandr update`, and when a new version won't start |
| [The host helper](../docs/self-hosting/host-helper.md) | Installing it, its folders, a request |
| [One-click templates](../docs/self-hosting/one-click.md) | DigitalOcean, Coolify, Dokploy, CasaOS, umbrelOS (`deploy/templates/`) |
| [Changing the domain](../docs/self-hosting/changing-the-domain.md) | From the temporary address in the app, and on the machine |
| [A Raspberry Pi](../docs/self-hosting/raspberry-pi.md) and [a home machine](../docs/self-hosting/home-machine.md) | An SSD, memory limits, forwarding ports, or a tunnel and a LiveKit elsewhere |
| [Moving to another machine](../docs/self-hosting/moving.md) | A backup there, and the settings for each way of doing HTTPS |
| [Troubleshooting](../docs/self-hosting/troubleshooting.md) | `deploy/slandr doctor`, Control panel → Health, the commonest faults, running out of room |
| [Everyday commands](../docs/self-hosting/commands.md) | `deploy/slandr` and each script |

Running the instance itself, from the Control panel, is in [docs/admins](../docs/index.md#running-an-instance).

## The scripts

| Script | What it does |
|---|---|
| `deploy/get.sh` | The installer above: sets up the copy it's in, or, from get.slandr.dev (1.0.0), fetches the newest release first |
| `deploy/setup.sh` | Asks for your domain, how HTTPS works, voice and the nightly backup (or takes every answer as an option, `--help`), writes `deploy/.env` with fresh secrets, and starts Slandr |
| `deploy/voice.sh on\|off\|check` | Voice on or off later, and checking it; `turn`, `memory`, `elsewhere`, `ports range\|one`, `size` |
| `deploy/tunnel.sh on\|off\|check` | A Cloudflare Tunnel here instead of opening ports 80 and 443 |
| `deploy/backup.sh` | A backup into `deploy/backups/`, keeping the newest 14; `--schedule` makes it nightly |
| `deploy/update.sh` | Backs up, moves to the newest release, gets its images and restarts |
| `deploy/restore.sh <backup>` | Replaces this instance's data with a backup |
| `deploy/slandr` | One command for all of them, plus `status`, `logs`, `restart`, `doctor`, `reset-link`, `setup-code`, `helper` and `showcase` (a [showcase server](../docs/admins/showcase.md) from a seed) |
| `deploy/templates/` | The one-click templates, built; none is listed in its platform's store yet |

```bash
deploy/slandr doctor     # when something's off, start here
```
