# Polls

Press the **Poll** button in the message box (on a phone, **+** and then **Poll**), in a channel, a thread, a direct message or a group, to ask a question with 2 to 10 answers, each with an emoji if you like. Choose how long it runs with the slider, in steps from 5 minutes to a week (it shows when the poll would end), whether people can pick more than one answer, and whether it's **anonymous**.

- **Results show once you've voted**, or when the poll ends: the share each answer has, and who voted for what.
- **Change your vote** until it ends.
- **Anonymous polls** show counts only. Nobody can see who voted for what: not the person who made it, not moderators.
- The person who made a poll can **End poll** early. Deleting it is like deleting a message.

In a server, making a poll needs **Create polls** (everyone has it unless the server changes that) and **Send messages** (in a thread, **Send messages in threads**). Voting needs neither: anyone who can read a poll can vote in it, so a channel only some roles post in can still ask everyone. A timeout stops voting, as it stops reacting.

## In an encrypted conversation

A poll sent in an [encrypted](encrypted-messages.md) conversation in an earlier version (from 0.9.18) was sealed like a message. Slandr 1.0.0 doesn't open it: it shows as a placeholder (**Encrypted poll.**), like the other encrypted messages, and nobody can vote in it. Once someone [continues without encryption](encrypted-messages.md#continue-without-encryption), new polls there are ordinary polls.
