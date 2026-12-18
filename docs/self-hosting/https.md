# HTTPS

Slandr's sign-ins only work over HTTPS, so people always open `https://your.domain`. `setup.sh` asks which of three ways gets you there (`--https caddy`, `tunnel` or `outside`).

Over HTTPS, Slandr's sign-in cookies are `__Host-` cookies (from 0.10.0), and so is the one that holds a sign-in through another account waiting for you to choose (`__Host-slandr_pending`): only your Slandr's own address can set them, not another site under the same domain. Updating to 0.10.0 signs everyone out once, because the cookie from before isn't read any more.

Slandr's web container sends `Strict-Transport-Security: max-age=31536000` (HSTS: browsers then use https for your address for a year) on every answer that came in over https: Caddy adds it itself, and behind a tunnel or your own proxy nginx adds it when the proxy says the visitor used https (`X-Forwarded-Proto: https`). It names your domain alone, with no `includeSubDomains` or `preload`, so your other subdomains are left as they are.

## Caddy, on this machine

The default, and the right one for a VPS. Caddy runs beside Slandr, gets a certificate from Let's Encrypt and renews it. You need:

- your domain's **A record** pointing at the machine's public address, and an **AAAA record** if it has IPv6 ([A domain and DNS](domain-and-dns.md));
- ports **80 and 443** reaching the machine: allowed in the VPS's firewall, or forwarded in your router to a machine at home.

