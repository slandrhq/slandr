# Reports

**Control panel → Reports** has the reports that aren't any one server's:

- messages reported in **DMs and group DMs**
- **people** reported outside a server: from a conversation, a friend's row or a profile card
- reports a server's moderators have **passed on** to you

Reports about something in a server go to that server's moderators first. See [Reports for moderators](../moderators/reports.md).

**Who sees them:** Admins, and any instance role with **Handle reports**. Give that permission to a role in **Control panel → Roles** to share the work without making someone an Admin.

**How long they're kept** (from 0.9.19): a closed report goes a year after it was closed (an open one stays until someone handles it, however old), with the picture it kept of a person reported; a held message's record, a year after it was settled; the **Audit log**, the instance's and every server's, two years after each entry. A legal hold keeps what it holds. See [Storage → Cleaning up](storage.md#cleaning-up).

## Acting on it

Pick a report to see the message as it was, who reported it and what they added. Then:

- **Open in Users** finds the person, to deactivate them or change their role.
- **Mark as handled** closes it as acted on.
- **Dismiss: no action needed** closes it as not needing anything.

The report then stays where it was in the list, as a card that says how it was closed, who was told and how many are still open. **Next** opens the report after it; **Finished** leaves you in the list. Nothing opens by itself.

Everyone who reported it gets a short notice that it was reviewed and whether action was taken, not what or by whom. Everything is in the audit log.

## A person reported outside a server

A report about a person, with no server in question, shows their profile as it was when they were first reported, under **Their profile when it was reported**: their name, picture and About, and the date. The picture is the report's own copy, so it stays even if they change or remove their avatar or delete their account. Only those who can handle the report can open it. If someone reported them after the profile changed, what that reporter saw is shown under it (**Changed since: as … saw it**). If they've changed their name since, it says what they're called now.

It has nothing from any conversation; for that, someone reports a message. Each person reported has one open report. More people reporting them join it. Someone reporting them again updates their reason and what they saw, and adds their new note after the earlier ones, each with its time. **Open in Users** finds them, to deactivate them or change their role.

Only someone linked to the person can report them: a server or a conversation they share, a friendship, a friend request either way, or a block either way.

## A report about an Admin

A report about someone who handles reports (an Admin, or anyone with **Handle reports**) isn't shown to them: not in their list and not in their count. The others see it, marked "This report is about an Admin, who can't see it." If nobody else can handle it, the Creator still sees a report about themselves, as "This report is about you". It shows how many people reported it, but not who they are or what they said. The person reporting is told so beforehand: "{name} is the only one who handles reports here, so they'll see that a report was made, not who made it."

A report in a server about its only moderator (often the Principal) arrives here already passed on, and nobody in the server sees it.

In **Control panel → Audit log**, closing or passing on a report about you is left out, unless you're the only one who handles reports.

## Reports from encrypted conversations

An encrypted message can't be reported in Slandr 1.0.0 ([Encryption](encryption.md)): the app has no **Report** on it, and people can report the person who sent it. An older app or the API asking to report one is answered "This message is encrypted, and this version of Slandr can't report it. You can report the person who sent it."

Reports made from encrypted conversations in earlier versions stay as they were made. Each carries what the reporter's device read: the reported message and up to five before it, shown under **Just before it**. Who sent each message and when is the instance's own record. From 0.9.18 the instance checked each line against what the sender's device sealed when the report was filed, and the report and the list say what it found:

- **Checked: this is what was sent** (green). The words are those the sender's device sealed; each line before it that was checked has a tick.
- **Can't be checked** (amber). It was sent in the encrypted format from before 0.9.18, which has no check. The words are as the reporter's device showed them: weigh it as you would a screenshot.
- **Doesn't match what was sent** (red). The words aren't what the sender's device sealed (a changed app, or a bug), so don't act on the words alone. They're kept as the reporter sent them, and the reporter isn't told. A line before it that doesn't match is marked too.
