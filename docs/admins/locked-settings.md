# Locked settings

From 0.9.0 an instance Admin can set one of a server's settings to a value and **lock** it, for one server or as the default for every server. In Server settings the locked control stays visible but can't be changed, marked **Locked by an instance Admin** with your reason if you wrote one, and the server refuses changes to it too. The Creator, and Admins by default, have near complete control across the instance; a lock is how that reaches a server's own settings.

## What can be locked

The dialog lists the **chat** locks first (0.9.21), then **the server's settings**.

### Chat

| Lock | What it does |
|---|---|
| **Pause posting** | Nobody in the server posts until it's unpaused: no messages, replies, threads, forum, gallery or page posts, polls, events, reactions, votes, edits or forwards, and its webhooks and bots wait too. **Its Principal and staff included**: it's the instance freezing the server. The server can still be read, voice channels and stages stay open (the Voice and video lock covers those) and DMs are untouched. An instance Admin looking in as a moderator (Servers → ⋯ → **View as Moderator**) can still post, to explain. A lockdown, or its end, doesn't lift it. **For one server at a time only**: Locks for every server shows it greyed. Its reason is asked for, and every member reads it in each channel's message box ("Posting is paused by an instance Admin: …"). The Servers list tags a paused server **Posting paused**, so a pause meant to end isn't forgotten. A message held for a moderator keeps waiting while it's paused, and alt text on a posted picture can't be changed. A lock belongs to one server: its Principal can still export it and import the archive as a new server, which isn't paused (true of every lock). |
| **A slow mode floor** | Every text channel and forum waits at least this long between one person's messages (one of the slow mode steps, 5 seconds to an hour). A channel's own slow mode can be longer, never shorter: Server settings shows the floor under each channel's slow mode, the shorter steps can't be picked, and channels already set shorter wait the floor while it's locked. The same people are exempt as from a channel's own slow mode (an instance Admin looking in; DMs have none). The form counts the channels it reaches. It can be every server's default; where a server also has its own, **the longer of the two holds** (a server's own floor can't lower every server's). A stage's chat has no slow mode, so no floor either. |
| **Mentions of everyone** | **Mention @everyone, @here and all roles** is withheld from everyone in the server, the Principal included, as the Files lock withholds Attach files: @everyone, @here and role mentions read as written and notify nobody. A role anyone may mention stays so, but notifies nobody while it's on (Server settings → Roles says so under the role's switch). |
| **Safety settings kept on** | The server's safety settings stay as they are, or stricter: its filters (ready-made lists switched on and its own) can't be deleted, have words taken out, let more through or skip more roles or channels, but words can be added; its link rules can't be loosened; the new-member wait can't be shorter; raid protection (locking down by itself after a burst of joins) stays on. When you lock it you can raise the wait and turn raid protection on; ready-made lists can only be kept from here, not added (the instance's own filters, Control panel → Safety, apply everywhere already). The server can make any of them stricter, and its staff see a lock beside each in Server settings → Safety. As every server's default it sets the wait and raid protection only, as minimums: they reach every server, ones made later included (a server's wait is the longer of its own and the minimum, and it locks down by itself after a raid if either says so), and where a server has its own lock too, the stricter of the two holds. A server below the minimum can still raise its own wait a step at a time. Setting or lifting the default reaches who is in a call at once. The server's Safety page says what holds, and its own setting beside it. Raid protection can't be loosened while it's kept: no more joins or fewer seconds to call it a raid, no shorter lockdown, no weaker account-age gate. Not kept: whether new members need a confirmed email, and the spam limits. Kept raid protection also locks down a server whose own community arrives all at once (moving in from Discord, a class given the address), at the server's own number, whatever its own Lock down by itself says, and a server's own lock can't take it out from under every server's: for that evening, turn the lock off, or don't keep it for every server ([Moving day](../moderators/moving-from-discord.md#moving-day)). |

### The server's settings

| Lock | What it sets |
|---|---|
| **Name** | The server's name, fixed. |
| **Icon** | The icon stays as it is. |
| **Invites** | Who may make invites (anyone with **Create invites**, only those with **Manage server** and the Principal, or nobody), and how long an invite may last at most. |
| **Voice and video** | Whether cameras and screen shares are allowed (the **Video** permission), and the most people a voice channel may take at once. |
| **Files and links** | Whether files can be attached (the **Attach files** permission), and whether links get previews in that server. |
| **Onboarding** | Onboarding stays on for people who join, and optionally new members must accept the rules before posting. |
| **Theme** | The server's theme stays as it is (0.9.18): Server settings → Theme can't pick another, upload, replace or remove one. |

A locked permission is withheld from everyone in the server, the Principal included, whatever their roles or a channel's overrides say, and no role can be given it. Invites locked to managers are the one exception: roles keep their **Create invites** bit, but it only works for people who also hold **Manage server**.

## Setting one

- **For one server:** Control panel → **Servers** → ⋯ → **Lock settings…**. A server's own lock wins over the default for every server.
- **For every server:** the **Locks for every server** button at the top of the Servers page. Servers given their own lock for that setting keep theirs instead.

Each lock takes a value, and a **reason** the server's staff see beside the locked control (for **Pause posting**, a reason everyone in the server reads, and it's asked for). It takes effect at once: the name is changed, roles lose the withheld bits, voice channels over the limit are brought down to it, onboarding is turned on. **Unlock** removes the lock; the settings stay as they are, changeable again (a role that lost a bit has to be given it back by hand).

## What the server sees

Its Principal gets a notice when a lock is set or removed. The change is in the instance's **Audit log** (`instance.lock`, `instance.unlock`) and in the server's own (`lock.set`, `lock.clear`).

Setting locks needs the **Lock server settings** instance permission, which the seeded Admin role holds.
