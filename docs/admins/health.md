# Health

**Control panel → Health** (since 0.9.18) is how the instance is: the version it runs, every service it's made of, the site's certificate, whether voice can be reached, memory and disk, and the last day's errors. It's what `deploy/slandr doctor` tells you on the machine, from the app.

**Who:** Slandr here, at the top, is for the Creator and anyone whose role has **Manage access**. Everything under it is the Creator's alone: it restarts the machine's services. The dashboard's **Instance health** card tells the Creator when Health finds something wrong, and the nav marks **Health** with a dot (red when something is down or stopped).

## Slandr here: the version, and a newer one

At the top of Health (it was under the About page, now the Front page, until 0.9.18), **Slandr here** shows the version this instance runs, with **What's new** (that release's notes), and **Check for a newer Slandr**.

The check is off until someone turns it on. While it's on, the instance asks GitHub's public list of Slandr releases for the newest version once a day (and once as you turn it on), sending nothing but that request, which says which Slandr is asking. The line under the switch says when it last had an answer and whether a newer one is out, and **Instance health** on the dashboard tells the Creator and Manage access when one is, leading here. An answer it can't read is ignored, and so is one that doesn't come over `https://` (redirects included, at most three), is larger than 1 MB or takes longer than 10 seconds. Turning it off forgets what it was told; Slandr works the same either way. Turning it on or off is in the **Audit log**.

Where it asks is `SLANDR_RELEASES_URL` in `deploy/.env`: GitHub's `releases/latest` address for Slandr's public repository, which Slandr's released images and `deploy/.env.example` name. It must be an `https://` address, or the server won't start. When the address changes or is emptied, the instance forgets what the old one told it as it starts.

**The deployers' server (0.9.18).** Slandr's deployers' server, on slandr.app, opens later: it's to be where people who run Slandr meet, for new themes first, release announcements and install help. Its invite comes in the same answer as the newest version: when the newest release's notes name it, on a line of their own that GitHub doesn't show (`<!-- slandr-deployers-server: https://slandr.app/i/<code> -->`), a release that's offered here says **Talk it over in the deployers' server**, and an empty [Themes](themes.md) page points there too. Slandr's release workflow adds that line to every release's notes. It shows only while the check is on and the answer came from the address it asks. Notes that don't have the line keep the invite last known; notes that say `<!-- slandr-deployers-server: none -->` take it away, and so does a change of address. Since the newest release's notes can be edited, it can appear, change or go without a release. Through the helper (release tags only) there's none. `deploy/setup.sh` reads the same line from the same address when it finishes or stops on an error, and prints the invite last (only what the newest notes name: nothing for `none` or no line) ([Setting up](../self-hosting/setup.md#run-setup)).

**Through the helper (0.9.18).** While no address is named (`SLANDR_RELEASES_URL` left empty, or a build of your own), the [host helper](host-helper.md) asks instead: once a day it lists the release tags (`v` and three numbers) in the repository this copy was installed from, with `git ls-remote` the way it fetches updates, and sends nothing else. It's the same switch, off until someone turns it on, and the words under it say which way it asks. The Creator also has **Check for a release** beside the switch, to ask now (it's a different thing from Health's **Check now**, which runs the machine's checks). Without an address and without a helper that can update, the block says the check isn't available here and the switch stays off; on a one-click platform, that the platform updates Slandr.

## Use your own domain

An instance made from the DigitalOcean 1-Click image starts on a temporary address made from the machine's IP, `https://203-0-113-7.sslip.io` (sslip.io answers with the address in the name, and Caddy gets it a certificate). While it's there, Slandr here shows the Creator **Use your own domain**:

- **The records to make** at your domain's DNS provider: an **A** record for your domain pointing at the machine's address, and one for `turn.<your domain>` when calls go through strict networks on port 443 (TURN). With Cloudflare, DNS only (the grey cloud). Remove any AAAA record unless it's the machine's own IPv6 address.
- **Your domain** and **Check DNS**: the server looks the name up and says whether it points here, or where it points instead. **Move** waits until it points here.
- **Move to *your domain***: what happens (Slandr restarts on the new address, about a minute away; everyone signs in again there, because a session belongs to the address it was made on (the old address forwards to the new one); back to the temporary address by itself if the new one doesn't answer within 5 minutes; what doesn't come along; after that, the domain is changed on the machine), then your password (and 2FA code) if you haven't given it in the last 5 minutes.

