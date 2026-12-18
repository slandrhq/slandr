# Moving to another machine

Moving Slandr is a backup on the old machine and a restore on the new one: to a bigger VPS, from a Pi to a VPS, or back again. The same steps bring an instance back from a backup when the old machine is gone.

1. **On the old machine,** take a fresh backup, `deploy/backup.sh`, and copy its folder from `deploy/backups/` to the new machine. When the old machine is gone, use the newest backup you kept elsewhere, or bring one back from its [copy off the machine](../admins/backups.md#restoring-from-the-copy-off-the-machine).
2. **On the new machine,** prepare it ([Requirements and sizing](requirements.md#preparing-it)) and [get Slandr](setup.md#get-slandr), but don't run setup. Put the old settings in place instead:

   ```bash
   cp <backup>/env deploy/.env && chmod 600 deploy/.env
   ```

3. **If HTTPS works differently there,** edit `deploy/.env` as below, and keep the secrets.
4. **Restore:** `deploy/restore.sh <backup>`. It builds or downloads the images and starts everything.
5. **Point your DNS record, or the tunnel, at the new machine.** With Caddy, the certificate arrives once DNS reaches the new address.
6. **Stop the old one:** `docker compose -f deploy/compose.yml down`. Keep its data, so don't add `-v`, until you're sure.

Messages sent to the old machine after the backup won't be on the new one. To lose nothing, stop the old machine's website first, `docker compose -f deploy/compose.yml stop web`, so nobody can reach it, then take the backup.

`restore.sh` restores the database as the server's own role, `slandr_app` (0.10.0), making the role first on a new machine with the password in `deploy/.env`, so everything in it is the role's. A backup made before 0.10.0 restores the same way.

Keep `deploy/.env`'s `BETTER_AUTH_SECRET` as it was. With another one, everyone is signed out, everyone with two-step sign-in is locked out until an Admin turns it off for them, and the mail password and sign-in providers' secrets have to be entered again; `restore.sh` warns you first. If the new machine must have a secret of its own, put the old one in `BETTER_AUTH_PREVIOUS_SECRETS` in its `deploy/.env` before restoring: then only the signing out happens (and the nightly schedule has to be saved again on the Backups page), and `deploy/slandr rotate-secret --finish` removes the old one later ([Changing BETTER_AUTH_SECRET](setup.md#changing-better_auth_secret)).

## If HTTPS works differently there

- **Caddy:** `COMPOSE_PROFILES=caddy`, `DOMAIN=your.domain`, `HTTP_BIND=127.0.0.1`, `HTTP_PORT=8080`.
- **A Cloudflare Tunnel:** `COMPOSE_PROFILES=tunnel` with `CLOUDFLARE_TUNNEL_TOKEN`, as the same tunnel moves with you, and `HTTP_BIND=127.0.0.1`.
- **A proxy in front:** empty `COMPOSE_PROFILES` and `DOMAIN`, with `HTTP_BIND` and `HTTP_PORT` where your tunnel or proxy connects.

With voice on this machine, keep `voice` in `COMPOSE_PROFILES` beside the others, separated by a comma (`caddy,voice`). After the move, `deploy/voice.sh size` sizes calls to the new machine, and `deploy/voice.sh check` checks its ports.

## To a new address as well

Move first, then [change the domain](changing-the-domain.md) on the new machine, so only one thing changes at a time.
