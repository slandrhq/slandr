# A home machine behind a router

Slandr runs on a machine at home as well as on a VPS: a spare PC, a NAS, a [Raspberry Pi](raspberry-pi.md), or CasaOS or umbrelOS. What's different is getting to it. Your router stands between the machine and the internet, your home address can change, and your upload speed is usually far below a VPS's.

There are two ways in.

## Forwarding ports

If your router lets you, forward these ports to the machine's fixed address on your network (set one with a DHCP reservation in your router):

| Port | For |
|---|---|
| 80 and 443, TCP | The website, and Caddy's certificates |
| 7881, TCP and 7882, UDP | Calls |
| 3478, UDP | Calls: [this machine's STUN server](voice.md#the-stun-server-browsers-use) for browsers. Better open; calls connect without it |

Then set up as on a VPS, with Caddy for HTTPS and voice here. Your domain's A record points at your home's public address, and since that address can change, set up a dynamic DNS updater; most DNS providers and routers offer one. Setup sees the private address and sizes calls for a home connection.

Some connections can't forward anything: a carrier that shares one public address between many homes (CGNAT), or a router you don't control. Then use the second way.

## A tunnel, and a LiveKit elsewhere

Nothing needs forwarding:

- **The website** goes through a **Cloudflare Tunnel**: a small container reaches out to Cloudflare, and Cloudflare sends your visitors back through it, doing HTTPS itself. It also keeps your home address private, and needs no dynamic DNS. See [A Cloudflare Tunnel, here](https.md#a-cloudflare-tunnel-here).
- **Calls** go to a **LiveKit elsewhere**: LiveKit Cloud, whose free tier is enough for a small community, or LiveKit on a small VPS with its ports open. The tunnel can't carry calls, so this is what makes them work. See [A LiveKit elsewhere](voice.md#a-livekit-elsewhere).

At setup, that's:

```bash
SLANDR_TUNNEL_TOKEN=eyJ… SLANDR_LIVEKIT_SECRET=… deploy/setup.sh --domain chat.example.com --https tunnel \
  --voice elsewhere --livekit-url wss://your-project.livekit.cloud --livekit-key …
```

or, on a machine already set up, `deploy/tunnel.sh on` and `deploy/voice.sh elsewhere`.

A mix works too: the tunnel for the website, and LiveKit here with only 7881 and 7882 forwarded.

## CasaOS and umbrelOS

Slandr's [one-click apps](one-click.md) for them say plainly how calls reach the machine:

- **CasaOS:** HTTPS from a tunnel or proxy in front, like the Cloudflared app from CasaOS's store pointed at `http://localhost:8780`, with the server container's `BETTER_AUTH_URL` set to that https address. Calls need UDP 7882 and TCP 7881 forwarded from the router, or a LiveKit elsewhere.
- **umbrelOS** serves apps over plain http, so calls are off there for now. Text, servers, files, roles and moderation work; calls, the installable app and push notifications need an https address in front.

## What a home connection carries

Calls cost upload. 20 Mbit/s up carries a presentation to about 5 people, or one camera channel of six, or around 18 voice channels of ten. Fibre, 300 Mbit/s up or more, lets the machine reach its own limits instead. Setup measures your upload and sizes calls to it; with a LiveKit elsewhere, the calls' upload is that machine's, not yours. See [How many people in calls](requirements.md#how-many-people-in-calls).

## Checking from outside

A test from inside your own network can pass where a stranger's fails, since some routers don't loop traffic back to the machine. Test voice from a phone on mobile data: **Control panel → Health → Voice from this browser** on that phone says which ports to open when UDP doesn't get through ([Health](../admins/health.md#voice-from-this-browser)).
