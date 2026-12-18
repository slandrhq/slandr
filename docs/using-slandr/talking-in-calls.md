# Talking in a call

A voice channel lets only so many people talk at once (0.9.18). It keeps a busy room from taking the whole instance, and it keeps a room flooded by a raid quiet: whoever runs your instance sets a number for every voice channel, and a server can set a lower one for a channel (from 2 to 10). Talking means your microphone is unmuted. Listening is never limited, and nothing changes while a channel has places free.

## Inviting someone

**Invite** in a call's toolbar lists the server's members who can join that channel and aren't in the call. Each one invited gets a notification and a direct message from you with a **Join** button.

An invitation is a direct message, so it goes only where a message from you could (0.10.0):

- Nobody who has blocked you, or whom you've blocked, is listed, and an invitation to them is refused: "You can't message them."
- With a conversation between you already, a block either way stops one, as it does a message there (and so do the email and About checks below).
- With none, it starts one, so it takes what starting a conversation takes: being friends, or a server in common that lets you start conversations. A server where you're held (you joined during a raid it's locked down for, or its moderators are checking whether you belong to someone banned there) doesn't count, so in its calls the list shows only people you can reach another way.
- A bot can invite someone only into a conversation they've started with it, since a bot can't start one.
- When the instance asks everyone to confirm their email, or its About page has changed and you haven't accepted it yet, you can't invite anyone until you do, as you can't send a message.
- An invitation sent before a block stays in the conversation, but its pop-up with **Join** and **Not now** isn't shown again while either of you has blocked the other.

Privacy's **Who can ring you** is about calls, not invitations: an invitation is a message, and it doesn't ring.

## When everyone's places are taken

Unmute in a channel at its number and you stay muted. Above the controls it says so, for example "8 people are talking: you can talk when someone stops", with **Let me talk next**. The head of the call says how many are talking ("8 of 8 talking").

**Let me talk next** puts you in the line:

- **Unmute** becomes **In line**, with your place.
- Your tile and your name in the channel list show a raised hand with your place. Everyone in the call sees the line, so nobody wonders who's next.
- **Leave the line** takes you out. Muting and unmuting stay yours alone.

## Your turn

When someone stops talking (they mute, leave or drop), their place is kept for whoever is first in line for **15 seconds**, with a sound and a count: "It's your turn to talk". Press **Unmute** and the place is yours. **Pass**, or letting the count run out, hands it to the next in line and takes you out of the line. Nobody's microphone is ever opened for them: you unmute yourself.

While you talk and others are waiting, a line under the call says your place goes to the next in line when you mute.

Once you've been held out, your microphone comes back when you ask for it: unmute (or press push to talk's key) when a place is free, and it's yours, with a moment's pause (“Opening your microphone…”) while the voice server lets it out. A place that frees isn't handed to everyone waiting at once, so a crowd can't all start talking past the number when it does. If you join a call while others are held out, you ask the same way.

A place you hold with your microphone muted for 10 seconds goes back by itself, so a place nobody is using isn't kept from the line.

## Push to talk

With **Push to talk** (Settings → Voice), you take a place as you press the key, and keep it while the key is down and for 10 seconds after you let go: a conversation's back and forth doesn't lose it. Pressing the key in a channel where every place is taken opens nothing and offers the line, as unmuting does; once it's your turn, press the key to take the place.

## Moderators

Anyone who can mute members in the channel is never held and doesn't take one of the places: a moderator who unmutes talks at once, and the head says so ("8 of 8 talking, and Theo, a moderator"). Moderators also see how many are in line in the head of the call, and open **the line** beside it: who is waiting, in order and for how long, each with **Take out**, and who has the places, each with **Mute** (a moderator's mute, for everyone), which frees a place for the first in line. Nobody can be put past the number.

Stages work differently: whoever runs the stage brings people up to speak ([Stages](stages.md)). Calls in direct messages and groups have no number.

## A full call

Your instance also sets how many people can be in any one voice channel's call, so one big call can't take the machine everyone's calls run on. A call at that number says "*lounge* is full" when you try to join, and opens again by itself when someone leaves. It holds for everyone, moderators too. A server can set a lower number for a channel (its member limit); moderators can still join a channel at that one. A stage holds as many as its speakers leave room for: the more people on stage, the fewer can listen.

## New members listen first

A server can ask new members to wait a while after joining before they post and talk, or to confirm their email first ([When you can't post](cant-post.md)). During that wait you can still join a voice channel, to listen: the way in says "You can listen for now", with **Join to listen**, and you join with no microphone, camera or screen.

In the call, the line above the controls says how long is left ("you can talk in 7 minutes"), and **Unmute**, **Camera** and **Share** say why they're off when pressed. When the wait ends, "You can talk now" appears with **Unmute** and **Not now**: the microphone is yours, and your browser asks for it the first time you unmute. A wait for your email ends as soon as you use the link in your confirmation email, with **Send it again** in the call if you need another.

Your tile carries a small clock while you wait. You see it, and so do the server's moderators; nobody else does.

## A server locked down after a raid

If a burst of new members joined a server and it's locked down, members who joined during the burst can't join its voice channels ("You can't join voice in *server* right now") and their messages wait, until the lockdown lifts. A moderator may also mute everyone who joined in the last hour while the alert is up; to them it looks like any moderator's mute ("Muted by a moderator"), and a moderator undoes it.

## A blocked microphone or camera

If your browser or device won't let Slandr use your microphone, the call says **Your microphone is blocked**, with **Try again** and **Join to listen**; a blocked camera says **Your camera is blocked**. What to do depends on where you are, and the notice says it for the place you're in (0.10.2):

- **In a browser on a computer, in Chrome on Android, and in any browser or app on an iPhone or iPad other than Safari** (Chrome, Firefox, Edge, Opera, the Google app, DuckDuckGo, the browser inside Facebook, Instagram and other apps), and in an app installed on a computer from Chrome or Edge: click the icon to the left of the address, allow the microphone, then try again.
- **In Safari on an iPhone or iPad:** tap the **Page Menu** button at the left of the address, tap **More**, then under **Website Settings** set **Microphone** (or **Camera**) to **Allow**, and reload the page. Or open **Settings → Apps → Safari → Microphone** (or **Camera**), choose **Ask** or **Allow**, and reload the page.
- **In the installed app on an iPhone or iPad:** open **Settings → Apps → Safari → Microphone** (or **Camera**) and choose **Ask** or **Allow**. Then close the app, which carries your instance's name, and open it again.
- **In the installed app on Android:** if you installed it from Chrome, open Chrome's **Settings → Site settings → Microphone** (or **Camera**) and allow your instance's address; from another browser, look in that browser's site settings. Or long-press the app's icon, which carries your instance's name, and tap **App info**. Then close the app and open it again.
- **In the desktop app:** if you chose **Don't allow** when the app asked, press **Reset** beside the instance in **Settings → This computer** ([The desktop app](desktop-app.md#calls)); on an instance's own pages, choose **Open the app's own pages** there first. If not, the computer itself may be blocking it: on Windows, open **Settings → Privacy & security → Microphone** (or **Camera**; on Windows 10, **Privacy → Microphone**), turn on **Microphone access**, then turn on **Let desktop apps access your microphone**; on Linux, look at your system's sound or privacy settings.
