# Bans and cleaning up

Removing, banning, and deleting what one person wrote lately. All of it is one person at a time, from their card (pick their name anywhere) or from **Server settings → Members**.

## Removing

**Remove from server…** takes someone out. They can come back with a new invite. Their messages stay.

Removing or banning someone also takes them out of any call in the server, and from 0.10.0 they stay out: if they come back the way they got in before, they're taken out again as they arrive. The same holds for a timeout, a channel made private and a role that loses **Join voice**.

**Who can:** anyone with **Kick members**, for people whose highest role is below theirs.

## Banning

**Ban…** takes someone out and keeps them out: invites stop working for them.

- **For how long:** for good, 1 day, 7 days, 30 days, or until a date and time you pick. A ban with a length ends by itself. The person isn't brought back: joining again takes an invite.
- **Also delete their messages from the last** hour, 24 hours or 7 days, in every channel of the server. This can't be undone. Leave it at **Nothing** to keep their messages.
- **Reason (optional).** The person sees it, and it's kept in the bans list and the audit log.

Once the ban is made, a note at the foot of the screen says so for a few seconds: who is banned, for good or until when, how many of their messages were deleted if you asked, and that **Server settings → Bans** lifts it. It has no Undo: lifting a ban doesn't bring them back or restore deleted messages. If the ban is refused, the dialog stays open with why, and there's no note. If the server answers with a failure of its own after the ban was made (deleting their messages runs after it), the app looks at the bans list: when they're on it the ban counts as done, its note gives the ban's length as the list has it and adds "Their recent messages may not have been deleted: Delete recent messages on their name does it.", and a report it came from closes as acted on; when they aren't, the dialog keeps the error. Banning again can't delete them: they're no longer a member.

