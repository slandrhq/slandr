# Channel permissions and categories

## A channel's permissions

Roles decide what people can do across your server. A channel's **Permissions** (its settings, then **Permissions**) change that for one channel: for a role, or for one person, each permission can be

- **denied** (✕): they can't, here, whatever their roles say;
- **inherited** (/): their roles decide, as everywhere else;
- **allowed** (✓): they can, here, even if their roles don't let them.

For example: deny **Send messages** to @everyone in #announcements and allow it for Provosts, so only Provosts post there; or allow **Edit pages** for a Writers role in one pages channel.

### A read-only channel people can still answer

Since 0.9.11 three things that used to come with Send messages are permissions of their own:

- **Add reactions** puts a new emoji on a message. Adding to a reaction that's already there takes only reading the channel, so moderators can put up what people vote with.
- **Send messages in threads** replies in a thread.
- **Manage threads** locks and unlocks threads, here and in forums.

So #announcements can deny Send messages to @everyone and leave the other two alone: only some roles post, and everyone can react, discuss each announcement in its thread, and vote in a poll posted there (anyone who can read a poll can vote in it). The message box says so: **You can react, and reply in a thread.** Servers that existed before the update keep behaving as they did: every role that could send can react and reply in threads until you change it.

### What each kind of channel lists

A channel's Permissions page shows only what means something there. A [forum](forums.md) lists the text channel permissions without Pin messages. A [stage](stages.md) lists View channels, Join voice, Request to speak, Manage stage, the permissions for its chat, Mute others, Move members and Create invites. A voice channel also has **Use soundboard**.

When settings disagree, the more specific one wins: @everyone's first, then a person's roles (among roles, a deny beats an allow), then the person's own. The Principal and Administrators aren't held back by them.

Add a row with **Add a role** (a menu of your roles) or **Add a person** (type part of a name to find them).

Only those who can manage channels see and change a channel's permissions, and you can only change roles below your own, and only permissions you have yourself. Everyone else just sees what they can do: a locked message box says why.

A **private** channel is one where @everyone is denied **View channels**; the roles and people you let in are allowed it. The private switch and its list in a channel's Overview are a quicker way to the same thing.

Taking away the role that let someone in (or their dropping a role they picked) takes the channel away at once: their open app stops getting its messages, typing and threads, unless something else still lets them in.

Each channel's permissions hold everywhere it shows (0.10.0): search finds a channel's messages only for those who hold **View channels** and **Read message history** there, and the channel list, the calls list, Home's Voice card and the member list follow what each channel allows. A server can leave **View channels** off @everyone and give it with a role (a "verified" role), opening only a welcome channel to everyone with an allow: newcomers see that channel, its messages in search and its calls, and nothing of the rest, not even their names or activity.

## Categories

Categories group channels in the channel list ("General", "Gaming", "Staff"). Every server starts with **Text channels**, **Voice channels** and **Pages**; rename, reorder or delete them, and make more with the **+** beside Channels. An empty category shows only to those who can arrange the list, with **Create a channel** and the line "Members don't see an empty category." under it; members see it once it holds a channel they can see. Each person folds and unfolds categories for themselves, and their devices remember it.

Drag a channel within its category, into another, or out of every one (or Alt+↑/↓ on it). Drag a category's name to move the whole category.

### A category's permissions

A category has permissions like a channel's, and a private switch. Its channels follow them while they're **synced**:

- A channel made in a category, or moved into one and synced, takes the category's permissions.
- Changing a channel's own permissions **unsyncs** it: it keeps a copy, and changes to the category no longer reach it. Its Permissions page says so, with **Sync with** the category to go back.
- Moving a channel into a category asks whether to sync it or keep its own permissions.
- Deleting a category keeps its channels, with the permissions they had.

Changes to permissions are in the audit log.
