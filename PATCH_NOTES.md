# Slandr patch notes

What's new in each version, in plain words. The full technical list is in [CHANGELOG.md](CHANGELOG.md).

---

## Version 1.0.1: Steadier Servers + Kept Permissions

*December 21, 2026*

### 🔒 Private channels in a category
- **A channel moved into a category with "Keep its own permissions" keeps them.** Since 0.7.5, one moved in from outside every category took the category's permissions instead, so a private channel could open to everyone who sees the category.
- **The update doesn't close a channel that opened that way before it.** If you run an instance, check yours: the release notes say how to find them and lock them again.

### 🏗️ The server stays up
- **When Postgres ends a connection the server is using,** the requests on it fail and the server carries on. Before, the whole server stopped and started again, and everyone's live connection dropped. The backup service stays up the same way.
- **A failed database query with a very long text in it** no longer holds up everyone else while its error is cleaned for the log.
- **Requests with a character the database can't hold, or an id that isn't one,** are turned away rather than answered with a server error.

### 🗑️ Deleting
- **A channel with a lot in it can be deleted.** After 20 seconds the app says it's being deleted, and it disappears when everything in it is gone. Before, one with a few hundred thousand messages was refused, after its files were already gone.
- **A channel or a server with more than 65,535 files can be deleted.**
- **Deleting a channel no longer fails,** or makes deleting a role or reordering the channels fail, because they happen at the same moment.
- **A server has at most 250 roles.** One that has more keeps them.

### 🛡️ Joining and moderating
- **Joining a server works while Redis is away.**
- **An invite accepted in several tabs at once is used once,** and the join is announced once.
- **A burst of joins raises one raid alert,** not one for each join.
- **A held message stays in the list when posting it fails,** and a moderator of some channels sees every message held there.

### 💬 In the app
- **Messages in a stage's chat are sent** again.
- **A picture marked Sensitive, on its own in a message, shows its cover,** and **Show** works.
- **The sign-in page no longer says "Auth cancelled" by itself,** and signing in with a passkey says when it can't reach the server.
- **A server you make shows in your other tabs and devices** at once.
- **A search result opened right after typing** opens, a long word in a page's title wraps, a picture in a page no longer says "0 B", and a screen reader hears a gallery's video as a video.
- **The Install page names slandr.dev/app** for the desktop app when your Slandr doesn't hand it out.

### 🛠️ The Control panel and the command line
- **Call limits can be saved while voice is off.**
- **The host helper copes with a clock that ran ahead,** and the version check asks again within the hour when the helper was busy.
- **`deploy/slandr showcase --rewrite` leaves what real people wrote, reacted to and voted in.**
- **`deploy/slandr reset-link` prints a name's line breaks and terminal codes as plain text.**

### ⬆️ Updating to 1.0.1
*For the Admins who run the machine. Two migrations run by themselves; they add indexes and change no row.*
- **A large instance takes a moment longer to update,** as the indexes are built before the new server starts: about a minute with 5,000,000 messages on a disk reading 100 MB/s.
- **With well over 10,000,000 messages on a slow disk,** update from the command line with more time: `SLANDR_UP_TIMEOUT=3600 deploy/slandr update`. Past its time the update changes nothing and 1.0.0 starts again.
- **Then check private channels moved into a category,** as the release notes say.

---

## Version 1.0.0: Open Source + First Hour

*December 18, 2026*

### 🔐 Encrypted messages wait for a later version
*Versions 0.9.2 to 0.10.2 could encrypt a direct message or a group DM (Experimental). 1.0.0 doesn't end-to-end encrypt, and encrypted messages come back in a later version.*
- **1.0.0 deletes none of it on its own.** Encrypted messages, files and polls stay stored as they were sent, and so do the keys your browsers and the desktop app keep.
- **A conversation that was encrypted** stays in your list. Each encrypted message, file and poll shows "Encrypted." (or "Encrypted file.", "Encrypted poll.") "This version of Slandr can't open it.", with **Why?**, and a notice takes the place of the message box.
- **Continue without encryption…** in that notice turns it into an ordinary conversation: either person in a DM, or whoever owns a group (who started it, or whoever took it over when they left; anyone in it, once that person's account is deactivated, being deleted or already deleted). It asks first: new messages are then stored readable by your instance, like any other DM, and this version can't turn encryption back on. Everyone sees a line saying who continued it, and the encrypted messages above stay as they are.
- **Keep your recovery key.** **Settings → Security** reminds you while you have one: it opens your earlier encrypted messages when they come back. Never saved it? Security says when this browser keeps the only copy: don't clear that browser's data.
- **Signing out** still offers to remove this device's encryption keys.
- **Leaving a group that holds encrypted messages warns you first;** the last one out deletes the group and them for good.
- **Your data's download** lists each encrypted message by who sent it and when, marked encrypted, without its words; its files are the sealed copies.
- **Gone for now:** turning encryption on, safety numbers, approving devices, encrypted calls, searching inside encrypted conversations, reporting an encrypted message, the decrypted copy of your encrypted conversations that **Make my download** made on your device, and **Control panel → Encryption**.
- **An app from before 1.0.0** is told encryption is turned off, or that encrypted messages aren't in this version of Slandr: reload the tab, or let the desktop app update.

### 🖥️ The desktop app updates from slandr.dev
- **Updates come from slandr.dev and GitHub, whatever instance you use.** The app asks slandr.dev/desktop, run by Candr Software LLC, for the newest version, and downloads it from Slandr's releases on GitHub, signed as before.
- **You don't need an account anywhere to get updates.** A check sends your IP address, whether you use Windows or Linux, and the app's language setting, and no account, cookie or install ID. Candr Software doesn't log the checks; Cloudflare, which hosts slandr.dev for Candr Software, and GitHub may keep their own records. In this version the checks can't be turned off. **This computer → Legal notices** says it in full.
- **An app from 0.9.21 to 0.10.2 takes 1.0.0 from slandr.app first,** then looks at slandr.dev. One of 0.10.x (0.10.0 to 0.10.2) not opened within 120 days (about four months) of 1.0.0's signing can't take it: download Slandr again from slandr.dev/app.
- **Download the app from slandr.dev,** as well as from an instance that hands it out.
- **Legal notices** also give the licence and lead to the source of the app and of your instance.

### 📖 Slandr's code, in the open
- **Slandr's code is public, under the GNU AGPL version 3 only,** with the Slandr Extension Exception (v1.4) for bots, integrations, plugins and themes. Copies already received under "version 3 or later" keep those terms; the Plugin API's packages stay MIT.
- **Every Source code link leads to `/source`,** signed in or not: the version this instance runs, its source archive, the licence and the plugins. Admins who change Slandr give their own source address in **Control panel → Front page → Source code**.
- **Each version from 1.0.0 on has a source archive,** made from its tag the same way each time. The desktop downloads have theirs beside them: **Settings → Install the app → Source code**.
- **Contributions are signed off** (`git commit -s`, the Developer Certificate of Origin), with no contributor licence agreement. The repository has a README for newcomers, a roadmap, a trademark policy, and pages for support and security.
- **Questions and free help go to GitHub Discussions;** issues are for bugs. In Slandr's public images, each report in **Control panel → Problem reports** has **Send to Slandr's developers**, which opens the bug form with the report's version, steps, errors and technical details (never the person's words or name).

### 🏁 A new server's first hour
- **The words an owner reads first say what's true:** what Import from Discord says when there's no Sign in with Discord, who else sees a private channel, where the scam list is, the new members' email wait, what an invite lets someone do, and what the Principal, the Provost, the Proctor and Members are.
- **Each role says what it is at every width.** Between 1024 and 1279 px, Roles' buttons carry their line under the name.
- **The owner's tag is a button:** a click, a tap or Enter shows "· Owns <server>".
- **A new server's picture is one step.** **Choose an image…** opens the file picker, then the crop with your picture in it.
- **Create server opens #chat** without the Dashboard showing in between. **Join with an invite** likewise stays open until the invite's page is drawn, so the page you were on doesn't show at the invite's address.
- **An empty category says "Members don't see an empty category."**, so a new server's empty Voice channels and Pages explain themselves.
- **Forgot? is on an invite's sign-in form,** and brings you back to the invite.
- **The setup page says who has the code:** "Ask the person who installed Slandr for this code."
- **Setup ends with a line to send** to whoever you set Slandr up for.
- **The Creator's way back in.** Their **Security** page (and **Profile**, on an instance without email) gives their own `deploy/slandr reset-link` command; with email, Security names **Forgot?** first.
- **The Dashboard tip is a strip under the top bar,** covering nothing.

### 🚚 Moving in from Discord
- **Import from Discord says what stays behind:** bans, AutoMod, the verification level and the rules screen, with links to Safety and Onboarding, their places here.
- **Moving day, in words.** The post that brings your members in at once looks like a raid here (10 people within 60 seconds). **Moving from Discord**, the import's report and **Tell your members** say what to set before the post, with your server's own numbers, what a raid alert means while they arrive, and what to set again after.
- **Lock down by itself** says a community moving in looks like a raid.

### 💬 Chat
- **A side panel no longer covers the messages.** From 1024 px wide (a group's People from 768), messages wrap at a thread's, Members' or the pins' edge, and the line you were reading stays where it was.
- **A thread says you follow it as soon as you reply,** in every tab you have it open.

### 🛡️ Moderation
- **Ban… on a report is the whole ban:** how long, what of theirs to delete, and the report's reason. The report closes once the ban is made.
- **Every ban made with Ban… says it's done:** who, for how long, how many of their messages were deleted, and that **Server settings → Bans** lifts it.
- **A report shows Ban…, Remove… and Time out… only to those who can.**
- **Delete recent messages…** is on the name of someone who's no longer a member.
- **Two refusals name Mute others,** the permission's name in the app.
- **Outgoing webhooks answer to one person:** whoever gave it its address. It sends only the channels that person can see, stops when they leave or are banned, and its **Deliveries** say when a channel wasn't sent. A channel ban no longer stops anyone else's webhook.

### 📜 The front page and a privacy notice
- **A privacy notice beside the rules.** **Control panel → Front page → Privacy notice** is empty and off until an Admin writes it; then it's at `/privacy` and named wherever an account is made. It's shown, not accepted.
- **Every save of the front page is kept word for word,** and each account keeps which one it accepted. **History** lists every save; **Control panel → Users** and a member card say which version someone accepted and when.
- **Rules that changed while someone was reading** are shown again before they're accepted.
- **A person's data download** has the text they accepted and the privacy notice in force at their sign-up.

### 🛠️ The Control panel
- **Health and Home reach the Cloudflare Tunnel again.** Since 0.10.0 they said "The tunnel isn't answering" on every tunnel install, whether it worked or not.
- **Health's Recent errors keeps nothing older than 7 days.**
- **Problem reports read "What they did before"** for the sender's steps.
- **Check for a newer Slandr can be turned on with Coolify, Dokploy, CasaOS and umbrelOS:** the image names where to look.

### 🏗️ Running the machine
- **Slandr needs Docker 28 or newer.** Setup, updates, voice, the tunnel, a restore and the installer check first, and below 28 stop before changing anything, with the command that updates Docker.
- **The machine itself, and LiveKit, can no longer connect to Postgres and Redis on their network.** Before, each could reach them and was stopped at the password; now their network has no address on the machine (with `deploy/compose.yml`; the one-click templates keep theirs as it was).
- **The installer is `curl -fsSL https://get.slandr.dev | bash`.** It clones Slandr's public repository over HTTPS and downloads its images with no sign-in or deploy key.
- **The docs are at docs.slandr.dev,** put there by each release, and 29 pages were corrected against the code.
- **Calls stay right on a busy instance.** Past 600 call events a minute, LiveKit's reports of who joined and left were refused; now they always get through, and only posts without LiveKit's event signature are limited.
- **Go 1.27.5 for LiveKit, the video meter and Caddy,** past two advisories.
- **The video meter carries none of LiveKit's Go SDK's end-to-end encryption code.**

### ⬆️ Updating to 1.0.0
*For the Admins who run the machine. Three migrations run by themselves; none deletes anything.*
- **Update Docker to 28 or newer first.** On an older Docker, the update from 0.10.2 makes its backup, then stops and goes back, and 0.10.2 keeps running. The docs' **Updating Docker** says how.
- **The site is down about 10 seconds longer than usual** (about 21 seconds longer with voice), once: the update makes Postgres and Redis's network again.
- **Calls in progress drop for about half a minute,** as LiveKit's container is made again for its new image.
- **On a tunnel install,** the site drops for a few seconds more as the server and cloudflared are made again.
- **Going back to 0.10.2?** Use the commands in the update's log, `deploy/slandr helper status` or the Control panel's card: they now take Slandr down before the restore.
- **Built a desktop app with your own update address?** It must answer without a sign-in now: with the packages in `deploy/desktop`, set `DESKTOP_DOWNLOADS=open`.
- **Ask people with the desktop app to update.** Older apps take 1.0.0 from slandr.app, then update from slandr.dev.
- **Update the instance before or with the desktop app.** A 1.0.0 desktop app showing its own pages can't open or continue encrypted conversations on an instance still on 0.10.x: use a browser there until the instance updates.

### 🔧 Fixed
- **An empty `SLANDR_RELEASES_URL=` line in `deploy/.env` no longer stops the server** as it starts. Empty means no address, as an unset one does.

---

## Version 0.10.2: Capture Devices + Share Sound + Faster Galleries

*December 8, 2026*

### 🎮 Capture devices, shared like a screen
*A capture card (with a console plugged into it) or any camera can go out as a share instead of as your camera.*
- **Share has a place for capture devices.** In the desktop app on Windows and on Linux with X11, the list of windows and screens has a **Devices** row after your screens. In a browser and on Linux with Wayland, **Share** becomes a small menu, **Screen or window** or **Capture device**, when your computer lists a camera.
- **Share a capture device** shows the device, its sound (the input that comes with it is chosen for you, or **No sound**), a live preview with a level bar, then **Go live**.
- **It goes out as a share does:** at up to the call's screen quality, in the device's own shape (a 4:3 card stays 4:3), and the others choose whether to watch. The line names it ("Theo is sharing Game Capture HD60 S+").
- **Its sound goes out as the device gives it,** in stereo where it offers two channels, without the clean-up a microphone gets (no echo cancellation, noise suppression or automatic volume).
- **It's a share like any other:** it takes one of the channel's share places, and moderators can stop it or turn its sound off as they would a screen's.
- **If another program is using the device** (OBS, or the card's own program), the dialog says so, with **Try again**. Unplugging the device ends the share.
- **A desktop app older than 0.10.2** keeps its old Share, with no capture devices, until it updates.

### 🔊 Sound from
- **Choose where your share's sound comes from:** the shared screen's own sound, any microphone or line your computer lists, or no sound. **Sound from** is under your preview, and you can change it while you share.
- **It's remembered on that device,** so your next share starts with the same input if it's plugged in.
- **Your microphone in the call is listed but can't be chosen,** or your voice would go out twice. A second microphone for commentary can.
- **The people watching keep watching while you switch,** and the volume they set for your share stays. In our tests they heard the new sound within about four seconds.
- **In a browser on Windows 10,** a virtual audio cable carrying just the game can be the share's sound, so the people watching don't hear themselves. The docs show how, with Windows' own per-app sound setting.

### 🪟 Windows 10: the call kept out of your share's sound
- **In the desktop app on Windows 10, sharing a screen with its sound now leaves out the app's own sound, the call included,** so the sound box starts ticked there, as on Windows 11.
- **A small helper does it:** `slandr-share-sound.exe` comes with the Windows app and runs only while you share.
- **If the helper can't start, your screen is shared without its sound** and the app says so. It never falls back to sound with the call in it.
- **Checked so far on Windows 11 with the Windows 10 path switched on.** A check in the app on a Windows 10 computer is still to come.
- **Browsers on Windows 10 are unchanged:** **Sound from** is their answer.

### 🖥️ Full screen
- **On Windows, the desktop app's full screen fills the screen.** A full-screen share (or **F11**) no longer sits under the app's title strip; the strip comes back when you leave, in your theme's colors.
- **See who's talking while you watch a share in full screen.** Small pictures of the people in the call sit at the top right, you first, each lit while that person talks, with a mark on anyone muted or deafened. Up to six places (four on a narrow screen), the last one **+N** for the rest.
- **They take no clicks** and hide while **People** shows its row. **Your account → Voice → Show who's talking over a full-screen share** turns them off on that device.

### 🖼️ Galleries and the viewer
- **The viewer is much lighter on a phone.** It opens a picture on the same 1,280-pixel copy the gallery shows, and loads the full picture only when the screen shows it larger. In our phone-sized tests a step onto a photo fetched 524 to 603 KB before and 40 to 81 KB now.
- **Stepping through a gallery no longer waits for each post's replies,** and the next picture in a post is fetched while you look at this one.
- **Show more works again in galleries and forums.** Since 0.9.11 it showed the same first 30 posts every time; now 30, 60, 90.
- **The viewer goes on past the posts the gallery has shown,** to the gallery's last post.
- **A post's replies in the viewer come 30 at a time,** with **Show earlier replies**. **Open the post** still shows them all.
- **A picture no longer grows into place** when it loads.

### ✏️ Rearranging pictures
- **Put your own message's pictures in a new order, in Edit.** Drag them, use the arrow keys on a picture's handle, or on a phone tap one and use **Move earlier**, **Move later** or **Make first**. The first is the gallery post's picture.
- **A new order alone doesn't mark the message edited,** and everyone else sees it without reloading.
- **Rearrange pictures** is in a gallery post's ⋯ menu and the viewer's, for the post's author.
- **Not in encrypted conversations.** The desktop app offers it only on an instance running 0.10.2 or later.
- **Editing on a phone or tablet has real Cancel and Save buttons** at the bottom, instead of a line about keys a phone doesn't have.

### 📞 Calls
- **A blocked microphone or camera says how to unblock it where you are.** Every notice said to click the icon by the address, which an iPhone's installed app and the desktop app don't have. The installed app on an iPhone or iPad now names Settings → Apps → Safari → Microphone; Safari, Android's installed app and the desktop app each get their own steps.
- **On a phone, a direct message call's buttons no longer cover its words.**

### 📱 On a phone
- **A swipe in from the left edge of the screen is the system's back gesture again,** and no longer opens the channel drawer as well.
- **A message's thread summary ("2 replies", "Last reply …") no longer breaks inside its words** with a monospace theme.

### 🛠️ The Control panel
- **Health's warning that the server is near its memory limit says what would help** where Slandr runs, or that the machine itself is short. The Memory row shows the server's own meter.
- **Health no longer counts files the server read or wrote lately as its memory,** so an instance that keeps uploads on its disk no longer warns on that alone.
- **Call reports count a call that was still on when its report was sent up to that moment.** A one-minute call no longer reads "75.6 hours, still on" days later.

### 🏗️ Running the machine
- **The server's memory limit is a setting:** `SERVER_MEMORY` in `deploy/.env`, 768m unless you set it, 512m at the least (CasaOS's template keeps 768m written in). It used to be written in `deploy/compose.yml`, which every update replaces.
- **The server's image holds down the memory its picture work leaves behind,** with `MALLOC_ARENA_MAX=2` and `VIPS_CONCURRENCY=1`. On slandr.app the server stood at 724 of its 768 MiB after three days; with the first set by hand, it stood at 233 MiB four days later (one instance, not a controlled test).
- **Live connections can no longer run the server out of memory** by asking to connect over and over, opening sessions they never use, or sending too fast. A connection that asks to connect over and over is closed, one address can start only so many live connections a minute, and a connection that sends too fast is slowed, not cut. People already connected don't notice a flood, though a new connection may have to try again.
- **The server's log says each minute how many live connections it slowed and closed,** and why.
- **nginx may reuse its ports to the server as soon as they're free,** so a flood of requests from one address no longer leaves everyone else's failing.
- **Caddy asks for certificates on P-384 keys instead of P-256.** A certificate already issued keeps its key until Caddy renews it; there's nothing to do.
- **The desktop app leaves out an old part it never used** (usocket and the tools under it), and 29 of the 40 advisories Slandr had accepted go with it.
- **Security updates:** Node.js 24.22.3, ws 8.23.1 for live connections, the images' base packages, two of the video meter's libraries, the storage driver's XML reader and the development tools.
- **The Claude bot is no longer part of Slandr.** An install that ran it loses the bot's container at its first update. What the bot made stays: its account, its settings channels and its messages.
- **An update that remakes Slandr's network no longer fails** while another program's container is attached to it.
- **`deploy/slandr doctor`'s out-of-memory line names each service's own setting,** and `deploy/voice.sh memory` reads a size the same way the server's does (`08g` is 8 GB).
- **The docs' count of what the containers may use together is up to date:** about 3.3 GB for the six that always run.

### 📚 For people who run Slandr
- **The FAQ and Getting help are written down** in the docs, with a short `SUPPORT.md` and a bug form that asks for the steps and the support report. Requirements' list of what the machine reaches out to now names the release check, link previews, Docker Hub and the rest.
- **Slandr's eighteen themes get a page on slandr.dev,** which opens with 1.0.0.

### ⬆️ Updating to 0.10.2
*For the Admins who run the machine. There are no database migrations.*
- **Raised `mem_limit` in `deploy/compose.yml` by hand?** Run `git checkout deploy/compose.yml` and put `SERVER_MEMORY=<size>` in `deploy/.env` before you update, or the update stops with nothing changed.
- **Set `SOCKET_CONNECTS_PER_MINUTE`?** It must now be a plain whole number from 1 to 1000000. The update to 0.10.2 refuses any other value after its checkout and goes back by itself, with nothing started or stopped; on Coolify, Dokploy, umbrelOS or CasaOS, correct it before you update.
- **Set `MALLOC_ARENA_MAX` in `deploy/.env` by hand?** The image carries it now, so the line can come out.
- **Running the web image yourself?** Give it the sysctl `net.ipv4.tcp_tw_reuse=1`, as Slandr's Compose files now do.
- **On CasaOS or umbrelOS?** Check the web container starts after the update: its new port setting hasn't been tried on those hosts, and one that refuses it stops the web container.
- **Ask people with the desktop app to update it** for capture devices and, on Windows 10, the share sound without the call.

### 🔧 Fixed
- **A phone coming back online no longer sends everything it kept at once:** the app sends typing and Away only while it's connected.
- **A closed dialog no longer stays in memory** with everything that was in it.
- **The check on the video service no longer says "not answering" too soon,** and no longer leaves a stray file behind.

---

## Version 0.10.1: Account Settings + Sign-in Fix

*November 23, 2026*

### 👤 Your account
- **The account menu's Profile and account is now Account settings.** Only the name: it opens the same pages.

### 🔑 Signing in
- **Signing in again takes you back to the channel you had open.** If your session ended elsewhere just as you opened another channel, signing in could take you to the channel before it. This was seen in WebKit, the engine Safari is built on, as the tests run it.
- **A link to a message, opened while signed out, takes you to that message** once you've signed in. Before, the sign-in page kept only the channel.

### 🛠️ The Control panel
- **The Front page editor keeps what you type the moment it opens.** If the saved text arrived just after your first keystrokes, it replaced them.

### 📚 For people who run Slandr
- **The docs are built as a site** (docs.slandr.dev), with a sidebar, a search and checked links. The site goes online later; until then the same pages read on GitHub.

---

## Version 0.10.0: Application Hardening

*November 21, 2026*

### 🛡️ The hardening pass
*Every part of Slandr walked as a stranger would test it, and what was found fixed: sign-in, who can do what, abuse, the machine, the desktop app, encryption and your data. The CHANGELOG has each fix with what was measured before and after.*
- **Everyone signs in again, once,** after an https instance takes this update. The sign-in cookies are a kind no other site under the same domain can set, and the old one isn't read any more. Devices that skipped the 2FA code ask for it once more.
- **Instance admin is now called the Control panel.** Only the name: it's still at `/admin`, and the Admin role is still Admin.
- **Some 0.9.21 desktop apps won't update by themselves.** If yours doesn't, sign in to slandr.app in a browser and download the new version from **Settings → Install the app**.

### 🔑 Signing in and your account
- **Wrong passwords are counted for each account:** 10 from one address or 50 from all of them in 15 minutes, then a wait. A browser that has signed in with the password before isn't held by the 50, so a stranger guessing keeps out a new browser, not yours.
- **Wrong passwords asked behind a session count too,** wherever Slandr asks for your password again: 10 in 15 minutes across every session of the account.
- **Your account is emailed** when its password is changed or reset, when 2FA is turned off and when new backup codes are made, where the instance sends email.
- **Turning 2FA off and making new backup codes ask for a current code** from your app, or a sign-in with one in the last 5 minutes. A backup code counts, so a lost phone still works.
- **Signing a device out makes every device that skipped the 2FA code ask again,** so a laptop you sign out from your phone asks for the code too.
- **Delete account always asks for your password,** even right after you signed in.
- **Signing out closes that session's open tabs at once,** and a session that runs out closes its tabs by itself.
- **Signing straight back in after signing out keeps you signed in,** in every way of signing in.
- **A sign-out that couldn't reach the server says so,** with **Try again**, and that account isn't opened again in that browser until it goes through.
- **A page on another site can't act with your sign-in,** even one under the same domain (a university's department pages beside its Slandr).
- **A browser that sends the sign-in cookie twice** gets a page saying so, with **Sign in again**, instead of "Can't reach the server".

