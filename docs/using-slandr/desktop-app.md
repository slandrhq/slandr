# The desktop app

Slandr as a program on your computer, for Windows and Linux. It does what a browser tab can't: push to talk while a game has focus, calls that go on with the window closed, links that open in the app, and all your instances in one window. Everything else is the Slandr you know.

There's no Mac version yet. On a Mac, and on phones, [install Slandr from your browser](the-app.md).

## Getting it

Download it from [slandr.dev](https://slandr.dev), or from your instance: go to **Settings → Install the app**. Where your instance hands out the desktop app, the page has a section for it, with the download for your computer first:

- **Windows:** an installer. Windows will say it doesn't recognize the app, because it isn't signed yet: choose **More info**, then **Run anyway**. Since 0.9.18 it installs for you (in your own folder), so updates never need Windows' permission.
- **Linux, the AppImage:** runs on any distribution and updates itself. Make it executable first (in its Properties, or with `chmod +x`). Newer Ubuntu releases need a package for AppImages: `libfuse2`, or `libfuse2t64` from 24.04 on.
- **Linux, the .deb:** for Ubuntu and Debian. It tells you when there's a new one to download.

If the page has no such section, your instance doesn't hand the app out: download it from [slandr.dev/app](https://slandr.dev/app), which the page links to (since 1.0.1).

**The source code** of the version offered is beside the downloads (since 1.0.0): **Source code** downloads it, with its size, and **Every version’s source** opens the instance's `/desktop/source/` page, which lists every version handed out there. Anyone can open that page and download from it, with no account. Each archive has a `SOURCE-INFO.txt` that says how to build it. Slandr builds 0.9.1 to 0.10.2 link a GitHub address as their source code that isn't public (0.8.0 and 0.9.0 link a page there, and earlier versions name no address); on an instance that handed them out and keeps their archives, as slandr.app does, their source is on that page instead.

## The first time

The app asks **Where's your Slandr?** Enter the address you open in your browser, such as `chat.example.com`. The app finds it and shows its name, and you sign in on that instance's own page, inside the window, the way you do in a browser: your password, a passkey, two-factor, or another account.

The app looks for the instance over HTTPS first. Since 0.10.0 it tries plain `http://` after that only for an address on a home or private network: `localhost`, a name with no dot (`kestrel`), a name ending in `.lan`, `.local`, `.home.arpa` or `.internal`, or a private, loopback, link-local or CGNAT address (`192.168.1.20`, `10.0.0.5`, `127.0.0.1`, `100.101.102.103`, `fd00::1`). An instance anywhere else that answers only over `http://` isn't added: the app says so, because anyone on the network in between could read and change what you send, your password included. To add it anyway, type the address with `http://` in front. A name such as `pi.tail1234.ts.net` counts as a public one; type `http://` for it, or its `100.x` address. Instances you added on `http://` before 0.10.0 stay as they are.

## Several instances

The address under the Slandr logo is a menu. It lists the instances on this computer, with **Add an instance…** and **Remove … from this computer…**.

- **Each instance keeps its own sign-in.** Adding one is its address, then its sign-in page. One exception: **two instances on one host share sign-in cookies** (`chat.example.com:3000` and `chat.example.com:4000`, say), because cookies don't tell ports apart, so either one can act as you on the other. Add only instances you trust on a host you share. Instances on different hosts don't share sign-in cookies, but as in a browser, an instance on http can set a cookie for a parent domain that both share (`Domain=campus.edu` for `a.campus.edu` and `b.campus.edu`), which the other then gets; an https instance's sign-in cookie (`__Host-`) can't be set that way.
- **One instance's pages can't act as you on another.** Since 0.10.0, a request reaches an instance signed in only when that instance's own page sent it; from another instance's page, or from a video player inside one, it arrives signed out. The same address on `http://` and `https://` counts as two instances, each with its own keys.
- **They all stay connected.** A number beside the address counts what's unread on your other instances, and a notification says which instance it's from.
- **Removing one** signs this computer out of it and forgets what the app kept for it: its cookies and storage, the keys it kept, the theme you chose for it, and the app's cache of pictures and files (one for every instance, so the others fetch theirs again once). Since 0.10.0 it also asks the instance to end this computer's session, so the session leaves your list of signed-in devices there; if the instance doesn't answer within 5 seconds, it's removed anyway, and that session stays in the list until it runs out or you sign it out from another device. Your [device's mark](your-data.md#your-devices-mark-and-what-a-ban-keeps) stays on this computer. Your account there isn't touched.

## An instance's own pages (plugins)

The app shows each instance with its own copy of Slandr's pages. An instance whose pages were built with plugins (0.10.0) has pages of its own, which the app's copy doesn't have. The first time you open such an instance, a strip under the header asks: **chat.example.com has pages of its own.** **Use its pages** shows that instance's own pages in its place in the app, with its plugins; **Not now** keeps the app's own, and the strip doesn't come back. Either way you can change it later under **Settings → This computer**, in that instance's **Pages** row.

On an instance's own pages, its own code runs in the window, as in a browser:

- Its pages can read and change what this computer keeps for that instance: the keys to your earlier encrypted messages and this computer's device mark. Turning its pages off later doesn't undo what they changed. To start fresh, remove the instance from this computer and add it again.
- Its pages also see the other instances on this computer, by name and address, so you can switch to them from there.
- Its pages can bring the window up, as a notification does. With a call on its own pages and another on the app's own pages, push to talk goes to the one on the app's own pages.
- They can't change anything about this computer: starting with it, the shortcuts, updates, voice and notification settings for every instance, or whose pages it shows. Those rows in **This computer** say **Open the app's own pages**, which shows the app's own **This computer** for that instance; choosing **chat.example.com's own** there brings its own pages back.
- Adding an instance from its menu opens the app's own page for it, with **Cancel** to go back.
- On Windows 10, an instance's own pages older than 0.10.2 keep the share's sound unticked, as before ([Sharing your screen](#sharing-your-screen)).

Another instance's **This computer** shows the answer read-only: switch to that instance to change it.

When an instance whose own pages you chose can't be reached (its pages don't load, or it answers that it's restarting), the app shows its own pages for it at once, under a strip: **Showing the app's own pages while chat.example.com can't be reached.** They say **Can't reach the server.** with **Try again**, as usual. The app looks again every 30 seconds, and the instance's own pages come back by themselves when it answers. If they come back and still can't be reached, it waits twice as long each time, up to 10 minutes. If it comes back without its plugins, the app's own pages stay, and your answer is kept for when they return.

## Settings kept on this computer

Your look, your voice settings and your notification settings belong to the computer in the app, not to an account, so they're the same on every instance. So does the **zoom** (Appearance → Zoom, 80% to 150%): **Ctrl** and **+**, **−** or **0** (**⌘** on a Mac) change it from anywhere in the app, in the same steps, and the app keeps it for the next start. See [Making it yours](making-it-yours.md#zoom). Those pages say **on this computer** or **on this device** where that's so. One exception: a theme an instance's Admins installed is that instance's, so the app wears it there and shows your own look everywhere else. A computer starts with desktop notifications and the sound on; the app doesn't need to ask, as a browser does. The microphone, camera and screen are the exception: see [Calls](#calls).

**Settings → This computer** has the rest:

- **Starting:** start Slandr when you sign in to the computer, in the tray if you like.
- **Shortcuts that work in any window:** push to talk, mute and deafen, with whatever keys you choose. They work while another program has focus. On Linux under Wayland, your desktop asks you to approve them the first time.
- **Instances on this computer:** the same list as the menu. Each says whether it may use your microphone, camera and screen (allowed, not allowed, or asks at the first call); **Reset** makes it ask again at the next call. Removing an instance other than the one you're on asks once more, in the app's own words: **Remove chat.example.com from this computer?** (**Remove**, or **Keep it**, the default button).
- **Updates:** see below.

## Closing the window

Closing the window keeps Slandr running in the tray, so a call goes on and notifications still arrive. The tray icon shows when something is unread, and its menu opens Slandr or one of your instances, mutes, deafens or leaves a call, and quits. If you'd rather closing the window quit the app, choose that under **This computer**.

With changes not yet saved on a page (its save bar showing), quitting, restarting to update and reloading the page ask first, as leaving the page in the app does: **Keep editing**, or quit, update or leave without saving (0.9.18).

When a call in a conversation rings you (0.9.18), the window comes forward over what you were doing, without taking the keyboard from it, with the call's card; its taskbar or dock button flashes, and the tray icon changes and names who is calling until you answer, decline, or it stops ([Calls in direct messages and groups](calls-in-messages.md)). A window you're already in is left as it is: its card rings there.

## Full screen

**F11**, or **Full screen** on a share you're watching (or on a video), fills the whole screen with Slandr: on Windows the title strip along the top goes, and the picture reaches the top edge of the screen (since 0.10.2; before, the title strip stayed over the top of it). **Esc** or **Leave full screen** ends a share's full screen, and **F11** again ends the window's; the title strip comes back, in your theme's colors, including a theme you changed to while in full screen.

## Links

An invitation's page has **Open in the Slandr app**, and links that start with `slandr://` open in the app. For an instance the app doesn't know yet, it asks whether to add it or open the link in your browser.

The app's window only ever shows the app's own copy of Slandr. A link to one of an instance's own addresses that isn't one of Slandr's pages (a file someone uploaded, opened by its address, or one of the instance's downloads) opens in your browser instead, as a link to another site does.

Other links open outside the app only when they're web pages (in your browser) or email addresses (in your mail program). A link to anything else, such as a file on your computer, a network share or another program, isn't opened.

## Right click

A right click shows the app's own menu where there's something to do: **Cut**, **Copy**, **Paste**, **Paste as plain text** and **Select all** in the message box and other fields, and **Copy** for text you selected. On a word the spell checker underlined, its suggestions replace the word, and **Add to dictionary** stops it being marked again. A link has **Copy link** and **Open in browser** (an email address, **Copy email address** and **Send email**), and a picture from your instance has **Copy image** and **Save image as…**. Where Slandr has a menu of its own (a message, a person, a server, a conversation, a channel, someone in a call, a reaction), a right click shows that one instead ([Right click and long press](getting-around.md#right-click-and-long-press)); a right click on a link or a picture in a message gets Slandr's menu, which starts with **Open link**, **Copy link address**, **Copy image** and **Save image**.

## Calls

The first time a call on an instance needs your microphone, camera or screen, the app asks **Let chat.example.com use your microphone, camera and screen?**, naming that instance's address. **Allow** is kept for that instance, so its calls start with no more questions, after a restart too; **Don't allow** (the default button) is kept too, and its calls go on without them. Each instance you add is asked about on its own, and one answer covers all three. To change an answer, go to **Settings → This computer**, press **Reset** beside the instance, and the app asks again at the next call. A call that finds the microphone or camera blocked says so, and says where to look: this answer first, then the computer's own settings (on Windows, **Settings → Privacy & security → Microphone**, with **Microphone access** and **Let desktop apps access your microphone** both on). On an instance's own pages, **This computer** has no **Reset**: choose **Open the app's own pages** there, and press it on the app's own pages.

Only Slandr's own page in the window can ask. A video player or anything else shown inside a message gets no microphone, camera or screen, whatever you answered, and full screen is all it may have.

## Sharing your screen

In a call, **Share** opens a list of your windows and screens. Choose one and press **Share** there. The people in the call see a line saying you're sharing, and each chooses whether to watch.

- **Devices**, after your screens on Windows and on Linux with X11, are your capture cards and cameras, a capture card first; your camera in this call is marked. Choose one and the button reads **Next**: it opens **Share a capture device** on it, to choose its sound and go live ([Sharing a capture device](screen-sharing.md#sharing-a-capture-device)). The row shows once the instance may use your camera (the app's question above, asked when you first join a call). Under Wayland there's no Devices row: while a camera is listed, **Share** is a small menu, **Screen or window** or **Capture device**; with none it opens the list.
- **A game that isn't listed** is usually in exclusive full screen, which has no window to offer. Switch the game to borderless or windowed and it appears (the list is read again every few seconds), or share the whole screen.
- **What others see before they watch** is under the list once you choose something: a window starts with its own title, which can say more than the application's name. Change it to what you want shown, or clear it.
- **The computer's sound** goes with it on Windows 11, unless you untick it. The call itself is never in that sound, so nobody hears themselves. A single window's sound can't be shared on its own: with a window it's still everything the computer plays.
- **On Windows 10** (0.10.2) the app takes the computer's sound with a small helper of its own that leaves the app's own sound out, the call included, so the sound starts ticked there too. If the helper can't start, your screen is shared without its sound and the app says so, rather than with the call in its sound. Where Windows doesn't offer what the helper needs, the sound starts unticked and says why: tick it and the people watching hear themselves ([Screen sharing](screen-sharing.md#sound)).
- **If a moderator turns off your share's sound,** your screen stays shared and you're told. The sound comes back when a moderator allows it; you don't need to share again.
- **On Linux** sound isn't shared, and under Wayland your desktop shows its own list of windows and screens.
- **You see what you're sharing** in the call, and only you see that preview. **Hide the preview** takes it away, and **Settings → Voice → Show my own share** keeps it off. Sharing the Slandr window itself shows no preview, since it would repeat itself.

## Updates

The app looks for a new version when it starts and every six hours, and downloads it in the background. A strip then offers **Restart now**. Under **This computer** you can look right away, or turn the automatic download off.

The new versions come from slandr.dev (since 1.0.0), open to anyone: the app asks `slandr.dev/desktop` for the newest version and downloads it from Slandr's releases on GitHub. It sends no sign-in with either, so you don't need an account anywhere to get updates. An app older than 1.0.0 (0.9.21 to 0.10.2) still looks at slandr.app and takes 1.0.0 from there; from 1.0.0 on it looks at slandr.dev. slandr.app offers 1.0.0 only, signed once, so an app of 0.10.x that isn't opened within 120 days of that refuses it (below): download Slandr from [slandr.dev/app](https://slandr.dev/app) instead. Downloading the app from an instance's **Install the app** needs you signed in to that instance, unless its Admins open the downloads to anyone.

**Updates are signed** (0.10.0). Before it downloads anything, the app checks that the update was signed by Slandr's release key, and that it isn't older than one it has already taken. If not, nothing is downloaded and **This computer** says so in one line: "This update isn't signed by Slandr, so it wasn't downloaded" or "The update folder offered an older update than this app already has". There's no way to install it anyway; if the first line keeps coming back, reinstall Slandr from [slandr.dev/app](https://slandr.dev/app), which the line names. Updates signed more than 120 days ago aren't taken either, and from 90 days **This computer** says how long ago they were signed. That is measured by your computer's clock, so if it says this and the date on your computer is wrong, set the date right; if the date is right, a reinstall won't help, and the updates come again once Slandr signs them again. Updating from 0.9.21 to 0.10.0 is the last update without this check.

**Restart now** puts up a small "Updating Slandr" window in your colors while the new version goes in, and Slandr opens again where it was: the same size and place on screen, the same instance and page. On Windows nothing of the installer shows, it installs into the same folder, and your Start menu shortcut, desktop shortcut and taskbar pin stay as they are. If Slandr was installed for everyone on the computer before 0.9.18 (in Program Files), Windows asks you to allow each update first; to stop that, uninstall it in Windows' Settings → Apps, install it again (it's then yours alone), and pin it once more.

**Two Slandr icons on the taskbar?** Before 0.9.18 the window could count as a different app from the shortcut you'd pinned, so after an update the pin stopped holding the window. The first start of 0.9.18 or later puts your shortcuts and pins right by itself. If two icons still show after that, sign out of Windows and back in, or unpin the old one and pin Slandr once more; from then on the pin stays.

The app carries its own copy of Slandr's pages; an instance with plugins shows its own only if you choose **Use its pages** ([above](#an-instances-own-pages-plugins)). When an instance runs a different version than the app, a strip says so, comparing to the second number (0.10 against 0.11; a patch alone doesn't show it). An instance newer than the app gets **Open in the browser**, for anything that doesn't work until the app updates; an older one says things should work, with **Dismiss**; one older than the app supports gets **Open in the browser** and asks you to ask its admin to update.

**What a check sends** (1.0.0, also under **This computer → Legal notices**): updates come from slandr.dev and GitHub, whatever instance you use. Ten seconds after the app starts, and every six hours after that, this app asks slandr.dev/desktop, run by Candr Software LLC, whether there's a newer version, and if there is, downloads it from Slandr's releases on GitHub. Each check sends your IP address, whether you use Windows or Linux, and the app's language setting (such as en-US). It sends no account, cookie or install ID. Candr Software uses the checks only to deliver updates and doesn't log them; Cloudflare, which hosts slandr.dev for Candr Software, and GitHub may keep their own records. In this version, the checks can't be turned off. The Windows installer's last page says where to read this. In full, as measured on 1.0.0's updater: the IP address it comes from; two files each check (`latest.yml` and its signature `latest.yml.sig` on Windows, `latest-linux.yml` and `latest-linux.yml.sig` on Linux), each with `?noCache=` and the computer's clock time, so no copy along the way answers from an old one; the app's language setting (for example `en-US`); and lines every copy of the app sends the same (its name, `electron-builder`, and what it can accept). No cookie, no sign-in and no ID. When there's an update, the app downloads it from GitHub; on Windows it first asks GitHub for a small file named after the version you have (`…-<version>.exe.blockmap`), so it fetches only what changed, and GitHub sees which version that was.

**Legal notices** under **This computer** (1.0.0) also say which version of Slandr the app is and its licence, the GNU AGPL 3.0 (version 3 only), with **The licence and the source**, which opens `/source`: the app's own version with its source archive, the version the instance runs with its own, the address the instance's Admins publish their source at when they've set one, the licence's text, and the plugins. On an instance older than 1.0.0 it shows the app's own version only.

## Good to know

- If you used [encrypted direct messages](encrypted-messages.md) in an earlier version, this computer's keys for them are kept by the app, sealed with your system's keychain, not in a browser's storage, and 1.0.0 leaves them as they are. On a Linux desktop with no keyring the app can use (GNOME Keyring, KWallet or another Secret Service), **This computer** says **Not protected by a keyring** under your instances (since 0.10.0): the keys and your [device's mark](your-data.md#your-devices-mark-and-what-a-ban-keeps) then stay in each instance's page storage, as in a browser, so removing an instance deletes them, and added again it sees this computer as a new device. The folder the app keeps keys in is readable by your user only (since 0.10.0, also for a folder an older version made).
- **What the app fetches by itself** (since 0.10.0): its updates (above): since 1.0.0 the update files from slandr.dev and the new version from Slandr's releases on GitHub, which hands the download on to its own file servers. Nothing else. Spelling uses an English dictionary that comes with the app, so on Linux it no longer downloads one from Google's servers the first time you type; spell checking there is in English until Slandr's translations bring other languages. On Windows the system's own spell checker does it, as before. Everything else the app loads comes from your instances.
- The installed app ignores what could turn it into something else or let another program watch it (since 0.10.0): it can't be run as a plain Node.js program, and doesn't take `NODE_OPTIONS`, a Node debugger, Chromium's DevTools port, a file for its TLS secrets (`--ssl-key-log-file` or `SSLKEYLOGFILE`), `--ignore-certificate-errors`, the `--proxy-server` or `--proxy-pac-url` switch, other addresses for names (`--host-resolver-rules`, `--host-rules`), a network log (`--log-net-log`) or the variables meant for developers (`SLANDR_DEV_CLIENT`, `SLANDR_UPDATE_URL`, `SLANDR_INSTANCE`, `SLANDR_SPIKE_OUT`); each is named in `updates.log` if it was given. It still reads the few variables it needs to run (`SLANDR_DATA_DIR`, `APPIMAGE`, and on Windows `SystemRoot`), and it uses your system's proxy settings and the `http_proxy`, `https_proxy` and `all_proxy` variables, as a campus or company proxy needs; an https instance's certificate is checked through any proxy. Someone who can start programs as you can still run other programs; this keeps the app itself from being the way in. It keeps its sign-in cookies encrypted on disk with your system's key (on a Linux desktop with no keyring, Chromium's fixed key, which keeps them from being read as plain text and no more). You stay signed in through the update: a cookie from before it is written encrypted the next time your instance renews it.
- The Windows installer isn't signed with a certificate yet, which is why Windows warns before installing it. (That's a different thing from the update's signature above.)
- What an update did is written to `updates.log`, in `%APPDATA%\Slandr\logs` on Windows and `~/.config/Slandr/logs` on Linux. It helps when an update didn't go as it should.