**Who can:** anyone with **Ban members**, for people whose highest role is below theirs. Nobody can ban the Principal, or an instance Admin who is only looking in on the server (they aren't a member).

**Server settings → Bans** lists who is banned, by whom, why, and how long each ban has left. **Change length** sets a new length, counted from now. **Lift ban** ends it at once.

**Changing or lifting a ban follows the rank rule too** (from 0.10.0), on whoever made it, since the person banned is no longer a member: you can change the length of, or lift, a ban you made, or one made by someone whose highest role is below yours. The Principal can change any. An instance Admin looking in as a moderator ranks above every role but not the Principal, so can change any ban but the Principal's, and a ban made that way can be changed only by the Principal or an Admin looking in. A ban whose maker has left the server, or whose account is gone, can be changed by anyone with **Ban members**. Where you can't, **Change length** and **Lift ban** are greyed out, with the reason under the row ("Only for bans made by someone whose highest role is below yours."). **Keep…** on a ban up for review is open to anyone with **Ban members**: it makes a ban last, not end.

## Bans for good come up for review every year

From 0.9.21, a ban for good doesn't simply last forever unseen. Twelve months after it was made, or last kept, it's **up for review**:

- **Server settings → Bans** lists it first, under **Up for review**, with when it was due and the day to review it by, and counts the bans up for review beside **Bans**. Home's **Waiting for moderators** card counts them too ("2 bans to review"), and a server with nothing else waiting opens its Bans page.
- **Keep…** asks why it stays (up to 300 characters). It's written down beside the ban with your name and the date, since the audit log's entries go after two years, and the ban comes up again twelve months later. The person banned isn't told. For a few seconds after, **Undo** puts it back up for review as it was.
- **Lift ban** ends it, as at any time.
- **If nobody does either within 30 days**, the ban stays, but what it keeps to spot a new account of theirs (their email, sign-in accounts and devices, below) is deleted, so a new account of theirs is no longer noticed when it joins. The row says so, and the ban isn't reviewed again. **A deleted account's ban goes entirely**, the name it had with it. In the last week the row turns red and says which will happen. Both are in the audit log as Slandr's own doing.

A ban with a length never comes up for review: it ends by itself. Changing a ban to **for good** puts it up for review a year from then; banning someone again starts over.

**Who can:** anyone with **Ban members**, as for banning. Bans that were already a year old when your instance took 0.9.21 came up for review that day, with the usual 30 days.

## Someone banned coming back

From 0.9.18 a ban also notices a banned person coming back with another account. When you ban someone, the ban keeps what the instance already holds about that account:

- its **email address**, read as one mailbox (capitals, a `+tag` and, for Gmail, dots don't make it another one), but only once it was confirmed (by its link, or by the provider it came from): an address nobody proved theirs could otherwise be used to frame or lock out its real owner
- its **sign-in accounts**: Sign in with Discord, Google, GitHub, or your instance's own provider
- its **devices**: a random mark the app keeps on each device it's signed in on, in the browser and, in the desktop app, in the computer's keychain
- the **network addresses** its recent sessions were made from

Each is kept as a one-way code (an HMAC made with the instance's secret) that can be compared, not read back without the instance's secret key. Whoever holds both the instance's database and that key could test guesses against them: a network address is easy to guess that way, an email address only if they already suspect whose it is. **Nobody sees them, you included**: not on the Bans page, not in the server's export, not in the audit log.

### What happens when one matches

When someone joins your server (through any invite, the public page, or Discord) and their account matches someone banned from it:

- **An email, a sign-in account or a device matches: they're held.** They join, but as the new-member wait holds people: they can read and react, not post or edit, set a nickname or profile, or write pages, titles or events, and in calls they only listen. Nor can they use the server to start a conversation with its members, add them to a group or send them friend requests. They're told a moderator looks at their account first, not why.
- **Only a network address matches: they're flagged, not held.** A household, a school, a phone carrier or a VPN shares one address among many people, so an address alone is weak evidence.

Either way it waits in **Reports → Held**, under **Members**: "This account may belong to someone banned here", with who it may be, when they were banned, by whom and why, and whether the match is **strong** (held) or **weak** (flagged). It never says which of the four matched.

- **Ban…** bans the new account, with the usual ban dialog. Its own ban keeps its own signals.
- **Let in** (for a weak match, **Dismiss**) lets them post and talk. After **Let in** they aren't held for that ban again, even if they leave and come back. A weak match you dismissed is raised again, as strong, if a stronger signal turns up later (a device heard of after they joined, say).

**Let in counts as lifting** (from 0.10.0), and so does **Dismiss**: it follows the same rank rule as **Lift ban**, on whoever made the ban the new member matched. Where you can't, the button is greyed out with the reason under the card; **Ban…** is open to anyone with **Ban members** who outranks the new member.

**Who answers:** anyone with **Ban members**. Whoever answers first settles it. It counts beside **Reports** and on the dashboard's **Waiting for moderators**.

### How long it's kept

What a ban keeps lasts as long as the ban, except that a ban for good nobody reviews within 30 days of its yearly review loses it ([above](#bans-for-good-come-up-for-review-every-year)). **Lift ban**, or a ban with a length ending, removes it at once, and lets go of anyone it held. A network address goes 90 days after the session it came from was made, even while the ban lasts.

**Deleting the account doesn't end the ban.** If a banned person deletes their account, each ban that still holds stays, with the name the account had, and keeps its confirmed email, sign-in accounts and devices (not its network addresses), until the ban ends: someone lifts it, its length runs out, or, for a ban for good, nobody reviews it within 30 days of its yearly review ([above](#bans-for-good-come-up-for-review-every-year)). **Server settings → Bans** lists it as "a deleted account", with **Lift ban**, and the Held card says the same when a new account of theirs joins.

### What it can't do

Someone with a new device, a new network and a new email gets through. This raises the cost of coming back; it isn't a wall. And it only looks at people as they join: an account that was already in your server isn't held.

## Deleting someone's recent messages

**Delete recent messages…** deletes what one person wrote in the last hour, 24 hours or 7 days: messages, replies in threads and forum posts. Older ones stay.

It covers every channel where you hold **Manage messages**, or only the channel you opened it from. The dialog counts them first, channel by channel, and says how many sit in channels you can't reach: those stay.

Anything of theirs that was [held for a moderator](reports.md#held-messages) in those channels is dropped too.

**Who can:** anyone who can delete other people's messages somewhere in the server (**Manage messages**, or moderating a channel), for people whose highest role is below theirs, and for members with no role. Nobody deletes the Principal's messages this way. The person doesn't have to be a member any more: for someone who has left, it's in the menu on their name on one of their messages (a right click, or a long press on a phone), not on their card.

Every removal, ban, change of length and deletion is in the audit log, with how many messages were deleted.
