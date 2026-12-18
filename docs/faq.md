# Questions people ask

The first half is for deciding whether to try Slandr, the second for running it. Each answer is short and links the page that says more. Not answered here? [Getting help](help.md) says where to ask.

## Before you try

### What is Slandr, and is it free?

Slandr is chat you host yourself: servers with text, voice and video channels, forums, stages and pages, and direct messages and group DMs, on a machine you run. It's free software under the GNU Affero General Public License, version 3 only, so you can use it, study it, change it and share it. If you run a changed version for other people, you offer them its source too. [Self-hosting](self-hosting/index.md) is where to start.

### What does it need to run on?

A small VPS from any provider, running Debian or Ubuntu, on x86 or ARM: 2 GB of memory is enough for chat, 4 GB if you'll use voice a lot, with one or two cores and 25 GB of disk or more. At home, a Raspberry Pi 5 is the smallest machine the guide covers; the 8 GB one is the one that's been tested, and it isn't required. A VPS is still the easier start, since at home your connection and your router are what get in the way. [Requirements and sizing](self-hosting/requirements.md#the-machine) has the rest.

### Can I bring my Discord server?

Its structure, yes: categories, channels with forums and stages among them, roles, emoji, the soundboard's sounds and the events still to come, in an evening. Your members come over by signing in with Discord, and their roles follow them. Its messages stay on Discord: whether a history import can be offered is a question for a lawyer, and nothing of the kind is built until it's answered. [Moving from Discord](moderators/moving-from-discord.md) says what comes and what stays behind.

### Is there an app for phones, and for computers?

