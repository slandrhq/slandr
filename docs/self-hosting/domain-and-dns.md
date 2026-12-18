# A domain and DNS

People open Slandr at an address of yours, like `chat.example.com`. A whole domain or a subdomain both work. Slandr's sign-ins only work over HTTPS, so the address needs a certificate, which Caddy gets for you once the name points at the machine.

## The records

At your domain's DNS provider, add:

| Record | Name | Points at |
|---|---|---|
| **A** | your domain, for example `chat` | the machine's public IPv4 address |
| **AAAA** | the same name | the machine's IPv6 address, if it has one |
| **A** | `turn.chat`, for calls through strict networks | the same IPv4 address |

**Add the AAAA record if you can.** Phone carriers put thousands of people behind one IPv4 address, so over IPv4 they share the limits counted per address (signing in, opening the app signed out, live connections); over IPv6 each phone has its own. What people do signed in counts for each account either way. Docker 28, Slandr's floor, gives Slandr's network an IPv6 range. After a visit over IPv6, `docker compose -f deploy/compose.yml logs web | grep -m1 ':.*:'` shows nginx logging the visitor's real address. Don't add an AAAA record that isn't the machine's own address.

**The `turn` name** is for [TURN on port 443](voice.md#calls-through-strict-networks-turn-on-port-443): calls from school, office and hotel networks that block everything but ordinary HTTPS. It's a second name for the same machine, so Caddy can tell those calls apart from the website on the same port. `setup.sh` turns TURN on by itself when the name already points at the machine, so add it before you run setup.

**With Cloudflare,** the `turn` name must be **DNS only**, the grey cloud: Cloudflare's proxy carries only websites, so a proxied name can't carry calls. With Caddy on the machine, the simplest is DNS only for your domain too, so it points straight at the machine as setup and `deploy/slandr doctor` expect. Behind a [Cloudflare Tunnel](https.md#a-cloudflare-tunnel-here) it's the other way: the tunnel makes your domain's record for you.

## Checking it

```bash
dig +short chat.example.com
```

should print the machine's address. Debian's image has no `dig`: install it with `sudo apt install -y bind9-dnsutils`, or use `getent hosts chat.example.com`, which every machine has. A new record can take a few minutes to be seen everywhere. `setup.sh` checks it too, and says when the name points elsewhere: behind a tunnel or a proxy that's fine, but for Caddy it must point at the machine.

## At home

A home connection's address can change. If you forward ports to a machine at home, set up a dynamic DNS updater; most DNS providers and routers offer one. A [Cloudflare Tunnel](https.md#a-cloudflare-tunnel-here) doesn't need one, and doesn't show your home address either. See [A home machine behind a router](home-machine.md).

## Without a domain yet

Use the machine's IPv4 address with dashes, at sslip.io: for `203.0.113.7`, the domain `203-0-113-7.sslip.io`. sslip.io answers every such name with the address in it, so Caddy gets a real certificate for it, and `turn.203-0-113-7.sslip.io` points at the machine too, so TURN on port 443 is turned on and can be tested. Give it to the [quick path](quick-path.md#no-domain-yet) or `setup.sh` as the domain. A bare IP address won't do: Caddy can't get a certificate for one, and Slandr's sign-ins need HTTPS.

The DigitalOcean 1-Click image starts on such an address by itself, until your domain points at it; then the Creator moves it from the Control panel. Anywhere else, move on the machine. See [Changing the domain](changing-the-domain.md).

## Later

The domain is in `deploy/.env` and in the redirect addresses you gave sign-in providers. To move to another one, see [Changing the domain](changing-the-domain.md).
