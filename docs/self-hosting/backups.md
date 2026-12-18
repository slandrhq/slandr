# Backups

The **backup service**, `backup` in `deploy/compose.yml`, backs up the database, the uploads and `deploy/.env` into `deploy/backups/<time>/` while Slandr keeps running. The Creator sees the backups, makes one, sets the nightly time and how many are kept, and sets up copies off the machine in **Control panel → Backups**: see [Backups](../admins/backups.md). This page is the machine's side.

## A backup from the command line

```bash
deploy/backup.sh            # or: deploy/slandr backup
```

hands the work to the backup service while it runs and prints its log as it goes, waiting first for a backup already running, half an hour at most. Without the service, the script does the work itself. Each backup holds:

- `database.dump`: everything in Postgres, except, from the backup service, the instance's jobs and the list of backups, which are the machine's running state (the script's own dump, without the service, keeps every table);
- `uploads.tar.gz`: every upload (files in messages, pictures and files on pages, avatars, icons, banners and badges, emoji, GIFs, sounds, theme packages), without archives still waiting for an import. With uploads in an S3 bucket, back the bucket up with your provider's tools;
- `env`: your settings and secrets;
- `VERSION`: which version made it.

Redis isn't backed up: it only holds who's online and rate limits. Its password (0.10.0) is in `deploy/.env`, which each backup keeps as `env`; restored on a machine whose `deploy/.env` has none, a new one is made, harmlessly. Each backup belongs to the user who owns `deploy/backups`, and nobody else can read it.

It keeps the newest 14, or the number set in Control panel → Backups. `KEEP=30 deploy/backup.sh` keeps 30 that time only. It can also write somewhere else, `deploy/backup.sh /mnt/usb/slandr`; that one is made by the script itself, as the service writes only to `deploy/backups`.

**It needs room first.** A backup that filled the disk would stop Postgres, and Slandr with it, so a backup won't start unless twice the size of the last one is free where backups go, and says how much it found. An update stops there too, before it changes anything. Keep fewer, copy older backups off the machine and delete them here, or see [Running out of room](troubleshooting.md#running-out-of-room).

## Every night

`setup.sh` turns the nightly backup on: at the keyboard it asks, yes by default, and `--backup off` doesn't. `BACKUP_NIGHTLY` and `BACKUP_TIME_UTC` in `deploy/.env` go on the schedule once, when the server first starts, so it's on from the first night even when nobody was there. After that the schedule is what was last saved. The backup service keeps it itself, in UTC, so it needs no cron. Control panel → Backups turns it on and off and sets its time; from the command line:

```bash
deploy/backup.sh --schedule            # every night at 3:15 (this machine's time), in the backup service
deploy/backup.sh --unschedule
deploy/backup.sh --schedule /mnt/usb   # …or into another folder, with a line in your crontab
```

`--schedule` and `--unschedule` update the two lines in `deploy/.env` to match. A nightly backup into another folder stays in cron, logged to `backup.log` next to its backups. Updating to 0.9.18 moved a nightly backup from your crontab into the service, at the same time of day.

### Changed outside the Control panel

From 0.10.0 the server signs the schedule the Control panel saves (the nightly switch, its time, how many are kept, and when it was saved) with a key from `BETTER_AUTH_SECRET`, and the backup service checks that signature each time it reads the schedule (under an earlier secret too in the 15 minutes after `deploy/slandr rotate-secret`, while the server's start signs it again under the new one). A schedule written to the database some other way, by someone who can reach Postgres but hasn't `deploy/.env`, isn't signed. The backup service then:

- keeps at least 3 backups (a 1 or 2 saved in the Control panel, with the password, is kept as it is), and says so in its log (`deploy/slandr logs backup`): `The settings ask to keep 1, but that change wasn’t signed by the server: keeping 3.`;
- tells the server, which checks the schedule's signature itself and emails every Creator (when email is on): **The backup schedule changed outside the Control panel**, with what it now says. One email a day for each schedule found, and at most three such emails a day; past that, one more that day with the schedule as it is then, saying it's the last until the next day. The backup service says a schedule that stays unsigned again each day, so it's emailed again the next day, whatever was changed before it.

A schedule once saved in the Control panel, kept by someone and written back later (keep 1, say, after you've raised it), still carries the server's signature. The backup service keeps when the newest schedule it has gone by was saved (in its own `/state`, outside the database), and an older one counts as unsigned: at least 3 kept, `… is signed by the server but older than one it went by before: put back from before, outside the Control panel.` in its log, and the same email.

The server tells the backup service when the schedule was saved: as it saves it, then again every minute and whenever the backup service asks (it asks each time it connects to listen), from Redis, outside the database. Someone who can write to the database can end the backup service's connection so it misses the first word, so a signed schedule that keeps fewer backups than before, or turns the nightly backup off, waits for the server's word for it: until the backup service has heard it, since it last connected and in the last ten minutes, it keeps what it had (and at least 3), keeps the nightly backup on if it was, and says so in its log (`… is signed, but the backup service hasn't heard the server's word for it since it last listened …`). A save that keeps more, or turns the nightly backup on, is taken at once. A save made in the Control panel while the backup service couldn't hear is taken once it listens again (measured: 255 ms after it listened again, 10 seconds after its connection was ended), and nobody is emailed. Someone who keeps ending its connection keeps it at what it had; the email comes once it hears the server again.

It doesn't put the old schedule back: whoever can write to your database could write it again, and the email is what tells you to look at who can reach Postgres. Saving the schedule in the Control panel signs it again. `deploy/backup.sh --schedule` and `--unschedule` sign it too, as long as it was signed before; `KEEP=30 deploy/backup.sh` is a person on the machine and is obeyed as it is.

Updating to 0.10.0, the backup service takes the schedule as it finds it the first time (it says so in its log and signs it), so the update emails nobody. `deploy/restore.sh` has it do that again after a restore (the restored schedule is older than the one it went by, and than the one the server keeps in Redis, which it clears too), a backup made before 0.10.0 included.

## Copies off the machine

A backup on the same disk is lost along with that disk. In **Control panel → Backups**, **Off the machine → Set up** sends a copy of each backup with restic, encrypted before it leaves and only what changed, to an S3-compatible bucket (Backblaze B2, Cloudflare R2, Wasabi, Amazon S3…) or to another server over SSH, kept there for the days you choose. Saving tests it first. The copies' key is shown once, so keep it somewhere off the machine. The bucket's secret, that key and the service's SSH key stay in the backup service's own volume, `backup_state`, never in the database.

How to set it up, which addresses copies may go to, keys that can't delete, and restoring from the copy with restic alone: [Copies off the machine](../admins/backups.md#copies-off-the-machine).

### The machine's own addresses

A copy sent to the machine it's made on isn't off the machine, and would reach whatever else listens there (its SSH, a MinIO of yours). From 0.10.0 the backup service refuses this machine's own addresses even with **This address is on my own network** on, by the address or by a name that resolves to it, when the server's key is read, when the setup is saved and each time a copy connects. They're in `HOST_ADDRESSES` in `deploy/.env`, which `setup.sh`, every start and update, `voice.sh` and `tunnel.sh` write: each global address of the machine (`ip -o addr`: its LAN and, on a VPS, its public address, IPv4 and IPv6), with Caddy the address your domain points at (at home, your router's, which forwards here), and TURN's public address. A NAS elsewhere on your network is still allowed. When your home router gives the machine a new address, it's refused from the next start or update (`deploy/update.sh --no-pull`); until then a copy could still reach the machine at its new address. A one-click template has no `HOST_ADDRESSES`: set it in the backup service's environment if your platform lets you. Only the addresses themselves are refused, written any of the ways an address can be (IPv4-mapped, NAT64): another address in the machine's IPv6 range that it doesn't have, or a 6to4 spelling of its IPv4 address (`2002:…`), isn't, though on an ordinary machine neither reaches it.

Or pull them to another computer yourself:

```bash
rsync -a you@your-machine:slandr/deploy/backups/ ~/slandr-backups/
```

Backups contain password hashes, messages and your secrets, so keep every copy private.

## Restoring

```bash
deploy/restore.sh deploy/backups/2026-09-27T031500Z    # or: deploy/slandr restore …
```

It asks you to type `restore`, then stops the server, the website and the backup service, replaces the database and the uploads with the backup's, and starts Slandr again. Whatever was written since the backup is lost. Control panel → Backups shows this command for each backup.

- A backup made by the backup service or by `backup.sh` restores the same way.
- One brought back from its copy off the machine with `restic restore` has its uploads as an `uploads/` folder instead of `uploads.tar.gz`, and restores the same way too: [Restoring from the copy off the machine](../admins/backups.md#restoring-from-the-copy-off-the-machine).
- A backup from an older version is migrated when the server starts.
- **Encrypted conversations go back too,** as the backup holds them: their encrypted messages and the encryption's records, kept for the later version that opens them ([Encryption](../admins/encryption.md)). Messages sent after the backup are gone with it, as anywhere.
- The database is restored as the server's own role, `slandr_app` (0.10.0), made or brought back first, so what the backup holds runs with that role's rights, never the superuser's; a backup from before 0.10.0 included. If the role can't be set up, nothing is replaced.
- The instance keeps its id (0.9.18), which its uploads' `.slandr-instance` file names with its address, so cleaning up files nothing refers to carries on as before. Restored at a new address, cleaning up waits until the Creator presses **This storage is this instance's** in Control panel → Storage, once. A copy restored for staging rather than to replace this instance gets storage and an id of its own first: [Whose storage it is](../admins/storage.md#whose-storage-it-is).
- **If `deploy/.env` has a different `BETTER_AUTH_SECRET` from the backup's `env`,** everyone is signed out, everyone with two-step sign-in is locked out until an Admin turns it off for them, and a saved mail password and sign-in providers' secrets have to be entered again. The script warns you when that will happen. To avoid it, copy the backup's secret into `deploy/.env`, or (0.10.0 and later) add it to `BETTER_AUTH_PREVIOUS_SECRETS` there before restoring: the server then reads what's under it and writes it again under the current secret as it starts, and only the signing out happens, but for the nightly schedule, which was signed with the backup's secret: save it again on the Backups page (until then at least 3 backups are kept) ([Changing BETTER_AUTH_SECRET](setup.md#changing-better_auth_secret)).

**If the machine itself is gone,** only a copy kept somewhere else can help: on a new machine, follow [Moving to another machine](moving.md) with that copy.

## Data downloads

Data downloads (**Privacy → Download your data**) are made on the server in its temporary folder, then kept with the uploads for 7 days. Someone with many files needs room for their zip twice over while it's made.
