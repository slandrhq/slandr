# Safety

**Control panel → Safety** has what protects every server on your instance at once: filters that read all of them, the ready-made lists a filter can start from, a list of known scam sites, and whether an image scanner is installed.

**Who can:** the Creator, and anyone whose role has **Manage safety**. Admins hold it.

## Filters for every server

These are filters like [a server's own](../moderators/safety.md#filters): words and phrases, dressed-up spellings, allowed phrases, and one answer for what they catch. They differ in where they apply:

- They read **every server**, and every name: nicknames, profiles, event and sound names, and an account's own name and About.
- They skip nobody, and a server can't change them or switch them off.
- A server's moderators see that a filter of yours applies, how many words it has and what it does. They don't see the words. Someone whose message is refused is told the instance doesn't allow a word in it, not which.
- They don't read direct messages.

With **Hold it for a moderator**, the message waits for the moderators of the server it was sent in. Admins don't review servers' messages.

An instance keeps 25 of these filters.

## Ready-made lists

Lists come with each release of Slandr, as files beside the app. Nothing is fetched while your instance runs. Each list says where its words come from and under what licence.

- **Scam phrases:** written by the Slandr project.
- **Slurs, English:** from a public list. A release's image fetches it when it is built, from a fixed version of its source, and checks it is the file that was read when it was chosen. The Slandr repository itself carries no such list.

**Use it…** makes a filter from a list, as a copy: change it as you like. A server's moderators can start a filter of their own from any list too.

When a later release brings a newer list, **See what changed** shows the words the list has that your filter doesn't. Nothing is added until you say so, and the words you added or took out yourself stay as they are.

A server started from source gets the list files with `node apps/server/scripts/fetch-lists.mjs`.

## Filters as a file

- **Export** downloads your instance's filters as one file: each filter's words, its allowed phrases and what it does. It carries no channels, roles or people.
- **Import…** takes a file exported from Slandr, here or on another instance, or a plain list with one word or phrase to a line. You're shown what the file holds first. For a filter whose name you already have, choose whether to add its new words to yours, make a second filter, or leave it out.

## Scam sites

Slandr ships no list of sites. To keep one:

1. Put the address of a public list in the box. A list is plain text with one site to a line; a hosts file works too. Read its licence before you name it.
2. Turn **Scam sites** on, or choose **Fetch now**.

The instance fetches the list at once and then once a day. If a fetch fails, yesterday's list stays in use and the page says what went wrong. The address must be `https` and on the open internet.

**Own additions** keeps two lists of your own: sites also treated as scam sites, and sites never blocked whatever the list says.

Each server chooses whether its links are checked against the list (**Server settings → Safety → Links**). Where one does, a link to a listed site is refused and reported, whoever posts it.

## Image scanning

Slandr ships no image scanner. This section says whether one is installed.

A scanner is a plugin: code named in `SLANDR_PLUGINS` (`SLANDR_MODULES` before 0.9.21) that the server loads when it starts. In its `register`, a plugin calls `ctx.images.scan(…)` with a function that is shown each picture uploaded to a server channel before it can be posted, and answers:

- `'pass'`: as if no scanner were there
- `'hold'`: the message that carries the picture waits for a moderator, like one a filter holds
- `'refuse'`: the upload is turned away

A video (since 0.9.18) is shown to a scanner by its cover frame alone: one picture, WebP, marked `videoCover`. **The rest of a video isn't scanned**: what it plays beyond that frame is up to the server's moderators and reports, and this section of **Control panel → Safety** says so. A scanner that holds or refuses the cover holds or refuses the video.

Pictures in encrypted conversations are never shown to a scanner: the server has them only as the devices sealed them. A scanner that fails is passed over, and the picture goes through.

## Deactivated for abuse

From 0.9.18, **Control panel → Users → Deactivate account…** has **For abuse: keep them from signing up again**, with an optional reason only Admins see. It takes **Manage users**, as deactivating does. Before the account is signed out, the instance keeps what it already holds about it, each as a one-way code (an HMAC made with the instance's secret) that can be compared, not read back without the instance's secret key (whoever holds both the database and that key could test guesses against them: a network address is easy to guess that way, an email address only if they already suspect whose it is):

- its **email address**, read as one mailbox (capitals, a `+tag` and, for Gmail, dots don't make it another one), only if it was confirmed: an unconfirmed address could belong to someone else, who would be locked out
- its **sign-in accounts** (Discord, Google, GitHub, or your own OpenID Connect provider)
- its **devices**: the random mark the app keeps on each device, in the browser and in the desktop app's keychain

Network addresses aren't kept for this: they would refuse or flag too many people who only share a network.

Then:

- **Signing up again** with that email address, however it's dressed up, or through one of those sign-in accounts, is refused. So is changing another account's email to it, or connecting one of those sign-in accounts to another account.
- **The deactivated account changes nothing of itself** (from 0.10.0, for any deactivated account): signed in again, it can't rename itself, change its email, connect a sign-in account or disconnect one, add or change a passkey, or turn 2FA on or off, so what the ban kept still covers every way into it, and a change-of-email link mailed before the deactivation no longer works. It can still change its password, sign out and delete itself. Nor does it join a server through **Find my communities from Discord**, or get roles from Discord, while an Admin's deactivation stands, as with an invite.
- **Another account signed in on one of its devices is flagged**, not refused (a family computer looks the same): one already signed in on it when you deactivate, or one that signs in later. **Control panel → Reports → Flagged** lists it, with who it may be, when and by whom that account was deactivated, and the reason, and counts it beside **Reports**. The Users page marks it **Flagged**. **Deactivate…** deactivates the new account (for abuse too, if you like), which answers its flags; **Not them** puts the flag away for good for that pair. From 0.10.0 **Not them** counts as lifting the ban for that account, so it follows the rule below.

It lasts until an Admin restores the account: **Restore account** lifts all of it, and what was kept goes, with the flags it raised.

If an account deactivated for abuse is ever deleted, its instance ban stays, with the name it had, and keeps refusing that email and those sign-in accounts and flagging those devices. **Reports → Flagged → Deleted accounts kept for abuse** lists them, with **Remove** (recorded in the Audit log).

**Reviewed every year** (0.9.21). Twelve months after an account was deactivated for abuse, or its ban was last kept, the ban is **up for review** at the top of **Reports → Flagged**, counted on the tab and beside **Reports**: a deactivated account's, and a deleted one's. **Keep…** asks why it stays, written beside the ban with your name, and it comes up again a year later. **Lift the ban** deletes what it keeps and its flags; the account stays deactivated (restoring it is still **Users → Restore**, which lifts the ban too). From 0.10.0 ending the instance's ban follows two rank rules: the account's and the ban maker's. Lifting it, **Restore account**, **Not them** and **Remove** are for whoever may manage the account (an account ranked below you) and made the ban, or ranks above whoever did; the Creator may always, and so may anyone when the account that made the ban is gone. A ban the Creator made only the Creator ends. A deleted account's ban, which has no account to rank, goes by its maker alone. On **Reports → Flagged**, where you can't, the button is greyed out with the reason under it ("Only for bans made by someone whose role is below yours."); **Restore account** on such an account says the same and is refused whole: it stays deactivated and banned. Nobody reviewing it within 30 days deletes what it keeps all the same, so the email and sign-in accounts can sign up again and the devices stop flagging; a deleted account's goes entirely. Each is in the Audit log.

It can't stop someone with a new device, a new network and a new email. It raises the cost of coming back; it isn't a wall. Servers do the same for their own bans: see [Someone banned coming back](../moderators/bans.md#someone-banned-coming-back).

Changing `BETTER_AUTH_SECRET` by hand makes everything kept this way (and by servers' bans) match nothing again. Changed with `deploy/slandr rotate-secret` (0.10.0), what was kept still matches while the old secret is listed in `BETTER_AUTH_PREVIOUS_SECRETS`, and matches nothing after `rotate-secret --finish`: a device noticed on a session since the rotation is compared under the new secret only.

## The 18-or-older answer

A person answers the question for [age-restricted channels](../moderators/age-restricted-channels.md) once, and can't change the answer. **Control panel → Users** shows a **Clear the 18-or-older answer…** action for anyone who has answered. Cleared, they're asked again. This takes **Manage safety**.

## Voice in a raid

From 0.9.18 a server's raid alert gains **Mute everyone who joined in the last hour**, for its own moderators, and a lockdown after an alert keeps the people who joined during it out of voice and holds their messages ([Safety, for moderators](../moderators/safety.md#voice-in-a-raid)). It stays a server's own answer: Admins don't press it for them. What protects the whole machine from one room full of people talking at once is yours, in **Voice and video → People talking at once in one channel** ([Call limits](call-limits.md#people-talking-at-once)).
