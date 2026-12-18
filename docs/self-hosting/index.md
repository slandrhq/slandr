# Self-hosting

Slandr runs on one machine of yours with Docker Compose, usually a small Linux VPS. You own the machine, the data and the address.

## Start here

**[The quick path](quick-path.md):** a Debian or Ubuntu VPS, a domain pointing at it (or [none yet](quick-path.md#no-domain-yet)), and one command:

```bash
curl -fsSL https://get.slandr.dev | bash
```

It installs Docker if it's missing, fetches the newest release of Slandr and sets it up, asking only for the domain (`--ask` has setup ask its other questions too). Then you open your address and make yourself the instance's Creator.

Other ways in:

- **[One-click templates](one-click.md):** a DigitalOcean 1-Click Droplet, Coolify, Dokploy, CasaOS and umbrelOS. They run Slandr's published images; none is listed in its platform's store yet.
- **[A home machine behind a router](home-machine.md),** with ports forwarded, or a Cloudflare Tunnel and a LiveKit elsewhere so nothing needs forwarding.
- **[A Raspberry Pi](raspberry-pi.md).**

## Setting up, step by step

1. [Requirements and sizing](requirements.md): the machine, preparing it, the firewall, and how many people in calls
2. [A domain and DNS](domain-and-dns.md): the records, including `turn.<domain>` for calls on port 443
3. [Setting up](setup.md): getting Slandr, `setup.sh` and its questions, every answer as an option, the setup code and the secrets
4. [HTTPS](https.md): Caddy, a Cloudflare Tunnel, or a proxy in front
5. [Voice](voice.md): here, elsewhere or off; the ports; TURN on port 443 for school and office networks
6. [Email](email.md): optional, through a mail provider of yours
7. [Backups](backups.md): the nightly backup, copies off the machine, and restoring

## Running it

- [Updates](updates.md): Update now in the Control panel, or `deploy/slandr update`
- [The host helper](host-helper.md): what lets the Control panel update, restart and check the machine
- [Changing the domain](changing-the-domain.md): from a 1-Click's temporary address in the app, and on the machine
- [Moving to another machine](moving.md)
- [Troubleshooting](troubleshooting.md): `deploy/slandr doctor`, Control panel → Health, the commonest faults, and running out of room
- [Everyday commands](commands.md)
- [Building Slandr from source](building.md): the images, or the server and client without Docker, with every plugin off, and adding one

Once it's running, the instance itself is run from the Control panel: see [Running an instance](../index.md#running-an-instance).
