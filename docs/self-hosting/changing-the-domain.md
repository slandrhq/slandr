# Changing the domain

The domain is kept on the machine, in `deploy/.env`, on purpose: a mistake there takes down the page that would fix it. There's one exception, the first move from the DigitalOcean 1-Click image's temporary address, which the Creator does from the app.

## From the temporary address, in the app

A Droplet made from the [1-Click image](one-click.md#the-digitalocean-1-click) starts on `https://<its IP>.sslip.io`. To move it to your own domain:

1. At your DNS provider, point your domain's **A** record at the Droplet's address, and `turn.<your domain>`'s too, for calls through strict networks. With Cloudflare, DNS only. Remove any AAAA record unless it's the machine's own IPv6 address.
2. In Slandr, open **Control panel → Health → Use your own domain**, enter the domain and choose **Check DNS**. **Move** waits until it points here.
3. Choose **Move**, and confirm with your password.

Slandr restarts on the new address and gets a certificate for it. If the new address doesn't answer over HTTPS within 5 minutes, it goes back to the temporary one by itself and says why; most often, ports 80 and 443 aren't open to the internet. Once moved, the temporary address forwards visitors and old links to the new one.

It needs the host helper, which the image installs. Every step, what doesn't come along and what to do if it's stuck: [Use your own domain](../admins/health.md#use-your-own-domain).

## On the machine

For every other change of address, including a second move after the one above:

1. **Point the new name at the machine** first, and `turn.<new domain>` too if you use TURN ([A domain and DNS](domain-and-dns.md)). Check it with `dig +short new.example.com`, or `getent hosts new.example.com` on Debian, which has no `dig`.
2. **Take a backup:** `deploy/backup.sh`. It holds `deploy/.env` as it was, so there's no need for a copy of your own. If you keep one anyway, keep it outside `deploy/`: a copy there, `deploy/.env.before-move` say, is kept out of the images' build since 0.9.18, but not by older releases.
3. **Edit `deploy/.env`:**
   - `PUBLIC_URL=https://new.example.com`, exactly the address people will open, with no slash at the end;
   - with Caddy, `DOMAIN=new.example.com`;
   - with TURN on (`grep ^TURN= deploy/.env` says `TURN=true`; setup turns it on by itself when `turn.<domain>` points here), `TURN_DOMAIN=turn.new.example.com`;
   - with Caddy, add a line `MOVED_FROM=old.example.com` if you'd like the old address to forward to the new one while its DNS still points here. Setup doesn't write that line, so add it rather than look for it. It holds one address, so it replaces the temporary one a 1-Click move left there. The old address then answers with a permanent redirect that keeps the path and the query.
4. **Apply it:** `deploy/update.sh --no-pull`. Caddy gets a certificate for the new name within a minute or so of it pointing here.
5. **Check it:** `deploy/slandr doctor`, and `deploy/voice.sh check` with TURN on.

Behind a **Cloudflare Tunnel**, change the public hostname in the tunnel's settings in Cloudflare as well as `PUBLIC_URL`. Behind **your own proxy**, change it there.

## What doesn't come along

A session, a passkey and a push subscription each belong to the address they were made at. At the new address:

- **everyone signs in again**;
- **passkeys** made at the old address don't work: sign in with a password or email, then add them again in **Settings → Security**;
- **notifications** on phones and in browsers need turning on again;
- **the desktop app** needs the new address added as an instance;
- **sign-in providers** need the new redirect addresses: change them at Google, Discord, GitHub or your own service, as [Sign-in](../admins/sign-in.md) shows them.

With a [LiveKit elsewhere](voice.md#a-livekit-elsewhere), point its webhooks at the new address too: `https://new.example.com/api/voice/webhook`.
