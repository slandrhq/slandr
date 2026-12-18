# Safety

**Server settings → Safety** has what protects a server from words you don't want, from links, from spam and from raids: lockdown, filters, link rules, spam limits, what happens in a raid, and a wait for new members. Slow mode, and marking a channel 18 and over, are set for each channel.

**Who can change these:** the owner (Principal), and anyone with **Manage server**. Lockdown is also for anyone with **Kick members** or **Ban members**. The page itself is read by them and by moderators (**Manage messages**, **Time out members**, **Kick members** or **Ban members**); from 0.10.0 that includes someone with **Manage server** and no moderator's permission.

## Lockdown

For a raid: **Lockdown** pauses every invite and new join at once. People opening an invite are told the server isn't taking new members. Moderators see a banner in the server, with **Lift lockdown**, until it's lifted.

A server can also lock down by itself when a raid is spotted. See [Raids](#raids).

## Filters

A filter is a set of words and phrases with one answer for what they catch. A server can have 25 filters, with 1,000 words each. From 0.10.0 a word or phrase can be up to 120 characters once special characters are written out (`ﷺ` is eighteen), and a filter's words up to 40,000 together. A word saved before that which reads longer is still caught as it's written, by its first 120 characters, but not in dressed-up spellings; an allowed phrase that reads longer no longer counts, so what it let through is caught. A filter holding words like these, or past the 40,000, can't be saved again until they're changed; where a Chat lock keeps your filters, it stays as it is and goes on catching. If a server's filters are very large, long posts take a while: in a test with 25 of the largest filters, a 4,000-character message took about 3 seconds and a 100,000-character page over a minute. At a busy moment Slandr asks to try again rather than letting anything through unread. Choose **New filter**, or **From a ready-made list** to start from a list that came with your instance.

Filters read everything people write in the server: messages and their edits, forwarded messages, forum post titles, poll questions and answers, pages, event names and descriptions, nicknames and server profiles, and the names of sounds, emoji and GIFs.

### Words and phrases

- Filters match **whole words**, with any capitals: `spam` doesn't catch "spammer".
- Put `*` at the end of a word for any ending: `scam*` catches "scam", "scammer" and "scams".
- Phrases work too: `free nitro`.
- Paste a list to add many at once, one to a line.

**Catch dressed-up spellings too** also reads through spaced letters (`f r e e nitro`), numbers for letters (`fr33 n1tro`), look-alike letters from other alphabets, and letters held down (`freeee nitro`). It is on for a new filter.

**Allowed all the same** takes phrases that hold a filtered word and are fine. With `steam gift*` filtered and "steam gift card rules" allowed, that phrase goes through.

**Try a message** shows whether a message would be caught, and by which word, before you save.

### What happens

| Answer | What it does |
|---|---|
| **Refuse it** | The message isn't posted. The sender is told which word, and can change it. |
| **Refuse it and time the sender out** | The same, and a [timeout](timeouts.md) that starts at once. You choose how long. |
| **Hold it for a moderator** | Only the sender and moderators see it until someone answers. See [held messages](reports.md#held-messages). |
| **Let it through and report it** | It's posted as usual, and a [report](reports.md) points at it. |

Tick **Also report it, when it's refused** to get a report each time a refusing filter catches something.

Only a message or a forum post can wait for a moderator. A name, a title, a poll, a page or an edit that meets a holding filter is refused, and the person is told why.

When two filters catch the same message, the stricter answer is the one that happens.

### Where it reads, and who it skips

- **Every channel**, **Only these**, or **All but these**. Names, nicknames and profiles belong to no channel: they are read when the filter covers every channel.
- **Roles it skips.** Nobody is skipped unless a role is named: moderators and the Principal are read like everyone else.

### The instance's filters

Your instance's Admins can keep filters that read every server. They show in your list with the instance's name. You see that they apply, how many words they hold and what they do. You don't see the words, and you can't change them or switch them off. They add to your own filters.

### Filters from before 0.9.12

A server's word filters became its first filters, unchanged: one called **Word filters**, and one called **Word filters, reported** for the words that were also reported. They match as they did before, without dressed-up spellings. Rename them, split them, or change what they do.

## Links

**Change** beside **Links** opens the link rules. A link is anything that would open a site, with or without `https`, and written out as "example dot com" too.

- **Invites to other servers** aren't posted: invites to another server on your instance, to another Slandr instance, or to Discord. An invite to your own server always is.
- **Known scam sites** aren't posted, when your instance keeps a list of them. The sender is told why and the moderators get a report, whatever else you chose. While it keeps none, the page says so: someone who holds **Manage safety** on the instance gets a link to **Control panel → Safety**, at **Scam sites**, where the list is named; anyone else is told to ask an Admin.
- **Which sites:** any site, only the ones you name, or all but the ones you name. A site covers the names under it: `youtube.com` lets `music.youtube.com` through. Links to your own instance always pass.
- **Channels that take no links.**

Then choose what happens to a link that breaks a rule (the same four answers as a filter) and the roles the rules skip. Skipped roles still can't post a known scam site.

Webhooks and bots follow filters and link rules like people do. A webhook's message can't wait for a moderator, so a holding filter refuses it.

## Spam limits

When on, someone who goes past any of these gets a [timeout](timeouts.md):

- more than 6 messages in 5 seconds
- the same message 3 times in a minute
- 5 or more people mentioned in one message

Edits have a burst limit of their own, apart from messages': twice the messages' number (at least 10) in the same time. An edit that mentions too many people counts as a message would.

**Change** opens the numbers. You can set each one, how long the timeout is (10 minutes to start with), whether a report is made, and the roles the limits skip. **Back to the numbers Slandr starts with** undoes your changes.

No timeout holds the Principal, so the limits don't count the Principal's messages.

## Raids

A raid is many people joining in a short time: 10 people within 60 seconds, unless you change the numbers. Each person counts once: someone who leaves and joins again within the window is still one. One person can join the same server at most five times an hour.

- **Tell moderators** is always on. Everyone who could lock the server down sees a banner in every channel, and gets a notice if they're away. The banner has **See who joined**, **Lock down** and **Not a raid**.
- **Lock down by itself** pauses invites and new joins the moment a raid is spotted. Choose when it lifts: after 10 minutes, 30 minutes, 1 hour or 4 hours, or when a moderator lifts it. It is off until you turn it on. Where an instance Admin keeps raid protection on ([locked settings](../admins/locked-settings.md)), the server locks down by itself whatever this box says. A post that brings your community in at once (moving over from Discord, a class given the address) looks like a raid too: see [Moving day](moving-from-discord.md#moving-day).
- **Turn away accounts newer than** an hour, a day or a week: never, for an hour after a raid, or always. An account's age is counted on your instance. Someone turned away is told when they can join. While this holds, nobody new can sign up through an invite to your server either. After a raid it holds for up to an hour from the latest alert, and ends sooner when the alert is put away (**Not a raid**) or a lockdown lifts. Anyone who makes an account to join is new here: always turns every one of them away, and after a raid does once they arrive together.

**See who joined** lists the people who came in the burst, how old each account is, and the invite they used, with **Revoke this invite**. Remove or ban each person from there, one at a time.

### Voice in a raid

The alert (in text and voice channels alike) also says how many people who joined in the last hour are in voice now, and gains **Mute everyone who joined in the last hour**, for anyone with **Mute others**:

- It asks first, and names them: who joined since when, and whether each is talking, in line or listening, and where.
- It's a moderator's mute, for everyone (the red mark, "Muted by a moderator"), in every voice channel and stage of the server. Their places to talk go to whoever is in line. Their messages and membership aren't touched: remove or ban from **See who joined**.
- While the alert is up, anyone else who joined in that hour is muted as they come into voice, so leaving and coming back doesn't undo it.
- It goes in the audit log once, naming them. **Unmute them** on the alert undoes it while the alert is up; after **Not a raid**, or once the lockdown lifts, each is unmuted one at a time like any moderator's mute.

A moderator can't mute anyone at or above their own rank this way, nor the Principal.

**Lockdown holds the people who joined during the alert.** While the server is locked down after a raid alert, members who joined from the burst on can't join voice ("You can't join voice in *server* right now") and their messages are refused, as during the new-member wait, until the lockdown lifts. A lockdown turned on with no alert up, or after **Not a raid**, holds nobody who is already a member.

The dashboard's **Waiting for moderators** counts a raid alert as one thing waiting, leading the server's row in red ("A raid alert · 6 muted in voice · 2 held"); the row opens the server, with the alert. It goes once it's not a raid or the lockdown lifts.

## New members

People who just joined read and listen for a while before posting and talking. Raids rarely wait. Choose **No wait**, **10 minutes**, **1 hour** or **1 day**.

What the wait does: for that long from the moment someone joins, a message they send is refused, not held, and the message box says when the wait ends. Reactions and poll votes go through. It holds everyone who joins, whatever roles they have or are given, moderators included; only bots skip it. Where an instance Admin keeps safety settings on with a wait of their own, the longer of the two holds.

You can also tick **And until they've confirmed their email**. This only applies when your instance sends email, so the box is offered only then. If it was ticked and the instance stops sending email, it stays, ticked, saying it holds nobody back now, so you can untick it.

Without email the box isn't there, and the section says why: "*your instance* doesn't send email, so there's no wait for a confirmed email here." Someone who can set up the instance's email (**Manage email**) also gets **Set up email**, which opens **Control panel → Email**.

From 0.9.18 the wait reaches voice: someone in it may join a voice channel to listen, with no microphone, camera or screen, and the call counts down until they can talk; when it ends their microphone is allowed in the call and they unmute themselves. Moderators see a clock mark beside them in the call; nobody else does. A stage keeps newcomers in its audience anyway.

## Voice

**People talking at once, in new voice channels** is what a new voice channel starts with: off (only the instance's number holds), or 2 to 10. Each voice channel changes it in its own settings (**Limit how many people talk at once**, under the join limit), never above the instance's number for one channel. In a channel at its number, the next person to unmute stays muted and may join a line; anyone with **Mute others** is never held, sees the line's length in the call's head, and opens **the line** beside the call: who waits and for how long, with **Take out**, and who has the places, with **Mute**, which frees a place for the first in line. Nobody can be put past the number from there ([Talking in a call](../using-slandr/talking-in-calls.md)). Stages keep their own speakers.

A voice channel's own join limit (**Limit how many people can join**) stays under the instance's number for one call, which holds for everyone, moderators too: in a raid that fills a call, mute, move out or disconnect people from the channel list without joining it ([Call limits](../admins/call-limits.md#people-in-one-call)).

## Slow mode

Slow mode lets each person post once every so often in one channel: every 5, 10 or 30 seconds, 1, 5 or 15 minutes, or 1 hour. Set it in the channel's settings (**Manage channels**). People see a countdown on **Send**. Edits don't wait: a message can be edited three times in each wait, so fixing a word right after sending always works, and a fourth edit within the wait is refused until it ends.
