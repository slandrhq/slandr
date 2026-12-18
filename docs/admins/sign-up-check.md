# The sign-up check

**Control panel → Access → Sign-up check** (0.10.0 and later), right after **Open registration**: **Off** or **Built in**. hCaptcha isn't offered in 0.10.0 ([below](#hcaptcha)). Whoever holds **Manage access** changes it; it saves as it's chosen, other open tabs see the change, and the Audit log keeps it.

## What it asks, and what skips it

With **Built in** chosen, these ask the person's device to do a moment of work first:

- creating an account with an email and password: with Open registration, or with any invite (an instance invite, a server's invite, a group invite, a host invite, a Join link);
- **Forgot password**, by email or, with email off, to the Admins.

These never ask it: signing in, signing up with Google, Discord, GitHub or this instance's own sign-in (OpenID Connect), first-run setup (its setup code is its check), bots, webhooks and demo accounts.

## Built in

The instance hands out a puzzle (ALTCHA's proof of work: find the number whose SHA-256, with a random salt, matches) and the page solves it on the device, from the moment someone first clicks or tabs into the form, so it's nearly always done before they've finished typing. Nothing loads from any other company: it runs on this instance.

People see one quiet line under the last field: "Making sure you're a person…", then "Done. You're a person." There's nothing to press. **Create account** pressed early says "Creating account…" and sends by itself once it's done. If the puzzle can't be had, or the answer is refused twice in a row, the line says "That check didn't work." with **Try again**. A screen reader hears the line once as it starts and once as it's done, and a failure at once.

**A new instance** has it on from first-run setup (the setup's last step says so). **An instance set up before 0.10.0** keeps it Off until you choose Built in. While it's Off, Open registration's warning says so, in warning ink with Open registration on and muted with it off (invite sign-ups are asked too, but a stranger needs an invite first).

## What it costs

Measured in this release's web client, on a desktop computer, from the first click into the form to "Done" (20 tries each, the middle and the slowest in twenty):

| | Middle | 95th percentile |
|---|---|---|
| Chromium | 104 ms | 190 ms |
| Firefox | 131 ms | 233 ms |
| WebKit (Safari's engine) | 93 ms | 135 ms |
| Chromium slowed six times, one thread, no workers | 1.16 s | 2.29 s |

A browser that won't start workers solves it on the page itself, more slowly (310 and 651 ms in Chromium). It works on a plain-http address too, such as a campus network's own. Phones weren't measured for this page.

It's a cost, not a wall. A script that solves the puzzle pays a few dozen milliseconds of one core for each answer; what the check stops is a script that doesn't solve at all. Each answer works once and for 10 minutes. The limits on each address, invites' uses and email confirmation are what hold back someone who solves. See [Troubleshooting](../self-hosting/troubleshooting.md#behind-a-proxy-you-run) for a campus behind one address, and [group invites](invites.md#group-invites) for a lecture signing up at once.

## Older apps and pages

A page or an app older than the check sends no answer. Its sign-up is refused with: "This page is older than the server, so it can't do the sign-up check. Close it and open it again (or choose Reload on the update notice); in the desktop app, choose Quit Slandr on its tray icon and open it again to update. Then try again." The 0.9.21 desktop app shows that on its sign-up forms; its **Forgot password** says only "Something went wrong" until it updates. The desktop app installs an update it has already downloaded as it quits (it looks for one 10 seconds after it starts). Signing in is never affected.

A 0.10.0 app signing up on an older instance, or on one with the check Off, asks nothing.

## What it means for privacy

Nothing leaves the instance and nothing is loaded from elsewhere. The puzzle carries its own signature and end, so nothing is stored when one is handed out. An answer that's been used is kept in Redis, by the puzzle's signature, until the puzzle would have expired plus a minute (at most 11 minutes), so it can't be used twice; it names nobody.

## hCaptcha

**hCaptcha isn't offered in 0.10.0.** Tried with real hCaptcha keys before the release, its challenge couldn't load inside the sandboxed page Slandr runs it in, in Chromium and Firefox (the engines tried), so no sign-up passed there (hCaptcha's test keys never load that part, which is why the tests passed). It's planned to come back in a later release, once it passes a check with real keys. Until then:

- **Access** offers Off and Built in only.
- **`SIGN_UP_CHECK_PROVIDER=hcaptcha`** in `deploy/.env` is accepted and changes nothing: the server and the web container each say once at start that it's ignored in this version, and the web container's security policy is exactly what it is without the line (no `/sign-up-check.html`). Any other value still stops the server and the web container at start, with a message. **Cloudflare Turnstile isn't offered** either: in the 0.10.0 trial it didn't run in a sandboxed frame at all.
- **An instance that chose hCaptcha** on a pre-release build asks **Built in** (never Off), and Access says "Using the built-in check: hCaptcha isn't available in this version of Slandr. Its keys are kept." Its keys stay saved, unused.
- **The desktop app** never lets hCaptcha's script run, whatever an instance's answer names.
