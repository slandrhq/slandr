# Download your data

You can download a zip of what your instance keeps about you, from **Settings → Privacy → Download your data**.

## What's in it

- Your profile, settings (the order of your dashboard's cards and the ones you pushed away among them), friends and blocked people, and the version of your instance's [rules and terms](about.md) you accepted and when (from 0.9.19; empty if you accepted before then, or if there was nothing written to accept). From 1.0.0, `profile.json` also has the text you accepted (`aboutAcceptedText`, with its number in the instance's record, `aboutAcceptedRevision`) and the instance's privacy notice as it was when you signed up (`privacyNoticeAtSignUp`); each is empty for an account from before 1.0.0, and the privacy notice if there was none
- Your badges (since 0.9.19), in `profile.json`: where each is from, when and by whom it was given, the ones you keep off your card, and any that are switched off
- Your banner (`banner.webp`, its colour or design in `profile.json`), your answer to "Are you 18 or older?" and when (from 0.10.0)
- Your profile in each server you're in (from 0.10.0): its nickname, About and colours in `profile.json`, its picture and banner in `server-profiles/`
- Your own messages in every server you wrote in, with their channel and time. From 0.10.0 that includes a server you've left or were banned from (its file says "(you're no longer a member)"), and a forum or gallery post has its title. A server that's been deleted has nothing left to put in.
- Every DM and group DM you're in, both sides, and your own messages in a group DM you've left (its file says you've left it, from 0.10.0)
- Files you uploaded (other people's are listed by name)
- From 0.10.0:
  - your reactions (`reactions.json`) and poll votes (`votes.json`): the emoji or your answer and the poll's question, where and when; never anyone else's
  - how you sign in (`sign-in.json`): email and password, each sign-in service and passkey, and since when, never a password, token or key
  - where you're signed in now (`sessions.json`): since when, last used, when it ends, the browser and the network address kept with it
  - reports you made (`reports.json`): what, where, when, your words and notes, and what happened to it, not who handled it nor what was reported
  - your versions of shared pages (`pages.json`), with their text
  - the emoji, sounds and GIFs you uploaded to servers (`uploaded-to-servers/`, a folder for each server; not ones a Discord or archive import brought in)
- Call problems you [reported](getting-around.md#while-youre-in-a-call) in the last 30 days, with your words and what your device sent (`call-reports.json`)
- Problems you [reported](reporting-a-problem.md) in the last 30 days (from 0.9.19), with your words, the details your device sent and the actions before (`problem-reports.json`)
- How you became a Host, if you are or were one, and your requests to host servers with their answers (from 0.9.20, `hosting.json`): how and when, when Host was taken away if it was, and for each request your note, what happened to it (approved, declined, withdrawn, or closed because you became a Host another way), when, and the reply, signed by the instance's Admins rather than by name
- What is kept because of a ban, if anything is (`kept-because-of-a-ban.json`): where, since when, which kinds and how many, and until when (see below)

Messages are JSON files, one per server and one per conversation, with a README naming every file.

Messages in a conversation [encrypted](encrypted-messages.md) in an earlier version are listed in the zip with who sent them and when, marked `"encrypted": true`, without their words, and their files are the sealed copies: the instance holds them only as the devices sealed them, and Slandr 1.0.0 doesn't open them.

## The cookie for browsers you've signed in with

From 0.10.0, when you use your password on a browser (to sign in, with your 2FA code if you use one; to sign up; or to change it) or finish resetting your password there, your instance gives it a cookie, `slandr.known` (`__Host-slandr.known` over HTTPS), holding your account's id and when it was given, sealed so only your instance can read it. It's how that browser still gets in while someone else is trying wrong passwords on your account from many places: after 50 wrong passwords for one email in 15 minutes, a browser without it waits. Signing in with a passkey or a sign-in service doesn't give one (those aren't counted). It's kept for a year and holds up to four accounts. It stops counting when your password changes, when your devices are signed out (one, every other one, or after a reset) or when you turn 2FA off, and **Sign out** takes your account out of it, so sign out on a shared or lab computer. Deactivating your account stops the ones given before it from counting, as signing every device out does; one given after, when you sign in with your password while it's deactivated, counts like any other. If you deactivated your account yourself, you can then bring it back; if an Admin deactivated it, only an Admin can restore it. One given within a couple of seconds of a password change or of signing out your other devices may not count; the next time you sign in there with your password gives one that does.

## Your device's mark, and what a ban keeps

From 0.9.18 the app makes a random mark once on each device you use, kept in the browser's storage and, in the desktop app, in your computer's keychain. It's sent to your instance as the app starts signed in, after you sign in, and as you join a server, and the instance keeps it only as a one-way code (an HMAC) on that session: it goes when the session does (you sign out, or it runs out). In the desktop app, the mark kept in your computer's keychain stays when you remove an instance from this computer (since 0.10.0), so adding that instance again sends the same mark; removing the app's data folder makes a new one. On a Linux desktop with no keyring the app can use, the mark is only in the instance's page storage, as in a browser, so removing the instance removes it and adding it again makes a new one (**Settings → This computer** says **Not protected by a keyring**). It means nothing to anyone else, and it's read in only two cases:

- **You're banned from a server**, or an Admin deactivates your account **for abuse**. The ban keeps, as one-way codes that can be compared, not read back without the instance's secret key, your email address if you confirmed it (read as one mailbox, so a `+tag` or Gmail's dots don't change it), your sign-in accounts (Discord, Google, GitHub or the instance's own provider), your devices' marks and, for a server's ban, your recent sessions' network addresses. It's kept so that another account of yours is noticed: in that server, a new account matching it waits for a moderator before it posts; on the instance, that email or sign-in account can't make a new account, and a new account on one of your devices is flagged to the Admins. **Nobody sees what is kept**, the moderators and Admins included: they see only that an account may belong to someone banned, and whether the match is strong or weak.
- **You join a server**: your account's email, sign-in accounts, devices and network addresses are compared with what that server's bans keep.

**How long:** what a ban keeps lasts as long as the ban, and goes the moment it's lifted or ends (or, for the instance's, when an Admin restores your account), except that a ban for good nobody reviews within 30 days of its yearly review loses what it keeps (a deleted account's ban goes entirely). A network address goes 90 days after the session it came from was made, even while the ban lasts.

**Deleting your account doesn't end a ban.** If you delete your account while you're banned somewhere, each ban that still holds stays, with your name as it was, and keeps your confirmed email, sign-in accounts and devices (not your network addresses) until the ban ends: someone lifts it, or its length runs out. A ban for good has no end date, but from 0.9.21 it comes up for review every year, and if nobody keeps it within 30 days, the ban of a deleted account goes entirely. An instance ban for abuse comes up for review every year too (an Admin's **Reports → Flagged**), and if nobody keeps it within 30 days what it keeps is deleted, a deleted account's ban entirely. Everything else about you goes with the account, your files too (and, from 0.10.0, what the browser you delete it in keeps for your [encrypted conversations](encrypted-messages.md#another-device): its keys and each conversation's state): your picture and banner, your profiles' pictures and banners in each server, the GIFs you uploaded to your own collection (unless a message still shows one), and your data download (from 0.9.19; before, those but the picture waited for the instance's storage cleanup). **Delete account** says so first, naming the servers that ban you. Your download lists what is kept because of a ban, in `kept-because-of-a-ban.json`, without the codes themselves.

## Encrypted conversations, decrypted on your device

From 0.9.18 to 0.10.2, when you had encrypted conversations, **Make my download** also made a second file on the device you were on: **Encrypted conversations, decrypted here**. Encrypted messages aren't in Slandr 1.0.0, so it doesn't, and your download is the instance's zip alone. Keep your [recovery key](encrypted-messages.md#your-recovery-key): it opens your earlier encrypted messages when they come back.

## Deleting your account, and everything you posted

**Your account → Profile → Delete my account…** removes your profile and sign-in for good. On its own, your messages stay where you posted them, shown as from a deleted user, so other people's conversations still make sense. From 0.10.0 a forward of one of your messages shows it from "Deleted User" too, instead of the name you had. You need to hand off or delete any server you own first, and your password says it's you: from 0.10.0 it's asked every time, however recently you signed in (an account without a password signs in again through its provider first, within 5 minutes). After 10 wrong passwords in 15 minutes, anywhere your account asks for it, it isn't checked again until 15 minutes have passed.

From 0.9.21, **Also delete everything I posted** (off to begin with) deletes what you posted too, before the account goes:

- **Goes:** your messages everywhere, your DMs and group DMs too (encrypted ones included), the files you attached, your forum and gallery posts (their titles too) and your replies, your polls with their questions and answers, your reactions and poll votes, and the words, your name and the files others copied when they forwarded something of yours. Ticked, the dialog counts them.
- **Stays:** your edits to shared pages, shown as "Deleted User"; copies already in someone's download of their data or in a server's archive; what moderators kept with a report; and what others wrote: their replies under your posts, and their own line on a forward.
- **You're signed out everywhere at once,** and the account can't be signed in to meanwhile, by password or with Google, Discord or GitHub: signing in says the account is being deleted. The page you land on shows how far it has got while it stays open; you can close it, and it finishes by itself. A lot of messages takes a while (about a minute for every few thousand), and if someone else's deletion is running, yours waits its turn.
- **When everything is gone, your account goes,** and the instance emails you that it's finished, if it sends email, saying what went and what stayed.
- **A legal hold** (an instance can add one) keeps what it holds; the email says so. Slandr notes which messages it kept (and others' forwards of them the hold keeps too, their words, your name and copied files left as they were), and deletes them by itself once the hold lets them go, blanking those forwards the same way, with no second email. It asks a minute after keeping them, then again after 2, 4, 8… minutes, at least once a day, so a hold that ends is noticed within the same time it had lasted, and never more than a day later.
- Each server's audit log shows the removal as your own ("deleted everything they posted here"), and the instance's Admins see only that "an account's posts" are being deleted, not whose.

Once an account is deleted without this, its messages no longer say whose they were, so a request to remove them afterwards can only find what you point to. Choose this when you delete your account, or ask your instance's Admins with links to what you posted.

## How long things are kept

Your profile, messages and files stay until you delete them. From 0.9.19 your instance removes these by itself, once a day:

- **Sign-ins.** One lasts 30 days from when its device was last used. When it runs out, or you sign out, its record goes, with its network address and browser (before 0.9.19 a run-out one stayed until that device came back).
- **Reports** you made, or made about you: a year after the report was closed (one still open stays until it's handled).
- **Held messages' records**, a message a server's filter held for a moderator (its words included): a year after it was posted, turned down, deleted or dropped.
- **The audit log**, the record of what moderators and Admins did, and to whom: two years after each entry.
- **Invites**, 90 days after they expired.
- **Problem reports** you sent (0.9.19): 30 days after you sent each. Call reports go 30 days after too, by their own hourly sweep.
- **Link previews** (0.10.0), the cards your instance fetched for links and their pictures (nothing about who posted or read them): 30 days after each was last fetched from its site.
- **Sign-in links and codes** (0.10.0: confirming your address, resetting your password): a day after they ran out. A request to an Admin for a reset link: 30 days after it was handled or dismissed.

What belongs to a server goes sooner if the server is deleted: from 0.10.0 its audit log too, but for the entry saying it was deleted and what the instance's Admins did to it. A legal hold (a module an instance adds) can keep some of these longer.

## Making it

Choose **Make my download**. It's made in the background: you can leave the page, and if your instance sends email, you're emailed when it's ready. Then choose **Download**.

- The download link works for **7 days**.
- You can make **one a day**.
- From 0.10.0 the instance's server makes **two downloads at a time**: if others are being made, yours waits its turn, and the page says it's being made meanwhile. However many messages you have, it's written a page at a time, so a large download takes longer, not more of the instance's memory.
