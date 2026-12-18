# Calls in direct messages and groups

From 0.9.18 you can call someone from your conversation with them, and call a group (up to its 10 people). It's the call a server's voice channel has: cameras, screen sharing, Grid and Speaker, the call's menu with **Report a call problem**, and the same handling of a bad network.

## Calling

At the top of a conversation, beside its name, **Start a call** (the phone) and **Start a video call** (the camera) ring the other person, or everyone in a group. On a phone they're one **Call** button (the phone), whose menu has **Start a call** and **Start a video call**, so the name keeps its room. You're in the call straight away while it rings, so your first words aren't lost: the bar under the conversation's head says **Calling Mara…** with **Mute** and **Cancel**.

- If nobody answers within **20 seconds**, it's a missed call: the bar says **Mara didn't answer**, with **Call again**, and they see a missed call in the conversation and in their notifications. Answering and then leaving before the call has connected counts the same way: when the 20 seconds are up it's a missed call. A group's call isn't ended by its ring: it runs while anyone is in it, the caller too.
- A ring isn't a way to pester someone: five calls in ten minutes in one conversation at most, and in a group's call **Ring** reaches one person three times in ten minutes, not at all for two minutes after they declined.
- A decline reads the same to you as no answer, so declining a call is never announced. In a group, the call's page does list who declined.
- **Call** is also in a person's menu (a right click, or a long press on a phone) and in a conversation's (**Call the group** in a group).

You can call anyone you may message in that conversation now. A block either way stops a call as it stops a message, a conversation that only opens to read can't ring, and bots take no calls. In a conversation that was [encrypted](#in-an-encrypted-conversation) in an earlier version, no call starts until someone continues without encryption.

## When it rings

On a computer a card comes up at the top right, over whatever page you're on. It doesn't block the page or take the keyboard: **Decline**, **With camera** or **Answer**. A video call says **Incoming video call**, and offers **With camera** first and **Without camera** beside it. A group's call says **Incoming group call**, and its green button is **Join**. On a phone it's the whole screen.

- It rings on **every** app and device you have open, and stops on all of them once you answer on one. Where it was ringing, a short note says where you answered (**Answered on your phone**), then goes.
- Already in a server's voice channel? The card says that answering leaves it before you answer, and nothing happens to that call until you do.
- **The desktop app** brings its window forward over what you were doing (without taking the keyboard from it), flashes its taskbar or dock button and changes its tray icon while it rings ([The desktop app](desktop-app.md)).
- **The installed app** gets a push notification: **Decline** and **Answer** where your system shows buttons (Android, computers), a tap where it doesn't (an iPhone), which opens the call with its ring. Answer opens the app straight into the call. A system notification plays your system's notification sound (and vibrates where the phone does), not the sound set's ring; with Slandr open on screen it's silent, since the app rings ([The app and push notifications](the-app.md)).
- In the app the ring is your sound set's (**Voice settings → Sound set**; every set has one, and **Ring** plays it there).

**While you're Invisible**, calls still ring you. Whoever calls sees "Calling…" the same way whether any device of yours rang or not, so a call never shows that you're online.

**A conversation you've muted** rings without a sound: the card shows, quietly, and a missed call doesn't notify you ([Muting a conversation](mentions-and-muting.md#muting-a-conversation)).

## In the conversation

- While a call runs, a green bar under the conversation's head says who's in it and for how long, with **Join** and **Join with camera**. In a group, anyone in it can join while the call runs.
- While you're in the call and reading the chat, the bar says **In a call with Mara**, with **Open the call** and **Leave**, and the voice bar sits at the foot of the conversation list, as it does for a server's call.
- The conversation list says **In a call · 4 min** on the conversation's row (**In a call · you're in it** for yours).
- Calls stay in the history as lines: **Mara started a call** while it runs, then **Call · 12 min** with who called whom, **Missed call from Mara** with **Call back**, or **Mara missed your call**.
- Your dashboard's **Live now** card shows a call in one of your conversations, for you and the people in it only. A friend who is in such a call shows **In a call** on your **Friends** card, never with whom.

## The call's page

**Open the call** (or answering) goes to the call's own page: **Call with Mara**, or the group's name, with how many are here. The toolbar is a server call's without **Sounds** (a soundboard is a server's) and without **Invite**:

- **Chat** opens the conversation beside the call, so a link or a photo can be sent without leaving it.
- In a group, **Ring** rings someone who isn't in the call again; under the tiles, who isn't in it is listed (declined, or ringing), each with **Ring**.
- **Leave** takes you back to the conversation. The call ends when the last person leaves, even if nobody had connected yet, so pressing **Start a call** again right away rings anew. In a group, a call still ringing someone goes on (they may yet answer). A call everyone dropped out of at once, their connections lost rather than **Leave** pressed, waits for them to come back. In a DM, the one left alone sees **only you here now: the call ends in 3 minutes**: if the other comes back (a dropped connection rejoins well within that), it carries on.

A call in a conversation counts in your instance's call sizes, as every call does (the page says so under the tiles).

## In an encrypted conversation

Calls aren't end-to-end encrypted in Slandr 1.0.0, in conversations or servers: your instance's voice server passes on the audio, video and screens as it does in a server's voice channel. Earlier versions encrypted a call in an [encrypted conversation](encrypted-messages.md) (Experimental); encrypted messages and calls come back in a later version.

- **In a conversation that was encrypted,** no call starts ("This conversation is encrypted, and this version of Slandr can't call in it. To call here, continue without encryption."). Once someone [continues without encryption](encrypted-messages.md#continue-without-encryption), its calls are like any other conversation's.
- **A call that was running encrypted there** (between apps from before 1.0.0) ends when someone continues without encryption.

## Who can ring you

**Settings → Privacy → Who can ring you**:

- **Everyone you share a server with** (the default): anyone who may message you in a conversation, people you share a server or a group with. A block either way stops it.
- **Friends**: only your friends ring you.
- **Nobody**: nothing rings. You can always call out.

In a conversation with just the two of you, someone who can't ring you can't start a call: they see the call buttons off, with the reason when they point at one ("Jonas takes calls from friends only"). In a group they can start one, and it shows there with **Join**; it just doesn't ring you.