The page shows its steps: checking the domain points here, writing the new address, restarting Slandr on it, getting a certificate for it. When the new address answers, the page says **Slandr is at https://*your domain*** and takes you there to sign in again; the old address forwards visitors and old links to the new one. The instance's name follows its domain. From the certificate step on, the page also links to the new address (**Try https://*your domain***), and it stops watching after 45 minutes. If the move finished but Caddy didn't start again to forward the old address, the page and the email say so ("The old address doesn't forward yet"), with `deploy/slandr restart caddy`.

Some things don't come along to the new address, and the move's question, its end on the page and the email all say so:

- **Passkeys** made at the temporary address don't work at the new one (a passkey belongs to the address it was made on): sign in with your password or email, then add them again in **Settings → Security**.
- **Notifications** on phones and in browsers need turning on again at the new address.
- **The desktop app** needs the new address added as an instance.

If the new address doesn't answer in time, Slandr goes back to the temporary address by itself and the page says why (most often ports 80 and 443 not open to the internet); refused for its DNS, it says what the name points to. If going back doesn't work either (**stuck**), or the move was cut off partway (the machine restarted, or the helper stopped), so which address Slandr is on isn't known, the page says so instead of the form, links to both addresses, and gives the commands that put the settings before back, in the Slandr folder: `cp deploy/helper/state/domain-<id>.env deploy/.env && deploy/update.sh --no-pull`; the email says the same. Each move is in the **Audit log** (asked for, then moved or not) and every Creator is emailed as it starts and as it ends. At most three a day.

