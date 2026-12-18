# Voice

Voice channels, calls in messages, stages, cameras and screen shares all run on **LiveKit**. You choose where it runs at setup (`--voice here`, `elsewhere` or `off`), and can change it any time:

| | When | Ports on this machine |
|---|---|---|
| **Here** | A VPS, or a home machine whose router can forward ports. The default with Caddy | UDP 7882 and TCP 7881, or a range of UDP ports |
| **Elsewhere** | A machine whose voice ports can't be reached, like a Pi behind a tunnel | None |
| **Off** | Chat only. The default behind a tunnel or a proxy | None |

```bash
deploy/voice.sh on          # LiveKit here
deploy/voice.sh elsewhere   # a LiveKit on another machine, or LiveKit Cloud
deploy/voice.sh off         # voice channels stay, but nobody can join them until it's back
deploy/voice.sh check       # is it running, and can people reach it?
```

Voice keeps nothing that needs backing up: who is in which call lives only while the call does.

## Here: the ports

The web page reaches LiveKit through your own domain, at `/livekit`, so there's no second name or certificate for it. The sound and video go straight to the machine on two more ports:

| Port | For |
|---|---|
| **UDP 7882** | The sound and video, or a range of ports, below |
| **TCP 7881** | The same, for networks that block UDP |
| **UDP 3478** | The STUN server browsers in a call use, this machine's own (from 0.9.19). Better open; calls connect without it |

- **On a VPS:** allow them in its firewall, `sudo ufw allow 7881/tcp && sudo ufw allow 7882/udp && sudo ufw allow 3478/udp`, and in the provider's cloud firewall or security group if it has one.
- **At home:** forward both in your router to the machine, like 80 and 443.
- **Behind a tunnel** (a Cloudflare Tunnel, Tailscale Funnel): the tunnel carries only the website, so the two ports still have to reach the machine directly. If that isn't possible, use a [LiveKit elsewhere](#a-livekit-elsewhere).

LiveKit runs on the machine's own network rather than Docker's: since 0.9.0, because Docker's port mapping halved what it could send on a Pi. So nothing else may listen on its ports. Its signaling port (7880) listens on the host's address on Docker's bridge, where the containers reach it (`LIVEKIT_BIND`, 172.17.0.1 unless Docker is set up otherwise), and on 127.0.0.1. A neighbour that can route to the bridge address (another machine on the provider's private network, say) reaches it there unless a firewall stops it: with ufw on, the rule for 7880 and 7883 does (from another droplet on the same private network, both timed out with the rule from Slandr's network alone, and connected with the rule from before 0.10.0). LiveKit still wants a signed token for anything on 7880, and with no firewall on the machine at all (DigitalOcean's default) that's what stands in the way. Its TURN port for 443 (7883, with TURN on 443) listens on every address, because LiveKit has no setting for that, but from 0.10.0 it takes connections only from Slandr's own network, where Caddy is: anything else is refused, with or without a PROXY header. LiveKit finds the machine's public address by itself, over STUN.

### The STUN server browsers use

A browser in a call asks a STUN server what its own public address is. Left to itself, LiveKit gives every browser Google's and Twilio's public STUN servers (`stun.l.google.com`, `global.stun.twilio.com`), so each person in a call would reach those companies with their address. Since 0.9.19 Slandr runs LiveKit's TURN server on UDP 3478 (`LIVEKIT_TURN_UDP_PORT` in `deploy/.env` moves it), always, and browsers are given only that: `turn:<this machine's public address>:3478`, a STUN server of the instance's own that can also relay a call that gets nowhere else. Open UDP 3478 for it to help; closed, calls connect just as well where they did before (setup and `deploy/voice.sh on` offer the firewall rule, as for the others). The first time voice starts with 0.9.19 the port is checked: if another program already has UDP 3478 (coturn, Nextcloud Talk, a UniFi controller), the next free one up to 3499 is used and written to `deploy/.env` as `LIVEKIT_TURN_UDP_PORT`, and said; if none is free, the update stops and says to set it. `deploy/voice.sh check` says when another program holds it. The check reads `ss`: a machine without it (iproute2) looks free, and a port Docker publishes through its own rules alone (with `"userland-proxy": false`) isn't seen, so if LiveKit then won't start, its log says the port is taken; set `LIVEKIT_TURN_UDP_PORT` yourself. An existing install whose own LiveKit already holds UDP 3478 keeps it. Being a TURN server, it could also relay: anyone in a call gets its credentials, and up to 0.9.21 it relayed their traffic to any public address on the internet. From 0.10.0 it relays to nobody unless [TURN on 443](#calls-through-strict-networks-turn-on-port-443) is on (see [whom it relays to](#whom-turn-relays-to)), so a browser that reached the call through UDP 3478 alone, relayed to this machine's own LiveKit, no longer gets in: it needs UDP 7882 or TCP 7881, or TURN on 443. With TURN on 443, a participant LiveKit moves to TLS only would lose that address and get Google's and Twilio's again, so the same server is also listed by its TURN name (a fixed username and password only fill in what browsers ask for; it's used as STUN). With [TURN on 443](#calls-through-strict-networks-turn-on-port-443) its name is given too. A [LiveKit elsewhere](#a-livekit-elsewhere) gives browsers what its own settings say: give it `turn: enabled: true, udp_port: 3478` (or `rtc: stun_servers`) of its own to keep them off Google's and Twilio's.

LiveKit itself still asks a public STUN server (Google's or Twilio's) for the machine's own public address as it starts: that's the server asking about itself, never a browser. To check what a call is given, open a call and look at `chrome://webrtc-internals` (the `iceServers` of its connection): only this machine should be named.