Caddy is also what makes [TURN on port 443](voice.md#calls-through-strict-networks-turn-on-port-443) possible, so calls get through strict networks.

If the certificate doesn't arrive, see [Troubleshooting](troubleshooting.md#the-certificate-doesnt-arrive).

## A Cloudflare Tunnel, here

For homes that can't forward ports, or would rather not show their home address. A small `cloudflared` container reaches out to Cloudflare, and Cloudflare sends your visitors back through it, doing HTTPS itself. Nothing needs forwarding for the website. You need your domain on Cloudflare, where the free plan is enough, and a tunnel:

1. In Cloudflare, open **Zero Trust → Networks → Tunnels → Create a tunnel**, and choose **Cloudflared**. Name it, `slandr` say.
2. Copy its **token**: the long text after `--token` in the install command it shows. You don't run that command; setup asks for the token.
3. Under **Public hostnames** (also called published application routes), add your domain with service **HTTP** and URL **`web:80`**.

WebSockets work through it without any more setup.

```bash
deploy/tunnel.sh check        # is it connected, and does the site answer through it?
deploy/tunnel.sh on [token]   # add it on an installed machine
deploy/tunnel.sh off          # stop it
```

**The tunnel carries only the website.** Calls still need their ports to reach the machine directly; if that isn't possible, use a [LiveKit elsewhere](voice.md#a-livekit-elsewhere). TURN on port 443 can't go through it either.

## A proxy in front

Something else you run ends HTTPS and forwards plain HTTP to a port on this machine, 8080 by default: a reverse proxy you already have, Tailscale Funnel, a `cloudflared` you run yourself, or a platform's own proxy as on Coolify and Dokploy. Setup asks for the port (`--http-port`) and whether that proxy is on this machine (`--proxy here`, so the port listens on 127.0.0.1 only) or elsewhere on your network.

The proxy must:

- **pass WebSocket upgrades** for `/socket.io/` and `/livekit`, or live updates and calls won't connect;
- **take bodies as large as Slandr does**: 11 MB for pictures (avatars, icons, banners, GIFs), 101 MB for files in messages and for a public server's tour video (`/api/servers/<id>/tour`, which can take up to five minutes to answer while the video is got ready), and up to 4,100 MB on `/api/server-imports` for a server archive brought from Discord. With a smaller limit, people see "That file is too large" for files well under Slandr's;
- **pass `Range` on to `/media/tours/`** and leave its answers out of any cache it keeps, so a tour video plays from where someone skips to;
- send `X-Forwarded-Proto: https`, which is how nginx knows the visitor used https and adds HSTS;
- if it keeps copies of `/media/` (pictures and sounds), **keep them no longer than Slandr says** (10 minutes, `s-maxage=600`, since 0.10.0): a cache that keeps them longer keeps removed ones showing that long ([When a removed picture stops showing](../admins/storage.md#when-a-removed-picture-stops-showing));
- send the visitor's address in `X-Forwarded-For`, so rate limits count each person rather than the proxy. Slandr's nginx believes that header only from the addresses in `REAL_IP_FROM` (0.10.0 and later; below).

### Whom nginx believes (`REAL_IP_FROM`)

Slandr counts its per-address limits (signing in, what's asked signed out, live connections) by the visitor's address, which nginx takes from `X-Forwarded-For` only when the connection comes from an address in `REAL_IP_FROM`. From anywhere else the header is ignored and the connection counts as its own address.

- **Caddy or a tunnel:** setup and every start (`deploy/update.sh`, `deploy/tunnel.sh on` and `off`) write the range Docker gave Slandr's network, less its gateway: Caddy and the tunnel are on that network, and the gateway is how the machine itself arrives (a program on it, through the web container's port). Docker can give the network another range when it's made again; the next start writes the new one and starts the web container again.
- **A proxy on this machine (`--proxy here`):** the network's gateway alone, which is how that proxy arrives.
- **A proxy elsewhere (`--proxy elsewhere`):** the address it connects from, which setup asks for (`--proxy-from`, `SLANDR_PROXY_FROM`). Addresses and ranges, separated by spaces: `192.168.1.5`, `10.0.0.0/24`, `fd00::5`; `!address` leaves one address out of a range. Not given, it stays empty.
- **Empty** (a one-click template, a platform's own proxy, an instance set up before 0.10.0 with a proxy elsewhere): any private address (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7 and the machine itself), as before. `deploy/slandr doctor` says so for a proxy elsewhere.

Anything else stops the web container with a message saying what's wrong (`deploy/slandr logs web`), as does an address left out twice, or a list whose `!address` leaves nothing (`1.2.3.4/32 !1.2.3.4`: nobody would be believed). After changing it: `deploy/update.sh --no-pull`.

Measured on a Caddy install, with the per-address limit set to 20 a minute: from the machine itself through the web container's port, 40 requests each with its own made-up `X-Forwarded-For` were all answered before 0.10.0 and 20 of them after (the rest 429), and 30 sign-ins the same way went on failing as wrong passwords before and were refused after the 10th. Through Caddy, two visitors each counted as themselves, and one visitor's made-up headers were ignored, before and after. Behind nginx, the server believes `X-Forwarded-For` only from the web container itself (from 0.10.0: `TRUST_PROXY: web` in `deploy/compose.yml` and the templates, a name it looks up again when the web container is made again with another address), and takes the last address in it, the one nginx saw. So a program on the machine that goes past nginx to the server's own port, or another container on Slandr's network, counts as its own address whatever it sends. Measured on the base template on one machine: 30 sign-ins from the machine straight to the server's port, each with its own made-up `X-Forwarded-For` and `X-Real-IP`, were all answered as wrong passwords before and refused after the 10th after, and the same from another container on Slandr's network; a session signed in that way kept the made-up `X-Real-IP` before and the machine's own address on Docker's network after. Through the web container, nothing changed: two visitors behind a proxy on the machine each kept their own address, and live connections from 200 visitors were all let through again at once after the web container was made again with a new address (with the address written as a fixed list instead of the name, 80 of those 200 were refused). The video meter, and a program beside Slandr on its network that goes to the server directly (a bot, say), send no such header and count as themselves, as before.

`deploy/slandr doctor` says when `REAL_IP_FROM` isn't what this machine's way in needs, and when nginx counted Caddy's or the tunnel's own address as a visitor's since it last started (every visitor would then share one address's limits).

`PUBLIC_URL` in `deploy/.env` must be exactly the `https://` address people open, with no slash at the end.

Voice is off by default behind a proxy, since the voice ports must still reach the machine itself. Turn it on with `deploy/voice.sh on` when they do, or use a [LiveKit elsewhere](voice.md#a-livekit-elsewhere).

`deploy/slandr doctor` checks the web container's own port in this mode, and warns about the address in front rather than failing on it.

## Changing it later

The way HTTPS works is set in `deploy/.env`. [Moving to another machine](moving.md#if-https-works-differently-there) lists the settings for each of the three; the tunnel can also be added or removed with `deploy/tunnel.sh on` and `off`.
