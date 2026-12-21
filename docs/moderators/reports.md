# Reports

Reports are what members report in your server, plus what filters, link rules and spam limits catch. They're in **Server settings → Reports**, along with the messages [held](#held-messages) for a yes or a no.

**Who sees them:** the owner (Principal), and anyone with **Manage messages**, **Kick members** or **Ban members**. When a new report comes in, the count updates live.

## A report

The **Open** list shows each report's reason, who reported it and when. Pick one to see:

- the message as it was when reported (and whether it's been deleted since), with **Open in #channel**
- for a person reported from their card or the members list, their profile as it was then: their name, picture and About, under **Their profile when it was reported**, and what a later reporter saw if it had changed by then
- who reported it and anything they added (someone who reports a person again adds a note, each with its time)
- when the person joined

When several people report the same message, or the same person, they're gathered into one report.

**A report about a moderator** isn't shown to them: not in their list, not in their count, not on their dashboard. The others see it, marked "This report is about one of this server's moderators, who can't see it." If the person reported is the only one who handles reports there (often the Principal of a small server), the report goes straight to the instance's Admins, already passed on. Nobody in the server sees it, and the person who reports it is told beforehand that it goes to the Admins. The same happens later if a change leaves them the only one: another moderator is removed, leaves, loses their role or deactivates their account, or the server changes hands. A bot with a moderator role doesn't count as someone who handles reports. The audit log records it as passed on by Slandr. What filters, link rules and spam limits catch has no reporter, so it shows to everyone who handles reports, the person it's about included.

**The audit log** leaves out what was done with a report about the person reading it, so closing or passing one on doesn't tell them they were reported. The live signal that tells moderators' lists to refresh carries nothing about any report, so it gives nothing away either.

## Acting on it

- **Delete message**
- **Time out…** (see [Timeouts](timeouts.md))
- **Remove…** (kick: they can come back with a new invite)
- **Ban…** (the same ban as anywhere else, see [Banning](bans.md#banning): for how long, and whether to delete their recent messages)

You see only the ones your roles allow: without **Ban members** there's no **Ban…**, without **Kick members** no **Remove…**, and without **Time out members** no **Time out…**.

From a report, **Ban…** fills in its reason for you: left empty, the ban's reason is "Reported:" and the report's reason, such as "Reported: Spam". The report closes once the ban is made. If the ban is refused (they rank above you, say), the dialog stays open with why, and the report stays open.

Acting closes the report as **action was taken**. If nothing needs doing, choose **Dismiss: no action needed**.

The report then stays where it was in the list, as a card that says how it was closed, who was told and how many are still open. **Next** opens the report after it; **Finished** leaves you in the list. Nothing opens by itself.

The line under the buttons says who is told: nobody, for a report caught automatically; "the person who reported it", for a report about you; otherwise the reporters by name.

Either way, everyone who reported it gets a short notice that it was reviewed and whether action was taken. They aren't told what was done or by whom. The person reported never sees who reported them. Everything is in the audit log.

## Passing it on

If something is beyond your server (something illegal, or a person causing trouble across servers), choose **Pass to the instance's Admins**. It stays in your list, marked **with the Admins**, and shows up in theirs.

Closed reports are under **Closed**.

## Held messages

A [filter](safety.md#filters) or a [link rule](safety.md#links) can hold a message for a moderator instead of refusing it. The **Held** tab lists what is waiting in the channels you answer for, the oldest 200 at once, with how many beside it.

Each one shows who sent it, where and when, what held it, and the text with what was caught marked. When a dressed-up spelling gave it away, the filter's word is named under the text.

- **Post it:** it arrives in the channel as a new message from its sender, marked with when it was really sent. If it can't be posted just then (the server is in trouble, say), it stays in the list: try again.
- **Don't post it…:** it's removed. The sender is told it wasn't posted and gets the text back, with a note if you write one. They aren't told who decided. If you hold **Time out members**, you can time them out too.

**Who answers:** anyone with **Manage messages** in the channel the message was sent in. Whoever answers first settles it.

Until someone answers, the sender sees their own message in place, dimmed and marked **Held for a moderator**, and can delete it. Nobody else sees it: it isn't in the channel, in search or in anyone's notifications.

A message nobody answers in three days is dropped, and its sender is told.

**How long they're kept** (from 0.9.19): a closed report goes a year after it was closed (an open one stays until someone handles it, however old), and a held message's record (its words included) a year after it was posted, turned down, deleted or dropped. The server's **Audit log** keeps each entry two years. All of it goes sooner if the server is deleted. Your instance's Admins can see these periods on [Control panel → Storage](../admins/storage.md#cleaning-up).

### Members

From 0.9.18 the **Held** tab also lists, for anyone with **Ban members**, new members whose account may belong to someone banned from the server: held (a strong match) or flagged (a weak one), with **Ban…** and **Let in**. See [Someone banned coming back](bans.md#someone-banned-coming-back).