### 🚪 Signing up
- **The sign-up check:** signing up with an email and password, and Forgot password, can ask the device to do a little work first. One quiet line says "Making sure you're a person…" and then "Done. You're a person."; there's nothing to press, and nothing is loaded from anywhere else.
- **It's on for new instances.** An instance set up before turns it on in **Control panel → Access → Sign-up check**.
- **Group invites:** an invite ticked **For a group signing up together** lets a lecture or an office behind one address sign up at once, up to its number of uses. Every other invite keeps the usual count of sign-ups from one address.
- **Server invites can create accounts** is a switch on Access now, with a limit on how many accounts each server invite can make. Both leave everything as it was until an Admin changes them.
- **A new confirmation link goes only to your own address,** and only signed in.
- **hCaptcha comes in a later release;** it couldn't load where Slandr runs it.

### 🔐 Encrypted conversations (Experimental)
*Encryption stays Experimental. These change what the app does; they aren't promises.*
- **Approving a new device takes both screens.** Each works out six digits from both devices, asks **Does the other screen show the same code?**, and the approval goes through only once both say yes. The approving device asks **Confirm it's you** first.
- **A new device waits until it's approved,** or until it's given your recovery key, before it joins any encrypted conversation. You're emailed when a device is added and when one is approved, and **Settings → Security** marks the week's new ones **New**.
- **"Continue without earlier messages" is now Start over:** after Confirm it's you, that device makes new keys and a new recovery key, every other device is signed out and taken out of your encrypted conversations, each conversation shows a line saying so, and you're emailed.
- **Removing a device, making a new recovery key or starting over changes your account's backup key,** with a new recovery key to save. Removing another device asks Confirm it's you.
- **Messages, reactions and votes are signed by the device that sends them,** and one sealed as someone else's isn't shown. A conversation moves to this format once every device seen there in the last two weeks reads it, or two weeks after the instance updates.
- **A message may be missing here:** each device counts what it sends, and when the count skips, a quiet line says so until the message arrives.
- **Turning encryption off is sealed by the device that turns it off.** When a device can't tell who did it, the header says **Encryption off**, with why in its menu, and holds what you send.
- **A conversation that stops being encrypted without you turning it off asks first,** with **Send unencrypted** or **Delete**, for a message, a file, a reaction, a vote or an edit. The browser remembers it through a session that ends without you; signing out in that browser forgets it.
- **Restart encryption here:** a device stuck in a conversation ("Setting up encryption…" for good, a change it couldn't take, or left out) says why over the message box, and can make the conversation's encryption again. It's offered only then.
- **After a restored backup,** a device that was further along says so in each conversation and sends nothing there until someone restarts its encryption.
- **The instance checks each change to a conversation's keys before keeping it,** and each device checks who's in the group against the conversation's devices, removing any other.
- **Sign out can also remove this device and its encryption keys** from the browser, and deleting your account deletes them from the browser you do it in.
- **Update the Slandr desktop app to 0.10.0 before you use encrypted conversations in it:** an app still on 0.9.21 can't be approved as a new device (it can only use your recovery key, and only within five minutes of signing in), can't approve another device, make a new recovery key or remove an approved device, and stops saving its conversation keys until it updates; as a new device it can't take part in encrypted conversations, and after someone restarts a conversation's encryption it shows "Setting up encryption…" there until it updates. It also can't turn encryption off.

### 🖥️ The desktop app
- **Updates are signed.** The app checks an update's signature before it downloads anything, and refuses one that isn't signed by Slandr, is older than one it has taken, or was signed more than 120 days ago. Updating from 0.9.21 to 0.10.0 is the last update without the check.
- **The app asks before an instance uses your microphone, camera and screen:** once per instance, with **Allow** and **Don't allow**. **Settings → This computer** shows the answer, with **Reset**. A player inside a page (a link preview's) gets none of them.
- **One instance's pages no longer reach another instance as you,** and the window shows only the app's own pages; anything else opens in your browser.
- **An instance that answers only over plain http isn't added** unless you type `http://` (a home network's are found as before). Removing an instance signs it out and clears what the app kept for it.
- **The installed app ignores what could run it as something else or watch it,** keeps its sign-in cookies encrypted on disk, and its keys folder is readable by you alone. **This computer** says **Not protected by a keyring** on a Linux desktop without one.
- **It fetches nothing by itself but its updates:** on Linux, spelling uses an English dictionary that comes with the app instead of downloading one from Google.
- **An instance's own pages, with its plugins:** the app asks once (**Use its pages** or **Not now**), and **This computer → Pages** changes it. While those pages can't be reached, the app's own stand in.
- **Electron 44.10.2.**

### 📞 Calls
- **Calls hold video to the quality an Admin set, on the server.** A camera or screen share past it is taken down and you're told; past it twice in an hour takes you out of the call for a minute. The app keeps its own video within the step.
- **The video meter** checks what a camera, microphone or screen really sends, not only what the app says. It's off unless an Admin turns it on, and costs camera places when it is.
- **Taking someone out of a call sticks:** someone banned, removed or timed out can't come back with an old token.
- **A voice invitation goes only where a message could,** so it no longer reaches someone who blocked you.
- **After this one, an update doesn't cut calls** unless it changes LiveKit itself.

### 👥 Servers and moderating
- **A bot goes only where its owner allows:** each has a **Public** switch, off by default and for existing bots. Servers it's already in keep it.
- **The Claude bot does for you only what you could do yourself,** and writes `@everyone`, `@here` and role mentions as words unless you could mention them. It finds more kinds of pasted secret, and has a daily cap across the whole instance.
- **Changing or lifting a ban follows rank:** the Principal, whoever made it, or someone ranked above them. **Server settings → Bans** greys out what you can't change, with why.
- **Losing the role that let you into a private channel takes it from your open app at once,** not when it next reconnects.
- **Search finds a message only where you can read it,** by each channel's own View channel and Read history.
- **A server that keeps View channel off @everyone** (a "verified" role) works for newcomers: they see what each channel allows them, and hear nothing of the rest.
- **Signed out, an 18+ public server's page shows only its name,** and joining it asks the 18+ question first.
- **A role people pick can't hold Manage nicknames or Manage emoji.** Pickable roles that did stop being pickable at the update; whoever picked one keeps it.
- **One account can't set off a server's raid alert alone** by leaving and joining again, and **a script can't keep a whole server's apps fetching** with votes, role changes, edits or status changes.
- **A server's filters can't stop the instance,** however their words are written. When they're very busy, a message waits a moment: "This server's filters are busy. Try again in a moment."
- **Manage server alone opens Safety.**
- **More is in the audit log:** roles moved, transfers offered and turned down, webhooks renamed, a server's pictures set, jobs stopped and more.

### 🎛️ The Control panel
- **Access** has three new choices: **Server invites can create accounts**, **Accounts each server invite can create** and **Servers can make group invites**, beside the **Sign-up check**.
- **Sign-in** can turn off the count of 50 wrong passwords from all addresses, which a stranger could use to keep an account's new browsers out.
- **Only the Admins who act on accounts by their address see it:** the Creator, **Manage users**, **Reset passwords** and **Handle reports**. Other roles see names, ranks and statuses, and the 18+ answer only with **Manage safety**.
- **An account an Admin deactivated changes nothing of itself,** and joining through Discord no longer brings it back.
- **Two instance permissions are renamed:** **Lock server settings** (it was Manage servers) and **Manage instance roles**. The permissions are the same.
- **Health → Save a support report:** one file with what whoever helps you needs, secrets taken out, read on the page before you save it and sent nowhere. `deploy/slandr report` makes the same on the machine.
- **Health says more:** a firewall rule left open for LiveKit, Redis filling up, the video service not answering, and values still under an old secret.
- **The front page, the sign-in page and the Guide say who runs the instance,** with **report a problem** for help. The Front page has a switch for it.
- **A backup schedule changed outside the Control panel** keeps at least 3 backups and emails the Creators.

### 🎨 Themes
- **A theme's contrast check looks at its backdrop,** at every window size, and warns where text or links get hard to read. It never stops a theme installing.
- **Theme format 6:** a theme can draw a reader's accent a shade lighter or darker where it wouldn't read, while their settings keep the colour they chose.
- **Candr's themes that warned now pass,** all but Blueprint's links, on purpose. An instance keeps the packages it has until an Admin installs the new ones.

### 📦 Your data
- **Your data download holds everything your account does:** your reactions and votes, your sign-ins, your reports, your page versions, your banner and server profiles, and your messages in servers and groups you've left.
- **A large download no longer takes the server down,** and one person can't make two at once.
- **Logs keep less:** the server's no longer records when each account connected or what a failed query was given, the web server's keeps no query strings, no Referer and no browser, and the secrets the instance keeps are taken out of Recent errors and problem reports.
- **A deleted account's name goes from forwards of its messages,** and **a deleted server takes its audit log with it.**
- **Old sign-in links, settled reset requests and old job records are swept** by the daily clean-up.
- **A link's preview is fetched only for a message you can read,** and previews nobody has looked at for 30 days are removed.
- **A sound keeps only the sound,** with its tags and anything tucked after it left out, and **a removed picture stops being served** within a day.
- **Nothing loads from Klipy while GIF search is off,** and Klipy isn't told which instance a GIF is shown on.

### 🏗️ Running the machine
- **Every container runs as its own user,** with no capabilities and a read-only filesystem, and Postgres and Redis are on a network of their own.
- **Redis asks for a password,** and with `deploy/` **the server connects to Postgres as its own role,** not the superuser.
- **ffmpeg runs in a container of its own,** with no network and none of the server's settings or uploads, where before it ran inside the server's.
- **`deploy/slandr rotate-secret`** changes `BETTER_AUTH_SECRET` without locking out anyone with 2FA.
- **The server believes a visitor's address only from Slandr's own web container,** and nginx only from the proxy in front, so limits count real visitors.
- **Many people behind one address** (a campus, an office) are no longer refused together: what they do signed in counts for each account.
- **A sign-in provider must be on the open internet,** unless whoever runs the machine lists it in `OIDC_PRIVATE_ISSUERS`.
- **Every image is named by its exact version and digest,** and an update downloads what it needs before stopping anything.
- **The server keeps running while Redis is away or full,** a server started before its Redis waits for it, and a stalled database or Redis is answered "try again in a moment" rather than holding every request. `/health` asks both.
- **Outgoing webhooks can't fill Redis,** and one that never answers doesn't hold up the others.
- **Many people accepting one invite at once no longer stops the instance,** and **one address can't take every live connection** (`SOCKETS_PER_ADDRESS`).
- **A request too long or too wide to read is refused before it's read,** where it held up everyone else on the server.
- **A copy off the machine is never sent to the machine itself,** whatever **This address is on my own network** says.
- **nginx 1.30.7,** with the ten nginx advisories of 2026-11-18 fixed.
- **Updated dependencies,** checked for advisories in CI, with a weekly scan and each release's images scanned before they're pushed.