### Checking it

```bash
deploy/voice.sh check
```

It confirms LiveKit is running and answers at `/livekit`, and tries TCP 7881 at your domain's address. UDP can't be tried from the machine itself, so do it from outside: **Control panel → Health → Voice from this browser** ([Health](../admins/health.md#voice-from-this-browser)) tests UDP, TCP and TURN from wherever you are, and first-run setup offers the same test on its last page. Joining a voice channel from a phone on mobile data is a good second check. "Couldn't connect to voice" means the ports aren't reaching LiveKit.

LiveKit may log that the **UDP receive buffer is too small** for production. Raise the system's limits once; they last across reboots:

```bash
printf 'net.core.rmem_max=5000000\nnet.core.wmem_max=5000000\n' | sudo tee /etc/sysctl.d/90-slandr-voice.conf
sudo sysctl --system
docker compose -f deploy/compose.yml restart livekit
```

### A UDP port for each connection

By default every call goes through one UDP port, 7882, so there's one port to open or forward. LiveKit can instead take **a port for each connection** from a range, which carries more people: on a Pi 5, about 1,200 people in voice channels instead of 700, and more viewers of a presentation. The whole range must then reach the machine, so it suits a VPS, or a home whose router can forward a range. `setup.sh` offers it on a VPS; later:

```bash
deploy/voice.sh ports range               # UDP 40000–49999, a port per connection
deploy/voice.sh ports range 50000-59999   # another range (LiveKit's own default clashes with avahi on a Pi)
deploy/voice.sh ports one                 # back to UDP 7882
```

Open the range like the other ports: `sudo ufw allow 40000:49999/udp`, the provider's firewall too, and at home, forward it.

With a port per connection, video goes out in bursts that overflow the network card's default queue of 1,000 packets, so the script also sets the queue to 10,000 packets, now and at every boot, with a small systemd service, `slandr-voice-queue`. That needs sudo; without it, the script prints the commands. `deploy/voice.sh check` confirms both.

## Calls through strict networks: TURN on port 443

Many school and office networks, hotel and public Wi-Fi, block UDP and every port that isn't the web's, so they never reach 7881 or 7882. Someone on a campus network then joins a call and hears nothing. **TURN** carries those calls over port 443 instead, looking like ordinary HTTPS: it's LiveKit's own TURN server, behind Caddy.

It needs **Caddy** on this machine ([HTTPS](https.md#caddy-on-this-machine)), voice here, and **a second name** for the machine, usually `turn.your.domain`:

1. Add a DNS record for it like your domain's: `turn`, an **A** record with the same address. With Cloudflare, set it to **DNS only**, the grey cloud: a proxied name can't carry calls.
2. Turn it on. `setup.sh` does it by itself when the name already points here:

   ```bash
   deploy/voice.sh turn on               # as turn.<your domain>
   deploy/voice.sh turn on calls.example # or another name
   ```

Caddy gets a certificate for the name over port 80, within a minute of the name pointing here, and `deploy/voice.sh check` then confirms it answers on 443. No new ports: 443 is already open.

**How it fits.** Caddy is built with the [layer-4 plugin](https://github.com/mholt/caddy-l4) (`docker/caddy/Dockerfile`), which a release's caddy image has; building it on the machine takes a few minutes, longer on a Pi. A connection to 443 asking for the TURN name has its TLS ended by Caddy and goes on to LiveKit's TURN port inside Slandr's network, with a PROXY protocol header so LiveKit knows the caller's real address. Every other connection goes to the website as before. Calls that can reach UDP 7882 still go straight there, which is smoother: TURN over TCP is the way in when nothing else gets through.

- **To try it** from a browser on any network: open the browser's console on your Slandr, run `sessionStorage.setItem('slandr.relayOnly', '1')`, reload and join a call. The call then goes only through TURN, as it would on a blocked network. Closing the tab undoes it, or `sessionStorage.removeItem('slandr.relayOnly')`. In Firefox, `media.peerconnection.ice.relay_only` in `about:config` does the same for every site.
- **Behind a tunnel or your own proxy,** this can't help, since the tunnel carries only the website. Give LiveKit's TURN its own port or address there instead, with LiveKit's `turn` settings in `deploy/compose.yml`.
- **Upkeep:** the Caddy and plugin versions are pinned in `docker/caddy/Dockerfile`, Caddy's two images by version and digest. When Caddy publishes a security release, move both `FROM` lines to it, version and digest together (xcaddy builds the builder image's own version, and `pnpm check:pins` checks the two agree; Slandr's repository gets a Dependabot pull request for it each month), and check the plugin's releases too, since it's still marked experimental. The next release's image has it, or `deploy/update.sh` builds it on a changed copy.
- `deploy/voice.sh turn off` turns it off; calls keep working over 7881 and 7882.

### Whom TURN relays to

Anyone in a call gets LiveKit's TURN credentials, so its relay is closed to everything a call doesn't need (0.10.0):

- **TURN on 443 off** (most instances, and every one-click template): it relays to nobody. It's still the browsers' STUN server on UDP 3478.
- **TURN on 443 on:** it relays only to this machine's own public IPv4 addresses, which is where those calls end (LiveKit's own media port): the TURN name's A record, and the address LiveKit finds for itself and offers browsers. LiveKit finds it by asking Google's or Twilio's STUN servers (`stun.l.google.com`, `stun1.l.google.com`, `global.stun.twilio.com`) what address its packets come from; the start asks the same servers the same way from this machine. The two are the same on most machines: at home, and with 1:1 NAT (AWS, Google Cloud). On a droplet with a Reserved IP (or any floating address) the name points at the reserved address while LiveKit's packets leave from the droplet's own: both are allowed. With split-horizon DNS at home (the router or Pi-hole answers the name with the server's LAN address, and the name has no public address here), the address STUN finds is the only public one, and it's allowed alone. Otherwise the address STUN finds is allowed only when it's one of the name's A records or the address this machine's packets to that STUN server leave from (by the kernel's route, `ip -4 route get`, which no answer from the network can change): a STUN answer is plain UDP, so the network's path could forge one, and a forged one that is neither buys nothing (it relays to the name's address alone, and the start and `deploy/voice.sh check` say so). With split-horizon DNS there's no A record to check an answer against, so the start asks all three servers and takes an address only when two of them give it and none gives another: one forged answer, or a false DNS answer for one server's name, then buys nothing. When only one answers, or they differ, the start writes nothing new (it keeps what the last start wrote, or relays to nobody) and says why, and so does `deploy/voice.sh check`. Something on the network's path that forges every server's answer could still choose the address. A name with several A records gives the one LiveKit finds, if it's among them, else the lowest by number, the same at every start. Setup, `deploy/update.sh` and `deploy/voice.sh` write them to `deploy/.env` as `LIVEKIT_TURN_PEER` at each start, with `LIVEKIT_TURN_DENY`, every other IPv4 address as prefixes (32 for one address, at most 62 for two); IPv6 is always refused (calls run on IPv4). A name that doesn't point at a public IPv4 address yet leaves it relaying to nobody, said when it starts; one that doesn't resolve at all during a start (the resolver's bad moment) keeps the addresses of the start before, said too, and so does a start where STUN gets no answer while the name gives the address it gave before.
- **When the address changes** (a home's address, a move to a new machine), it still relays only to the old one, so calls through 443 fail until `deploy/update.sh --no-pull` runs after the name points at the new one. Calls over UDP 7882 and TCP 7881 aren't affected. `deploy/voice.sh check` (and Health, through `deploy/slandr doctor`) says when the name's address or LiveKit's and the ones written differ, and when the name and LiveKit's address aren't the same one (both allowed; a check of the name by hand would miss LiveKit's), the name answers here with this machine's LAN address, or STUN's answer isn't allowed.
- **What's left:** LiveKit filters by address only, so with TURN on 443 its relay can reach any UDP port open at this machine's address, past the machine's own firewall (the packets come from the machine itself). `deploy/voice.sh check` names those other ports when there are any, leaving out LiveKit's own and Caddy's 443. Close what you don't need, or keep TURN on 443 off.
- **Who may use port 7883:** LiveKit believes the PROXY header that says who a call is from only from the range Docker gave Slandr's network (`LIVEKIT_PROXY_TRUSTED` in `deploy/.env`, read after each start; LiveKit starts again once when it changes), and refuses every other connection to 7883. With ufw on, the rule for 7880 and 7883 lets in that range alone. When an update couldn't put that rule in place (Update now from the Control panel can't change the firewall), `deploy/.env` says so (`LIVEKIT_FIREWALL`), Health shows a ✗ line, `deploy/slandr update`, `deploy/update.sh --no-pull` and `deploy/slandr restart` try again, and `deploy/slandr firewall` on the machine puts it right.

## Slandr's LiveKit

This machine's LiveKit is **Slandr's own image** (`slandr-livekit`, 0.10.0): LiveKit 1.13.11, built from LiveKit's
published source with one change for the video meter. Everything else is LiveKit's own, under its Apache-2.0 licence;
the image carries the licence, LiveKit's notice and the change (`/usr/share/doc/livekit-server/`).

**What the change does.** The video meter watches what each camera, screen and sound in a call really sends, with a
hidden listener for each of a camera's three layers. On LiveKit as it ships, a listener holding a layer makes the camera
send that layer, so every camera in a watched call would send all three: with one person watching on the small layer,
a camera's upload went from 160 kbit/s to 1300 in Chromium and 2037 in Firefox, and in a call of two or a grid of five
it rose by about 770 kbit/s. Slandr's LiveKit leaves the meter's listeners out of that choice: they receive the layers
someone else receives, and nothing more, so the meter costs no one's upload. They also ask a camera for no keyframe,
apart from a capped few as they join (at most one every 10 s, in their first 30 s, until they start), so a camera can't
tell when it is watched. `docker/livekit/PATCHES.md` says exactly what changed and why.

**Updates** download it with Slandr's other images (`deploy/update.sh`), or build it when they build: the build fetches
LiveKit's source by its checksum and stops if the change doesn't apply. It's tagged by its own version, LiveKit's
release and Slandr's patch (`slandr-livekit:1.13.11-slandr.2`, from `docker/livekit/TAG`), not Slandr's: an update
makes LiveKit's container again, which cuts calls in progress for about half a minute before they come back by
themselves, only when that tag changes, not at every release.

**With another LiveKit** (an instance not yet updated, or a LiveKit elsewhere with the meter turned on), the meter still
works, with what LiveKit as it ships allows: it watches calls of two people or more, and in those, each camera also
sends its sharpest layer while watched (about 770 kbit/s more in a call of two). A call of one sends nothing extra.
**Control panel → Health** says which LiveKit the meter found.

## The video meter

The video meter (0.10.0) is a hidden listener of Slandr's own in each call, which checks what each camera, screen and
sound really sends and takes down what's past the call's limits within seconds ([Call limits](../admins/call-limits.md)).
**It's off unless you turn it on.** It costs CPU in every call it's in, growing with the calls: on a Small VPS about a
third of a core in 25 calls with video, and with every camera place in use it saturated one. So it's recommended for
bigger instances that want calls protected against abuse, and setup says so on machines above a Small VPS.

```bash
deploy/voice.sh meter on    # on: takes down video sent past the call's limits; fewer camera places
deploy/voice.sh meter off   # off again: only what each app claims is checked (VIDEO_METER=off)
```

On, it runs as a container of its own (`meter` in `deploy/compose.yml`, its own `meter` profile): as nobody, with no
capability, a read-only filesystem, 256 MB at most, on Slandr's network beside the server. It needs no port.
`meter on` also lowers the camera places setup gave this machine, in `deploy/.env` and on the instance, to leave the
meter room: 20 fewer on the instance and the same share fewer in one server's calls, at least one each (on a Small VPS,
measured: 1 camera in one server's calls and 5 on the instance, from 5 and 25; a Medium machine 6 and 30, a Large one
16 and 80, worked out from the meter's cost, not measured). `meter off` puts them back. On a one-click platform, lower
them yourself ([Call limits](../admins/call-limits.md#video-quality)). One an Admin set by hand in **Control panel → Voice and video** is
left as it is, and `deploy/voice.sh` says what fits. `deploy/voice.sh size` sizes calls with the meter counted while it's
on. An update keeps it on where it was turned on, and off everywhere else: an update from 0.9.21, or from a 0.10.0 build
where it ran with voice, turns it off and removes its container.

Setup and every update make its secret (`VIDEO_METER_SECRET` in `deploy/.env`) whether it's on or not, so turning it on
is one step; the secret alone doesn't turn it on. One you set yourself needs at least 32 characters, or the server
won't start: an update makes a new one in its place and says so.

**Health** says on LiveKit's row that the meter is off and how to turn it on: information, never a problem. On, it has
a row of its own: which LiveKit it found and what it costs people, and a problem when it hasn't answered for 50 seconds
while a call it should watch has gone on a minute (within about 70 s of it stopping mid-call).

**On a one-click platform** (Coolify, Dokploy, CasaOS, the generic `deploy/templates/compose.yml`) the meter's container
is there but idle, in no call, until `VIDEO_METER=on` is set in the app's settings.

**With a LiveKit elsewhere** (below) it's off too, and `deploy/voice.sh meter on` turns it on there. Moving voice
elsewhere turns it off if it was on beside this machine's LiveKit. What it costs there:
- **Three participants in each call of two or more**, for as long as the call lasts: LiveKit Cloud bills them as
  anyone's participant minutes.
- **Every camera it watches sends every layer**, since that LiveKit lets a listener choose them (about 770 kbit/s more
  from each camera in a call of two or a grid of five; 8 to 23 times a camera's upload where everyone watches it small).
- **Its downlink crosses the internet**, from that LiveKit to this machine.
- It reaches that LiveKit at `LIVEKIT_URL` (`wss://`); a call of one isn't watched there (a lie nobody receives harms
  nobody).

**Slandr's LiveKit by hand.** The image builds from LiveKit's published source with `docker/livekit/meter.patch`
applied (`docker build -t slandr-livekit docker/livekit`). To move it to a newer LiveKit before a Slandr release does:
`docker/livekit/repatch.sh vX.Y.Z` (it stops if the change doesn't apply), then build the image. On a machine that
builds its own images, an update builds Slandr's LiveKit only when its tag (`docker/livekit/TAG`) isn't there yet, and
says so when it skips it: after changing anything in `docker/livekit` by hand, give it a new tag or set
`SLANDR_BUILD=always` in `deploy/.env`, which builds it every time. It runs as uid 65534:
a LiveKit config file you mount yourself (rather than `LIVEKIT_CONFIG`, as Compose gives it) must be readable by that
user; a `livekit.yaml` of mode 600 owned by another fails with "permission denied".

## A LiveKit elsewhere

When the voice ports can't reach this machine, another LiveKit can carry the calls instead: one on a VPS with the ports open, or **LiveKit Cloud** ([livekit.io](https://livekit.io)), whose free tier is enough for a small community. This machine then needs no voice ports at all; people's browsers connect to that LiveKit directly.

```bash
deploy/voice.sh elsewhere wss://your-project.livekit.cloud
```

It asks for that LiveKit's API key and secret, stops this machine's LiveKit, and lets the web page connect there by adding its address to the security policy. One more step, at that LiveKit: send its **webhooks** to `https://your.domain/api/voice/webhook`, signed with the same key. On LiveKit Cloud that's **Settings → Webhooks**; on your own LiveKit, `webhook.urls` in its config. Without them, calls work but nobody shows as being in them.

`setup.sh` offers this too, and `deploy/voice.sh check` checks this machine reaches it. `deploy/voice.sh on` brings voice back to this machine.

**Its codecs (0.10.0).** This machine's LiveKit carries Opus, VP8 and H.264 alone (`room.enabled_codecs` in `deploy/compose.yml`): Slandr checks each video's size and layers against the call's [video quality](../admins/call-limits.md#video-quality), and VP9 and AV1 carry their layers inside one stream, where that check can't read them. At a LiveKit elsewhere that you run, set the same:

```yaml
room:
  enabled_codecs: [{ mime: audio/opus }, { mime: audio/red }, { mime: video/vp8 }, { mime: video/h264 }]
```

Where you can't (LiveKit Cloud), Slandr takes VP9 and AV1 video down itself, within a second of its publish.

## How many people

Setup sizes calls to the machine, and **Control panel → Voice and video** changes the limits any time: see [How many people in calls](requirements.md#how-many-people-in-calls) for the starting points and what was measured, and [Call limits](../admins/call-limits.md) for each limit. After moving to a bigger machine or a faster connection, `deploy/voice.sh size` measures and proposes again. `deploy/voice.sh memory` shows and changes LiveKit's memory cap.

When calls don't connect, see [Troubleshooting](troubleshooting.md#calls).