It needs the [host helper](host-helper.md), which the 1-Click image installs. Once Slandr has a domain of its own, changing it again is done on the machine ([Changing the domain](../self-hosting/changing-the-domain.md#on-the-machine)): a mistake there would take down the page that could undo it.

## Updating from here

When a newer release is known and the helper is installed, Slandr here offers it to the Creator: **Slandr 0.9.19 is ready**, when the helper found it, **Release notes** and **Update now**. The dashboard's **Instance health** card says "Update now" on its line too, leading here. An Admin with Manage access sees the release, with "The Creator can update from here", and no button. Without the helper the line says to update on the machine (`deploy/slandr update`).

**Update now** first asks the helper whether it's there, when it last answered over ten minutes ago, then asks you:

- how long it takes (about the last backup's time, plus a minute or two), with the release notes;
- **a backup first**, as on the command line: the database, every upload and the settings;
- **then about a minute away:** calls and connections drop, and apps reconnect by themselves (with the calls going on right now);
- **if the new version won't start** before it has changed the database, Slandr goes back to the version before by itself; after that, it tells you how to go back;
- your password (and your 2FA code when it's on), if you haven't given it in the last 5 minutes.

**Back up and update** hands it to the helper, which runs `deploy/update.sh` on the machine, and the page shows its steps as they go: a backup first, fetching the release, switching to it, getting its images (downloaded, or built here), restarting Slandr, and checking it answers with the new version. You can leave the page; you're emailed when it starts and when it ends, and both are in the **Audit log**.

While the server is replaced, the page says **Slandr is restarting…** with the step, and asks again by itself, a little longer apart each time. Anyone who opens the site meanwhile gets the web server's own page: "*your address* is updating", the two versions and the step, which comes back by itself when it's done. When the server answers, Slandr here says how it went:

- **Updated to 0.9.19**, how long it took, and **Reload**: the open page is still the release before's, and Reload loads the new one.
- **Rolled back to 0.9.18**: the new version's server wouldn't start (or its images couldn't be downloaded or built) and the database wasn't changed, so Slandr went back by itself and nothing was lost. The steps show where it stopped, with the end of its log, and **Try again**.
- **The update didn't finish**: the new version changed the database and its server still didn't start. Slandr never restores a backup by itself (a restore stops everything and loses whatever was written since), so it leaves things as they are and gives the commands for going back, in the Slandr folder, with **Copy**: `git checkout` the release before, then `docker compose -f deploy/compose.yml down` (from 1.0.0: the project taken down, so the release before makes Postgres and Redis's network as it has it; without it a restore can fail with "network … not found" and leave Postgres and Redis stopped), then `deploy/slandr restore` the backup made just before the update. If the site can't be opened at all, the web server's page says to run `deploy/slandr helper status` on the machine, which prints the log and the same commands.
- **The update was cut off partway**: the machine restarted, or the helper stopped, before the update could say how it ended, so whether it changed anything isn't known. Look at `deploy/slandr helper status` on the machine first (it shows how far it got); the commands for going back are there if it didn't finish.
- **The update didn't start**: nothing changed (the backup failed, the repository didn't answer, a release tag was moved in the repository, or the release isn't the newest any more), saying why.

"Slandr is restarting…" has **Close**; the page goes on asking either way. If the machine's own page says the update didn't finish while the server stays down, it says so too, with `deploy/slandr helper status`. A new server's migrations can take minutes: it's given until `SLANDR_UP_TIMEOUT` (15 minutes) to start.

Only the newest release can be installed, and only a later one than what runs: the helper checks the version again against the newest release tag it fetches itself, and refuses a branch, anything that isn't a release's number, an older version, a copy that follows a branch and one whose code was changed by hand (those update on the command line). It's never beside a backup or another of the helper's jobs: **Back up now** and the nightly backup wait while it runs. At most three updates a day, the helper's own limit.

## What the server sees, and what the helper adds

Most of the page needs nothing installed. The server asks each service itself, over the network Compose gives them:

| | How the server asks | What it shows |
|---|---|---|
| **Slandr's server** | it's the one asking | how long it's been up |
| **Web server (nginx)** | `web:80/nginx-health` | whether it answers |
| **Database (Postgres)** | a query | whether it answers, and the database's size |
| **Redis** | a ping, then `INFO memory` | whether it answers, and the memory it uses against its most (its `maxmemory`: 192 MB unless `REDIS_MAXMEMORY` in `deploy/.env` says otherwise; none shown for a Redis that evicts at its most instead of refusing) |
| **Voice (LiveKit)** | its address (`LIVEKIT_HOST`), here or elsewhere | whether it answers, the calls and people in it, and when LiveKit last told the server about a call; with the video meter off (as it is unless turned on), that it's off and how to turn it on |
| **Video meter** (0.10.0, when it's on) | its last ask of the server, and Docker's word on its container (the helper) | which LiveKit it found, in what it costs people (below) |
| **HTTPS (Caddy)** | a connection to `caddy:443`, then its certificate for your domain | whether it answers; the certificate's issuer, its days left, and whether browsers would trust it |
| **Tunnel (cloudflared)** | `cloudflared-metrics:2000/ready` (on the tunnel's own network, since 1.0.0) | whether it's ready, and its connections to Cloudflare |
| **Backups** | the backup service's own reports | when the last backup finished, and when the next nightly one runs |

**The video meter** (its own row where it runs here, 0.10.0; else on the Voice row): which LiveKit it found, in what it costs people. *Watches every call,
at no cost to anyone's upload*: Slandr's own LiveKit. *Watches calls of two or more*: another LiveKit (elsewhere, LiveKit
Cloud, or this machine's before an update), where each camera in a watched call also sends its sharpest layer
([Voice](../self-hosting/voice.md#slandrs-livekit)). *Learns which LiveKit this is at its first call*: it hasn't joined
one since it started. *Hasn't checked in for two minutes*: it isn't running, or can't reach the server. It's off unless
turned on (since 0.10.0, [Voice](../self-hosting/voice.md#the-video-meter)), and the Voice row says so, as
information, not a problem: *The video meter is off: deploy/voice.sh meter on turns it on, at a cost in CPU in every
call* (on a one-click platform, *VIDEO_METER=on in this app's settings turns it on*; with a LiveKit elsewhere, *The
video meter is off with a LiveKit elsewhere*).

Which rows show depends on your setup: the web server, Caddy and the tunnel under Compose (`COMPOSE_PROFILES` in `deploy/.env` says which), LiveKit when voice is on, the backup service once it has reported. A service that takes more than a second and a half to answer is **Slow** (Postgres is timed on a query that does nothing; its size is read apart); the dashboard mentions it only when it's slow two looks in a row. Every read has a deadline and the whole look has one of 5 seconds, so a database or Redis that hangs makes its row say **No answer** rather than hanging the page.

What the server can't see from inside is whether a container is running, healthy, or was stopped for using more memory than its limit: a stopped container simply doesn't answer. With the [host helper](host-helper.md) installed, each row also has Docker's word on its container, from `deploy/slandr doctor`'s last run on the machine (every six hours, and on **Check now**): **Running**, **Not answering** (running but failing its own health check), **Out of memory** or **Stopped**. A container that's still running when only something inside it was stopped for using too much memory (a Postgres backend, an nginx worker) is a warning in doctor's checks, not a stop. Without it, a service that answers is **Answers**, and the page shows the one line that installs the helper. On a one-click platform (no deploy folder), it says the platform runs and restarts Slandr.

**Check now** runs the machine's checks again through the helper and asks every service again; without the helper it asks every service again.

## What's wrong, and what to do

The card under Slandr here names the worst thing Health found, in plain words with what to do: a service stopped, not answering or out of memory; the certificate ending within 14 days (Caddy renews it 30 days before, so by then renewing has been failing) or already ended, one browsers won't trust (self-signed, Let's Encrypt's staging or another issuer they don't know, a broken chain, another name), or none at all yet (Caddy answers but has no certificate for your domain: it doesn't point here yet, or Let's Encrypt can't reach ports 80 and 443), worded for Caddy or for the proxy or tunnel in front of Slandr; the machine's memory over 90% used, or the server over 90% of its container's limit ([below](#the-server-near-its-memory-limit)); Redis at 80% of its most or more, or full (since 0.10.0: [Redis full](../self-hosting/troubleshooting.md#redis-full)); the helper not having answered for seven hours; one of doctor's ✗ checks about anything else (the site not answering, say); or, with `deploy/compose.yml`, Slandr's own database role at the last start: the server connecting to Postgres as its superuser because the role couldn't be made, or the role not checked, so the server connects as it with the password it had (0.10.0, [The secrets](../self-hosting/setup.md#the-secrets)). For either, `deploy/update.sh --no-pull` on the machine tries again and says why. Since 0.10.0 also the video service not answering the server (Slandr's images run ffmpeg there, [Storage → ffmpeg in a service of its own](storage.md#ffmpeg-in-a-service-of-its-own)): every video is refused until it does. `deploy/slandr status` says whether it's running, and `deploy/update.sh --no-pull` starts it again. The disk and the backups have their own rows on the dashboard and their own pages ([Storage](storage.md), [Backups](backups.md)).

### The server near its memory limit

**Slandr's server is at 94% of its memory limit** (the number is yours) means the server holds more than 90% of what its container may use. Docker stops a container at its limit and starts it again. Since 0.10.2 the line under it says the limit, that restarting the server frees what it holds for now, and what would give it more, which depends on where Slandr runs and on the machine:

- **With `deploy/`, on a machine with room:** set `SERVER_MEMORY` to the size it names in `deploy/.env`, then run `deploy/update.sh --no-pull` on the machine. The size is the next one up from the limit: `1g` from 768 MB, then `1536m`, `2g`, `3g`, `4g`, `6g`, `8g`, `12g`, `16g`.
- **On a platform** (Coolify, Dokploy, anything that runs `deploy/templates/compose.yml`): set `SERVER_MEMORY` to that size in the platform's environment settings and deploy again.
- **On CasaOS and umbrelOS, or in a container whose limit somebody else set:** raise the server container's memory limit where it was set. Health names no setting there, because `SERVER_MEMORY` isn't one you can count on ([One-click installs](../self-hosting/one-click.md)). The same line is shown from 16 GB on, where there is no size left to name.
- **When the machine itself is short:** a higher limit wouldn't help yet, and the line says how much of the machine's memory is available and to give the machine more first. The machine counts as short when, after the server had used the whole raise, less than a tenth of its memory or less than 256 MB would still be available.

A link after the line, **More about the server's memory**, opens [The server's memory](../self-hosting/troubleshooting.md#the-servers-memory): what the limit is, what the memory is, and when raising it doesn't help. The **Memory** row [below](#memory-and-disk) carries the same words whenever the warning is on, so it can be read when the card at the top is about something worse.

A desktop app newer than the server it's connected to shows a server before 0.10.2's warning with the sentence it had, which names `mem_limit` in `deploy/compose.yml`: that server's limit is written there, and `SERVER_MEMORY` would change nothing on it.

**This machine's firewall (ufw) is on, and whether it still lets anyone reach LiveKit's ports 7880 and 7883 at
172.17.0.1 couldn't be read here** (0.10.0): voice is on here, ufw is on, and an update through Update now couldn't put
the firewall's rule for LiveKit right, or even read ufw's rules: the helper has no sudo. This is the line Health shows
after Update now to 0.10.0 on a machine with ufw on, since the rule from before 0.10.0 let any source reach LiveKit's
ports for the containers. On the machine, run `deploy/slandr firewall` (sudo asks for your password), then **Check
now**. When the rules were read (doctor run with sudo, or a start on the machine that read them but couldn't change
them), it says **This machine's firewall still lets anyone reach LiveKit's ports 7880 and 7883** instead, with the same
command.

`deploy/slandr doctor` run on the machine with sudo also reads rules Slandr didn't write: one that lets anyone reach 7880
or 7883 (`7880/tcp ALLOW Anywhere`, say) is a ✗ naming it, and one from a single address or range a ! naming that
address. Slandr never removes them; `sudo ufw status numbered`, then `sudo ufw delete <its number>`, does, if nothing
needs them.

**The video meter isn't answering** (0.10.0): voice is on, the meter is turned on, a call it should watch has gone on
for a minute, and it hasn't asked the server in 50 seconds. What calls' video really sends isn't checked meanwhile; what
each app claims still is. It shows within about 70 seconds of the meter stopping mid-call and clears at its next ask;
with voice off, or the meter off, never.

## Restarting

Each service with **Restart** says first what restarting it interrupts:

- **Slandr's server:** everyone's connection drops for a few seconds and comes back by itself; calls rejoin. It needs no helper: the server restarts itself (every copy of it, through Redis), as saving a sign-in provider does.
- **The database (Postgres)** and **Redis:** everyone is disconnected for about 10 seconds. Messages sent in those seconds fail and can be sent again; calls carry on.
- **Voice (LiveKit):** everyone in a call drops, and their apps rejoin them in about 15 seconds.
- **The video meter:** it leaves every call and joins again in a few seconds; nobody in a call notices.
- **The web server, Caddy or the tunnel:** the site doesn't answer for a few seconds; open apps reconnect.
- **The backup service:** nothing is lost. It, the database and **Restart all** are refused while a backup is running.
- **All of Slandr:** every service in turn, then the server; everyone is disconnected for about a minute.

Everything but the server needs the helper. Restarting asks for your password again (and your 2FA code when it's on) if you haven't given it in the last 5 minutes, goes in the **Audit log**, and emails every Creator when email is on, so someone with a stolen session can't do it unseen. A stopped service's button says **Start**.

## Voice from this browser

The voice ports reachable from outside are the commonest reason calls fail on a new instance, and the machine can't test that itself (from inside, a router that doesn't loop back fails what works outside, and UDP can't be tried at all). So **Test from this browser** tests from where you are: it joins a throwaway room on your LiveKit the way a member's app does, sends a tone it makes itself (never played, and no microphone asked for), and reads back from WebRTC's own figures:

1. **Connecting to voice:** how long LiveKit took to answer.
2. **Sending over UDP:** whether the call went straight to the machine over UDP, and how long there and back. "Nothing came back" means UDP didn't get through and the call fell back to TCP.
3. **TURN over TCP 443:** with TURN set up (`TURN=true` and `TURN_DOMAIN`), the same through TURN alone; otherwise "not set up here".
4. **Sending and hearing back:** whether LiveKit reported receiving what was sent: "clear" straight over UDP, "over TCP", or "through TURN".

When UDP doesn't get through, it says which ports to open on your router and the machine's firewall (from `deploy/.env`: `LIVEKIT_UDP_PORT` and the range `LIVEKIT_PORT_RANGE_START` to `LIVEKIT_PORT_RANGE_END`). Calls still work over TCP or TURN, a little later and heavier. A test from inside your own network can pass where a stranger's fails: try a phone on mobile data too (on a phone it says **Test from this phone**). The room is made for the check alone (one person, publishing a microphone's sound and nothing else, seeing nobody and seen by nobody); the token lasts two minutes, and the room closes when the check leaves it. It's never a channel's, so no call counts it. At most 20 tests an hour.

The same check is on the last page of first-run setup, once the Creator's account is made and when voice is on, so a new instance's voice ports are tried at the first sign-in rather than at the first call.

## Memory and disk

**Memory** is the machine's (what a container reads from `/proc/meminfo` is the machine's own) and, under it since 0.10.2 with a meter of its own, the server's against its container's limit (`SERVER_MEMORY` in `deploy/.env`, 768 MB unless set: [The server's memory](../self-hosting/troubleshooting.md#the-servers-memory)). When the machine's memory is over 90% used or the server is over 90% of its limit, the row says so with what to do, in the words of the card at the top ([The server near its memory limit](#the-server-near-its-memory-limit)). With no limit (a Pi without memory limits, or a server outside a container) the row says what the server uses, with the machine's meter alone and no warning. LiveKit's memory isn't visible from the server.

**What counts as the server's memory (0.10.2).** Linux charges a container for the files it read or wrote lately as well as for what its processes hold, and keeps those files in memory until something wants the room. Health used to count all of it, so a server that had just written or served large files read near its limit while holding little. It now leaves the file cache out: the figure is the container's `memory.current` less `file` less `shmem`, `file_dirty` and `file_writeback` from its `memory.stat` (tmpfs and shared memory are counted, since they can't be dropped, and so is a file still being written, until it reaches the disk). `docker stats` leaves out only the files not read lately, so **Health reads lower than `docker stats`** on a server that serves many files from its disk. Measured for 0.10.2 on one machine, in a 768 MB container: after a 600 MB file was written and read twice, the server's own 180 MB or so read 22% to 27% in 12 runs, where Health before read 100% in each and `docker stats`'s figure 94% and 99% in the two looked at; with 500 MB then held in memory as well it read 89% to 94% in 9 runs, over 90% in 8 of them. While a 600 MB file was being written, with up to 206 MB of it not yet on the disk, it read 21% to 27% in 8 runs (with those pages left out as well, it would have read 0% to 2%). Memory Docker has moved to swap isn't counted, as before. Health looks at most every 15 seconds, and a stop can still come with no warning: in one of the five runs with swap off, the container was stopped at its limit while it wrote the 600 MB file, holding 182 MB.

**Disk** is the fuller of the disk the uploads are on and the server's temporary folder, with **Storage** to see what fills it. **Videos waiting their turn** (from 0.9.19) is the video queue: how many wait and are being prepared, how long the oldest has waited, how many at a time (`VIDEO_PREPARES`), how many couldn't be prepared in the last day, and the room their originals take against what they may ([Storage](storage.md#videos-waiting-their-turn)). Once the oldest has waited ten minutes, the dashboard's **Instance health** card says so too.

## Save a support report

**Save a support report**, beside **Check now** (from 0.10.0), makes one file with what someone helping you needs: the version and how Slandr was installed, the machine's size, doctor's checks, voice checked from the machine and from a browser, Health as the server sees it, the settings by name, the mail server, and the last day's errors. Nothing is sent anywhere: you see the file first, on a page under Health, then **Save** puts `slandr-support-report-<host>-<date>.txt` in your downloads.

- **With the host helper**, the machine makes its part first (`deploy/slandr report --machine`; the button says "Making the report…", a few seconds). The helper makes six an hour at most; past that, or while an update holds the machine, Health says the report wasn't made, and **Save what the server has** makes it without the machine's part.
- **Without one** (a one-click platform, a helper not installed or turned off, or one from before 0.10.0), the server's part comes at once, and a section **Not in this report** says what's missing and where to get it: `deploy/slandr report` on the machine, or your platform's logs for each service.

What's in it is cleaned twice: on the machine with every value in `deploy/.env`, and by the server with its own settings' values and the secrets it keeps in the database (the mail server's password and the rest, as Recent errors is), then the page cleans each line once more. Settings show only their names, set or unset, except five that say where and how this runs: `PUBLIC_URL` (its host name), `DOMAIN`, `STORAGE_DRIVER`, `SLANDR_INSTALL` and `COMPOSE_PROFILES` (each only in a form it knows). The page counts the ‹secret›, ‹token› and ‹email› marks where something was taken out. **Read it before you share it**: a secret in a shape nobody listed, under a name nobody listed, could still be there. Those known to get through when they aren't in `deploy/.env` or kept by the server: a value under a made-up name with no shape of its own (a cookie's, say), a Discord bot's token, an AWS secret key on its own (its key id is caught), a Cloudflare tunnel token, the lines of a private key apart from its first, any value in base64 or split in two, a `deploy/.env` value whose non-ASCII letters a log escapes as `\u…` (the server catches those for the secrets it holds), and a value whose `&`, `<` or `>` a Go program's JSON escapes as `\u0026`, `\u003c` or `\u003e`. The last voice check from **Voice from this browser** is kept 30 days for the report: how it ended, from a browser or a phone, and when. The file is in English whichever language Slandr is in, for whoever helps.

## Recent errors

**Recent errors** shows the last day's errors and warnings, a tab for each service whose log can be read here:

- **Slandr's server:** its own errors (everything it logs at error or worse), kept by the server itself in Redis, the newest 200 and none older than 7 days (since 1.0.0 an older one is deleted as the next error is kept, not only hidden). No helper needed.
- **The others** (the web server, LiveKit, Postgres, Redis, Caddy, the tunnel, the backup service): read by the helper from Docker's log when you open their tab (again after 10 minutes, or with **Read again**), errors and warnings only, the last day's, each with Docker's time.

A line said again and again in a row shows once, with how many times. Everything is cleaned before it's kept, shown or copied: every secret setting's value, every secret Slandr keeps in its database (the mail server's password, sign-in providers' client secrets, Klipy's key, Twitch's secret, the push key, outgoing webhooks' signing secrets, a Discord import's bot token; since 0.10.0, read as the server starts and whenever one is saved or used), tokens (Bearer, JWTs, cookies, `token=`, query strings whole), and since 0.10.0 tokens and keys by their own shapes wherever they show (a Slandr bot's `slandr_…` token, an Anthropic `sk-ant-…` key, GitHub, AWS, Stripe and DigitalOcean keys, a private key) and TURN's `credential`, and a value named a secret, private or access key (`aws_secret_access_key=`, `private_key:`; fix round 1), the codes in invite, reset and verification links, a webhook's token, the values a failed database query was given (which can be a message's text), email addresses, and addresses cut to their network (IPv4 to its /24, IPv6 to its /48). **Copy for a bug report** copies the lines with the version and how the instance is set up (HTTPS, voice, the helper), and nothing else.

## On the machine

Everything here has its command: `deploy/slandr update`, `deploy/slandr doctor` (the checks), `deploy/slandr report` (a support report to share, with the secrets taken out: [Troubleshooting](../self-hosting/troubleshooting.md#start-here)), `deploy/slandr logs <service>`, `deploy/slandr restart`, `deploy/voice.sh check`. The server's own `/health` answers for a monitor of your own ([Running out of room](../self-hosting/troubleshooting.md#running-out-of-room)).