### ⬆️ Updating to 0.10.0
*For the Admins who run the machine. Its database migrations (0145 to 0165; there's no 0154 or 0155) run by themselves.*
- **Everyone is signed out once** on an https instance. Say so before you update.
- **Updated with Update now from the Control panel?** If Health then says the firewall still lets anyone reach LiveKit's ports, run `deploy/slandr firewall` on the machine and press **Check now**.
- **Ask people with the desktop app to update it.** A 0.9.21 app can't take part in parts of encryption until it does. One that isn't signed in to slandr.app, or was installed for everyone on a Windows computer, needs the new version downloaded in a browser.
- **`RATE_LIMITS=off` no longer turns every limit off;** only the requests-a-minute ceilings. A campus or an office behind one address sets `API_REQUESTS_PER_ADDRESS` and `SOCKET_CONNECTS_PER_MINUTE` instead.
- **A sign-in provider on your own network:** list its host name in `OIDC_PRIVATE_ISSUERS` before you next edit it.
- **A proxy of your own elsewhere:** set `REAL_IP_FROM` (setup's `--proxy-from`), or every visitor counts as the proxy.
- **Running from source:** an unset `NODE_ENV` now means production, and behind a proxy set `TRUST_PROXY` to its address.
- **Calls:** a browser that reached calls through UDP 3478 alone now needs UDP 7882, TCP 7881 or TURN on 443.
- **Email:** a mail server set to STARTTLS that doesn't offer it now fails rather than sending unencrypted; if mail stops, check **Control panel → Email**.
- **Behind a CDN,** purge its cache once after updating.
- **The video meter is off by default.** It's recommended for bigger instances that want video sent past its limits taken down within seconds, at a cost in CPU in every call: `deploy/voice.sh meter on`. An instance that turned it on keeps it on.
- **Turn the sign-up check on** in Access, if your instance was set up before 0.10.0.

### 🔧 Fixed
- **A reaction that doesn't go says why,** in a short note at the top of the window.
- **A channel opened again after more than a page of messages came** shows them all.
- **End goes to the newest message in one press.**
- **Home stays current while a thread you follow is busy,** in any number of tabs.
- **A voice channel, a stage and Events cast their shadow** onto the channel list.
- **A reason with its own full stop reads with one,** not two.
- **A backup server that closes the connection says so,** and that it may be refusing this address for a little while.
- **An update cut off by a reboot no longer holds the host helper for two hours.**
- **In an encrypted conversation (Experimental),** two tabs of one browser no longer trip over each other's keys, a device catches up when its page comes back into view or its connection comes back, and a browser on WebKit (the engine Safari is built on) no longer gets stuck at a change to the keys now and then.
- **One part of the server failing no longer stops the whole server,** and a limit reached in its last second says to wait a second, not a minute.
- **The start after an update doesn't restart the server again.**
- **Caddy starts under the hardened containers.**

---

## Version 0.9.21: Plugin API + Chat Locks + Banner Maker

*November 1, 2026*

### 🧩 The Plugin API
*A published way to extend Slandr.*
- **Server modules are plugins now,** written against the Plugin API, version 1: a small package, `@slandr/plugin`, under the MIT License, for the server, the browser and Tailwind. Candr's editions use it like anyone else's plugin, through the same documented entry points.
- **A plugin gets what the Plugin API offers and nothing else:** its own routes, tables, Redis keys and events, plus who's asking, permissions, counts and the audit log. Its requests carry no cookies or sign-in headers.
- **A plugin that fails a check stops the server from starting,** with a line saying which and why, rather than running half-installed.
- **The checks are guard rails, not a sandbox.** A plugin is trusted code an Admin chooses to install, running in Slandr's own process.
- **Every release carries a manifest** of what it designates for programs that extend it, each piece with the release it's been there since. CI holds the rules: nothing is removed or changed without a release's notice first.
- **Building Slandr from source** has its own page, with how to check a build has no plugin in it. Slandr's own images never include one.

### 🔒 Chat locks
*Four more of an instance Admin's locks, in Instance admin → Servers → ⋯ → Lock settings….*
- **Pause posting** freezes one server: nobody posts, reacts, votes or edits there, its Principal and moderators included, and its webhooks and bots wait too. It can still be read, voice stays open, and every member sees the reason in the message box.
- **A slow mode floor:** every channel waits at least this long between one person's messages. A channel's own slow mode can be longer, never shorter.
- **Mentions of everyone:** nobody may mention @everyone, @here or a role, the Principal included.
- **Safety settings kept on:** the server's filters, link rules, new-member wait and raid protection can be made stricter, never looser.
- **A locked permission now holds for the Principal too.** Since 0.9.0, the Administrator permission quietly gave back what the Files and Video locks withheld.

### 🎨 Banner Maker
- **Make one,** beside uploading a picture, for your profile, each server profile and a server: a colour, a two-colour gradient at an angle, or a pattern (dots, grid, waves, stripes) at a size you choose.
- **One optional line of text** across it, drawn as real text in a colour that reads against the banner, and checked by the word filters.
- **It looks the same in light and dark,** and an uploaded picture still wins; the one you made comes back when the picture goes.
- **A server's export carries its banner now,** the picture and the made one, and the import puts them back.

### 🎓 Principal, Provost and Proctor
- **A server's owner is its Principal** (it was its Master), and the two roles every server starts with are the **Provost** and the **Proctor** (the Ministrator and the Moderator). Your roles are renamed only if they still have their first name and colour.
- **Handing a server on,** the outgoing owner chooses **The role you keep**: the Provost, any other role, or none.

### ⚖️ Bans and your data
- **Bans for good come up for review every year,** on the server's Bans page and Home's **Waiting for moderators** card: **Keep…** it with a reason for another year, or **Lift** it. Left unreviewed for 30 days, what the ban keeps to spot a new account is deleted.
- **Delete account → Also delete everything I posted:** your messages everywhere, DMs included, your files, forum and gallery posts, reactions and votes. You're signed out everywhere at once, and the account goes when everything else has, with an email to say so where the instance sends email.

### ✏️ Changed
- **Home's cards make the shortest page** on a computer, each card going where the page stays shortest, still in your order.
- **The desktop app's downloads are for signed-in accounts,** and the app sends its sign-in when it looks for an update. An Admin can open them to anyone again.

### 🔐 Security
*Found in the first walk of the hardening pass, and fixed here rather than waiting for it.*
- **Giving a role needs every permission it holds,** so Manage roles can't be used to become an Administrator. Marking a role pickable asks the same.
- **Roles, channel moderators and private channel lists act only on people ranked below you.** The Claude bot skips and names anyone above its own role.
- **Signing in with an ID token sent straight to the API is refused,** so no account gets past the invite and the rules.
- **Uploads and live connections run on fixed libraries,** and only a picture's own bytes reach the picture library.
- **LiveKit 1.13.11:** its built-in TURN no longer relays over TCP or to the machine's own ports outside the media range.
- **A server error says something went wrong** instead of showing the database's message, and a Postgres restart no longer takes the server down.
- **Three sentences about encryption promised more than is true,** and now say what happens: a new recovery key doesn't lock out anyone who used the old one, a signed-out device keeps the messages it already holds, and the safety check compares devices. Encryption stays Experimental.

### 🔧 Fixed
- **A poll's question no longer pings everyone** unless its maker may mention everyone.
- **An invite's Google, Discord and GitHub buttons ask for the rules and terms,** as signing up by email does.
- **A menu near the bottom of the window opens upward,** so its last items stay in reach.
- **A restart no longer waits ten seconds** while anyone is connected; pages and bots reconnect by themselves.
- **Two instances sharing one Redis keep to themselves:** one no longer restarts the others or hears their live events.

---

## Version 0.9.20: Localization Groundwork + Hosting + Owner Titles

*October 28, 2026*

### 🌐 Localization Groundwork
*Slandr, ready for other languages.*
- **Every word Slandr writes itself,** in the app and on the server, now comes from a catalog, with real plural rules and dates and numbers in your language. What people write stays as they wrote it.
- **Your account → Language** sets yours: **Same as this browser** to start with. It's saved to your account and follows you to every device. Signed out, a picker under the sign-in form does the same for that browser.
- **The server speaks your language too,** once it has one: its refusals and errors, its emails, pushes and notices, and the front page in the instance's language.
- **For now there's only English.** Spanish, Portuguese (Brazil), French and Japanese come after the hardening pass, each marked **Beta** until someone fluent has read it. A language shows in the pickers once it's translated.
- **Instance admin → Front page → Language** picks the front page's language and the languages people can choose.

### 🏠 Hosting: how the Host role spreads
*Four ways for Users to become Hosts without an Admin making each one, each off until an Admin turns it on.*
- **Ask to host:** a User asks where they'd make a server, with an optional note, and the Admins approve or decline on **Instance admin → Hosting → Requests**. Asking can be open to anyone or only to people who meet conditions the Admins pick, and Profile shows the progress.
- **Hosts invite Hosts:** a few host invites a month for each Host, with **One generation only** so it doesn't run away.
- **Earned automatically:** a User becomes a Host once they meet the Admins' conditions (time here, a confirmed email, two-step sign-in, a clean record lately, time in a server).
- **New accounts start as Hosts,** for an instance of friends.
- **A host invite also makes an existing User a Host,** not only a new account.
- **Who made whom:** Instance admin → Users shows how each Host became one, the chain of invites behind them, and asks what happens to the Hosts someone made when their Host is taken away. A warning on Roles says when hosting can spread without you, and it's all in the Audit log.

### 👑 Your server's title for its Master
- **The Master can rename the owner's rank** in **Server settings → Roles**: "President" for a club, "Captain" for a team. It shows wherever ownership does, and it can't pass for one of the instance's ranks, however it's spelled.
- **Lock server settings is now called Manage servers,** and lets an Admin put a title back to Master.

### ✏️ Changed
- **Inside a server, pages arrive from the right,** going and coming back.
- **Scrolling up loads earlier messages** by itself; **Load earlier messages** is still there for the keyboard.
- **Storage that isn't marked as this instance's says so plainly:** "This storage isn't marked as this instance's", and **Mark this storage as this instance's?** to fix it.

### 🔧 Fixed
- **An app a release behind its server no longer breaks a page** on something the server added since. The desktop app's 0.9.18 Storage page did.
- **One of something reads as one** in the server's sentences, "1 minute" and "1 person".
- **The logo's highlight covers the address under it,** in the browser and in the desktop app.
- **A page's conflicting edit** says "Their version", and **a locked setting's refusal** no longer has a capital L mid-sentence.

---

## Version 0.9.19: Showcases + Badges + Privacy + Report a Problem

*October 27, 2026*

### 🎪 Showcases: a look inside before signing up
- **Demo accounts** are accounts made to show the features, posting conversations written for the purpose. Nobody can sign in to one. They wear one shared picture, a mask, say **Demo account** on their card, send and take no direct messages, friend requests or calls, and are left out of every count of people.
- **Demo servers** wear a **Demo** tag beside their name wherever it shows, and can name a **help channel** where a real person answers. The instance's Admins mark one; its own moderators can't take the tag off.
- **Slandr Tour** is the showcase that comes with Slandr: the Quillmoor Esports Club, a made-up club at a made-up university, with a channel for each feature, in Papyrus (Chalkboard in dark mode). `deploy/slandr showcase` builds it on any instance, tops it up when run again, and takes lines of your own. Or write a showcase of your own.
- **A tour video on a public server's page:** a minute or two that walks through the channels, under **Join**, headed **See inside first**, so a visitor can look inside before making an account. It plays only when someone presses play, and the server's card in Find a server and on the front page shows its length.

### 🏅 Badges
- **Badges on profile cards:** small round coins, each one of 48 icons in one of nine colors or an uploaded picture. Point at one, or tap it on a phone, for its name, what it's for, where it's from and who gave it.
- **Four come built in:** **Founder** and **Bug hunter**, given by hand, and **Staff** and **Years here**, which work themselves out (Staff while your role helps run the instance, Years here from your account's first year).
- **Instance admin → Badges,** for whoever holds **Manage users**: make up to 50 of your own, give one to many people at once or take it away, with **Undo** on every change and each one in the Audit log. **Give a badge…** is in Users and on a profile card too.
- **A server's own badges** in **Server settings → Badges**, for **Manage roles**: 10 to start, shown only inside that server, never with a built-in badge's name or look. They leave with the membership.
- **Your badges** in **Your account → Profile**, each with a switch to keep it off your card. There's no notification when you're given one: your dashboard's line says so, with **See your card**.

### 🔒 Privacy
*What your instance keeps, and for how long.*
- **Old records go by themselves,** once a day: a closed report after a year, a held message's record a year after it was settled, audit log entries after two years, an invite 90 days after it expired, and a sign-in as soon as it runs out, with its network address and browser.
- **Requests are logged for 30 days at most.** The server no longer logs every request or anyone's address, and the web server's logs are cut daily and deleted after 30 days. Caddy, LiveKit and the tunnel log only warnings and errors.
- **Deleting an account takes its files with it:** its banner, its pictures and banners in servers, its saved GIFs and its data download.
- **Calls no longer send your address to Google or Twilio.** Browsers in a call were given those companies' public STUN servers; now they get only the instance's own.
- **No picture or video is kept with its location, camera or dates.** Every video is copied without that data now, not only MP4 and WebM: an iPhone's `.mov`, an `.mkv`, an `.avi`, a camcorder's `.mts` and the rest, and the date and GPS a camcorder writes inside an H.264 video. AVIF and TIFF are redrawn; HEIC, DNG and Photoshop files are blanked where they lie; other raw camera files, JPEG XL and JPEG 2000 aren't taken. A video that can't be cleaned is refused, never kept as it came.
- **The Claude bot sends less, and says so.** To answer in a channel it sends Anthropic only the message it's answering and its thread, where it sent the channel's last 30 messages; a server's managers can widen a channel. It posts a notice in each server, pinned where it may, saying what it reads and that it goes to Anthropic, and its card says the same.
- **Sign-in providers' ID tokens are stored encrypted,** and **when you accepted the rules** is kept for the record, in your data download and nowhere anyone else sees.

### 🐞 Report a problem
- **Report a problem,** in your account menu (and the desktop app's new **Help** menu), tells the instance's Admins what went wrong in your own words, with a few technical details from your device and the last 20 things you did in the app, as kinds only: never what you wrote, whom or where. **What will be sent** shows all of it first. No screenshot.
- **Instance admin → Problem reports** lists them for the Admins, with a count on Health, and keeps each for 30 days. Once Slandr's public repository exists, **Send to Slandr's developers** opens a GitHub issue with the technical details only.

### 🎬 Videos wait their turn
- **Send now, it fills in later.** You no longer wait for a video to be ready: the tray shows **Waiting its turn · 2 ahead**, then **Preparing**, and your message goes at once with a **Preparing video…** box that becomes the player for everyone when it's ready. A busy server queues a video where it used to ask you to try again.
- **If one can't be prepared,** its message says so, with **Try sending it again** for you, and a notification tells you. Instance admin → Health shows the queue.

### 🏠 The dashboard and the front page
- **Home is now called the Dashboard,** everywhere you read it. Its address and your card order stay as they were.
- **A Front page card on your dashboard,** in place of the button at its foot that went unseen: **Updated** when there's news, **Rules changed** with **Read and accept** when there's something to accept, and **Write the front page** for its editors while it's empty.
- **Signed in, the front page lists the public servers** you can join, with **Open** for yours and **Join** for the rest.

### ✏️ Changed
- **`deploy/get.sh --ask`** asks setup's questions at the keyboard, and setup offers to install Docker when it's missing.

### 🔧 Fixed
- **Moving in from Discord:** a server with its own "Members" role no longer comes with two (Discord's arrives as **Members (Discord)**), the confirm page shows the server's icon, the progress bar moves through channels and roles, imported emoji say **Imported from Discord**, and the notice is titled **Discord import finished**.
- **A stage's next event says its date,** not only the weekday.
- **The gallery viewer changes the whole post at once** on a slow connection.
- **The lists in Instance admin and settings scroll** in a short window instead of squeezing their rows too small to press.
- **A sound's preview in Server settings plays** on instances behind Slandr's own web server.
- **The Guide describes the dashboard as it is,** and **red words in Dark are a little lighter.**
- **A backup made without the backup service took waiting videos with it,** and **the server's log could keep a sign-in code from a request's address.** Both fixed.

---

## Version 0.9.18: Encryption pt2 + Media Views + App Experience + Private Calls

*October 24, 2026*

### 🛠️ Running your instance from the app
*For the people who run an instance. Backups, restarts and updates are the Creator's.*
- **Instance admin → Storage** shows how much room the disk has and what fills it: attachments by server or by year, avatars, emoji, themes, data downloads, files nothing refers to, the database and the backups. A new **Manage storage** permission opens it; the Admin role holds it.
- **Clean up from the same page:** old attachments (in every server or chosen ones), waiting downloads and imports, deactivated accounts' avatars, files nothing refers to. Every cleanup says how many and how big first. A removed attachment leaves its message in place with "File removed to make room"; nothing here removes messages.
- **After updating, press "This storage is this instance's" once.** Cleaning up files runs only in storage the instance knows is its own, and storage that already has files in it is never claimed by itself. So on an instance upgrading to 0.9.18, the Creator presses **This storage is this instance's** in **Instance admin → Storage** once, but only if no other instance (a staging copy, say) uses the same folder or bucket. Until then everything else works; only removing files waits.
- **Before the disk fills,** a strip across Home and Instance admin says how much room is left, and under 1 GB uploads stop with a plain message while reading and posting go on. Docker's logs are rotated now instead of growing until the disk is full.
- **Instance admin → Backups:** the last backup, or why it failed in plain words; **Back up now**; the nightly backup's time; every backup with its size and the exact command to restore it. A small backup service of its own makes them now, so the nightly backup no longer needs cron, and it's on from setup.
- **Copies off the machine:** every backup sent with restic to an S3-compatible bucket (Backblaze B2, Cloudflare R2, Wasabi, Amazon S3…) or another server over SSH, encrypted before it leaves, only what changed. You're shown a key once: keep it, since without it the copies can't be read.
- **Instance admin → Health** is `deploy/slandr doctor` in the app: every service, the site's certificate, memory and disk, with what's wrong first and what to do. **Test from this browser** checks that voice can be reached, **Recent errors** shows the last day's errors with secrets taken out, and **Restart** says first what it interrupts.
- **Update now.** When a newer Slandr is out, Health shows its notes and **Update now**: a backup first, then the update, step by step on the page. If the new version won't start and the database wasn't changed, it goes back by itself. Meanwhile visitors see a page saying the instance is updating instead of an error.
- **The host helper** is what lets restarts, the machine's checks and Update now happen without SSH: a small helper on the machine that takes only a short list of requests and never runs a command it's handed. `setup.sh` offers it, and so does the first `deploy/update.sh` you run at the keyboard after this update, once. Or any time: `deploy/slandr helper install`.
- **Instance admin asks for two-factor authentication:** a strip, while 2FA is off, for everyone who can open it. A request, not a rule.

### 📦 Installing, made simpler
- **Setup with nobody at the keyboard:** `deploy/setup.sh` takes every answer as an option (`deploy/setup.sh --help`) and asks only what wasn't given. sudo is asked for once, at the start, saying why.
- **A one-line installer,** `deploy/get.sh`, installs git and Docker on Debian or Ubuntu if they're missing and runs setup, asking only for your domain. Its short address, get.slandr.dev, goes online in 0.10.2.
- **The first-run page tests voice,** so closed ports show at your first sign-in, not your first call. The self-hosting guide is now pages on the docs site, the quick path first.
- **One-click templates are built** for DigitalOcean, Coolify, Dokploy, CasaOS and umbrelOS, to be published at 1.0.0. A DigitalOcean instance starts on a temporary address, and Health's **Use your own domain** moves it to yours.

### 📞 Calls in direct messages and groups
- **Start a call** or **Start a video call** at the top of a conversation rings the other person, or everyone in a group (up to its 10). A DM call unanswered after 20 seconds is a missed call.
- **The ring** is a card at the top right with **Decline**, **With camera** and **Answer** (the whole screen on a phone), on every device you have open, stopping everywhere once you answer on one. The installed app gets a push, the desktop app brings its window forward, and each sound set has a ring.
- **Declining is never announced:** the caller sees no answer. Invisible still rings, and a muted conversation rings without a sound. **Settings → Privacy** sets who can ring you: everyone you share a server with, friends, or nobody.
- **The call is a server call's,** cameras, screen sharing and **Report a call problem** included, with the chat beside it, **Join** in the conversation while it runs and "Call · 12 min" or "Missed call" in its history.

### 🔒 Encryption, still experimental
*Experimental, like the rest of encryption, until 0.10.0's review.*
- **A call in an encrypted conversation is encrypted end to end too,** marked **Experimental**. It needs the desktop app or a current browser that can encrypt calls; anywhere else it says where to join instead, and nothing is sent unencrypted. Calls in servers aren't end-to-end encrypted.
- **Reactions and polls are sealed:** the instance can't tell which emoji is on which message, and each device counts reactions and votes itself. No link previews there either, so the instance never learns a link was shared.
- **A reported encrypted message is checked:** Admins see whether it's exactly what was sent, and still can't read the rest of the conversation.
- **Your data download** can include your encrypted conversations, decrypted on your own device.

### 🚫 Someone banned coming back
- **A new account belonging to someone banned is noticed.** A ban keeps a few things the instance already knows about the account (its email however it's dressed up, its sign-in accounts, a mark on its devices, recent network addresses) in a form that can be compared but never read back. Someone joining who matches waits for a moderator: they read and react, but can't post, and only listen in calls.
- **Moderators decide** in **Reports → Held → Members**, with who was banned, when and why, and how strong the match is. It all goes when the ban does. It raises the cost of coming back; someone with a new device, network and email still gets through.
- **Deactivate for abuse** keeps someone from signing up again, and **report a person** to the instance's Admins from a conversation or their profile card, outside any server.

### 🎙️ Voice that a raid can't flood
- **A limit on people talking at once in one voice channel,** set in **Instance admin → Voice and video** from what a machine that size carried (15 on a small VPS), and lower per channel if a server likes. In a full channel, **Let me talk next** puts you in line, and when someone stops the first in line has 15 seconds to unmute. Nobody's microphone is ever opened for them, and the server enforces it, not only the app.
- **People in one call,** worked out the same way (60 on a small VPS).
- **New members listen first:** someone in a server's new-member wait can join voice to listen, and talk once it ends.
- **The raid alert can mute everyone who joined in the last hour,** undone with one press, and a lockdown now holds those who joined during the alert.

### 🌐 The front page and public servers
- **About is now the Front page.** Its **Search and sharing** sets a title, description and preview image for search results and shared links, codes for Google's and Bing's webmaster tools, and **Keep this instance out of search engines**.
- **Each public server has its own Search and sharing,** and 18+ servers are always kept out of search engines.
- **Server banners:** a wide picture on a server's page, its card in Find a server and on the front page, and in shared links, and if you like at the top of the channel list. A public server without its own preview image draws one from its icon, name and color, or its banner.

### 🖱️ Right click, everywhere
- **One menu, on a right click or a long press,** for a message, a person, a server, a conversation, a channel and someone in a call, from the keyboard too (**Shift + F10**). In the desktop app, text, links and pictures get **Copy**, **Paste**, spelling suggestions and **Save image as…**.
- **New in them:** **Mark unread** on a message, **Mark as read** for a whole server, **Mute conversation** and **Close conversation**.

### 🖼️ Galleries, Media and video
- **Galleries:** a forum can use the **Gallery** layout, each post shown by its first picture in masonry columns, or a square **Grid**, **Large** or **List**. Discord's media channels import as galleries.
- **Media:** every picture and video in the server's channels you can read, newest first, from a button in each channel's header.
- **Videos play in the page.** An MP4 or WebM plays in place, with location and camera details taken out of the file before it's kept. Other videos stay downloads.
- **Alt text** on pictures, and **Sensitive** pictures blurred until someone presses **Show**. PNGs stay lossless, so screenshots and pixel art keep every pixel.

### 🎨 A server's own theme
- **Server settings → Theme:** a server can wear one of the instance's themes, or one uploaded for it alone, with a dark partner for members on a dark theme. You see it inside the server; Home, messages and settings stay in yours. **Use servers' themes** in Appearance, or **Use my theme here** in a server's menu, keeps your own.
- **Admins stay in charge:** uploads can be turned off or removed and **Theme** locked. Every theme's fonts are now rebuilt by the server before they're kept.

### 📜 Long channels stay quick
- **A channel, thread or conversation draws only the messages around you,** so one with thousands loaded is as quick as a short one: on a slow computer with 3,000 loaded, a new message took 5.6 seconds to show and now takes about half a second. The browser's **Find in page** sees only what's drawn; **Search** finds the rest.

### 🖥️ The desktop app
- **Updates look like Slandr:** a small window in your theme while it installs, then the app opens again where you were.
- **It asks before unsaved changes are lost** when you quit, restart for an update or reload, and **only web and email links open outside it.**

### ✏️ Changed
- **Confirm it's you** before things that outlast a session: making a bot or a token, giving a role an admin permission or someone a role that opens Instance admin, making a reset link, turning off someone's 2FA. **A first password** for an account that signs in only through Google, Discord, GitHub or OpenID Connect needs a fresh sign-in.
- **Pointing an OpenID Connect sign-in at another issuer disconnects the accounts connected through the old one;** the Sign-in page says how many before you save.
- **Pages that save with their own button ask before you leave them,** and on a touch phone a dialog no longer brings up the keyboard until you tap a field.

### 🔧 Fixed
- **Loading history with a deleted message in it read every message on the instance.** It looks up only that message's replies now.
- **In Safari, a picture loading above where you're reading no longer moves it.**
- **On Windows, a taskbar pin stopped holding the app after an update,** leaving a second icon. The first start of 0.9.18 repairs it; if two still show, sign out of Windows and back in.
- **Polls didn't send** on an instance reached over plain http, **archives waiting for an import were lost in an update**, and **a full disk left half-written files behind**.
- **Lists could go back to an older answer,** bringing back an unread dot you'd cleared or a deleted channel.
- **A server's lockdown and raid alert reached every member's app;** now only its moderators get them.
- **Setting up a second copy of Slandr on the same machine took over the first one.** It stops now and says where the running install is.

---

## Version 0.9.17: A Claude Bot That Sets Up Servers, and Sound Sets

*October 18, 2026*

### 🤖 The Claude bot sets servers up
*For instances that run the Claude bot add-on, with their own Anthropic key.*
- **Ask it to set a server up or tidy it.** Someone who can manage a server asks the bot in one of its channels: "make a welcome channel and a Builders role people can pick", "turn on onboarding with these rules", "add a Build night event on Friday at 7". It looks at the server as it is and answers with a plan: a list of every step it will take. Nothing happens until that same person says yes. Then it makes the channels, categories, roles, channel permissions, onboarding, events and pages, and reports what it made with links.
- **Careful with what can't come back.** Deleting a channel that has messages, or a role people hold, needs a yes that names it ("yes, delete #old-chat"). **Undo** takes back what its last plan made. It works only within the roles you gave it, and the audit log names it like anyone else.
- **Templates.** "Describe this server" writes the server's layout as plain text you can keep, edit and give to another server: "set this server up like this: …". It keeps the target server's own name, description and icon.

### 🙋 The Claude bot answers support
- **Pick the channels it answers in without a mention:** every new thread, or every message, with your own instructions for each channel. Forums work too: it answers each new post.
- **It answers from docs.** Slandr's install and admin guides come with it, and you can add your own pages channels.
- **It hands over** to a role you choose when it isn't sure, and limits how often it answers one person.
- **Its settings are a page in the server**, `#<bot name>-settings`, which only people who manage the server see. Edit it there, or just ask the bot ("answer every new thread in #install-help"): it shows the change and writes it on a yes.
- **Pasted a password or a token?** The bot tells you to delete it and change it. It never sends it on to Anthropic, and where it's allowed to remove messages, it removes it for you.

### 🔊 Sound sets
- **Voice → Sound set** picks how Slandr sounds on this device: **Classic** (as before), **Blip** (soft, low blips, like an old console), **Chime** (small bells) or **Wood** (short wooden knocks), with **Hear it** to try each one.
- **A new, softer message sound** for anything else you're told about: a direct message, a reply in a thread, a server you've set to All. Classic keeps it silent, so nothing changes until you pick a set.

### 👥 Friends and your profile
- **Add a friend is a list you can search.** It shows the people you already share a server or a conversation with who aren't your friends yet, with **Add friend** beside each. Type a name to find someone. Nobody else is listed, so nobody outside your servers can look you up. Your friend link is still there for everyone else.
- **See your profile card as you edit it.** Profile now shows **How your card looks**, updated as you type and pick: your name, avatar, banner and About, before you save. In a server's tab it's that server's card, with your nickname and your role there. In a wide window it sits beside the settings and stays in view.

### 🔧 Fixed
- **Six of the Claude bot's settings did nothing when set in `deploy/.env`.** They reach the bot now.
- **`deploy/slandr doctor` said the site was broken** on a fresh install where HTTPS is handled by a proxy or tunnel in front. It now checks what it can reach itself, and only warns about the rest.
- **Setting up on a machine without cron** (Debian's and Fedora's cloud images) ended with an error after Slandr was already running. Setup now warns at the start, and the guide installs cron. The guide also has the steps for Fedora, AlmaLinux and Rocky Linux.

---

## Version 0.9.16: Wide Windows and Calls You Can Count On

*October 17, 2026*

### 📞 Calls that come back
- **A call that drops comes back by itself.** If your connection goes away for longer than LiveKit's own retries, the call says Reconnecting… and joins again with a fresh token, for about two minutes before it gives up. Mute and deafen stay as they were, and a camera that was on comes back on. It only does this in the tab or device you last joined from, so if you move to your phone mid-drop, the old one ends quietly with "You joined voice somewhere else."
- **Video no longer sticks at half its frames.** After a few seconds of delay or a slow upload, everyone else's camera stayed at ten frames a second for you, long after your network was fine again. LiveKit's bandwidth estimation now runs in send-side mode, and the picture comes back at full rate once the network does. Nothing to do when updating.
- **"Weak connection" now also comes from what your call measures.** A call losing a tenth of its packets used to say nothing. It shows from 8% of voice packets lost, and goes away under 4%.
- **Report a call problem.** In a call's menu (the ⋯ beside the voice bar's channel name, at the top of the call page, or on a phone's call screen), and on the channel's page for five minutes after you leave. You see exactly what will be sent before you send it: how the call connected, round trip, packet loss and jitter, the codec, your devices' names, your app and its version, reconnects, and your own words if you add them. No sound or video, and nobody else's name. Admins read them in **Instance admin → Call reports**.

### 🖥️ Wide windows
- **Settings pages use a wide window.** At 1,440 px and narrower nothing changes. Past that the column grows, up to 1,280 px for forms and 1,920 px for tables and the two-pane editors, and each page lays itself out for the room: Appearance's themes six across with the preview beside them, forms in two columns of sections, permissions two across. Text keeps a readable width.
- **Zoom, in Appearance.** 80% to 150%, kept on this device. In the desktop app it's the window's own zoom, and **Ctrl** with **+**, **−** or **0** steps through the same list. In a browser the setting points you to the browser's own zoom, which it keeps for the site.
- **Names shrink before they're cut.** A server's name in a phone's top bar steps down from 20 px to 18, then the bar closes up (smaller buttons and avatar), then 16 px, and only then gets an ellipsis. A channel's name in the header on a computer goes 34, 30, 26 first. In the channel column, your own name at the foot, the server's name at the top and the voice bar's line step down the same way. Short names draw exactly as before.

### ⚡ Quicker to open
- **The emoji picker opens at once** and fills in the rest while you look. Hovering an emoji no longer redraws the whole grid, so the highlight keeps up with the pointer on a slow laptop. The emoji list loads in the background after the app starts.
- **The GIF picker** asks for Search's first page as it opens, and each GIF shimmers in place until it arrives.

### 📱 Install the app, phones first
- The page starts with **On your phone**: on a phone, its own steps (Safari on an iPhone, Chrome's Install button on Android); on a computer, a QR code to scan with your phone's camera, with both phones' steps side by side. **On your computer** follows, with the desktop app first. Each part says briefly why: notifications even while it's closed (on an iPhone the only way to get them), a count on the icon, push to talk in any window, calls from the tray.

### 🔧 Fixed
- **The desktop app opened a passkey prompt by itself** on the sign-in page: Windows' passkey dialog appeared the moment the page opened, with no click. It no longer starts that request; **Sign in with a passkey** works as before.
- **Installing many themes in a row stopped after ten,** and the Themes page went grey. Theme installs have their own limit now (twenty themes in ten minutes), a refusal says how long to wait, and the page shows it as a sentence.
- **A page that failed to draw left a grey screen.** The app now catches it: "Something went wrong on this page", with **Reload** and **Go back**, and the side menus still working.

---

## Version 0.9.15: Two Theme Packs and More Link Previews

*October 16, 2026*

### 🎙️ Your microphone in a call
- **A microphone that stopped in a call no longer leaves you silent.** If your microphone dropped out a few seconds into a call (a headset switching modes, another app taking it, a USB headset reconnecting), Slandr kept saying "Voice connected" while nobody heard you. Now the microphone is opened again with your own settings, and if it won't come back the call says **Microphone stopped**, with **Try again**.
- **The call tells you when your microphone hears nothing at all.** After about twenty seconds of total silence while you're unmuted, often a mute button on the headset itself, the call says "Your microphone isn't picking anything up. It may be muted on your headset or in your system's sound settings." A quiet room doesn't set it off, and **Dismiss** puts it away.

### 🎨 Two theme packs, free
- **The Stationery Set:** Papyrus, Blueprint, Chalkboard, Architect, Newsprint and Notebook. Reed paper, a cyanotype, a green slate, drafting paper, a newspaper and a ruled notebook with its red margin.
- **The Developer Set:** Log, Phosphor, Manpage, Syntax, Greenbar and Punchcard. A terminal, an amber screen, a man page, an editor, fanfold printer paper with its feed holes and a punched card.
- **Free and MIT licensed,** like the six premium themes (Arcade, Vice, Grid, Abyss, Sorbet and Daybreak): eighteen themes in all, each a package an Admin installs in Instance admin → Themes, with its fonts.

### 🧾 Themes can do more
- **Paper you can feel:** a theme can lay one of Slandr's fifteen textures (grain, a slate's haze, a newspaper's dot screen, a card's punched holes…) on the chat, the columns beside it, or Home and calls.
- **Ruled lines and a margin,** like a notebook's, and **feed holes** down the chat's sides, like printer paper's. Both stay on the page you write on, never Home, calls or settings.
- **The install check measures text over all of it,** so a texture can't make words hard to read.

### 💻 Code blocks are colored
- A code block that names its language (```` ```js ````, ```` ```py ````, ```` ```sh ```` and the other common ones) is colored in your theme's code colors. Every theme has them: Light, Dark and Midnight have new ones, and Blueprint, Chalkboard and Newsprint bring their own. Slandr only colors the words, so copying a block copies its text.

### 📅 The date in the chat
- **A line with the day** stands above each day's first message: "Today", "Yesterday", "Wednesday, October 14".
- **Point at a message's time** (or Tab to it) for its full date and time. Edits, held messages, a thread's last reply and search results say their date when it isn't today.

### 🔗 Link previews for many more sites
- **Fifteen more sites get cards:** Discord invites, Steam, Twitch, TikTok, GitLab, Codeberg, Apple Music, Apple Podcasts, Mixcloud, Dailymotion, Loom, Figma, Pinterest, the Internet Archive and OpenStreetMap. A player (TikTok's, Twitch's, a map) loads only when you press it.
- **Adult content shows no picture:** a Discord server marked not safe for work, a game Steam asks your age for, a video flagged explicit, a Twitch stream for mature audiences. When a site's answer doesn't say, the picture stays hidden.
- **More sites, pictures held back,** for Admins who want them: Reddit, X, Bluesky, Tumblr, Flickr, Imgur, Streamable and Giphy, off until an Admin turns them on. Their cards show the words, and a picture waits for **Show picture**.

### ➡️ Moving between channels
- **The channel slides in from the right** beside the channel list, and the list, the server bar and a docked call hold still. Back brings it in from the left. With Motion on Calm it fades, and on a phone it's simply there.

### 🏛️ For Admins
- **Twitch previews** need your own free Twitch app, entered in Instance admin → Messages. If Twitch later refuses it, that page says *Not working*.
- **More sites, pictures held back** is in Instance admin → Messages.
- **Reinstall Grid** from its new package for its solid top bar.

### 🔧 Also
- **A Home card with nothing to show takes no room,** so a quiet day no longer leaves an empty column.
- **Midnight's and Grid's glow along the channel list reaches the top.**
- **Grid's bar across the top is solid black,** and so is a settings page's ground.
- **A code block sits on the panel color** so its colors read well.

---

## Version 0.9.14: Home's cards

*October 15, 2026*

### 🏠 Home knows what's happening
- **Live now.** The voice channels with someone in them and the stages that are live, in your servers: friends' calls first, with their faces. **Join** takes you straight in, a stage's **Listen** joins its audience, and your own call says **You're here**. The card is there only while a call is on, and it changes as people come and go.
- **Coming up.** The events in your servers in the next seven days, one that's happening first: "Starts in 40 minutes", "Tomorrow, 10:00 AM", with **Interested** right on the card.
- **Waiting for moderators.** If you moderate somewhere, held messages and open reports as one number, a row per server, each opening that server's Reports page. It's there only while something waits.
- **Instance health.** For Admins: a server locked down or under a raid alert, email never tested while sign-up needs it, a mail server change waiting for the Creator, or a newer Slandr. Each row leads to the page that answers it, and each goes only to whoever can answer it.
- **Friends in a call show it on the Friends card:** "In #squad · Workshop", with a green speaker.
- **The headline says what the cards know:** "Priya and 3 others are in a call, and Saturday work party is tomorrow at 10:00 AM."

### 🧩 Home, your way
- **Push a card away** with the arrow in its head: it slides out and the cards under it close the gap. On a phone, **Undo** is right there.
- **Customize ›** at the foot of Home opens **Appearance → Home's cards**: every card that's for you, **Move up** and **Move down**, a switch to bring back one you pushed away, and **Put them back as they were**. A small map shows where they'll land. Your choice follows you to every device.
- **A new order:** the cards about right now lead, and a card that comes or goes never shuffles the others sideways.

### 🔔 Notices
- **Clear all.** With two or more notices waiting, a row says how many and clears them in one go. A notice that a message of yours wasn't posted stays until you close it, since it holds your words.
- **No more piles about the same thing.** A setting locked, unlocked and locked again is one notice, the newest, not three.

### 🪪 Profile cards
- **One card for everyone, whatever shape their picture is.** In a theme with square avatars, a square picture no longer sits in a round hole: every card has its band, the avatar on its edge in a ring of its own shape, and the name below. The little online dot tucks into a square corner too.

### 🌙 Midnight and Grid
- **Their glow comes from the brighter side.** On these themes depth is a glow of your accent, and it used to pour out of the darker surface. Now each edge is lit from the brighter one: Midnight's channel list glows onto the chat, Grid's chat glows up into the header, and the header over a chat and the column at the right are edged by the glow instead of a grey line. Grid's right column is black like the rest. Light, Dark and the other themes look exactly as they did.

### 📱 On a phone
- **Drag from the left to open a server's channels.** From anywhere in the left half of a channel, the list follows your finger; let go a third of the way out or flick, and it's open. Drag it back to close it.

### 🏛️ For Admins
- **Order the instance's themes** in Instance admin → Themes. People see them in that order, after Light, Dark and Midnight.
- **GIF ratings** in Instance admin → Messages: G, PG, PG-13 (the default) or R for Klipy's search. In a channel marked 18 and over, people who've said they're 18 or older get R.
- **Slandr here** on Instance admin → About shows the version you run, with a switch to check for a newer one once a day. The check needs the address of Slandr's public releases, which comes with the public release, so it can't be turned on yet.

### 🔧 Also
- **GIF search's filter actually applies.** Slandr asked Klipy for a rating it doesn't read; it now sends Klipy's real content filter.
- **An age-restricted channel's call and events stay closed** to anyone who hasn't answered the 18-or-older question, as the channel itself is.
- **A display face's last letter isn't cut off at the right** in titles anymore (Vice's script above all).
- **Instance admin's Themes page is on a phone's menu.**
- **Home's lists are much lighter on the server:** a few questions to the database where there were a few for every server you're in.

---

## Version 0.9.13: Visual Language & Calls Rebuilt

*October 14, 2026*

### 🎙️ Calls
- **Everyone in a call is one tile, and the tiles fill the room.** Voices and cameras share one card, with the name clear of the ring that shows who is talking, and the grid gives everyone the largest tile that fits your window.
- **Nothing is drawn over a share.** Whose screen it is, its volume, **Full screen** and **Stop watching** are one bar under the picture. The others sit beside it or under it, whichever leaves the picture bigger; **Your account → Appearance → People during a share** pins them to one side.
- **The buttons stay where they are.** **Mute**, **Deafen**, **Camera**, **Share**, **Sounds**, **Invite** and **Leave** keep their places whatever happens. One you can't use stays, dashed, and says why: a moderator muted you, every camera is taken, the call is reconnecting.
- **Full screen is the picture alone,** for the speaker too. The controls come when you move the pointer, tap or press a key, and go three seconds later. **People** brings everyone in the call up in a row under the picture.
- **A call fits a short window:** a phone on its side, or a browser with something docked under it. The picture takes the full height that's left, with the people at its left and its controls at its right.
- **The bar under the channel list is the column's full width,** with the way back to the call, then **Mute**, **Deafen**, **Camera**, **Share** and **Leave**.
- **Cameras in a call** (Your account → Voice): **Fill the tile**, as before, or **Whole picture**.
- **Fixed:** a share's volume follows its slider at once; the speaker's picture no longer goes blank when the speaker changes; a notice that came while you were in full screen is no longer hidden behind the picture; a live stage in a server with no voice channel said "Nothing is on".

### 💬 Reading and writing
- **A channel opens where you stopped reading.** One with unread messages opens at its **New** line, with the end of what you'd read above it, however long ago that was. It used to open at the newest message.
- **Go to the newest message,** a round button at the bottom right, shows when you're more than a screen up, with a count of what has arrived. It replaces **Jump to the present**.
- **A channel is read once its newest message has been on your screen,** not as soon as you open it.
- **A message's tools in one step.** Point at a message and its toolbar is there: two quick reactions, **Add a reaction**, **Reply in a thread**, and a **^** that lists the rest by name (Pin, Edit, Forward, Copy link, Report, Delete). The **⋯** in between is gone. On a phone you still tap the message.
- **The message box is one box.** The text, then its tools and **Send**, on one row; the tools move to a row under the text when it passes one line. On a phone the **+** is at the left and **Send** at the right. A box you can't write in says its whole sentence.
- **What you type and don't send is still there when you come back,** in every channel, conversation, thread, forum post and page discussion, also after the page is loaded again. Drafts stay on the device you wrote them on, and signing out removes them. In an encrypted conversation a draft lasts while the page is open.
- **Threads, posts and short channels start at the top** of their page instead of hanging at the bottom.
- **Fixed:** what you had typed to one person followed you into the next person's message box. Each conversation has a box of its own.

### 🪟 Members, threads and pins
- **Members, a thread, the pinned messages and the threads you follow are one column at the right,** the whole height of the page. The header's buttons are in a row under the column's title while it's open: press another to change what it shows, or the open one, or the **›** at its top, to close it.
- **Opening it no longer re-wraps the chat.** The messages keep their width, and the line you were reading stays where it was.
- **Nothing you press is under the column.** The message box and the scrollbar stop at its edge, and a poll, a file, a picture, a link preview and the reactions end there. On a narrower window it covers the ends of long lines until you close it.
- **Members is closed until you open it,** and stays as you left it after that.
- **Changing from one to another, the column eases to its new width** where it used to snap.
- **Someone's card from the members list stands beside the column,** clear of it and above the message box.
- **A page keeps its room beside its discussion:** in a window with no room for both and the list of pages, the discussion's column pushes the page and the list to the left, and they come back when you close it.
- **The conversation list is headed Messages,** is as wide as the channel list, and has your account at its foot.

### 🏠 Home
- **Home is cards.** One headline says what is new since you were here; under it **Direct messages**, **Mentions** and **Threads you follow** (while there is something new), **Friends**, **Your servers** and **Themes**. A card's foot opens the whole list as a page of its own.
- **Themes is a card** of small drawings you press, with the accents under them. It replaces the Theme button.
- **On a phone, Home has no rail:** Your servers is a card there.
- **With a theme that has its own accent,** the Themes card says so, with **Use my accent** right there.
- **Fixed:** a mention from someone you blocked no longer counts on a server's icon, on Home or beside its channel; the rail could show the wrong mention count for a mention that arrived just as Home opened.

### 🎞️ Motion
- **Motion** (Your account → Accessibility): **Full**, **Calm** or **Off**. Calm fades things in and out and slides nothing across the screen; Off makes things appear and disappear, and is what you get while your device's reduce-motion setting is on, until you choose. Everything below follows it.
- **Things leave the way they came.** A menu drops from its button and goes back up; a sheet, the channel drawer and a dialog go back where they came from, a little sooner than they arrived; a notice slides out by its own edge.
- **Going somewhere new, the page arrives** from the left while the page you leave fades under it; going back, it comes from the right. Moving between channels moves nothing, and messages never animate.
- **What's loading shows its shape** where the app said "Loading…", and what replaces it settles in from the left.
- **What you can press glows under the pointer,** the keyboard's ring is the same glow, stronger, and a row gains a bar of your accent at its edge.
- **Small moments:** an unread dot breathes once when something new arrives while you watch, **Send** tightens when there's something to send, and a server's icon on Home leans toward the page under the pointer.
- **In a call, tiles slide in and out,** and the others glide over to make room.
- **The page has depth.** The top bar casts a shadow down over the page, the page casts one onto the list beside it, and Home's cards lift off it: soft on Light, deeper on Dark, a glow of your accent on Midnight. The lines that divided them are gone.

### ⌨️ The keyboard and screen readers
- **Your account has an Accessibility page,** with **Motion** and **Spoken updates**.
- **The message list is one stop.** Tab lands on the message where you're reading; Up and Down go from message to message, the one you're on shows its tools, and Enter opens the full list. A message can be reacted to, replied to, edited, pinned, forwarded, reported and deleted without a pointer.
- **Opening a channel or a conversation puts the keyboard in the message box;** every other page puts it on its heading. **Skip to messages** and **Skip to the message box** are the first two stops of a channel's page.
- **A menu takes the keyboard as it opens,** and someone's card from the members list holds it until you close it.
- **A screen reader is told what happens:** a new message where you're reading, a mention or a direct message somewhere else (who and where, never the words), people joining and leaving your call, and every notice. **Spoken updates** turns the first off. Opening a channel no longer reads its whole history aloud.
- **Windows High Contrast** and other forced-colors modes: switches, dialogs and sheets have an edge, and what is on, chosen or current is marked.

### 📱 On a phone
- **A banner for your call.** While you're in a call, every other page has a banner under its header: the way back, **Mute** and a hang-up. It slides in over the top of the page, so what you were reading no longer jumps when a call starts or ends.
- **You can run a stage from a phone.** The **⋯** in a stage's header has **Edit topic…** and **End the stage…**. Ending a stage asks first, on a computer too.
- **Small controls take a finger.** Switches, steppers, color swatches, small pills, and the buttons where a missed tap matters (**Accept**, **Decline**, **Unpin**, **Revoke**, **Ban**) are 44 px to the touch. Nothing changes size on a computer.
- **One thing at a time.** A dialog or menu opened from the channel drawer or the member list takes its place instead of piling on top, and the drawer or list is back when you close it.
- **More of settings fits:** choices that wrapped are a stack of cards, in dialogs too, and rows that ran off the edge (Notifications, Reset requests, Safety, Channel permissions, Friends → Pending) have a line for each part.

### 🔑 Staying signed in
- **You stay signed in while you use Slandr.** Every browser, and the desktop app, was signed out a week after signing in, whatever you did in between. A device you haven't used for thirty days is signed out (it was seven).
- **If your session ends while Slandr is open,** the page goes to the sign-in page, says so, and brings you back to where you were once you sign in.
- **The app reconnects by itself** however long it was offline, and at once when the network is back. The desktop app no longer needs a restart after a long time in the tray.

### ⚙️ Settings
- **One way to save.** A bar appears at the foot of a settings page only while something is unsaved, with **Undo** and **Save changes**, says "Saved." and goes. It replaces the Save buttons that were always there.
- **Leaving with unsaved changes asks first:** "Leave without saving?", with **Keep editing** and **Leave without saving**.
- **Every settings page starts in the same place,** with the same width, and its one headline is bigger; on a list it is the number (**48 members**).
- **Every switch between a few choices is one kind of box,** and the arrow keys move the choice.
- **Roles, permissions and Instance admin's tables fit a tall, narrow window** (a monitor on its side): the list of roles is a strip above the editor, and an email is no longer cut.
- **Dropdowns are the app's own** everywhere, a sheet on a phone. Text boxes grow with what you write.
- **Fixed:** on Your profile → In a server, **Cancel** and the **X** of the avatar dialog saved what you'd typed. They only close the dialog now.

### 🌙 Dark, Midnight and themes
- **Dark and Midnight read more clearly.** Borders, hovered and selected rows and gray text are a step clearer, a channel's unread dot is your accent, and red words can be read. In Light, small gray, green and amber text is a step darker.
- **Leave is one red** in every call, in every theme.
- **A theme's tile on Appearance shows the theme's accent and its backdrop,** a server's icon follows a theme's corner for pictures, and a theme's glow is never on text.
- **A theme's moving backdrop is still with Motion on Calm or Off.**
- **For theme makers, theme format 4:** a theme can set the color of the words on a red button, and choose a plain shadow or a glow for its depth.
- **Fixed:** an open dialog washed the page behind it to grey in Dark and Midnight. Its shade is black in every theme. A display face's tallest letters, a script's above all, were cut off in a title.

### 🔐 Security
- **A new mail server waits for the Creator.** Whoever runs the mail server can read every password reset link, so in **Instance admin → Email** a change by anyone but the Creator is a proposal until the Creator approves it, and the Creator hears of it first through the old one. Only the name it sends as changes at once.
- **Changing the mail server asks for your password again,** and your 2FA code, unless you signed in within the last five minutes.
- **Admins and the Creator have a password.** A role that opens Instance admin isn't given to an account that signs in only through a provider.
- **A session left open somewhere can't add a way in:** connecting a provider or a passkey to an account with no password, or connecting a second account of a provider you already have, asks you to prove it's you first.
- **Looking into a server read-only is read-only,** and the look ends in open tabs when its permission does.
- **Fixed:** someone holding **Manage email** or **Manage access** could collect the saved mail password or a sign-in provider's secret; any member of a server could read its Safety page, filter words included; an Admin could answer another Admin's password reset request.

### 🏛️ For moderators and Admins
- **After you handle a report it stays in place,** as a card that says what was done, with **Next** and **Finished**. Nothing opens by itself.
- **Giving someone an instance role with administrative power asks first** (Instance admin → Users). The question says what the role lets them do: for the highest role, in every server, to every account and to the instance's own settings.
- **Instance admin → Users lists the servers someone owns:** one or two by name, more as a count that opens the list.
- **Installing a theme checks more than its text:** the keyboard's ring, the words on a red button and on Leave, and a switch's chosen option. A theme whose own colors fall short isn't installed; where only some people's accents would draw weakly, the dialog warns and lets you install.
- **The audit log says Automatic** for what nobody did (a raid spotted, a lockdown or a ban ending by itself), where it named "A deleted account".
- **Updating:** six small migrations run by themselves, and the web container now compresses what it sends behind a proxy. **If anyone but the Creator ever held Manage email or Manage access,** replace the mail password, and any OpenID Connect secret, at their providers.

### 🔧 Also
- **Quicker where it was slow:** a busy channel keeps up, opening Members beside a long channel no longer stutters, and a text channel has less to download.
- **Times follow your time zone** if you cross one with Slandr open.
- **Fixed:** a long message pasted into the box could leave the conversation a few lines above its newest message.
- **Fixed:** in Channel permissions, a role or person you'd just added dropped out of the list when you set someone else's switches.
- **Fixed:** a file removed from the message box just as its upload finished could stay on the server.

---

## Version 0.9.12: keeping servers safe, the second round

*October 9, 2026*

### 🧹 Filters
- **A filter is a set of words with one answer.** Refuse the message, refuse it and time the sender out, hold it for a moderator, or let it through and report it. A server keeps up to 25, each with its own words.
- **Each filter reads the channels you choose** and skips the roles you name. Nobody else is skipped.
- **Dressed-up spellings are read through:** `f r e e nitro`, `fr33 n1tro`, look-alike letters, letters held down. A phrase can be allowed all the same, and **Try a message** shows what a filter would do before you save it.
- **Filters read everything written,** not only messages: forum titles, polls, pages, events, nicknames and profiles, and the names of sounds, emoji and GIFs.
- **Your word filters are still there,** as your first filters, working as they did.

### ⏸️ Held for a moderator
- **A held message waits.** Its sender sees it in place, dimmed, and can delete it. Nobody else sees it.
- **Server settings → Reports → Held** is where moderators answer: **Post it**, or **Don't post it** with a note if you like. The sender gets their text back either way it isn't posted.
- **Three days without an answer** and it's dropped, and the sender is told.

### 🔗 Links
- **Link rules:** no invites to other servers, no known scam sites, only the sites you name (or all but those), and channels that take no links at all.
- **An invite to your own server always passes.**

### 🚨 Raids
- **A burst of joins is spotted.** Moderators get a banner in every channel and a notice, with **See who joined**: the people, how old each account is, and the invite they used.
- **A server can lock down by itself** when that happens, and lift again after a while. Off until you turn it on.
- **Turn away brand-new accounts,** always or for an hour after a raid.
- **The spam limits' numbers are yours to set:** how many messages, how fast, how long the timeout.

### 🧽 Cleaning up
- **Delete recent messages…** on someone's card: everything they wrote in the last hour, day or week, counted before it goes.
- **A ban can have a length:** a day, a week, a month, or until a date. It ends by itself. A ban can also take the person's recent messages with it.

### 🔞 Age-restricted channels
- **Mark a channel 18 and over** in its settings. People are asked once whether they're 18 or older before they see anything in it.
- **Only the answer and its date are kept.** No birth date, no ID.

### 🏛️ For the instance
- **Instance admin → Safety:** filters that read every server, ready-made lists to start a filter from, filters out and in as a file, and a list of known scam sites.
- **A place for an image scanner to plug in.** Slandr ships none.

### 📦 Also in this version
- **Many emoji, GIFs or sounds at once:** upload a zip, or download all of a server's as one.
- **Anyone who can read a poll can vote in it.**
- **The members list stays as you left it.**
- **Fixed:** a server just imported works without a reload, and soundboard sounds play to their end.

---

## Version 0.9.11: what you had on Discord

*October 8, 2026*

### 🗂️ Forums
- **A channel of posts.** Create a channel → **Forum**. Each post is a title, a first message and its own replies, so a question and its answer stay together. People filter by **tags**, switch between **Open** and **Closed**, search, and choose **Latest activity** or **Newest**.
- **You follow your own post,** so replies reach you. Close it when it's dealt with; a reply opens it again.
- **For moderators:** lock a post, pin up to two to the top, and keep a tag like Solved for yourselves. A forum can ask every post for a tag, and can let everyone reply while only some roles start posts.

### 🎤 Stages
- **A call with an audience.** Create a channel → **Stage**, for a town hall or a talk. Whoever runs it starts it with a topic and is on stage; everyone else joins to listen, with their microphone off.
- **Raise hand** to ask to speak. The people running it see the line and bring you up; your microphone opens when they do.
- **A chat beside the stage** for questions and links, which stays after the stage ends. Nothing is recorded.

### 📅 Events
- **Events,** at the top of the channel list: what's coming up, on a stage, in a voice channel or somewhere else, in your own time zone.
- **Interested** tells you when it starts, in the app and on your phone.
- **Duplicate** makes next week's from this week's. Starting a stage as its event tells the people who are interested at once.

### 📣 The soundboard
- **A server's own sounds, played in a call.** Press **Soundboard** in a call and pick one: everyone there hears it. One at a time; a second press waits its turn.
- **Yours to turn down or off.** A soundboard volume of your own, and **Hear sounds people play** in Settings → Voice turns it off for you everywhere without telling anyone.
- **Adding sounds** is in Server settings → **Emoji, GIFs and sounds**: MP3, Ogg or WAV, up to 5 seconds, 48 a server. Only your server's own sounds play in it.

### ↪️ Forwarding
- **Forward a message** to up to five places at once: channels in any of your servers, direct messages and groups, with a line of your own. It arrives with who wrote it and its files, and **Open the original** leads back for anyone who can see where it came from.
- **A private channel's name stays private.** Someone who can't see the channel a forward came from is told only that it was a private one.
- **Out of an encrypted conversation,** your own device sends the text again, since the instance can't read it.

### 🔐 Permissions
- **Time out members is its own permission,** so a helper can time people out without being able to remove anyone.
- **A read-only channel can still be answered.** Deny Send messages in #announcements and people can still react and discuss each announcement in its thread: **Add reactions** and **Send messages in threads** are separate now. Threads can be locked, with **Manage threads**.
- **Nothing changes for a server that already exists.** Every role keeps what it could do; the new switches are there when you want them.

### 📦 Moving from Discord
- **Forums come as forums,** with their tags and guidelines, and **stages as stages**. They used to arrive as text channels, or not at all.
- **The soundboard's sounds and your upcoming events come too,** where your bot is allowed to read them.
- **Eight more permissions translate,** so each role keeps more of what it had.

### 🛠️ Also
- **A call's buttons fit a narrow window.** On a portrait monitor they ran off both sides; they now show as icons with a word under each when there isn't room.
- **Server exports carry sounds, upcoming events and forwarded messages.**
- **The audit log reads in plain words** for the new things, and for emoji.

---

## Version 0.9.10: moving in from Discord

*October 8, 2026*

### 📦 Bring your Discord server over
- **Import from Discord.** Create a server → **Import from Discord**: make a bot in Discord's developer portal, add it to your Discord server, paste its token, and your categories, channels, roles and emoji become a new server here in a minute or two, with you as its Master. The page shows the server as the bot sees it before anything is made, and a report afterwards says what came and what was translated on the way. The bot's token is kept only for the import and deleted when it ends; take the bot out the same evening.
- **Tell your members.** The report writes the post for your Discord server: the address, a word on signing in with Discord, and that their roles come with them. Copy, post, pin.
- **Messages stay on Discord,** and nobody's account is copied: each person makes their own, with Discord or any other way the instance allows. Why the history stays behind is on the new docs page, [Moving from Discord](https://docs.slandr.dev/moderators/moving-from-discord).

### 🎟️ Your roles come with you
- **Sign in with Discord and your roles follow.** Join a server that moved from Discord and it asks Discord, with your own sign-in and your consent, which roles you hold there; the matching ones here are yours at once, and the welcome page says which. Nothing is looked at in the background, and nothing is kept about anyone who never comes. Promoted on Discord since? **Check my Discord roles again** in Settings → Security.
- **If you connected Discord before this version,** you're asked to connect it again once, so Discord can share your membership.
- **Find my communities from Discord.** Home asks, once, "Did you come from Discord?" Say yes and Discord is asked for the list of servers you're in; back comes every server here that came from one of them, each with **Join**. The list is compared and never kept.

### 🔎 Public servers, and a front page
- **A server can be public:** found on the instance under **Find a server** (Home → +) and joined without an invite. The Master asks in Server settings → Overview, an Admin approves or declines with a reason, and the Master chooses whether the member count shows. Off by default: your server stays invite-only until you ask.
- **The instance's front page.** With a public server to show, a visitor who isn't signed in sees the instance's name, its About page and its public servers as cards, each with a page of its own and **Join**, which makes an account and joins in one step. Both are real pages search engines and link previews can read, with a sitemap. An Admin turns the front page off in Instance admin → Servers; an instance with no public server keeps its sign-in page.
- **A new permission, Public servers,** for the Admins who decide; existing Admin roles have it.

### 🔌 Webhooks
- **A service that posted to a Discord webhook needs nothing but the new address.** Slandr's webhooks take what Discord's did: the name, the text, and embeds written out as text and links.

### 🎨 Themes
- **A theme from a newer Slandr says so** instead of "Invalid input", and saving your look as a file writes the lowest format that carries it.
- **A server icon's letters are centered in a theme with its own display font.** They sat a little low.

---

## Version 0.9.9: quieter calls, and one click to a share

*October 8, 2026*

### 🎙️ Calls
- **Calls are quieter.** With **Set sensitivity automatically** on (it is unless you changed it), Slandr sent everything your microphone heard, the hiss of your room between words included. It now listens to the room and sends only what's louder than its background noise. **Voice settings** shows where the bar sits while you test your microphone.
- **Click a voice channel and you're in it, on its page.** A click used to join the call and leave you where you were reading.
- **LIVE takes you straight to a share.** Press **LIVE** beside someone's name in the channel list: the call opens, you join if you weren't in it, and their screen is in front of you.
- **Right-click someone in a call** for their card: their volume for you, and for moderators the same controls as in the call. It works on the people listed under a voice channel too, whether or not you're in that call.
- **Fixed: muted by a moderator, then couldn't get back in.** Leaving a call while a moderator had you muted for everyone left you stuck on "Joining…". You join to listen now, and your microphone comes back when a moderator unmutes you.
- **Fixed: a note sitting on the Leave button.** The note that offers notifications covered **Invite** and **Leave** in a call. Notes like it sit above that row now.

### 🖥️ The desktop app
- **A theme from one instance stays on that instance.** A theme your instance's Admins installed is worn there only; your own look shows everywhere else. If the instance stops offering it, your own look comes back and you're told.
- **The share window has a top bar of its own on Windows,** in your colors, where it had Windows' own.

### 🛠️ For Admins
- **Voice quality.** **Instance admin → Voice and video** has a slider for how much a microphone sends, from 16 to 96 kbps, beside the two for video. It starts where calls have always been (48), and a server can have its own.
- **Turning a theme off takes it off the people using it,** as removing it does. And while one of your themes is on, the look can't be saved as a file.

---

## Version 0.9.8: shares you choose to watch, and themes that move

*October 7, 2026*

### 📺 Screen shares
- **You choose which share to watch.** A screen share used to take over the call for everyone, sound and all, the moment it started. Now it shows as a tile that says who is sharing and what, with **Watch**. Press it and the share takes the stage; **Stop watching** goes back to the call. Nothing of a share reaches you until you ask for it.
- **Each share has its own volume.** A game too loud under someone's voice? Turn the share down, or mute it, and their voice stays where it was. The speaker button is on the share while you watch, and on the person's card.
- **When you share, you see who's watching:** up to five people by name, then how many.
- **In the desktop app, you can say what your share is called.** Others see that name before they choose to watch. It starts as the window's title, and you can change or clear it.
- **Windows 10: people watching no longer hear themselves by surprise.** Windows 10 can't keep the call out of your computer's sound, so there the sound starts off when you share, and the app says why. If you turn it on, the people watching are told how to turn it down.
- **Can't find your game in the list?** A game in exclusive full screen has no window to offer. Switch it to borderless or windowed, or share the whole screen. The list also looks again every few seconds, so a game you just started shows up.
- **Moderators can turn off a share's sound** without ending the share. The picture carries on, and the sound comes back when a moderator allows it.

### 🔔 Notifications
- **Notifications start on.** A new account has desktop notifications and the mention chime on from the start. Each server still starts at **Mentions**, so a busy channel stays quiet.
- **Your browser asks when there's a reason to.** The first time someone mentions you, a small note offers to show notifications like it on this computer. Say **Not now** and it won't ask again there.
- **Already have an account?** Nothing changes unless you want it to. You'll see the same note once, and **Show notifications** turns them on.

### 🛡️ Keeping servers safe
- **Moderators follow the same limits as everyone.** Slow mode, word filters, spam limits, the wait for new members and accepting a server's rules used to pass moderators by. They don't anymore, and a moderator who is timed out can't post or join calls.
- **So does the server's Master,** with one exception: the Master can't be timed out, so the spam limits don't apply to them.

### 🎨 Themes
- **Try a theme file before you keep it.** Load a file, or drop it on the Appearance page, and you see it right away. **Keep it** saves it; **Put it back** takes it off.
- **Your accent with a theme.** A theme that comes with its own accent shows a switch to use yours with it.
- **Themes can move.** A theme's backdrop can drift, breathe, sway or scroll. It moves only while **Animated images** is set to **Always**.
- **Saving the current look saves all of it,** not just the colors.
- **The Theme menu on Home fits a phone's screen.**
- **A theme that needs a newer version says so,** in place of quietly falling back.

### 🔧 Fixes
- **Pictures between 5 and 10 MB upload again.** Larger avatars, banners and GIFs were refused with "Unknown error".

---

## Version 0.9.7: the desktop app

*October 6, 2026*

### 🖥️ Slandr for your computer
- **There's a desktop app now, for Windows and Linux.** Slandr as a program of its own, for the things a browser tab can't do. Where your instance hands it out, it's under **Settings → Install the app**.
- **Push to talk works while you're in a game.** Pick keys for push to talk, mute and deafen under **Settings → This computer**, and they work whatever window has focus.
- **Calls go on with the window closed.** Closing the window keeps Slandr in the tray, where you can mute, deafen or leave a call. You can have closing quit instead.
- **All your instances in one window.** The address under the Slandr logo is a menu: add another instance, switch between them, and see what's unread on the others. Each keeps its own sign-in.
- **Invitations open in the app.** An invitation's page has **Open in the Slandr app**.
- **Your settings stay with the computer.** Your look, your voice settings and your notifications are the same on every instance in the app.
- **It updates itself,** and tells you when a restart will finish the job.
- **Good to know:** there's no Mac version yet, and Windows warns before installing because the app isn't signed yet. Choose **More info**, then **Run anyway**.

### 📺 Sharing your screen
- **In the app, you choose what to share.** A list of your windows and your screens opens, with a picture of each. On Windows you can share the computer's sound with it.
- **You can see what you're sharing.** Your own share shows in the call, only to you. **Hide** takes it away if you'd rather not.
- **Nobody hears themselves anymore.** Sharing a screen with sound on Windows used to send the call's own voices back to everyone. The call is now left out of the sound.

---

## Version 0.9.6: pictures on pages, and a day of polish

*October 5, 2026*

### ✍️ Writing
- **The message box grows as you write.** It gets taller with your message, up to about half the window, so you can see all of a long one while you work on it. It's one line again once you send. The box for editing a message does the same.
- **On a phone, one + holds everything you can add.** Files, emoji, GIFs and polls were four buttons squeezed beside the box; now they're behind a single **+**, and the box has nearly the whole row to write in.
- **Dialogs are ready to type in.** Open Create a server, Create a poll or Set a status and the cursor is already in the first box.
- **A poll's length is a slider,** from 5 minutes to a week, and it tells you when the poll will end. A poll with under two hours left counts down.

### 📄 Pages
- **Pages can have pictures and files.** In a page's editor, press **Picture** or **File**, or paste or drop one onto the text. Pictures show in the page and open full size when pressed; other files become a download. They're stored on your instance, with the page and its history.

### 🏠 Home and getting around
- **Home's server rail counts your mentions.** A number on a server's icon is how many unread messages there mention you, and both it and the unread mark now update as things happen.
- **The Guide moved to Home.** It's a button under your name (on a phone, above your messages) rather than in the account menu, and it's been brought up to date.
- **Phones can change theme from Home,** with the **Theme** button beside Guide and About.
- **Scrollbars are just a bar.** No grey track and no arrows: a slim bar that shows while you scroll and fades after. Point at the edge of a list to bring it back and drag it.
- **The instance's name sits under the Slandr logo** in the top bar, instead of beside it.
- **New servers start with #chat** rather than #general. Servers you already have keep their channels as they are.

### 🎙️ Voice
- **The voice bar has a new shape.** The card that shows your call while you read elsewhere now slides in from the left edge when you join and away when you leave. It's smaller and stays the same size however wide you make the channel list, with Mute, Deafen, Camera and Share in a block and **Leave** beside them. While you're talking, the microphone button wears a ring.

### 🔒 Encryption
- **Encrypted conversations are marked Experimental.** Encryption works as it did, but it hasn't been tested or reviewed enough to promise that nobody else can read what's sent, so Slandr now says so wherever encryption is offered or used. Don't rely on it for anything that would hurt you if it were read.

### 🐛 Fixes
- **The GIF picker opens inside the chat.** It could open over the channel list, and on a phone it and the emoji picker ran off the edge of the screen.
- **The emoji pickers in Create a poll and Set a status stay on screen.** On a phone and in a short window, part of them was cut off.
- **A file you remove while it's uploading is really removed.** It could be left on the server until the nightly clean-up.

### 🧰 For people who run an instance
- **A server archive carries each page's pictures and files** when it's made with files, and importing it brings them along.
- **For bots and apps:** a poll is sent with `minutes` (the old `hours` still works), and `GET /api/servers` gives each server a `mentions` count.

---

## Version 0.9.5: Home and talking avatars

*October 4, 2026*

### 🏠 Home
- **Your servers are a rail down the left side of Home.** Each server is an icon, in your order. A mark beside one means something there is unread, and a ring means you're in a call there. Point at an icon for its name, press it to go in, and press **+** to join or create a server. Drag the icons to reorder them. Everywhere else, the server menu at the top right is as it was.
- **The logo takes you back.** On Home, the Slandr logo now returns you to the channel you were last in, and says where when you point at it. From anywhere else it still takes you Home. On a phone, it's the mark at the top of the rail.
- **About is a button with the others** under your name, and when the people who run the instance have news for you it fills with your accent color and says **Updated** until you've read it.
- **One place to change your theme.** Home's **Theme** button lists every theme: Light, Dark, Midnight, System, your own theme file, and any your instance offers. Pick one and it's on; the list stays open so you can try another. The "Dark theme" switch is gone from the account menu, so on a phone you change themes in **Your account → Appearance**.

### 🎙️ Voice
- **Animated avatars can play only while someone talks.** In **Your account → Appearance**, under Animated images, set **Animated avatars** to **When talking**: an animated avatar stays still everywhere, and moves while its person is talking in your call, starting and stopping with the ring around them.

### 🐛 Fixes
- **The emoji picker for a reaction stays in view.** Opened from the + beside a message's reactions, it could open under the channel list with most of it cut off.
- **Settings pages no longer get a second scrollbar** in a short window.

---

## Version 0.9.4: seven fixes

*October 3, 2026*

### ⚙️ Settings
- **Settings save again.** Changing your theme, notifications or profile could say "That didn't save. Try again." unless you had only just opened the page. The change had in fact been kept, and a reload showed it. Now it saves the first time, whenever you do it.
- **Dialogs keep your typing.** A dialog could move the cursor out of the box you were typing in, a password box for example, if the page behind it was still loading. It stays where you put it.
- **Photo sizes say what's allowed.** Profile photos and server icons said "up to 4 MB"; the limit is 8 MB.

### 🛠️ Voice
- **"Couldn't connect to voice" is back.** A call that never connected said "Lost the connection to voice". It now says it couldn't connect, with what may be in the way and a **Try again** button.

### 🧰 For people who run an instance
- **Moving voice to a LiveKit elsewhere no longer locks people out.** After `voice.sh elsewhere`, anyone who already had Slandr open or installed couldn't join a call until the next update. Their app now picks the change up on its next load, and a page left open says **Reload Slandr to join**.
- **The TURN test switch turns itself off.** `slandr.relayOnly` now ends when you close the tab, and a call that fails with it on says so. The deploy guide has the new command.
- **In development,** Firefox can join calls again on machines without IPv6: the dev server now listens on 127.0.0.1.

---

## Version 0.9.3: two fixes

*October 3, 2026*

### 🛠️ Voice
- **Changing your voice settings in a call no longer cuts you off.** If you had set your own microphone sensitivity, changing anything in Voice settings during a call left you silent, and the call soon said "Weak connection". Now a change applies and you keep talking.
- **If your microphone stops, the call says so.** "Microphone stopped" appears with a **Try again** button, so you aren't talking to nobody without knowing. Muting and unmuting brings it back too.

### 🎨 The app's icon
- **A clearer icon for the installed app.** On a taskbar or dock the icon is now the speech bubble alone, so the S is larger and readable at small sizes, on light and dark bars. An installed app picks it up by itself, which can take a day. Phones keep the icon they have.

---

## Version 0.9.2: encrypted DMs

*October 3, 2026*

Direct messages you can encrypt so that only the people in them can read them, and the connections to the outside world that were planned for later, built now so they can be tested before launch.

### 🔒 Encrypted direct messages
- **A switch on each DM and group DM.** Choose **Encrypt…** at the top of a conversation. From then on, messages and files are sealed on your device and opened only on the devices of the people in it. The instance stores them and can't read them. It's off until someone turns it on, and either person can turn it off again.
- **A recovery key.** The first time, you're shown a 32-character key to save. It opens your encrypted messages on a new device. **Lose every device and that key, and those messages are gone for good:** nobody can get them back, not an Admin and not whoever runs the instance.
- **New devices.** Sign in somewhere new and approve it from a device you already use (both show the same six digits), or type your recovery key. Or carry on without earlier messages.
- **Files and search work.** Photos lose their location and camera data before they're sealed. Searching an encrypted conversation happens on your device.
- **The safety number.** Thirty digits two people can compare to be sure no other device is in the conversation, with a Verified mark that goes away if the devices change.
- **Reporting still works:** your device shows the Admins the message you report and up to five before it, and says so first.
- **What it doesn't hide:** who talks with whom and when, the size of what's sent, and reactions. No polls or link previews in an encrypted conversation yet.
- **Don't use it on a shared or public computer.** Signing out leaves that browser's keys behind; remove the device in Settings → Security.
- **For Admins:** Instance admin → Encryption has the switch for the whole instance and says what running it means. Slandr's encryption hasn't been reviewed by an outside auditor yet, and the app says so.

### 🔌 Connections
- **Outgoing webhooks** (Server settings → Webhooks): a server can call an address of yours when something happens in it, signed, with retries.
- **A server's own invite link:** `/i/yourword` in place of a random code.
- **Export and import a server:** the whole server as one file, and a server made from one (Admins choose who may import).
- **Copy link on phones:** a message's actions now include it.

### 🎨 Themes
- **Theme format 2:** a theme can set corner shapes, a backdrop, a glow and its own fonts.
- **Themes for everyone:** an Admin installs theme packages in Instance admin → Themes, and they appear in Appearance for the whole instance.

---

## Version 0.9.1: ready to launch

*October 2, 2026*

The groundwork for going public: the sign-in library brought up to date, a cleaner line between Slandr and what's built on it, and the tools a newcomer self-hosting needs when something's off.

### 🔑 Sign-in, up to date
- **Better Auth 1.7.** Two-factor codes get firmer limits: five wrong codes end that sign-in (sign in again with your password), ten in fifteen minutes lock your codes for a while. Both are explained on the page.
- **Your own sign-in service (OpenID Connect) keeps working:** its redirect address changed to `https://<your domain>/api/auth/callback/<name>`, and the old address is sent on to it, so nothing needs changing at the provider. The Sign-in page shows the new one.

### 🧩 Room to build on
- **Server modules:** an instance can load extra code at start (`SLANDR_MODULES`), which gets its own routes, its own tables, a feed of every audit entry and deletion, and a say in limits and deletions. It's how Candr, the edition for organizations, will sit beside Slandr without changing it. Nothing in Slandr needs one.
- **Legal hold, retention and the like become possible:** every deletion asks first, and a module can hold one; the person deleting sees why.
- **A Source code link** under the sign-in card and in Instance admin, as the AGPL asks of anyone running a changed Slandr.

### 🧰 Running it
- **`deploy/slandr`**, one command for everything: `status`, `logs`, `restart`, `update`, `backup`, and **`doctor`**, which checks the machine, every container, the site, the DNS, the newest backup and voice, and says what to look at.
- **Setup checks first:** memory and disk, that ports 80 and 443 are free for Caddy, and that the domain points at the machine.
- **Updates are done by the new version's own scripts,** and when a release changes the network's settings (0.9.0 did), the update makes the network again instead of failing halfway and leaving the site down.

### 🤝 The repository
- **CONTRIBUTING.md and SECURITY.md:** how to contribute, and how to report a security problem privately.
- **ESLint and a license check** run with every change, so what's merged keeps its standard.

---

## Version 0.9.0: instance control and scale

*October 2, 2026*

Admins get a firmer hand on what each server can do, calls get faster and sized to the machine, and large servers stop loading everyone at once.

### 🔒 Settings locked by an instance Admin
- **Lock a server's name, icon, invites, voice and video, files and link previews, or onboarding** to a value, for one server or as the default for every server, from **Instance admin → Servers**. The server's own staff see the control with a lock and the reason; roles can't be given a locked permission, and the Master is told.
- **A new instance permission**, Lock server settings, for the Admin role.
- **Who may make bots** is now an instance permission too: on for Hosts and Admins, off for Users.

### 📞 Calls, sized and faster
- **Limits on each server's calls** (people, cameras and screen shares at once) and on the whole instance's, set in **Instance admin → Voice and video** and per server from the Servers page. The call shows how many places are left, and the Camera and Share buttons say when they're all taken.
- **Video quality for the instance:** sliders for cameras and screen shares, from 360p to 1080p at 60 fps, each with what an hour costs a viewer; a server's own can be lower.
- **Setup sizes calls to the machine:** from its cores, memory, whether it's at home and a measured upload speed, with the reason ("Home connection, 20 Mbit/s up: video is the limit"). `deploy/voice.sh size` does it again later.
- **LiveKit now runs on the machine's own network,** which doubled what a Raspberry Pi 5 carried in our load tests, and can take **a UDP port for each connection** (`deploy/voice.sh ports range`) for more people still. Self-hosters: the voice ports are the same unless you choose the range; `deploy/voice.sh check` tells you everything is reachable.

### 🏟️ Larger servers
- **The members list comes in pages:** a large server shows the people online in their roles, then an Offline group that loads as you scroll. Searching for someone, in the mention picker, Server settings → Members, channel permissions or the search page's From filter, finds anyone by name without loading everyone.
- **Faster where it counts:** who can see a private channel is one query, uploaded files are cached by nginx for a week, and visitors over IPv6 get their own rate limits.
- At most 500 channels and categories per server.

### 🎨 The new marks
- **Slandr's S turned a quarter turn** so it reads as a wave, in the app, the icons and emails, with a **Powered by Slandr** pill at the foot of the settings menus and a favicon for older browsers.

**Self-hosters:** `deploy/update.sh` applies migrations 0061–0065 and fills in two new voice settings; then run `deploy/voice.sh check`. The deploy guide's voice section has the new port option and sizing.

---

## Version 0.8.0: extending

*October 2, 2026*

Slandr can now be extended: by bots, by webhooks, by themes, and by programs of your own on a documented API.

### 🤖 Bots
- **Make a bot** in **Your account → Bots**: an account for a program, with a token instead of a password. It connects with the token and does only what its roles in each server allow.
- **Add one to your server** from its link, in **Server settings → Bots**, choosing the roles it starts with. Bots carry a **Bot** tag beside their name everywhere.
- **Admins** set how many bots each account may make in **Instance admin → Access**.

### 🪝 Webhooks
- **A URL that posts into a channel:** make one in a channel's settings under **Webhooks** and give it to a build server, a monitor or any tool that can send JSON. Its messages come from the name you choose.
- **Reset the URL** if it leaks; delete it when the tool is gone.

### ✨ A Claude bot
- **A bot that answers when mentioned or messaged,** through Anthropic's Claude, ships with Slandr for whoever runs an instance. It runs beside the server with the Admin's own API key, a daily cap of replies per server, and a persona line in the Admin's words. The self-hosting guide has the setup, and says exactly what's sent to Anthropic.

### 🎨 Themes
- **Load a theme file** in **Appearance → Your own theme**: colors and fonts someone made, on top of Light, Dark or Midnight. It follows you to every device.
- **Save the current look as a file** to start your own.

### 🧩 For developers
- **The API, version 1:** the routes and events a bot uses, incoming webhooks and the theme format are documented and public from this version, with changes announced a release ahead.
- **`@slandr/interface`,** the types and schemas of all of that, under the MIT License.

### Also
- **An instance is named for its domain** now, rather than by a setting, so one instance can't present itself as another.

---

## Version 0.7.7: making it yours

*October 2, 2026*

### 🌙 Midnight
- **A third appearance:** true near-black with charcoal layers and brighter accents. Choose it in **Appearance** next to Light and Dark. With **System**, choose whether a dark device gets Dark or Midnight.

### 😀 A server's own emoji
- **Upload emoji for your server** in **Server settings → Emoji and GIFs**, still or animated. Members find them in the emoji picker under the server's name and can react with them.
- **Type `:name:`** and pick from the suggestions, your server's emoji first.

### 🎞️ GIFs
- **The new GIF button** in the message box: your GIFs, your server's GIFs, and search when your instance has it turned on. Picking one sends it.
- **Save a GIF** from any message with its star, to send again later. GIFs found through search can't be saved, by the search provider's rules.
- **Admins:** add a Klipy key in **Instance admin → Messages** to turn on GIF search.

### 🪪 You, your way
- **A profile for each server:** a nickname, avatar, banner and About just for one server, in **Profile → In a server**. Moderators can change nicknames, and servers can turn off changing your own.
- **Banners:** an image or a color across the top of your profile card.
- **A status:** an emoji and a short line under your name, cleared when you choose. It shows only while you're online.
- **Animated avatars and banners:** GIFs stay animated. Choose in **Appearance** whether animated images play always, only when pointed at, or never.

### 🔊 Voice and the server list
- **Show a voice channel as avatars:** a toggle on its row turns the list of names into a grid of faces, on all your devices.
- **Put your servers in your order:** drag them in the server menu, or use **Change the order** on a phone.
- **Channel permissions: Add a person** searches everyone in the server, beside **Add a role**.

### 🔧 Fixes
- The **+** menu beside Channels and the **Send** button in a narrow thread no longer run off the screen.
- The **+** on Voice channels or Pages starts a new channel of that kind.
- **Compact view** gives names and messages more room.
- Images and GIFs loading at the bottom of a chat no longer hide behind the message box.

---

## Version 0.7.6: groundwork

*October 1, 2026*

### ⚡ Faster updates for self-hosters
- **Ready-made images:** each release is now published ready to run, for regular servers and for ARM machines like the Raspberry Pi. `deploy/update.sh` downloads it instead of building Slandr on your machine, which saves a Pi most of its update time. Until Slandr's repository is public, downloading needs a one-time `docker login ghcr.io`; without it, Slandr is built on your machine as before.

### 🛡️ Under the hood
- **Revoking a session takes hold faster:** deactivating someone or signing out your other devices now applies everywhere within 30 seconds, down from 5 minutes.
- **Message IDs now sort by when they were sent,** which keeps the database tidier as servers grow.
- **Reconnecting catches up on its own:** after a dropped connection, an open thread and your notification settings refresh like everything else.

---

## Version 0.7.5: talking to a whole server

*October 1, 2026*

### 🔐 Channel permissions
- **Change what people can do in one channel.** In a channel's settings, **Permissions** lets you allow or deny any permission for @everyone, a role or one person, on top of their roles. Lock posting in #announcements, let one role edit a single pages channel, or keep a voice channel for speakers.
- **Private channels work as before.** They're now a "can't view" for everyone with the people and roles let in, and your existing private channels moved over by themselves.

### 🗂️ Categories
- **Group your channels.** Every server now has **Text channels**, **Voice channels** and **Pages**, with your channels sorted into them. Use the **+** beside Channels to make your own, and drag channels between them.
- **Fold a category** to tuck it away; it stays folded on all your devices.
- **A category's permissions pass to its channels,** so one change covers them all, unless a channel has its own.

### 📣 Mentions and muting
- **@everyone, @here and role mentions.** @here reaches only those online. They need **Mention @everyone, @here and all roles**, or a role can be marked **Anyone can mention this role**.
- **Notification settings** in the server menu: how much you hear from a server, ignore @everyone or role mentions, or mute it for a while.
- **Right-click a channel** (or press and hold on a phone) to mute it or give it its own setting. Muted channels are dimmed.

### 📊 Polls
- **Ask a question:** the **Poll** button in the composer takes 2 to 10 answers, one choice or several, and how long it runs. It can be anonymous.
- **Results show once you've voted,** and you can change your vote until it ends. Anyone can make polls unless a server turns off **Create polls**.

---

## Version 0.7.4: pages, and a Pi at home

*October 1, 2026*

### 📖 Pages
- **A new kind of channel for writing that lasts:** guides, rules, FAQs, a wiki. Choose **Pages** when you create a channel; it goes in its own **Pages** section, below Voice.
- **Write in Markdown, with a preview beside it.** Headings, lists, task lists, tables, quotes and links all work. The Master and Ministrators can write pages; give **Edit pages** to other roles in **Roles**, or make someone a moderator of that channel.
- **One editor at a time.** While someone is editing a page, others see who and wait. If two people do end up editing, nothing is lost: you see both versions and choose.
- **Every version is kept.** **History** shows what changed and who changed it, and editors can bring back an earlier version.
- **Discuss a page** in a thread beside it, for questions and suggested changes.
- **Pages show in search,** above messages, and a dot marks pages that changed since you read them.

### 💬 Calmer chat
- **A quieter message toolbar** on computers: pointing at a message shows a small **⋯**; point at that for reactions, Reply, Edit and the rest. Nothing covers the message above any more. Direct messages too.
- **Copy link** to a message, which opens it right where it was.
- **The Compact layout on phones and narrow windows** gives the messages more room, and long names scroll slowly so you can read them.

### 🏠 For self-hosters: a Pi at home
- **A built-in Cloudflare Tunnel** for homes that can't forward ports: setup asks only for the tunnel's token.
- **Voice through a LiveKit elsewhere** (another machine, or LiveKit Cloud), so your own machine needs no voice ports.

---

## Version 0.7.3: welcoming people to your server

*October 1, 2026*

### 👋 Onboarding
- **Greet people who join.** In **Server settings → Onboarding**, turn on **Show it to people who join**, then write a welcome, your server's rules, and pick a few channels to start in. Masters and anyone with **Manage server** can set it up.
- **A few short steps on joining:** the welcome, the rules, roles to pick, then channels to start in. Steps you leave empty are skipped, and **Finish later** closes them. People already in your server don't get the steps.

### 📜 Your server's rules
- **Ask new members to accept them.** With **New members accept the rules** on, people who join can read but not post until they accept. Moderators are never held back, and direct messages aren't affected.
- **When the rules change,** you can **Let everyone know** (a dot on your server until they've read them, with what changed at the top) or **Ask everyone to accept them again**.
- **Welcome and rules** is in every server's menu, so the rules are always one tap away.

### 🏷️ Roles people pick
- **Let people pick their own roles,** like "Woodworkers" or "Night owls". Switch on **People can pick this role** in **Roles** or on the Onboarding page, and add a question to ask them.
- **Never a powerful role.** A role that can moderate or manage the server can't be picked, so nobody can hand themselves power. Picking and dropping roles shows in the audit log.

### 🔧 Fixes
- **On phones, Profile and account** opens the list of your settings instead of jumping straight to your profile.
- **Settings on computers** no longer show your name at the bottom of the sidebar, where it looked like a button. Your picture is at the top beside your name instead.

---

## Version 0.7.2: the Guide, and your instance's rules

*October 1, 2026*

### 📖 The Guide
- **New here? Read the Guide.** Five short parts: what this place is, talking, calls, people and privacy, and roles. Open it from the card on Home, the **Guide** button, or your account menu.
- **Made for you.** It speaks to your role: a Host is shown how to create a server, an Admin where Instance admin is, and **Roles** lists what you can and can't do.
- **Examples drawn by the app itself,** in your theme and colors, so they always look like what you're using.

### 📜 About your instance
- **Every instance has an About page** for its rules, terms and news, called "About" and your instance's name. Anyone can read it, even before signing up.
- **Admins write it** in **Instance admin → About page**, with a live preview. Headings, lists, tables, quotes and links all work.
- **Let everyone know.** After a change, the About button on Home glows until people have read it, with a line at the top saying what changed. Small fixes stay quiet.
- **Accepting the rules.** New accounts accept the page when they sign up. After a change that matters, the Admins can ask everyone to accept again: until they do, people can read but not post.

---

## Version 0.7.1: Slandr as an app

*October 1, 2026*

### 📲 Install it
- **Install Slandr on your phone or computer.** Choose **Install the app** in your account menu, or go to **Settings → Install the app**. It opens in its own window, starts quickly, and takes your instance's name.
- **On an iPhone or iPad,** open Slandr in Safari, tap **Share**, then **Add to Home Screen**.

### 🔔 Push notifications
- **Hear about messages with Slandr closed.** Turn on **Push notifications on this device** in **Settings → Notifications** on each phone or computer you want them on, and try **Send a test**.
- **Who and where, never the message.** A notification says "Mara mentioned you in #general" or "New message from Mara", and nothing of what they wrote.
- **They follow your settings** for each server (All, Mentions or Nothing), plus direct messages and threads you follow.
- **Only while you're away.** If you're using Slandr on one device, your others stay quiet.
- **On an iPhone or iPad** they need the installed app (iOS 16.4 or later).

### ✨ Smoother
- **Opens even offline,** and says **You're offline** until you're back.
- **Updates wait for you.** When a new version is ready, **Slandr was updated** offers **Reload**, rather than changing in the middle of a conversation.
- **The app's icon counts** direct messages and mentions waiting for you, where your device supports it.

---

## Version 0.7.0: everything on your phone

*September 30, 2026*

### 📱 On your phone
- **Server settings, Instance admin and your account settings all work on phones.** Each opens on a menu of everything you can change, showing what's inside (how many members, open reports, whether a server is locked down), and every page has a back button to that menu.
- **Members and Users** show a person's details as labelled rows, and **⋯** opens their actions in a sheet. **Roles** and **Reports** open one at a time, with a button back to the list.
- **Home has its own header on phones,** with your account (status, profile, dark theme, Instance admin, sign out) behind your avatar.

### 🧭 Finding your way
- **Getting Home is easier.** The logo shows it's a link, **Home** is the first item in a server's menu, and on phones it's the first row of the channel drawer. The first time you visit, a note points at the logo; **Got it** puts it away on all your devices.
- **A dot on the Threads button** tells you a thread you follow has new replies.
- **Open any message, however old,** from search or pins. Slandr shows the messages around it, with **Load newer messages** and **Jump to the present**. Sending a message takes you back to the present.

### 🛡️ For moderators and Admins
- **Time out…** is in each person's actions in **Members**.
- **The Admin and Moderator views update live,** so members, presence and new messages show up as they happen.

### ✉️ Emails
- **Emails from Slandr carry its logo,** even where an email app blocks pictures from the web.

---

## Version 0.6.0: signing in safely, and keeping servers safe

*September 30, 2026*

### 🔐 Signing in
- **Two-factor authentication.** Turn it on in **Security**, and signing in with your password also asks for a code from an authenticator app on your phone. You get 10 backup codes in case you lose it. Tick **Don't ask again on this device for 30 days** on your own devices.
- **Passkeys.** Sign in with your fingerprint, face or device PIN, with no password or code. Add one in **Security → Passkeys**.
- **Sign in with Google, Discord or GitHub,** or your community's own sign-in service, when your instance's Admins turn them on. Connect or disconnect them in **Security**. Accounts are never joined up without asking you.
- **Email confirmation links work once, for an hour,** and no longer sign in whichever device opens them.

### 🛡️ Keeping servers safe
- **Report a message or a person.** A server's moderators see what's reported there; the instance's Admins see DMs. You hear back when it's been reviewed, and whether anything was done (never what, or by whom). The person reported never sees who.
- **Reports** in Server settings, for moderators: delete the message, time someone out, remove or ban them, or pass it on to the instance's Admins.
- **Timeouts.** A moderator can stop someone posting, reacting and joining calls for a minute up to a week, while they can still read.
- **Word filters.** A message with a word or phrase your server filters isn't posted, and the sender can edit it. Each filter can also report what it catches.
- **Protection from raids and spam:** slow mode for a channel, a wait before new members can post, automatic timeouts for spamming, and **Lockdown**, which pauses every invite and new join at once.

### 📦 Your data
- **Download your data** from **Privacy**: your profile, your messages in servers, your DMs (both sides) and your files, in one zip.

### 🖥️ For people running Slandr
- **Instance admin → Sign-in** sets up Google, Discord, GitHub and OpenID Connect providers (Authentik, Keycloak and the like). **Saving restarts Slandr** for a few seconds; everyone reconnects by themselves. The setup guide has a new section on it.
- **Instance admin → Reports**, with a new **Handle reports** permission you can give to other roles.
- **Turn off 2FA** for someone who's lost their phone and backup codes, from **Users**.

---

## Version 0.5.1: a calmer call bar

*September 30, 2026*

### 🎧 The call bar
- **A new look for the box at the bottom of the channel list** while you're in a call: a plain card with a border in your accent color, instead of a tinted background, and bigger text at the top so it matches the buttons.
- **A softer red for leaving a call,** here and in the call itself. Deleting things keeps the strong red.

### 🛠️ Fixes
- **Screen sharing no longer gets stuck on "Someone is already sharing".** After the first camera or screen share, everyone in a call could look like they were sharing, so nobody else could.

### 🖥️ For people running Slandr
- **Bigger calls without dropping everyone.** LiveKit, which carries the calls, may now use up to 1 GB of memory (it was 512 MB, which a call of around 120 people could fill), and it tidies up before reaching that. `deploy/voice.sh memory` shows it; `deploy/voice.sh memory 2g` raises it.
- **How many people a machine can carry:** results from a load test on slandr.app are in the setup guide.

---

## Version 0.5.0: camera and screen sharing

*September 29, 2026*

### 📷 Cameras
- **Turn on your camera** in any voice channel, and everyone in it sees you. Your own view is mirrored, like a mirror (you can turn that off in Voice settings).
- **On a phone,** switch between the front and back camera right in the call.
- **Pick your camera and preview it** in Voice settings. The camera light only comes on when you ask.

### 🖥️ Screen sharing
- **Share your screen,** a window or a browser tab, with its sound where your browser allows. Everyone watches it large, above the people in the call, and can go **full screen**.
- **One share at a time** in each channel, unless whoever runs your Slandr allows more. If someone is already sharing, the button says so.
- **Your own share isn't shown back to you** (it would repeat forever): you see that you're sharing, with a **Stop sharing** button.
- Phones can watch screen shares but can't share their own: phone browsers don't allow it.

### 🗣️ Speaker view
- **Grid or Speaker,** switched from the channel's header. Speaker view puts whoever is talking large, with everyone else beside them.

### 🌐 Calls from strict networks
- **Calls now get through** networks that block voice, like many offices, schools and hotel Wi-Fi, by travelling the way websites do.

### 🎧 Voice, nicer
- **One click joins a voice channel** on a computer, and you stay on the channel you were reading. (On phones you still see the channel first.)
- **New join and leave sounds:** short, clicky, and easy to tell apart.
- **The speaking ring** around someone's picture in the channel list is a proper circle again.

### 🛡️ For moderators and Admins
- **Stop someone's video or screen share** from their card in a call. It stays off until a moderator allows it again, like muting someone for everyone. A new **Video** permission (on for everyone by default) decides who can use a camera and share a screen at all.
- **Instance admin → Voice and video:** how many screen shares one channel can have at once, and whether calls from strict networks are set up.

### ✏️ The name
- **The logo reads "Slandr" again,** with a capital S.

---

## Version 0.4.0: people

*September 28, 2026*

### 🟢 Away
- **A new status: Away.** Pick Online, Away or Invisible from your account menu. Online turns to Away by itself after 10 minutes without using Slandr on any of your devices, and back the moment you do.
- **See when someone was last around.** Away shows as a grey dot and "Away · active 25 min ago". Offline is now a grey ring.

### 🤝 Friends
- **Add friends,** so you can message them even when you don't share a server. Open someone's profile card and choose **Add friend**; they accept from **Friends** on Home, which also shows who's online and your requests.
- **Your friend link.** Send it to anyone with an account here: whoever opens it becomes your friend. Shared it by mistake? Reset it and the old one stops working.
- **Nobody can search for you.** You choose who can send you requests (everyone who can see your profile, people in your servers, or nobody) in the new **Privacy** settings.

### 🚫 Blocking
- **Block someone** from their profile card. They can't message you, send you friend requests or add you to groups, their messages collapse in servers you share, and they aren't told. Unblock them from Friends or Privacy.

### 👥 Group messages
- **Message a few people at once.** New message now takes up to 9 people (10 with you), with an optional name.
- Anyone in a group can add people; whoever started it can rename it and remove people. When they leave, whoever has been there longest takes over.

### 🧵 Threads you follow
- **Follow or unfollow any thread.** You follow the threads you start or reply in; unfollow one to stop its notifications, or follow one you're only reading.
- **Threads you follow**, a new button next to Pinned, lists them with the ones that have new replies marked.

### 👤 Profiles
- **Profile cards show someone's About** and their status.

### 🛡️ For Admins
- **Manage people from their profile card:** their rank, server slots, removing an avatar, and a link to them in Instance admin.
- **Easier email setup:** pick your provider (Postmark, Resend, Amazon SES, Brevo, Mailgun, Gmail or Fastmail) and the server details fill themselves in, with tips on the password each one needs. The deployment guide has a new Email section.
- **A warning** on Open registration while email isn't set up.

---

## Version 0.3.0: richer messages

*September 28, 2026*

### ✍️ Formatting
- **Make words stand out.** Type **\*\*bold\*\***, *\*italic\**, ~~\~\~strike\~\~~~ and `` `code` ``, start a line with > for a quote or - and 1. for lists, and wrap a spoiler in \|\|two bars\|\| to hide it until someone taps it. The **Aa** button next to the message box lists it all.
- **Links are links.** Anything starting with http:// or https:// becomes clickable.

### 😀 Emoji and reactions
- **An emoji picker** in the message box, with search, your most used and skin tones.
- **React to messages.** Hover a message (or tap it on a phone) for quick reactions, or pick any emoji. Tap a reaction to add yours, and hover (or hold) it to see who reacted.

### 📎 Photos and files
- **Share photos and files** with the + button, by pasting a screenshot, or by dragging files onto the window. Photos show in the message and open full screen; other files download.
- **Your privacy is kept.** Photos lose their location and camera details when they're sent, and files in a private channel or a direct message can only be opened by the people who can read it.
- Up to 10 files a message, 25 MB each (Admins can change the limit).

### 🎬 Link previews
- **Links to YouTube, Vimeo, Spotify, SoundCloud, GitHub and Wikipedia** show a preview card. Videos and music play right in the chat, and only start loading when you press play.
- **Don't want them?** Turn them off for yourself in Appearance, or remove the previews from a message you sent.

### 🔎 Search
- **Find files and photos:** search for has:file or has:image, or use the new Has filter.

### 🛡️ For Admins
- **A new Messages page** in Instance admin: turn link previews on or off for everyone, and choose the largest file people can attach.

### 🎨 Look and feel
- **The logo now reads "slandr"**, in lower case.

### 📜 Open source license
- **Slandr is now licensed under the GNU AGPL** (version 3 or later).

---

## Version 0.2.4: upkeep

*September 27, 2026*

### 📱 Phones
- **The server comes first.** A channel's header now shows the server's name on top, with the channel under it.
- **Your account is one tap away.** Tap your picture at the right of a channel's header for Profile and account, the dark theme, Invisible and signing out. It's no longer at the bottom of the channel list.

### 🎨 Look and feel
- **Things close the way they opened.** Menus, cards, dialogs and side panels now slide or fade away instead of vanishing.

### 🛡️ For Admins
- **Deactivate someone's account** from Instance admin → Users. Only an Admin can bring it back.
- **See whose email is confirmed** in the Users list.
- **See which version is running**, under your name in Instance admin.
- **Password reset requests show up at once** when you're given the role that answers them, without reloading.

### 🔒 Fixed
- Someone who knew a private channel's link could see its name and topic without having access. Now they can't.

### 🛠️ For whoever runs Slandr
- **Nightly backups.** Setup now offers to back up every night, and `deploy/backup.sh --schedule` turns it on later.

---

## Version 0.2.3: members, and a charcoal dark theme

*September 27, 2026*

### 👥 Members in server settings
- A new **Members** page in server settings lists everyone with all of their roles. Give someone a role with **+ Role**, take it away with the **×**, and remove or ban from the **⋯** menu. You can only hand out roles below your own, as before.

### 🎙️ Voice
- **Your own glow is instant.** Your picture lights up the moment your microphone sends, instead of waiting for the server to notice you're talking.

### 🎨 Look and feel
- **A charcoal dark theme.** Dark mode now uses neutral grays, like VS Code's dark theme, instead of blue-tinted ones.
- **Fixed:** with the members panel open, a column's resize bar could show on top of the server menu.

---

## Version 0.2.2: clearer voice in Firefox

*September 27, 2026*

### 🎙️ Voice
- **Firefox users sound clear now.** With some microphones, Firefox picked up voice in stereo, and it came out quiet and full of noise. Slandr now always asks for plain mono voice, in calls and in the microphone test.

---

## Version 0.2.1: a steadier setup

*September 27, 2026*

A fix for whoever runs Slandr. Nothing changes for people using it.

### 🛠️ Behind the scenes
- **No more "Bad Gateway" after changing settings:** turning voice on (or changing other settings and applying them) could leave the site unreachable until it was restarted. It now keeps working through the change.
- **Smoother voice on busy servers:** the guide explains a small system setting that gives voice more room.

---

## Version 0.2.0: voice channels

*September 27, 2026*

Slandr can talk now. Servers get voice channels you drop into and out of, like a room with the door open.

### 🎙️ Voice channels
- **Create one** from the + next to Channels: pick Voice, give it a name, and optionally a limit on how many people fit at once. It can be private, like a text channel.
- **Join from its page.** Everyone in the channel list sees who's in each voice channel, live. Someone talking gets a glow around their picture.
- **Stay in the call while you do other things.** Read and write in text channels, or open your messages: a bar at the bottom of the channel list (or across the top on a phone) keeps mute, deafen and leave close by.
- **Mute and deafen** show to everyone in the channel, so people know why you're quiet.
- **Only for you:** turn someone up or down (up to 200%) or mute them just for yourself, from their card in the call. It's remembered on that device.

### ⚙️ Voice settings
- A new **Voice** page in your account settings: choose your microphone and speaker, test your microphone, and pick **voice activity** (it sends when you talk) or **push to talk** (hold a key you choose, while Slandr's window is in front).
- Noise suppression, echo cancellation and automatic volume, each with a switch, plus join and leave sounds. All of it is saved on the device, since every computer and phone is different.

### 📨 Invitations
- **Invite** people from a call. They get a message from you with a **Join** button and a notification that pops up with Join and Not now. The message says so when the call is full, and once everyone has left.

### 🛡️ Moderation in calls
- People who can **mute others**, **deafen others** or **move members** (a new permission, which Moderators have) can mute or deafen someone for everyone, move them to another voice channel, or disconnect them. Only a moderator can undo a mute or deafen, and the person is told who did it. It's all in the Audit log.
- A voice channel's own moderators can do the same in their channel.
- Losing access ends a call at once: being removed or banned, a role losing **Join voice**, or the channel turning private.

### 🛠️ For whoever runs Slandr
- Voice needs two more ports reaching your machine: **UDP 7882** and **TCP 7881** (forward them in your router at home). A new setup question turns voice on, `deploy/voice.sh` turns it on or off later and checks it can be reached, and the guide has a voice section.
- Some offices, schools and public Wi-Fi block those ports. People on them can't join voice yet.

---

## Version 0.1.2: a working development setup

*September 27, 2026*

A behind-the-scenes update. Nothing changes for people using Slandr or running it on a server.

### 🛠️ Behind the scenes
- **Development works again from scratch:** the storage service the development setup used (MinIO) disappeared from Docker Hub, so a fresh setup couldn't start. It now uses SeaweedFS, which does the same job with the same settings.

---

## Version 0.1.1: a safer start

*September 26, 2026*

A small update that makes a new Slandr safer to set up and easier to keep up to date.

### 🔐 A setup code for new instances
- A brand-new Slandr now asks for a **setup code** before anyone can claim it. You'll find the code where only the person running the server can see it. Before, whoever opened the site first could become its owner.

### 🛠️ Behind the scenes
- **Up to date and supported:** Slandr now runs on Node.js 24, which gets security fixes until 2028.
- **Updates follow releases:** the update command moves you to the newest release (this didn't work before if you'd installed a release).
- **A better Raspberry Pi guide:** how to turn on memory limits, install what Raspberry Pi OS Lite leaves out, and connect the Pi to GitHub safely.

---

## Version 0.1.0: the first release

*September 26, 2026*

Slandr is a chat app for groups, similar to Discord, that you run yourself: your server, your data, your rules. This first release has everything a group needs to move in and start talking.

### 💬 Chatting
- **Live chat in channels.** Messages, edits and deletions show up for everyone instantly, with typing indicators and a "New" line marking where you left off.
- **Threads.** Reply to a message in its own side panel without cluttering the channel.
- **Mentions.** Type @ to mention someone. They get a highlight and, if they want, a notification.
- **Pins.** Keep important messages in a channel's Pinned panel.
- **Search.** Find messages across a server by word, channel, person, date or link.

### ✉️ Direct messages and Home
- **Direct messages** with anyone you share a server with.
- **Home** gathers your conversations and servers in one place, with unread dots so nothing slips by.

### 🏠 Servers
- **Create a server** with its own icon: upload an image, or build one from letters and a color.
- **Invite people** with links that can expire, run out after a number of uses, or drop newcomers into a chosen channel.
- **Roles and permissions.** Make roles with their own colors and decide exactly what each one can do.
- **Private channels**, seen only by the people and roles you choose, with their own moderators.
- **Arrange channels** by dragging them into order.
- **Hand a server over** to someone else. They accept or decline.

### 🛡️ Keeping things civil
- **Remove or ban** someone from a server, with an optional reason they'll see.
- **A bans list** to review and lift bans.
- **Nobody can act on someone above them:** moderators can only act on people ranked below them.

### 👤 Your account
- **Your profile:** a photo or a colorful letter avatar, a display name and a short bio.
- **Your look:** light or dark theme, nine accent colors, and roomy or compact messages.
- **Notifications** the way you want them, per server: everything, mentions only, or nothing.
- **Invisible mode** to appear offline.
- **Security:** change your password, see where you're signed in, and sign out other devices.
- **Forgot your password?** Get a reset link by email, or ask an admin if the instance has no email set up.
- **Step away** by deactivating your account, and come back within 30 days, or delete it for good.

### 📱 Phones and tablets
- Slandr works in a phone's browser. Menus and panels slide up as sheets and the layout fits the screen.
- On a computer, drag the edges of the columns to resize them.

### ⚙️ For whoever runs the instance
- **First-run setup** names your instance and makes you its Creator.
- **Invite-only by default.** Open registration whenever you like.
- **Admin pages** for users, instance roles, every server, and an audit log of who did what.
- **Admin and moderator views** let you look into any server when something needs attention.
- **Email is optional.** Connect a mail server to send password resets and address confirmations.

### 🚀 Hosting
- **Runs on a Raspberry Pi 5** or a small cloud server, set up by one script that asks a few questions.
- **HTTPS is handled for you:** certificates are obtained and renewed automatically, or you use your own tunnel or proxy.
- **Backups, restores and updates** each take one command, and backups can run every night.
- **Private by design:** fonts and images are served by your own instance, so visiting it doesn't contact outside services.
- **Protected** against password guessing and message flooding.

### Coming later
- An **Away** status alongside Online and Invisible
- **Friends**, so you can message people outside your servers
- **Group direct messages**
