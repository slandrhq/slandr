# Everyday commands

Run these from the Slandr folder, `~/slandr` after the quick path. `deploy/slandr` is one command for all of it:

```bash
deploy/slandr status                  # what's running, and healthy
deploy/slandr logs server             # follow a log (also: web, backup, caddy, postgres, redis, livekit)
deploy/slandr restart server          # one service, or everything with no name
deploy/slandr doctor                  # check the machine, the containers, the site, backups and voice
deploy/slandr update                  # update to the newest release; --no-pull applies a change to deploy/.env
deploy/slandr backup                  # back up now
deploy/slandr restore <folder>        # put a backup back
deploy/slandr voice check             # voice: on, off, check, turn, memory, elsewhere, ports, size
deploy/slandr tunnel check            # the Cloudflare Tunnel: on, off, check
deploy/slandr reset-link you@example.com
deploy/slandr setup-code              # the first-run setup code again, until setup is done
deploy/slandr rotate-secret           # a new BETTER_AUTH_SECRET, everything kept under the old one carried over (--finish later)
deploy/slandr login-message on        # each login says where to finish first-run setup, until it's done (off removes it)
deploy/slandr helper status           # the host helper: install, uninstall, status, ping, run
deploy/slandr showcase                # build Slandr Tour, a showcase server; or your own: showcase <folder>
docker compose -f deploy/compose.yml down   # stop everything; the data stays
```

`rotate-secret` makes a new `BETTER_AUTH_SECRET` and keeps the old one listed until `rotate-secret --finish` ([Changing BETTER_AUTH_SECRET](setup.md#changing-better_auth_secret)). `reset-link` prints a one-time password reset link. It works for any account, the Creator's included. `showcase` builds a showcase server from a seed and keeps it as the seed says ([A showcase server](../admins/showcase.md)).

Each `deploy/slandr` command is the script of the same name in `deploy/`: `setup.sh`, `update.sh`, `backup.sh`, `restore.sh`, `voice.sh` and `tunnel.sh`.

| Script | What it does |
|---|---|
| `deploy/get.sh` | The installer ([The quick path](quick-path.md)): installs git and Docker if they're missing, then runs `setup.sh` on the copy it's in, or, served at get.slandr.dev, fetches the newest release first |
| `deploy/setup.sh` | Asks for your domain, how HTTPS works, whether voice is on and the nightly backup, or takes every answer as an option; writes `deploy/.env` with fresh secrets and starts Slandr ([Setting up](setup.md)) |
| `deploy/voice.sh` | Voice on or off, checking it, TURN, LiveKit's memory, a LiveKit elsewhere, a UDP port per connection, sizing calls again ([Voice](voice.md)) |
| `deploy/tunnel.sh` | A Cloudflare Tunnel here instead of opening ports 80 and 443 ([HTTPS](https.md#a-cloudflare-tunnel-here)) |
| `deploy/backup.sh` | A backup into `deploy/backups/`, through the backup service when it runs; `--schedule` for the nightly one ([Backups](backups.md)) |
| `deploy/update.sh` | Backs up, moves to the newest release, gets its images and restarts ([Updates](updates.md)) |
| `deploy/restore.sh` | Replaces the instance's data with a backup ([Restoring](backups.md#restoring)) |
| `deploy/helper.sh` | The host helper, run by systemd ([The host helper](host-helper.md)) |
| `deploy/templates/` | The one-click templates ([One-click templates](one-click.md)) |
