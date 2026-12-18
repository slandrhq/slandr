# Sign-in

**Control panel → Sign-in** sets how people sign in. Email and password is always on. You can add:

- **Google, Discord and GitHub**
- **Your own sign-in service**, anything that speaks OpenID Connect: Authentik, Keycloak, Authelia, Zitadel…

Nothing is on until you set it up.

## Setting one up

Each provider needs an app (an "OAuth client") made at the provider:

| Provider | Where to make the app |
|---|---|
| **Google** | Google Cloud console → APIs & Services → Credentials → Create credentials → OAuth client ID (a web application). Google asks for a consent screen first. |
| **Discord** | Discord Developer Portal → Applications → New application → OAuth2 |
| **GitHub** | GitHub → Settings → Developer settings → OAuth Apps → New OAuth App |
| **OpenID Connect** | In your sign-in service, a new application: a confidential client, with a secret |

1. On the Sign-in page, choose **Set up** next to the provider, or **Add a provider** for OpenID Connect.
2. **Copy** the redirect address and paste it into the app at the provider.
3. Copy the app's **client ID** and **client secret** back.
4. For OpenID Connect, also give it a **name for its button** ("Continue with Authentik") and its **issuer address**. Slandr reads the rest from the issuer's `/.well-known/openid-configuration`, and checks that it answers before saving. The name can't change later.
5. Choose **Turn on and restart**.

The redirect addresses look like `https://<your domain>/api/auth/callback/google` (or `discord`, `github`), and `https://<your domain>/api/auth/callback/<name>` for your own service (the Sign-in page shows the exact address; the older `…/api/auth/oauth2/callback/<name>` from before 0.9.1 still works). If your instance moves to a new domain, change them at the providers too.

**On the open internet (0.10.0 and later).** An OpenID Connect issuer must be on the open internet: its address, each redirect on the way to its `/.well-known/openid-configuration`, and each address that names (where people are sent to sign in, the token, user info and keys addresses). One on this machine or a private network is refused before anything is sent to it: "login.campus.internal is on a private network. To use a sign-in provider on your own network, add its name to OIDC_PRIVATE_ISSUERS in deploy/.env." That is a setting for whoever runs the machine, not one in the Control panel, so the Sign-in page can't be used to see what services on the machine's network answer. A provider saved before 0.10.0 keeps working; it is checked when it's next saved, so list a private issuer before you edit it. See [Setting up](../self-hosting/setup.md#a-sign-in-service-on-your-own-network).

The check is made when a provider is saved. The requests Slandr makes while someone signs in (the token and user info, the keys) read the issuer's settings and look the names up again then, so an issuer whose name later leads somewhere else, or whose settings later name other addresses, is followed there.

The client secret is stored encrypted and never shown again. To replace it, type a new one. Changing an OpenID Connect provider's issuer address asks for the secret again: a saved secret is only ever sent to the issuer it was saved for.

What a provider gives back when someone signs in through it is stored encrypted too, with the instance's secret: the keys it hands over, and (from 0.9.19) the ID token Google and OpenID Connect providers send, which carries the person's email and name. Slandr reads the ID token only when that person signs out: an OpenID Connect provider with a sign-out page of its own gets it back, so it signs them out there too without asking. ID tokens kept before 0.9.19 are encrypted as the server starts.

A connected account belongs to the issuer it was connected through. Changing an OpenID Connect provider's issuer address **disconnects everyone who connected it**: the dialog says how many before you save, and how many of them sign in only that way (they'll need a reset link). Each of them gets a notice and can connect it again from Security. Otherwise the new address could sign in as any of them, since a provider says who someone is by an id of its own. The same goes for removing a provider and adding one with the same name at another address: removed, its connections are kept for if it comes back at the same address, and dropped if it comes back anywhere else. The Audit log records each time. The same issuer written with or without a slash at its end is the same issuer.

The Discord application can carry the bot that imports a server from Discord too (**Create a server → Import from Discord**): a server owner adds a Bot to it in the Developer Portal and uses its token there. See [Moving from Discord](../moderators/moving-from-discord.md).

## Saving restarts Slandr

Sign-in is set up when the server starts, so saving a provider restarts Slandr. Everyone's page reconnects within a few seconds, and calls keep going. The Sign-in page says when Slandr is back.

If it doesn't come back, start it again from the server's console:

```sh
docker compose -f deploy/compose.yml up -d
```

## Turning one off or removing it

Each provider shows how many people have connected it, and how many sign in **only** that way.

- **Turned on** (in **Edit**) hides or shows its button. Connected accounts are kept for when it's back.
- **Remove…** takes it away. The connections are kept in case you add it back under the same name.

Either way, people who sign in only that way can't sign in until it's back or they reset their password.

## Wrong passwords

From 0.10.0 wrong passwords at sign-in are counted for each account's email: 10 from one address, and 50 from all addresses together, in 15 minutes; past either, the next is refused until 15 minutes after the last. **Limit wrong passwords for each account from all addresses**, under Email and password, turns the count of 50 off or on again (on to begin with), from the next sign-in, and the change goes in the audit log.

- **On:** many guesses at one account from many addresses are refused, and a browser where its owner has used their password still gets in while someone else keeps the count full (a passkey or another sign-in service too).
- **Off:** guesses from many addresses can't lock an account's sign-in, but those guesses aren't capped for each account. Each address still stops after 10 for one account, so someone sharing the owner's address (a campus, an office) can still hold that account's sign-in from there for 15 minutes.

Only those who can manage access (Access, Sign-in) see or change it.

## What people can do

- **Sign-up still follows Access.** While registration is invite-only, a new account through a provider needs an invite too.
- **Accounts never join up on their own.** Someone whose email already has an account is asked to sign in with their password to connect the provider.
- Each person connects and disconnects providers, and sets a password, in **Security**. See [Signing in with other accounts](../using-slandr/other-accounts.md).
