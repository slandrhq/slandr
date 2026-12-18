# The app and push notifications

Slandr installs from your browser onto your phone's home screen or your computer's dock. (On Windows and Linux there's also [the desktop app](desktop-app.md), a program of its own.) The installed app opens in its own window and starts quickly. With push notifications on, it tells you about messages even while it's closed.

## Installing it

Open your avatar's menu and choose **Install the app**, or go to **Settings → Install the app**. The page starts with your phone, on every device, since that's what the installed app is mostly for, and says briefly what each way gives you.

**On your phone.** The installed app has its own icon on your home screen and the whole screen with no browser bars; it gets notifications for mentions and direct messages even while it's closed (on an iPhone that's the only way to get them: Safari gives them only to an installed app); and its icon shows a count of what's waiting. On a phone the page shows that phone's steps:

- **iPhone and iPad:** open Slandr in **Safari** (it must be Safari), tap **Share**, then **Add to Home Screen** and **Add**. Then open Slandr from your Home Screen, sign in there, and turn on push notifications in Notifications.
- **Android:** where Chrome offers it, the page's **Install** button opens the browser's own prompt; otherwise Chrome's menu → **Add to Home screen** or **Install app** (Firefox: the menu → **Install**). Then open it from your home screen and turn on push notifications.

On a computer the page shows a QR code of your instance's address to scan with your phone's camera, with the iPhone and Android steps beside it.

**On your computer.** On Windows and Linux, where your instance offers it, [the desktop app](desktop-app.md) comes first: push to talk while a game has focus, calls that go on with the window closed (in the tray), all your instances in one window, `slandr://` links that open in it, and it updates itself (the `.deb` says when a new one is out). Under it, the smaller choice, installing from your browser: in Chrome or Edge the install button at the right of the address bar or the menu's **Install**; in Safari on a Mac, **File → Add to Dock**. On a Mac, which has no desktop app yet, the browser's way leads. Firefox on a computer can't install apps, but it still gets push notifications. On a phone this part is one line: open the page on a computer for the desktop app.

In the installed app, the page says **You're using the installed app** at the top.

The app takes your instance's name.

## Push notifications

Push notifications are turned on for each device, and start off (desktop notifications and the sound [start on](mentions-and-muting.md#what-starts-on)). Go to **Settings → Notifications** and turn on **Push notifications on this device**, then let your browser show notifications. **Send a test** checks that they arrive.

- **They follow your other settings.** Each server's **All**, **Mentions** or **Nothing** decides which messages you hear about. You also hear about direct messages and replies in threads you follow.
- **Only while you're away.** If Slandr is open and in use on any of your devices, notifications reach you there and your other devices stay quiet. After 10 minutes without activity you count as away again.
- **Who and where, never the message.** A notification says "Mara mentioned you in #chat" or "New message from Mara", and nothing of what they wrote. Your browser's push service (Google's, Apple's or Mozilla's) only carries the notification, and it's encrypted on the way.
- **A call rings every device** (0.9.18): a call in a conversation pushes to all of yours that have push on, even while you're using Slandr elsewhere, with your system's notification sound (none for a conversation you've muted, or while Slandr is open on that screen, where the app rings) and **Decline** and **Answer** where your system shows buttons; a tap where it doesn't. **Answer** opens the app straight into the call. When it stops, the notification is replaced by a short quiet one that goes by itself ("Answered on your phone", "Call declined", "Call ended"), or by "Missed call from Mara", which stays. Every call push shows a notification, as browsers require; how it behaves on an iPhone's installed app is still to be checked on a real one ([Calls in direct messages and groups](calls-in-messages.md)).
- **On an iPhone or iPad** they only work in the installed app (iOS 16.4 or later). Install it first, then turn them on there.
- **Signing out** of a device stops its notifications. So does signing it out from **Settings → Sessions**. From 0.10.0, signing out also closes that device's live connection in every tab at once, and a sign-in that runs out (after 30 days unused) closes it when it does; your other devices stay signed in.

## Signing out

**Sign out** is in your account menu (the button with your name). It takes you to the sign-in page at once and ends your session on the server in the background. From 0.10.0, signing back in on that browser (as yourself or as someone else, with a password, a passkey or a provider) waits for that to finish first, so the new sign-in isn't undone by the old one's answer arriving after it. Normally it has finished long before you've typed your password. On a network that drops it, Slandr tries again (each try given 8 seconds, then again after 1 second and after 3), so a sign-in may wait about half a minute at most, with its button reading **Signing in…**.

If the sign-out can't reach the server at all (you're offline, or the server didn't answer any of its three tries), the sign-in page says so: **Slandr couldn't reach the server to end your session**, with **Try again**. Until a sign-out from that browser has reached the server:

- the browser doesn't open your account again: reloading the page, or opening the app later, ends that session first (once the server answers) and shows the sign-in page, after a few seconds at most if the server is slow to answer (it goes on trying behind it);
- it's sent again by itself when the device comes back online;
- your other tabs in that browser leave your account at once, and a sign-in in any of them waits for the sign-out still on its way, so it isn't undone by it; a tab still showing the line stops once the sign-out has gone through or someone has signed in in another tab;
- someone signing in there, you or anyone else, sends that sign-out once more first (the sign-in waits for it), then signs in as themselves, and nothing is kept after that.

If it never gets through, end that session from **Your account → Sessions** on another device. In a private window, or a browser that won't keep site data, nothing can be kept: the line still shows, but a reload can open your account again there.

If you're signed out from somewhere else while Slandr is open (from **Your account → Sessions** on another device, by a password reset, or a session that ran out), Slandr shows the sign-in page, which says **You’ve been signed out, sign back in & pick up where you left off.** Signing in takes you back to the page you had open, with the rest of its address (a link to a message keeps the message). Before 0.10.1, if the session ended just as you opened another channel, signing in could take you back to the channel before it. This was seen in WebKit, the engine Safari is built on, as the tests run it.

## Updates and going offline

When a new version of Slandr is ready, a note says **Slandr was updated**. Choose **Reload** when it suits you; nothing changes in the middle of a conversation. If your device is offline, the app still opens and says **You're offline**, then connects once you're back online.

## Good to know

- The app's icon shows how many direct messages and mentions are waiting, where the device supports it.
- On an iPhone, a call stops when you switch away from the app, and the app can't ring like a phone call.
