# Updates

There are two ways to update Slandr: **Update now** in the Control panel, or one command on the machine. Both run the same script with the same rules. Read the release's notes, or `CHANGELOG.md`, before a big jump.

## From the app

With the [host helper](host-helper.md) installed, the Creator updates from **Control panel → Health**: **Slandr here** shows the version, **Check for a release** looks for a newer one (Health's **Check now** runs the machine's checks), and **Update now** runs the update on the machine through the helper, follows its steps and says how it ended. See [Updating from here](../admins/health.md#updating-from-here).

Slandr's released images name GitHub's list of Slandr's releases in `SLANDR_RELEASES_URL`. On a copy where no releases address is named (left empty in `deploy/.env`, or a build of your own), the helper is what finds a newer release instead, with `git ls-remote` against the copy's own `origin`, once the check is turned on there.

## On the machine

```bash
deploy/slandr update        # the same as deploy/update.sh
```

It backs up first, moves to the newest release (or pulls main, if that's what's checked out), then hands over to that release's own copy of the scripts, which download its images and restart. The server applies database migrations as it starts. It ends by saying what it did: "Updated from 0.9.17 to 0.9.18", or "Already on the newest release, v0.9.18: nothing to update", when it only started what was there again.

- When a release changes the settings of one of Slandr's networks in Compose (0.9.0 turned IPv6 on for the website's; 1.0.0 keeps the machine itself off Postgres and Redis's), the update makes that network again before it starts the new version, and says so. For the website's network everything stops for a moment. For Postgres and Redis's only what's on it stops (Postgres, Redis, the server and the backup service), and the site shows its updating page meanwhile; LiveKit's container isn't made again, Caddy and cloudflared aren't on that network (so its remake doesn't stop them, as the scripts are written; not measured), and the website's network keeps its range. A container of another Compose project, or one you started yourself, that you attached to one of Slandr's networks (`slandr_default` or `slandr_data`, or `<COMPOSE_PROJECT_NAME>_default` and `_data` when that names the project) is taken off it first and put back under the same names once it's made again, each said in the update's log; one that can't be put back is named with the command that would, and the update goes on. Going back to the version before, by itself or with the commands below, makes it again as that version has it.
- On main, on a copy you've changed, or when the images can't be downloaded (see [Setting up](setup.md#run-setup)), it builds them on the machine instead. `SLANDR_BUILD=always` in `deploy/.env` always builds here; `SLANDR_BUILD=never` never does.
- `deploy/update.sh --no-pull` applies a change to `deploy/.env` without moving to another version.
- **The images beside Slandr's own** (Postgres, Redis and the tunnel's) are named in `deploy/compose.yml` by their exact version and digest (from 0.10.0), so every machine runs the same ones. LiveKit is Slandr's own build of LiveKit 1.13.11 with one change, for the video meter, and modules moved past their advisories (`docker/livekit`, made from LiveKit's source, which the build checks is exactly that release), tagged by LiveKit's version and Slandr's patch, so a new Slandr version alone doesn't make its container again. Before anything stops, an update, `--no-pull`, setup and a restore download any of them this machine hasn't got ("Downloading redis:7.4.12-alpine…"); one that can't be downloaded leaves what runs, as for Slandr's own (an update goes back by itself). Before 0.10.0 a machine kept whichever `postgres:16-alpine` or `redis:7-alpine` it first downloaded.
- **Updating to 1.0.0: Docker 28 or newer.** Below 28 the update stops before it changes anything, saying which version is there and the command to update Docker on this machine ([Updating Docker](requirements.md#updating-docker)); what runs keeps running. From 0.10.2 it has made its backup by then (one, in `deploy/backups`), because 0.10.2's own copy of the scripts doesn't know the floor: it's 1.0.0's copy, after the checkout, that stops, and the checkout goes back. From the app, Update now stops on the same check, and its card shows the same sentence ("Nothing changed: Docker 27.5.1 is on this machine…"; not tried on a Docker 27 machine). Update Docker, then update again.
  - **With Docker 28 or newer, Postgres and Redis's network is made again once** (from 1.0.0 the machine itself is kept off it: [How the containers are locked down](requirements.md#how-the-containers-are-locked-down)). Postgres, Redis, the server and the backup service stop and start again on it before the new version starts, so the site shows its updating page for about 10 seconds more than an update without it (8 to 12 measured), 21 with voice (measured as seconds the site didn't answer 200, two to four tries with no answer included, as every update has (two or three in these runs, four on the test machines below): 12 to 16 against 4 on Docker 28.0.0, 24 against 3 on 29.1.3 with voice, 13 and 15 against 4 on 29.8.1 with Compose 5.5.1). A real update from 0.10.2 on two test machines, its build included, didn't answer 200 for 16 seconds on Docker 29.10.1 with its nftables backend and 13 with iptables (no update without the change was run there to compare). LiveKit's container isn't made again, and the website's network, which LiveKit and nginx trust, and the firewall rule are untouched. The update's log says "Postgres and Redis's network is made again as this version has it…". Going back to 0.10.2 makes it again without the setting.
- **Updating to 0.10.0, the containers:** every container is made again once, as at any update, now as its own user with no capabilities and a read-only filesystem ([How the containers are locked down](requirements.md#how-the-containers-are-locked-down)). Before Caddy starts, the update gives its certificates to Caddy's own user ("Gave /data to Caddy's own user."), so Let's Encrypt isn't asked again. Postgres and Redis move onto a network of their own. nginx's picture cache starts cold, as at every update, and from then on it and nginx's logs are kept across updates. Going back to 0.9.21 runs as before (its Caddy, as root, reads the certificates whoever owns them).
- **Updating to 0.10.0:** Redis asks for a password from then on. The update writes one into `deploy/.env` (`REDIS_PASSWORD`, no question asked) before it starts anything, says "Made a password for Redis (REDIS_PASSWORD in deploy/.env).", and starts Redis and the server with it; nothing kept in Redis changes. Going back to 0.9.21 ignores the line. A new password, or more: [Redis's password](troubleshooting.md#rediss-password).
- **Updating to 0.10.0, voice:** LiveKit's TURN server stops relaying to the whole internet ([whom it relays to](voice.md#whom-turn-relays-to)). With TURN on 443 off it relays to nobody, so a browser that reached calls through UDP 3478 alone no longer gets in: it needs UDP 7882 or TCP 7881, or TURN on 443. With TURN on 443 on, the update writes this machine's addresses into `deploy/.env` (`LIVEKIT_TURN_PEER`, `LIVEKIT_TURN_DENY`). Once the new version answers, it writes the range Docker gave Slandr's network (`LIVEKIT_PROXY_TRUSTED`) and starts LiveKit again once to read it, which ends calls in progress at that moment (people rejoin with one click). With ufw on, it then replaces the rule for 7880 and 7883, which let any source in, with one that lets in that range alone: through sudo, or, when sudo would ask for a password, by printing the two commands to run (the new rule, then the old rule's removal). Update now from the Control panel can't use sudo at all, nor read ufw's rules: it prints them into the update's log, and Health then shows "This machine's firewall (ufw) is on, and whether it still lets anyone reach LiveKit's ports 7880 and 7883 at 172.17.0.1 couldn't be read here" (after its next check, or **Check now**). Run `deploy/slandr firewall` on the machine (sudo asks for your password) to replace the rule, then **Check now**. Until then, `deploy/slandr update`, `deploy/update.sh --no-pull` and `deploy/slandr restart` on the machine try again (sudo asks there too, saying why first; Ctrl-C skips it and leaves the update done); the Control panel's Restart and a reboot don't. A rule for those ports that Slandr didn't write is never removed: `deploy/slandr doctor` names it. Later updates leave LiveKit and the rule alone unless Docker gives the network another range, and LiveKit alone unless the addresses TURN on 443 relays to change (`LIVEKIT_TURN_PEER`, `LIVEKIT_TURN_DENY`): either starts it again, which ends calls in progress.
- **Calls in progress and LiveKit** (0.10.0): Slandr's LiveKit is tagged by its own version (`docker/livekit/TAG`), not
  Slandr's, so an update makes its container again only when that tag changes. When it does, calls in progress are cut
  for about half a minute and come back by themselves (measured: 37 s, nobody lost). Otherwise LiveKit keeps running,
  and only the calls' signalling, which goes through Caddy and the web container, drops while they restart: in an update
  with a call of 20 in progress, LiveKit's listing had the call down to a few people for about 7 seconds as they
  reconnected by themselves, nobody was lost, and no video froze.
- **Updating to 0.10.0, the video meter:** it's off unless turned on ([Voice](voice.md#the-video-meter)). The update
  writes `VIDEO_METER=off` into `deploy/.env` and removes a meter container left from a 0.10.0 build where it ran with
  voice; where someone turned it on (`deploy/voice.sh meter on`), it stays on.
- **Another registry's images** (`SLANDR_REGISTRY` in `deploy/.env`, an edition's built from each release's) are only ever downloaded, never built here, whatever `SLANDR_BUILD` says: a build here makes Slandr's own images, without what the other ones add. Those images follow each release by a few minutes; an update before they're there says so ("…which has none for 0.9.19 yet") and changes nothing, so run it again later. A fix to them on the same version: `docker compose pull server web` in `deploy/`, then `deploy/update.sh --no-pull`.
- The first `deploy/update.sh` you run at the keyboard after updating to 0.9.18 offers the host helper, once.
- **Updating to 0.9.21 an instance that serves the desktop app's updates** (installed apps look for them in its `/desktop/`): set `DESKTOP_DOWNLOADS=open` in `deploy/.env` **before** updating, since apps of 0.9.20 and older send no session and the downloads are for signed-in accounts from 0.9.21 on. A week or so later, once the apps have taken 0.9.21, set it back to `signed-in` and run `deploy/update.sh --no-pull`. An instance that only hands out installers needn't ([Handing out the desktop app](../admins/desktop-app.md)).

While it runs, anyone who opens the site while the server is down sees a page saying Slandr is updating, with the step it's on and the two versions, in place of an error. The nightly backup waits while an update runs.

## Where updates come from

`deploy/update.sh` fetches from the copy's `origin`, wherever the copy came from: `git -C ~/slandr remote -v` shows it.

- **Slandr's public repository on GitHub**, as [Get Slandr](setup.md#get-slandr) and the [quick path](quick-path.md) set it up: nothing to do.
- **A local folder**, when `get.sh` was given one (`SLANDR_REPO=~/slandr-src`): updates come from that folder, so bring it up to date first, `git -C ~/slandr-src fetch --tags`, or point the copy at Slandr's repository: `git -C ~/slandr remote set-url origin https://github.com/slandrhq/slandr.git`.
- **A token**, used for the first download only: point the copy at an address it can read without one the same way.
- **No git history at all**: files copied over or unpacked from an archive. Nothing can be fetched into it until it's a git copy. Give it one, on the release its files are:

  ```bash
  cd ~/slandr
  git init -q
  git remote add origin https://github.com/slandrhq/slandr.git
  git fetch --tags origin
  git checkout -f "v$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)"
  ```

  `deploy/.env`, the backups and the helper's folders are left as they are.

## What a release's images are

From 0.10.0, each release's images are scanned with Trivy before they're published, and a vulnerability rated High or Critical with a fix available stops the release unless Slandr's maintainers have accepted it with a reason and a date. Each image carries a record of how it was built (its provenance: the commit and the workflow) and a list of what's in it (an SBOM), and the release on GitHub lists each image's digest in `IMAGES-v<version>.txt`. `deploy/update.sh` still downloads them by version. To see that the server image your machine runs is the one released:

```bash
docker image inspect ghcr.io/slandrhq/slandr-server:<version> --format '{{index .RepoDigests 0}}'
```

prints the same `…@sha256:…` as the server's line in that file. The images aren't signed.

## When the new version won't start

The new server is given until `SLANDR_UP_TIMEOUT` seconds (900 by default) to become healthy, however long its migrations take, unless Docker has had to start it again twice because it crashed. Then:

1. It's stopped, so nothing it began in the database can still commit, and `update.sh` reads the database's migration journals again.
2. **If the database didn't change** (the server applies all of a release's migrations in one transaction, so nothing changed means nothing did), it checks out the version before and starts it again with its images, which are still on the machine, and says so. If the images couldn't be downloaded or built, nothing was swapped yet, and it goes back the same way.
3. **If the database did change,** it never restores anything by itself: a restore stops everything and loses whatever was written since the backup. It starts the new server again, leaves things as they are, and prints the commands for going back:

   ```bash
   git checkout v0.9.17
   docker compose -f deploy/compose.yml down
   deploy/slandr restore deploy/backups/<the backup made just before the update>
   ```

   The second line (from 1.0.0) stops everything and removes Postgres and Redis's network, never the volumes, so the version you go back to makes it again as it has it. (It removes the networks that version's `deploy/compose.yml` has; the tunnel's, new in 1.0.0, isn't in 0.10.2's, so it stays, and going forward again uses it as it is.) Without it, 0.10.2's restore meets Postgres and Redis's network as 1.0.0 made it and fails: Docker Compose 2.33 stops at it, and with 2.40 the server is left unhealthy. The Control panel's card for an update that didn't finish shows the same lines, after `cd` to the Slandr folder.

An update cut off partway, by a reboot say, is never reported as "nothing changed": how far it got isn't known, and the same commands are given. When the server comes back with the update still open it checks on it with the helper, which ends it as cut off if its run is gone; **Check on the update** on its card does the same after ten minutes without word. An update's end that a restore took out of the records is recorded again. [The host helper](../admins/host-helper.md#updating-on-the-machines-side) has the details.

## One-click platforms

On Coolify, Dokploy, CasaOS and umbrelOS, the platform updates Slandr itself, and Control panel → Health says so. See [One-click templates](one-click.md). The DigitalOcean image is a normal install and updates like any other machine, once it has a git copy of the repository to update from ([No git history at all](#where-updates-come-from), below, gives one).