On a phone, Slandr installs from the browser onto the home screen and gets notifications while it's closed; on an iPhone or iPad, install it from Safari. On Windows and Linux there's also a desktop app, downloaded from [slandr.dev](https://slandr.dev), with push to talk while a game has focus, calls that go on with the window closed, and all your instances in one window. There's no Mac version yet, and no date for one: on a Mac, install Slandr from the browser. [The app and push notifications](using-slandr/the-app.md) shows how.

### Does Slandr ever see my community, or call home?

No. Your instance sends nothing to Slandr's developers or to Candr Software: no usage counts, no error reports, no check-ins. Besides installing and updating, it reaches out for these: Let's Encrypt, for the certificate and its renewals; the sites behind links people post, for link previews, which are on at first and an Admin can turn off; the browsers' push services, for notifications; a public STUN server as voice starts, and an address service at setup and in `deploy/slandr doctor`, each to learn the machine's own public address; GitHub's list of releases once a day if an Admin turns on **Check for a newer Slandr**, which is off until someone does; and services you set up yourself, such as your mail provider, a sign-in provider, Klipy, or a bot of your own, which reaches whatever its program does. The one exception is on people's own computers: the desktop app looks for its updates at slandr.dev and downloads them from Slandr's releases on GitHub, with no sign-in. [What the machine reaches out to](self-hosting/requirements.md#what-the-machine-reaches-out-to) lists every address.

### Who moderates?

You do, with the people you choose. Each server's owner and moderators have reports, timeouts, bans, and **Server settings → Safety**: filters, link rules, spam limits, a wait for new members, and a lockdown when a raid comes. An instance's Admins have **Control panel → Safety** for every server at once, and Slandr's developers can't see or moderate anything on an instance they don't run. [Safety](moderators/safety.md) goes through each tool.

### Does it ask my members for ID?

No. Slandr never asks for ID or a face scan. A server can mark a channel 18 and over, and each person is asked once whether they're 18 or older; the instance keeps the answer and its date, and nothing else. [Age-restricted channels](moderators/age-restricted-channels.md) says what the mark does.

### Is it encrypted?

Not end to end in 1.0.0: messages, files and calls are stored and passed on by your instance, readable by it. Earlier versions could encrypt direct messages and group DMs, one conversation at a time (an **Experimental** feature); encrypted messages aren't in 1.0.0 and come back in a later version. [Encrypted direct messages](using-slandr/encrypted-messages.md) says what happens to conversations encrypted before.

### Where can I try it?

By running your own: the quick path takes a VPS, a domain and one command, and took 15 to 20 minutes on the 2-core machines it was tried on, when it still built Slandr's images there (it downloads them now). Once it runs, `deploy/slandr showcase` builds Slandr Tour, a server with posts, events and demo accounts to look around in. Slandr's own community on slandr.app opens to the public later, and a demo in the browser is planned. [The quick path](self-hosting/quick-path.md) starts it.

### How is Slandr paid for?

Today it isn't: one person makes it. From 2027, Slandr Enterprise is to pay for it: a paid edition for organizations and universities, sold by Candr Software. It will add what organizations need on top of Slandr, such as single sign-on with SAML and SCIM, and exporting and keeping the audit log; nothing in Slandr is ever moved into it. Slandr itself stays free, under the same license for everyone. [Getting help](help.md#slandr-enterprise-customers) says what its customers get.

## Running it

Each answer links the section of the self-hosting guide that says more. When you ask for help, bring the support report: **Control panel → Health → Save a support report** in the app, or `deploy/slandr report` on the machine. Nothing is sent anywhere; read it before you share it.

### Calls connect, but nobody hears anyone

Usually UDP 7882 is blocked by a firewall or forwarded to the wrong machine; TCP 7881 needs to reach LiveKit too. Run `deploy/voice.sh check` on the machine, then **Control panel → Health → Voice from this browser**, from a browser and again from a phone on mobile data. If calls work at home and not at school or work, that network blocks them: turn on TURN on port 443. [Troubleshooting: Calls](self-hosting/troubleshooting.md#calls) has each case.

### Reset links and other emails never arrive

Send a test to yourself from **Control panel → Email** (**Send test email**). If it doesn't arrive within a few minutes, look in spam, then at your mail provider's dashboard, which says what happened to it. Mail that lands in spam is usually missing the provider's DNS records, and many VPS providers block port 25, so use 587 or 465. [Email](self-hosting/email.md#send-a-test) has the records and the ports.

### The certificate doesn't arrive, or the site says 502

With Caddy, the certificate comes once `dig +short your.domain` shows the machine's public address and ports 80 and 443 reach it; `deploy/slandr logs caddy` says what Let's Encrypt saw, and too many failed tries wait an hour. With Cloudflare, the name must be DNS only, the grey cloud. A 502 means the server isn't up yet or has stopped: `deploy/slandr status` and `deploy/slandr logs server` say why, a failed migration among the reasons. [Troubleshooting](self-hosting/troubleshooting.md#the-certificate-doesnt-arrive) has both, one after the other.

### Uploads fail

Under 1 GB of free disk, every upload is refused with "This instance is out of room; its admins have been told.", while reading and posting text go on. A file larger than **Control panel → Messages → Largest file people can attach** is refused too. **Control panel → Storage** shows what fills the disk and cleans up old files. [Running out of room](self-hosting/troubleshooting.md#running-out-of-room) says what fills it and where the limits are.

### The disk is full

What fills a disk, usually in this order: files people upload, backups kept on the same disk, data downloads and server archives while they're made, and the database. `df -h` shows what's left, and **Control panel → Storage** shows what's taking it and cleans up old files. With a copy of the backups off the machine, keeping only a few on it loses nothing. [Running out of room](self-hosting/troubleshooting.md#running-out-of-room) goes through each.

### An update stopped

An update says what stopped it and what to do. When the new version won't start and the database didn't change, it goes back to the version before by itself. When the database did change, it leaves things as they are and prints the commands for going back, with the backup it made just before. [When the new version won't start](self-hosting/updates.md#when-the-new-version-wont-start) says which is which.

### Backups, and moving to another machine

`deploy/slandr backup` makes one now, the backup service makes one every night unless you said no at setup, and a copy off the machine keeps them when the machine is gone. Moving is a backup on the old machine and a restore on the new one, the same steps to a bigger VPS, from a Pi to a VPS, or back. [Moving to another machine](self-hosting/moving.md) has the steps.

### A Raspberry Pi runs out of memory

The Pi's kernel ships with memory limits off, so Docker ignores Slandr's limit on each container and one busy container can starve the others. Turn them on with two settings on the kernel command line and reboot; `docker info | grep -i warning` should then say nothing about memory. A swap file helps too, and `deploy/slandr doctor` says when a container was stopped for using too much. [A Raspberry Pi](self-hosting/raspberry-pi.md#preparing-it) has the command.

### Locked out of the Control panel

On the machine, `deploy/slandr reset-link you@example.com` prints a one-time password reset link, good for an hour, for any account, the Creator's included. If the Control panel asks you to set a password first, your account has none, since it signs in through a provider: set one in **Security**. Someone else who can't sign in gets a reset link, or their 2FA turned off, from an Admin ranked above them in **Control panel → Users**. [Troubleshooting: Locked out](self-hosting/troubleshooting.md#locked-out) has the commands.
