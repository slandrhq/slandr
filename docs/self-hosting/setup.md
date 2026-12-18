# Setting up

The [quick path](quick-path.md) does all of this with one command. This page is the same, step by step, for when you want to see each part or set a machine up from a script.

Before you start, the machine needs git and Docker 28 or newer ([Requirements and sizing](requirements.md#preparing-it)) and your domain should point at it ([A domain and DNS](domain-and-dns.md)).

## Get Slandr

Clone Slandr's public repository and check out the newest release:

```bash
git clone https://github.com/slandrhq/slandr.git slandr
cd slandr
git -c advice.detachedHead=false checkout "$(git tag --list 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)"   # the newest release
```

Updates fetch new versions from the same address, with nothing to sign in to. On a release, as above, `deploy/update.sh` moves to the newest release. To follow unreleased work instead, run `git checkout main`, and updates then pull main.

From here, `bash deploy/get.sh` does the rest with the defaults (Docker if it's missing, then `setup.sh`), as the [quick path](quick-path.md) does; `bash deploy/get.sh --ask` does the same, with setup asking its questions at the keyboard. The steps below are the same by hand.

## Run setup

```bash
deploy/setup.sh
```

Without Docker, at the keyboard, it first asks "Docker isn't installed. Install it now with Docker's own script (get.docker.com), then carry on here? (y/n)". Yes runs `deploy/get.sh --ask` with the same options, which installs Docker (and gives you the `docker` group) and carries on with setup, asking the rest. With `--yes`, or with nobody at the keyboard, setup stops instead and names `bash deploy/get.sh`.

It asks:

1. **Your domain**, the address people will open.
2. **How HTTPS works**: Caddy on this machine (the default), a Cloudflare Tunnel here, or something you run in front. See [HTTPS](https.md).
3. **Voice**: on this machine, a LiveKit elsewhere, or off. With voice here, it offers to measure the upload and size calls to the machine, a port for each connection on a VPS, and TURN on port 443 when `turn.<domain>` already points here. See [Voice](voice.md).
4. **The nightly backup**, yes by default. See [Backups](backups.md).
5. **The host helper**, yes by default, so the Creator can update and restart Slandr from the Control panel. See [The host helper](host-helper.md).

Then it writes `deploy/.env` with fresh secrets and starts Slandr. Every question comes first. When something at the end needs sudo (the host helper's systemd units, the firewall rule for voice when ufw is on, the network queue for a port per connection), setup asks for your password once, right after the questions, and keeps it fresh until it's done, so nothing waits for you after the build.

**Ready-made images.** On a release, setup downloads Slandr's images from GitHub's registry, for 64-bit Intel and AMD machines and for ARM ones like the Pi. They're public, so nothing signs in (if ghcr.io asks anyway, setup at the keyboard offers `docker login ghcr.io`). On a branch or a copy you've changed, or when they can't be downloaded, the images are built on the machine instead: 15 to 20 minutes on 2 cores the first time, longer on a Pi, and much less on later updates, which reuse most of it. Setup says so before Docker's output starts.

**The video meter** is off after setup ([Voice](voice.md#the-video-meter)). On a machine above a Small VPS (4 cores and
8 GB or more), setup's last lines about voice say plainly what it does and costs: it takes down video sent past the
call's limits within seconds, it costs CPU in every call it's in (so camera places are fewer with it), and turning it on
is `deploy/voice.sh meter on`.

When it finishes, it prints the **setup code**. Open your domain and complete first-run setup with it: you become the **Creator**, the account with every permission. The code keeps anyone else who finds the site first from claiming it. After that, registration is invite-only. The last page of first-run setup has **Test from this browser**, the [voice check](../admins/health.md#voice-from-this-browser).

**The deployers' server**, which opens later. When Slandr's newest release notes name it, setup's last lines are the invite to the deployers' server, where people who run Slandr share themes and help each other. When setup stops on an error, the invite comes after the error, as somewhere to ask. Setup asks the release feed once, over `https://` only, for at most 5 seconds; with no feed named in `SLANDR_RELEASES_URL` (an empty line in `deploy/.env` names none), or none answering, it says nothing about it.

Setup runs once. When `deploy/.env` already exists it stops and says how to change a setting instead: edit `deploy/.env`, then run `deploy/update.sh --no-pull`. It also stops when Docker already holds another Slandr's data on the machine (Compose's project `slandr`), which a second copy would take over: it says where that install is and how to update it, or, when it's this copy's own with `deploy/.env` gone, to put that back from a backup.

## Where the setup code is shown

The setup page asks for the code with "Ask the person who installed Slandr for this code.", for whoever opens the site: if someone else will claim it as the Creator, send them the code with the address. Where the installer finds it (the server's log, `deploy/setup.sh`, `deploy/slandr setup-code`) is under **If you installed Slandr** below it, closed until it's opened. `setup.sh` ends with a line to send as it is: "Setting it up for someone else? Send them: Open https://chat.example.com and enter the setup code ABCD-EFGH-JKLM.", with your domain and code.

Until first-run setup is done, the code is:

- at the end of `setup.sh`;
- in the server's log, at every start: `deploy/slandr logs server`, or a platform's log view, as "First-run setup code";
- printed again by `deploy/slandr setup-code`;
- in the message at each login to the machine, when `setup.sh` ran as root, as cloud-init and a first boot do, or, when setup asks nothing (`--yes`, as `get.sh` runs it unless `--ask`, or with no keyboard), with sudo that needs no password just then (given at `get.sh`'s start, or a cloud image's first user). A few lines in `/etc/profile.d/slandr-setup.sh` ask the site whether setup is still waiting, and give the code to whoever can run Docker there; anyone else is told the command. Once setup is done they say nothing, and the file is removed by the first thing run as root that notices: a root login, or `deploy/update.sh` or `deploy/slandr doctor` run as root. Otherwise it doesn't use sudo for this: `deploy/slandr login-message on` adds it, asking for sudo once, and `off` removes it.

## Every answer as an option

`setup.sh` asks only what it wasn't given. Each answer is an option, or a setting in the environment; the option wins. With `--yes`, or with nobody at the keyboard (a script, cloud-init, CI), it asks nothing: it takes the default for what has one, and stops with a message naming the option when an answer it needs is missing. That's always the domain, and the tunnel's token or a LiveKit elsewhere's address, key and secret when you chose them. Values are checked before anything is written. `deploy/setup.sh --help` lists them all.

| Option | Setting | What it answers |
|---|---|---|
| `--yes` | `SLANDR_YES=1` | Ask nothing |
| `--domain chat.example.com` | `SLANDR_DOMAIN` | The address people open. Needed |
| `--https caddy\|tunnel\|outside` | `SLANDR_HTTPS` | [How HTTPS works](https.md); `caddy` by default |
| `--tunnel-token …` | `SLANDR_TUNNEL_TOKEN` | The Cloudflare Tunnel's token, needed with `tunnel` |
| `--http-port 8080` | `SLANDR_HTTP_PORT` | With `outside`: the port your tunnel or proxy forwards to |
| `--proxy here\|elsewhere` | `SLANDR_PROXY` | With `outside`: whether that proxy is on this machine. With `here`, the port listens on 127.0.0.1 only |
| `--proxy-from 192.168.1.5` | `SLANDR_PROXY_FROM` | With `elsewhere`: the address (or range) that proxy connects from, the only one whose `X-Forwarded-For` nginx believes ([Whom nginx believes](https.md#whom-nginx-believes-real_ip_from)). Not given: any private address |
| `--voice here\|elsewhere\|off` | `SLANDR_VOICE` | [Voice](voice.md): `here` by default with Caddy, `off` behind a tunnel or proxy |
| `--livekit-url wss://…` | `SLANDR_LIVEKIT_URL` | With `elsewhere`: that LiveKit's address for browsers |
| `--livekit-key …` | `SLANDR_LIVEKIT_KEY` | With `elsewhere`: its API key |
| `--livekit-secret …` | `SLANDR_LIVEKIT_SECRET` | With `elsewhere`: its API secret |
| `--upload measure\|<Mbit/s>` | `SLANDR_UPLOAD` | With `here`: the upload calls are sized to, measured with Cloudflare's speed test by default, or given |
| `--udp one\|range` | `SLANDR_UDP` | With `here`: UDP 7882 for every call by default, or a port for each connection |
| `--turn [on\|off]`, `--no-turn` | `SLANDR_TURN` | [TURN on port 443](voice.md#calls-through-strict-networks-turn-on-port-443) as `turn.<domain>`, with Caddy and voice here; on by default when that name already points here |
| `--backup on\|off` | `SLANDR_BACKUP` | The nightly backup at 3:15, on by default |
| `--helper on\|off` | `SLANDR_HELPER` | [The host helper](host-helper.md). Without an answer it's asked at the keyboard, and installed without a question where it can be |
| `--no-start` | `SLANDR_NO_START=1` | Write `deploy/.env` and start nothing; `deploy/update.sh` starts it |
| | `SLANDR_BUILD` | `never`: use the images already on the machine, as the 1-Click image does, or download them, and never build here. `always`: always build here |

```bash
deploy/setup.sh --yes --domain chat.example.com                       # Caddy, voice here, everything else by default
SLANDR_TUNNEL_TOKEN=eyJ… deploy/setup.sh --yes --domain chat.example.com --https tunnel
deploy/setup.sh --domain chat.example.com --voice off                 # at the keyboard: asks only the rest
```

Give secrets as settings rather than options: every user on the machine can read a command line, with `ps`.

Images from another registry than Slandr's (an edition's, built from each release's): run setup with `--no-start`, add `SLANDR_REGISTRY=<registry>` to `deploy/.env` (its images are never built here; sign in to the registry first, `docker login`, if it asks), then `deploy/update.sh` starts it. [Updating](updates.md) says what happens when its images aren't out yet.

With nobody to ask, the calls are sized as proposed (`deploy/voice.sh size` changes them later), and a measurement that fails sizes them for 100 Mbit/s. sudo is used only where it needs no password, which includes sudo that `get.sh` asked for at the start and keeps fresh; the firewall rule for LiveKit and the network queue are printed to run by hand otherwise. Signing in to ghcr.io isn't offered, so the images are built on the machine.

**The host helper, without a question.** As root it's installed for the system; as a user whose sudo needs no password, a cloud image's first user say, the same through sudo. As uid 1000 with no sudo, it's installed as units of your own (`helper install --user`), kept running after you log out with `loginctl enable-linger` where that needs no password, and said again at the end where it does; `deploy/slandr doctor` goes on saying so until it's done. Otherwise setup says how, and the next `deploy/update.sh` at the keyboard offers it. A machine without systemd goes without it.

## The secrets

`POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, Redis's password, the database role's password (`POSTGRES_APP_PASSWORD`), the video meter's secret (`VIDEO_METER_SECRET`, made with the meter off, so turning it on is one step) and, with voice here, LiveKit's secret are fresh random values, made by `setup.sh` on this machine as it writes `deploy/.env`, which only you can read. No image, template or file in the repository holds any; `deploy/.env.example` leaves them empty. Nothing starts without them: Compose refuses without `POSTGRES_PASSWORD`, and the server refuses a `BETTER_AUTH_SECRET` under 32 characters.

**The server isn't Postgres's superuser (0.10.0).** It connects as `slandr_app` (`POSTGRES_APP_USER`), a role that owns Slandr's database and everything in it, so its migrations run as before, but that can't do what only a superuser can: run a program on the database's machine (`COPY … TO PROGRAM`), read its files, change Postgres's own settings (`ALTER SYSTEM`) or make roles. The backup service, `backup.sh` and `restore.sh` connect as it too. `POSTGRES_USER` stays the superuser, for what only it may do: the scripts make the role and give it the database from Postgres's own `postgres` database, and give it what another role still owns (after an update or a restore) in a session of Slandr's database that first puts back its own settings, so what the role made there (its triggers, functions, or settings on its database) doesn't run with the superuser's rights. Every script that starts the server (`setup.sh`, `update.sh`, `restore.sh`, `voice.sh`) does this first; the first update to 0.10.0 makes the role and writes its password to `deploy/.env`. If that first time fails (Postgres says why, and the script says it), the script starts the server as the superuser that time, as before 0.10.0, Control panel → Health says so, and the next run tries again. Once the role exists, a step that fails never chooses the superuser: the server starts as the role with the password it had, the script and Health say so, and `deploy/update.sh --no-pull` tries again. What the step found is kept in `deploy/.env` (`SLANDR_DB_ROLE_STEP`, removed once a step succeeds), so Health keeps saying it when the server is started again some other way (a Control panel change through the host helper, `rotate-secret`). `restore.sh` restores nothing until the role is there. Without the two lines in `deploy/.env`, the server connects as `POSTGRES_USER`.

Every other key Slandr uses is made from `BETTER_AUTH_SECRET`, like the setup code and the host helper's signing key, or by the running instance, kept in the database (push notifications' keys) or in the backup service's own volume.

**Back up `deploy/.env` with your data.** Backups do. Its secrets unlock the database, the saved mail password and everyone's sign-ins. Change `BETTER_AUTH_SECRET` by hand and everyone is signed out, **everyone with two-step sign-in is locked out until an Admin turns it off for them** (Control panel → Users), saved sign-in provider secrets and the mail password have to be entered again, and push notifications start over. To change it without that, use `deploy/slandr rotate-secret` ([below](#changing-better_auth_secret)).

## Changing BETTER_AUTH_SECRET

If `BETTER_AUTH_SECRET` may have leaked (a copy of `deploy/.env` or a backup's `env` file went somewhere it shouldn't), make a new one (0.10.0 and later):

```bash
deploy/slandr rotate-secret
```

It says what will happen and asks first (`--yes` away from a keyboard). Then it writes a new secret and puts the old one first in `BETTER_AUTH_PREVIOUS_SECRETS`, recreates the server with both, and waits until nothing is left under the old one. Everything kept under the old secret is still read, and the server writes it all again under the new one as it starts, before anyone is let in: each two-step sign-in's secret and backup codes, the mail password (and one waiting for the Creator's answer), sign-in providers' client secrets, Klipy's and Twitch's keys, the push key, outgoing webhooks' signing secrets, a Discord import's token, what sign-in providers hand over, and the backup schedule's signature. What it doesn't keep:

- **Everyone is signed out once.** Sessions are signed with the secret, and only the new one is checked. "Don't ask again on this device" asks once more, and a sign-up in the middle of its check is asked again.
- **The old secret still opens what was sealed under it while it's listed,** ban-evasion signals kept under it still match, and a device's known-device pass still counts.
- **A signature under the old secret counts only in the 15 minutes after the rotation** (`BETTER_AUTH_ROTATED_AT`, which `rotate-secret` writes): a backup job or a host helper request signed just before it, which run within 10 and 5 minutes, and the backup schedule until the server's start signs it again. After that only the new secret signs, so whoever holds the old one, if it leaked, can't use it to ask the backup service or the helper for anything, listed or not. The backup service and the helper read `deploy/.env` for each job and request, so neither needs a restart (and a backup running isn't cut off).

On a test instance with 10 accounts using two-step sign-in, a saved mail password, GitHub's and Discord's client secrets, 3 bots and a signed nightly schedule, the server wrote 25 values again in its first start under the new secret: all 10 signed in with their codes, the test email arrived, both providers were running and the schedule was signed with the new key. Changing the secret by hand instead, each of the 10 was refused at the code, no test email could be sent, neither provider ran, and the schedule's signature no longer checked (the backup service takes such a schedule as changed outside the Control panel).

Once you're ready, stop reading under the old secret:

```bash
deploy/slandr rotate-secret --finish
```

It refuses while anything is still under an earlier secret, with how many (Control panel → Health shows "Values still under an earlier secret" too, until a restart of the server writes them again; run straight after `deploy/slandr restart server`, it waits up to three minutes for the server to finish starting before it counts). Then it empties `BETTER_AUTH_PREVIOUS_SECRETS` and recreates the server. Ban-evasion signals kept under the old secret no longer match anyone after that (they age out on their own), and a backup made before the rotation keeps the old secret in its `env` file: to restore one, add that secret to `BETTER_AUTH_PREVIOUS_SECRETS` first ([Restoring](backups.md#restoring)). The new secret, like the old, is in every backup from now on.

On a platform (the one-click templates), do the same by hand: set the new `BETTER_AUTH_SECRET`, put the old one in `BETTER_AUTH_PREVIOUS_SECRETS` (comma-separated, newest first) and the time in `BETTER_AUTH_ROTATED_AT` (seconds since 1970, `date +%s`), redeploy, and empty both again later. Both the server and the backup service read them. Without the time, a backup job signed just before is refused (start it again) and the nightly schedule has to be saved again on the Backups page.

`deploy/.env.example` explains every setting. After editing `deploy/.env`, apply the change with `deploy/update.sh --no-pull`.

## A sign-in service on your own network

A sign-in provider in the Control panel (an OpenID Connect issuer, such as a university's own identity server) must be on the open internet, and so must every address its settings name (0.10.0 and later). To use one on this machine's own network, list its host name in `deploy/.env`, comma-separated, as the issuer's address writes it:

```
OIDC_PRIVATE_ISSUERS=login.campus.internal
```

Then `deploy/update.sh --no-pull`, and save the provider on the Sign-in page. List only the names you mean: any name listed may be on a private network, so an Admin with Manage access can point a provider at it and see what it answers. The one-click templates carry the same setting, empty.

## hCaptcha for the sign-up check

Control panel → Access offers **Off** and **Built in** for the sign-up check. hCaptcha isn't offered in 0.10.0: `SIGN_UP_CHECK_PROVIDER=hcaptcha` in `deploy/.env` is accepted and changes nothing (the server and the web container say so once at start), and any other value stops them with a message. [The sign-up check](../admins/sign-up-check.md#hcaptcha) says why, and that it's planned to come back.

## After setup

- [Email](email.md), so people can reset their own passwords.
- **Signing in with Google, Discord, GitHub or your own sign-in service** is set up in the Control panel: see [Sign-in](../admins/sign-in.md). The redirect addresses come from `PUBLIC_URL` in `deploy/.env`, which setup sets to your address.
- A copy of your backups [off the machine](backups.md#copies-off-the-machine).
- [Handing out the desktop app](../admins/desktop-app.md) to your members.
