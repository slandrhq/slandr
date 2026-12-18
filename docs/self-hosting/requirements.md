# Requirements and sizing

Slandr runs on one machine with Docker Compose. Everything is in containers: Postgres, Redis, the server, nginx serving the app, Caddy for HTTPS if you use it, LiveKit for calls if you turn them on, and a small backup service.

## The machine

**A VPS** is what most people use: any provider, running **Debian or Ubuntu**. x86 and ARM both work.

- **Memory:** 2 GB is enough for chat. Take 4 GB if you'll use voice channels a lot.
- **Processor:** one or two cores to start. Calls are what use it; see [How many people in calls](#how-many-people-in-calls).
- **Disk:** 25 GB or more. The images alone take about 2 GB, and setup stops when Docker's disk has under 5 GB free. Uploads and backups are what grow; see [Running out of room](troubleshooting.md#running-out-of-room).
- **An SSH user with sudo**, not root, for everyday work. [Preparing it](#preparing-it) shows how to make one.
- **Docker 28 or newer** (from 1.0.0), from Docker's own packages as [Preparing it](#preparing-it) installs it. Setup, every update and `get.sh` read Docker's version first, and below 28 they stop before they change anything (`get.sh` before it fetches Slandr, though it may have installed git by then), saying which version is there and the command to update it ([Updating Docker](#updating-docker)).

Setup checks the machine before it writes anything: Docker's version, the memory, the free disk where Docker keeps its data, that ports 80 and 443 are free, and that your domain points here. Under about 2 GB of memory it warns rather than stops. Slandr runs in under 1 GB, but Postgres, Redis and voice want more, and a swap file helps.

The containers have memory ceilings. The six that always run (Postgres, Redis, the server, the video service, the backup service and the web container) add up to about 3.3 GB; with Caddy and voice (LiveKit) it's about 4.5 GB, and 4.8 GB with the video meter turned on. Those are ceilings, not what they use: a small instance runs in well under 1 GB. `deploy/voice.sh memory` changes LiveKit's share, and `SERVER_MEMORY` in `deploy/.env` the server's ([The server's memory](troubleshooting.md#the-servers-memory)).

**Which systems are tried.** On 2026-10-17 the guide was followed word for word on fresh DigitalOcean machines. Ubuntu 24.04, 22.04 and 26.04 and Debian 13 set up cleanly. On 2026-10-21 the quick path and `setup.sh` took **15 to 20 minutes** on 2-core Ubuntu 24.04, Ubuntu 26.04 and Debian 13 droplets (Debian the slowest), nearly all of it building Slandr's images on the machine (Caddy, ffmpeg and the app, side by side), as setup did before the images were published. Setup now downloads them and builds only what it can't download; that's not timed yet. Fedora 44 works with the `dnf` lines below. AlmaLinux 10 and Rocky Linux 10 work with Docker from its own repository and the two extra lines below, with SELinux left enforcing. Debian and Ubuntu are what the guide promises; the others are recipes for those who want them.

**At home** instead: a [Raspberry Pi](raspberry-pi.md) or [another machine behind your router](home-machine.md).

## Preparing it

**A user with sudo.** Many VPSs start with only root. As root, make your everyday user (here `sam`), give it sudo and your SSH key, then log in as it:

```bash
adduser sam                     # asks for a password, which sudo will ask for; the rest can stay empty
usermod -aG sudo sam
install -d -m 700 -o sam -g sam /home/sam/.ssh
install -m 600 -o sam -g sam ~/.ssh/authorized_keys /home/sam/.ssh/
```

Then `ssh sam@<the machine's address>` from your computer. On Fedora, AlmaLinux and Rocky Linux the group is `wheel`, not `sudo`.

Install git, cron and Docker. Some minimal images leave out git (Raspberry Pi OS Lite) or cron (Debian's cloud images). Since 0.9.18 cron is only needed for a nightly backup into a folder of your own, as the backup service keeps its own schedule.

```bash
sudo apt update && sudo apt install -y git cron
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER   # then log out and back in
```

Use Docker's own packages as above rather than the Ubuntu snap. The scripts work with the snap too, but it only reaches files in your home folder, so keep the repository there.

The [quick path](quick-path.md) does this for you.

### On Fedora

The same with `dnf`. Fedora's cloud images have neither git nor cron:

```bash
sudo dnf install -y git cronie && sudo systemctl enable --now crond
curl -fsSL https://get.docker.com | sh    # installs and starts Docker
sudo usermod -aG docker $USER             # then log out and back in
```

### On AlmaLinux or Rocky Linux

On version 10, Docker's install script refuses the distribution, so add Docker's repository as its docs say for CentOS and RHEL.

Some cloud images have a kernel without the old `iptables` modules; DigitalOcean's did on 2026-10-17. Docker's service then fails with "RULE_APPEND failed (No such file or directory)". Run Docker on its `nftables` backend instead, and turn forwarding on, which that backend doesn't do by itself:

```bash
sudo dnf install -y git cronie dnf-plugins-core && sudo systemctl enable --now crond
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
printf '{\n  "firewall-backend": "nftables"\n}\n' | sudo tee /etc/docker/daemon.json
printf 'net.ipv4.ip_forward=1\nnet.ipv6.conf.all.forwarding=1\nnet.ipv6.conf.default.forwarding=1\n' | sudo tee /etc/sysctl.d/90-docker-forward.conf && sudo sysctl --system
sudo systemctl enable --now docker
sudo usermod -aG docker $USER             # then log out and back in
```

SELinux can stay enforcing: nothing in Slandr's setup is denied.

## Updating Docker

From 1.0.0 Slandr needs Docker 28 or newer. Docker 28's isolated gateway is what keeps the machine itself off Postgres and Redis's network and the tunnel's ([How the containers are locked down](#how-the-containers-are-locked-down)): Docker 27 refuses to make those networks, and Docker 26 makes them without the setting. So `deploy/setup.sh`, `deploy/slandr update`, the Control panel's **Update now**, `deploy/voice.sh`, `deploy/tunnel.sh`, a restore and `get.sh` read Docker's version first, and below 28 they stop before they change anything ("Docker 27.5.1 is on this machine, and from 1.0.0 Slandr needs Docker 28 or newer…"), naming the command for this machine; `get.sh` stops before it fetches Slandr, though it may have installed git by then. `deploy/slandr doctor` shows it as a ✗, and so does **Control panel → Health** once Slandr is on 1.0.0: an update refused from 0.10.2 leaves Health as it was, since 0.10.2's doctor doesn't know the floor. `docker version -f '{{.Server.Version}}'` says which Docker you have. An update from 0.10.2 has made its backup by the time it stops, since 0.10.2's own copy of the scripts doesn't know the floor.

How to update it depends on how it was installed:

- **Docker's own packages** (from get.docker.com, or Docker's apt or dnf repository, as this guide installs it):

  ```bash
  sudo apt-get update && sudo apt-get install --only-upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  ```

  On Fedora, AlmaLinux or Rocky Linux: `sudo dnf upgrade docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin`.
- **The snap:** `sudo snap refresh docker`. If it's still older than 28 after that, Docker's own packages are the way. The snap keeps its data apart from theirs, so Slandr comes across from a backup, as to [another machine](moving.md) (not tried for this guide).
- **Your distribution's own Docker** (`docker.io` on Debian and Ubuntu, `moby-engine` on Fedora) is often older than Docker's own. Take a backup first (`deploy/slandr backup`; it's written to `deploy/backups`, outside Docker). Ubuntu 24.04's own docker.io has been 29.1.3 since May 2026, so there `sudo apt-get update && sudo apt-get install --only-upgrade docker.io docker-compose-v2 docker-buildx` may be all it takes (not tried for this guide); Ubuntu 24.04 machines last upgraded before October 2025 have 27.5.1 or older. Otherwise swap it for Docker's packages: `remove`, not `purge`, which keeps `/var/lib/docker`, where Docker keeps the containers and Slandr's volumes. `apt list --installed 'docker*'` names the packages to remove.

  ```bash
  sudo systemctl stop docker.socket docker
  sudo apt-get remove docker.io docker-compose-v2 docker-buildx
  curl -fsSL https://get.docker.com | sudo sh
  ```

  The first line matters: without it Docker's socket from the old packages stays open, and the new Docker fails to start ("no sockets found via socket activation"). If that already happened, `sudo systemctl reset-failed docker docker.socket && sudo systemctl restart docker.socket docker` starts it. Measured on Ubuntu 24.04 from its docker.io 27.5.1 to Docker 29.10.1: the three lines above with a test container and a volume, which came back by themselves, the same container with its volume; Slandr's own containers came back the same way, with their volumes, after the recovery line. The backup is your way back.

Docker restarts as it updates, and every container with it, so the site is offline for a moment. Slandr's containers come back by themselves (they're set to `restart: unless-stopped`). That was measured by swapping Docker itself (Docker's own `docker:27.5.1-dind` image for `28.0.0`, then `28.0.0` for `29.1.3`, over the same data), with every container back, healthy, and the database as it was; the swap above from Ubuntu's docker.io 27.5.1 to Docker 29.10.1 was measured too (2026-12-10), with every container back once Docker started; an update through apt, dnf or the snap wasn't tried. Then update Slandr: `deploy/slandr update`, or **Update now**.

## The firewall

| Port | For |
|---|---|
| **80 and 443**, TCP | The website, and Caddy's certificates |
| **7881**, TCP | Calls, for networks that block UDP |
| **7882**, UDP | Calls: the audio and video. Or a range, **40000–49999**, if you [choose one](voice.md#a-udp-port-for-each-connection) |
| **3478**, UDP | Calls: [this machine's STUN server](voice.md#the-stun-server-browsers-use) for browsers (from 0.9.19). Better open; calls connect without it |

Keep SSH allowed too. With **ufw** on the machine:

```bash
sudo ufw allow 80,443/tcp && sudo ufw allow 7881/tcp && sudo ufw allow 7882/udp && sudo ufw allow 3478/udp
```

Those rules do nothing while ufw is off: `sudo ufw status` says `Status: inactive`, as it does on DigitalOcean's Ubuntu, and Debian's image has no ufw at all. Your provider's firewall can do the job instead (see below). To turn ufw on, allow SSH first, or you lock yourself out:

```bash
sudo ufw allow OpenSSH && sudo ufw enable
```

With voice on, the containers also reach LiveKit at the host's own address on Docker's bridge, which ufw sees as incoming. `setup.sh` and `deploy/voice.sh on` add that rule when ufw is on (the DigitalOcean image adds it from Docker's private ranges, `172.16.0.0/12`, and its first boot's setup narrows it), and say nothing about it when it's off: `sudo ufw allow proto tcp from <range> to 172.17.0.1 port 7880,7883`, where `<range>` is the range Docker gave Slandr's network (`LIVEKIT_PROXY_TRUSTED` in `deploy/.env`, read after each start). From 0.10.0 the rule lets in that range only: the first update to 0.10.0 replaces the older rule, which let any source in, when it runs as root or sudo needs no password, and otherwise prints both commands, the second being `sudo ufw delete allow proto tcp to 172.17.0.1 port 7880,7883`. Update now from the Control panel can never change it, nor read ufw's rules (the host helper runs without sudo), so there it prints them into the update's log, and `deploy/.env` keeps `LIVEKIT_FIREWALL=unknown` (or `open`, when a start on the machine read the rules but couldn't change them) until the rule reads back as that range alone. While it's there, `deploy/slandr doctor` and Control panel → Health say so with the one command that fixes it, `deploy/slandr firewall` (sudo asks for your password): after Update now, "This machine's firewall (ufw) is on, and whether it still lets anyone reach LiveKit's ports 7880 and 7883 at 172.17.0.1 couldn't be read here"; with the rules read, "This machine's firewall still lets anyone reach LiveKit's ports 7880 and 7883". `deploy/slandr update`, `deploy/update.sh --no-pull` and `deploy/slandr restart` on the machine try again too (sudo may ask then, saying why first); the Control panel's Restart and a reboot don't. Only Slandr's own rules are replaced (the older one from anywhere, and one from a range Docker no longer gives): a rule you wrote for those ports stays, and `deploy/slandr doctor` names it. If you turn ufw on later, add it by hand; `deploy/voice.sh check` notices when the containers can't reach LiveKit.

Many providers also have a firewall of their own in their dashboard, a cloud firewall or a security group. Open the same ports there, but not the bridge rule, which only exists on the machine.

With **firewalld** (Fedora, AlmaLinux, Rocky Linux), open the same ports:

```bash
sudo firewall-cmd --permanent --add-port={80,443,7881}/tcp --add-port=7882/udp --add-port=3478/udp && sudo firewall-cmd --reload
```

The scripts only know how to add ufw's rule for the containers' way to LiveKit, so run `deploy/voice.sh check` afterwards.

## How the containers are locked down

Since 0.10.0 every container in `deploy/compose.yml` starts with the least it needs. None but the backup service runs as root once it's running, and it keeps three of root's powers only (its row below); none other has any of Linux's capabilities (Docker's defaults give fourteen, among them taking raw packets off the network), none can gain more through a setuid program, and each one's filesystem is read-only but the folders it writes. A cap on each one's processes stops a runaway from filling the machine with them.

| Container | Runs as | Writes to |
|---|---|---|
| postgres | `postgres` (uid 70) | its data volume; its socket in memory |
| redis | `redis` (uid 999) | its data volume |
| server | `node` (uid 1000) | the uploads; the host helper's inbox; `server_tmp` at `/tmp`; `video_work` at `/video` |
| video (0.10.0) | `slandr-video` (uid 990), with no network at all and nothing from `deploy/.env` | its job folders in `video_work`, the only volume it has |
| web (nginx) | `nginx` (uid 101) | `web_cache` (the 512 MB picture cache) and `web_logs` (its logs); its settings in memory |
| caddy | `caddy` (uid 1001) | its certificates and settings (`caddy_data`, `caddy_config`) |
| cloudflared | the image's own (uid 65532) | nothing |
| livekit | nobody (uid 65534) | nothing but `/tmp`, in memory |
| meter (0.10.0) | nobody (uid 65534) | nothing |
| backup | root, with three of root's powers only (reading `deploy/.env` and the uploads, giving each backup to the owner of `deploy/backups`) | `deploy/backups`, its own state |

- **ffmpeg runs in the video service** (0.10.0), not the server: it reads every uploaded video, so it gets the least of all. No network (not even Docker's), no settings but its memory, and one volume, `video_work`, which it shares with the server only; the uploads, the server's `/tmp` and its processes aren't there to reach ([Storage → ffmpeg in a service of its own](../admins/storage.md#ffmpeg-in-a-service-of-its-own)).
- **Postgres and Redis are on a network of their own** (`data`) with no way out, which only the server and the backup service join. nginx, Caddy and the tunnel can't reach either; the scripts reach Postgres through `docker compose exec`, as before. From 1.0.0 the machine itself is kept out too, and so is LiveKit: like the tunnel's, the network's gateway is isolated for IPv4 and for IPv6 (`com.docker.network.bridge.gateway_mode_ipv4` and `…gateway_mode_ipv6: isolated`, Docker 28, Slandr's floor), so it has no address on the machine, and a program or user there gets no answer at Postgres's or Redis's address (before, each answered there and asked for its password). IPv6's matters on a Docker set to give every new network IPv6 (`default-network-opts` in `/etc/docker/daemon.json`): with IPv4's alone, Postgres and Redis answered there at their IPv6 and link-local addresses. Measured with Docker's default firewall, iptables, and with the `nftables` backend [above](#on-almalinux-or-rocky-linux) (Rocky Linux 10.2, Docker 29.10.1, SELinux enforcing), over IPv4 and, with `default-network-opts`, IPv6 and link-local. An install made before 1.0.0 gets the network made again once, as it updates ([Updating to 1.0.0](updates.md)).
- **The tunnel's metrics are on a network of their own** (`tunnel`, 1.0.0) with no way out, which only the server and cloudflared join: Health asks cloudflared there whether it's ready and how many connections it has to Cloudflare (`cloudflared-metrics:2000`). nginx, Caddy, the backup service, the meter and a program you run beside Slandr on its network aren't on it. The machine itself is kept out too, and so is LiveKit (which runs on the machine's own network): the network's gateway is isolated for IPv4 and for IPv6 (`com.docker.network.bridge.gateway_mode_ipv4` and `…gateway_mode_ipv6: isolated`, Docker 28, Slandr's floor), so it has no address on the machine, and a program or user there gets no answer at cloudflared's address. Without the tunnel the network is still made, with the server alone on it.
- **nginx and Caddy keep ports 80 and 443** without root: each container lets its own user open them (`net.ipv4.ip_unprivileged_port_start: 0`, set inside the container only). LiveKit, on the machine's own network, opens nothing below 1024, so it needs no capability at all.
- **New volumes:** `server_tmp` holds the server's temporary files (data downloads, server archives and media zips while they're made, which can take gigabytes, so on disk rather than in memory), and `web_cache` and `web_logs` keep nginx's picture cache and its logs, which now outlast an update; `video_work` is the video service's and the server's, for each video while it's prepared.
- **Caddy's certificates** were root's before 0.10.0. The update gives its two volumes to Caddy's own user once, before Caddy starts, so the certificates are kept and Let's Encrypt isn't asked again.

The one-click templates are locked down the same way, but for one thing: their Postgres and Redis network has no isolated gateway, so it keeps an address on the machine. Those platforms run their own Docker, which Slandr doesn't check, and Docker 27 refuses the setting. A program or user on such a machine can open Postgres's and Redis's ports at their addresses there, and each asks for its password. On CasaOS and umbrelOS, whose data folders the platform makes as another user, Postgres starts as its image starts it (as root, giving its folder to itself, then as `postgres`) with only the four capabilities that start needs, and none once it runs; Redis there, and LiveKit on CasaOS, run as uid 1000, who owns those folders; a one-shot helper with no network (CasaOS's first-start helper; umbrelOS's `redis-folder`, with only CHOWN and DAC_READ_SEARCH) gives Redis's folder to uid 1000 before each start, since Redis before 0.10.0 gave it to its image's own user.

## What the machine reaches out to

- **get.docker.com**, to install Docker, and **GitHub**, to fetch Slandr and its releases; **get.slandr.dev** too, if you start with the one-line installer.
- **ghcr.io**, GitHub's registry, for each release's ready-made images, and **Docker Hub**, for Postgres's and Redis's, and the tunnel's (`cloudflared`) if you use one. Without the ready-made ones, the images are built on the machine instead, and the build fetches what they're made from: base images from Docker Hub, packages from npm, Go's module proxy and Debian's and Alpine's mirrors, and the sources of ffmpeg, dav1d and zlib from `ffmpeg.org`, `download.videolan.org` and GitHub.
- **Let's Encrypt**, when Caddy gets and renews your certificate.
- **speed.cloudflare.com**, once at setup, if you say yes to measuring the upload.
- **api.ipify.org**, which tells setup and `deploy/slandr doctor` this machine's public address, to check that your domain points at it. Health's checks run doctor through the [host helper](host-helper.md), so they ask it too.
- **Google's and Twilio's STUN servers** (`stun.l.google.com`, `stun1.l.google.com`, `global.stun.twilio.com`), while voice runs here. LiveKit asks one for this machine's public address each time it starts, and with TURN on 443 the scripts ask them the same as Slandr starts and in `deploy/voice.sh check`. Browsers in a call are given this machine's own STUN server, not these ([Voice](voice.md#the-stun-server-browsers-use)).
- **The browsers' push services**, over HTTPS, for notifications when Slandr is closed: `fcm.googleapis.com` and `android.googleapis.com` (Chrome, Edge on Android, Samsung Internet; the second for older Chrome subscriptions), `*.push.services.mozilla.com` (Firefox), `*.push.apple.com` (Safari, iPhones and iPads) and `*.notify.windows.com` (Edge on Windows). Slandr sends only to those addresses, and a notification never carries the message, only who and where ("Mara mentioned you in #chat"). Push needs nothing set up: Slandr makes its own keys the first time someone turns it on.
- **Your mail provider**, if you set up [email](email.md), and **your backup bucket or server**, if you set up [copies off the machine](backups.md#copies-off-the-machine).
- **GitHub's list of Slandr's releases**, once a day while an Admin has **Check for a newer Slandr** on in [Health](../admins/health.md#slandr-here-the-version-and-a-newer-one) (it's off until someone turns it on), and once as setup finishes, to print the deployers' server's invite (from 1.0.0). Where no list is named (an empty `SLANDR_RELEASES_URL` line in `deploy/.env`, or an image built without it), the [host helper](host-helper.md) asks the repository this copy came from instead, under the same switch.
- **The sites behind links people post**, for [link previews](../admins/link-previews.md): each site's own address, asked only what the link names. They're on at first; **Control panel → Messages → Link previews** turns them off.
- **What you set up yourself, and only then:** a sign-in provider (Google, Discord, GitHub or your own), [Klipy](../admins/gif-search.md) for GIF search, a [scam sites list](../admins/safety.md#scam-sites), Discord's API with the bot token you give it while [moving in](../moderators/moving-from-discord.md), Twitch's API (`id.twitch.tv`, `api.twitch.tv`) once an Admin adds a [Twitch app](../admins/link-previews.md#twitch) for Twitch previews, Cloudflare if the website goes through a [tunnel](home-machine.md#a-tunnel-and-a-livekit-elsewhere), an S3 bucket if the uploads are kept in one ([Storage](../admins/storage.md)), and the addresses a server's managers give its [outgoing webhooks](../moderators/webhooks.md#outgoing-webhooks-telling-a-program-what-happens). The sign-up check is built in and asks nothing outside.

Slandr sends nothing to its developers or to Candr Software: no usage counts, no error reports, no check-ins. The installer at get.slandr.dev and the images on ghcr.io are theirs, so they see a download and nothing more. **Send to Slandr's developers** on a [problem report](../admins/problem-reports.md) opens GitHub's form in your browser and sends nothing from the machine. On people's own computers, the [desktop app](../admins/desktop-app.md) looks for its updates at `https://slandr.dev/desktop` (since 1.0.0; `https://slandr.app/desktop` before) and downloads them from Slandr's releases on GitHub, whichever instances it's signed in to, with no sign-in or cookie.

## How many people in calls

Calls are what a Slandr machine spends most of itself on. `setup.sh` **sizes calls to the machine**: from its cores and memory, whether it's a Pi, whether it's at home (a private address means a router) and its upload speed, it proposes the limits and says what runs out first, for example "Home connection, 20 Mbit/s up: video is the limit". The upload is measured with a few seconds of data to Cloudflare's speed test if you say yes, or typed in.

Every number can be changed at setup, and any time later in **Control panel → Voice and video** ([Call limits](../admins/call-limits.md)). They're kept in `deploy/.env` as what the instance starts with. After moving to a bigger machine or a faster connection, `deploy/voice.sh size` measures and proposes again.

The starting points, before the upload is taken into account:

| Machine | Each server: people / cameras / screens | The whole instance | Talking at once in one channel | People in one call | LiveKit's memory |
|---|---|---|---|---|---|
| Raspberry Pi | 15 / 3 / 1 | 40 | 15 | 60 | 1g, 2g with 8 GB |
| Small VPS: 2 cores, 4 GB | 30 / 5 / 3 | 150 | 15 | 60 | 1g |
| Medium: 4 cores, 8 GB | 50 / 10 / 5 | 300 | 30 | 120 | 2g |
| Large: 8 cores and 16 GB or more | 100 / 20 / 10 | 600 | 60 | 240 | 4g |

Talking at once is half of what one channel of everyone talking carried on a machine that size, so one busy room can't take the machine. The Large row has no machine tested behind it: its numbers are twice the 4-core ones. The Pi's row waits for [the Pi's load tests](raspberry-pi.md) with today's networking.

Under 100 Mbit/s of upload, the connection sets the limits rather than the machine: about 3 Mbit/s for each camera and 1 Mbit/s for each voice channel of ten, and the video quality steps down with it. A VPS usually has 1,000 Mbit/s or more.

### What video costs

Video is what a connection pays for. A screen share costs about its bitrate for every viewer: 5 Mbit/s each at 1080p30, so a presentation to 50 people is about 250 Mbit/s and 112 GB an hour. A camera channel of six is about 16 Mbit/s. A VPS's monthly transfer allowance can't be measured; its plan says.

### What was measured

Each number below is the largest step where everyone joined, every track arrived and under 1% of packets were lost, measured with Slandr's own load tester.

**A small VPS**, 2 shared cores and 4 GB (slandr.app, the night of 2026-10-16):

| Call | Clean up to | Past that |
|---|---|---|
| Voice channels of 10, two talking in each | **150 to 200 people**: 150 with nothing lost at 47% CPU; 200 with one join in 200 missing, at 64% | 250: joins time out and tracks go missing |
| One channel, everyone talking at once | **30 to 40 people**: 40 with 0.04% lost, but the CPU at 95–100% | |
| Camera channels of 6, every camera on | **30 people**, nothing lost, 44% CPU | 60: 22% lost, the CPU at 100% |
| A presentation: a 1080p share, a camera, a voice | **75 viewers**, 0.07% lost, 49% CPU, 256 Mbit/s out | Not pushed further: the home connection watching it ran out first |

Real calls are lighter: usually one or two people talk at once, and most calls aren't on camera. On a machine like that, count on roughly **200 people in voice at once**, 30 of them on camera or 30 all talking in one channel. Its two cores run out before its memory: LiveKit stayed under 1.5 GB even at 400 people.

A second round on a 2-core droplet (2026-10-21) carried 15 people talking to 60 others in one call cleanly, at 77% CPU, and was saturated at 90. That's where the **People in one call** number comes from.

**A 4-core machine**, 4 vCPUs and 8 GB, carries three to six times that (two DigitalOcean droplets, 2026-10-17, set up by `setup.sh` as "Medium", with the far steps run from a tester in the same datacenter):

| Call | Clean up to, 4 shared cores | 4 dedicated cores |
|---|---|---|
| Voice channels of 10, two talking in each | **800 people**, at 99% CPU: the wall. 600 at 72% is the number to count on | 800 |
| One channel, everyone talking at once | **60 people**, 0.3% lost, 79% CPU | 50 |
| Camera channels of 6, every camera on | **180 people**, 0.2% lost, 302 Mbit/s out: the most tried | 180 |
| A presentation | **300 viewers**, 0.02% lost, 769 Mbit/s out: the most tried | 250, the most tried |

The dedicated cores bought nothing over the shared ones, so a bigger box means more cores, not dedicated ones: everything that stopped, stopped at the processor. At this size LiveKit's memory reached 1.7 to 1.8 GB on the biggest steps, so give it `4g` (`deploy/voice.sh memory 4g`) if you expect calls that large. A presentation's cost is bandwidth: 300 viewers at 1080p30 are 770 Mbit/s out, about 350 GB an hour.

**A Raspberry Pi 5** with 8 GB, wired on a home network (2026-10-01):

| Call | One UDP port, as Slandr ships | A range of ports |
|---|---|---|
| Voice channels of 10, two talking | **700 people** | **1,200 people** |
| One channel, everyone talking | **40 people** | **60 people**, the most tried |
| Camera channels of 6 | **150 people** | **180 people**, the most tried |
| A presentation | **200 viewers** | **225 viewers** |

At home, the internet connection runs out long before the Pi does: 20 Mbit/s of upload carries a presentation to about 5 people, or one camera channel of six, or around 18 voice channels of ten.

### The video meter

The video meter is off unless turned on (`deploy/voice.sh meter on`, [Voice](voice.md#the-video-meter)). On, it runs
beside LiveKit with a 256 MB ceiling, and costs CPU in every call it's in, growing with the calls: on a Small VPS, about
5 points of its two cores and 15 MB in one call of 30, and about 29 points and 80 MB in 24 calls with a camera each
(the meter a third of a core, the rest LiveKit forwarding to it and the server reading its reports; measured, 0.10.0).
With every camera place of a Small VPS in use it saturated the box, so with it on, `deploy/voice.sh meter on` takes
20 camera places off the instance on every machine, and the same share off one server's calls: on a Small VPS, 1
camera in one server's calls and 5 on the instance, from 5 and 25 (measured). A Medium machine keeps 6 and 30, a Large one 16 and 80, worked
out from the meter's cost on the Small VPS, not measured ([Call limits](../admins/call-limits.md#video-quality)). On Slandr's LiveKit it adds nothing to anyone's upload.

### LiveKit's memory

LiveKit may use up to **1 GB** by default. It starts cleaning up at 85% of that, so it doesn't reach the cap: at the cap Docker would stop it, ending every call. The 1 GB cap covers about 200 people.

```bash
deploy/voice.sh memory      # the cap, and what it uses now
deploy/voice.sh memory 2g   # raise it (restarts LiveKit: calls in progress end, people rejoin)
```
