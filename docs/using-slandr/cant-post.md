# When you can't post

Sometimes a server holds your message back. The message box says why, and when it's for a while, how long.

| What the box says | Why | What to do |
|---|---|---|
| **This wasn't posted. (The server) doesn't allow "…" here.** | The message has a word or phrase this server filters. | Your text is still in the box: change it and send again. |
| **(The instance) doesn't allow a word in it.** | The message has a word your instance filters for every server. Its list isn't shown. | Change it and send again. If you think it's a mistake, tell a moderator. |
| **…and you're timed out for…** | The filter that refused it also times people out. | You can still read. The box says when it ends. |
| **(The server) doesn't take invites to other servers**, **…links to that site**, or **#channel takes no links.** | The message has a link this server doesn't take. | Take the link out and send again. |
| **The link is on (the instance)'s list of scam sites.** | The link leads to a known scam site. The moderators were told. | If the list is wrong, tell a moderator. |
| **Slow mode is on.** | This channel allows one message every so often per person. | The **Send** button counts down to when you can post. |
| **New members read for a while before posting.** | This server asks new members to wait (up to a day) after joining. | The box says when the wait ends. |
| **Confirm your email before posting here.** | This server asks new members to confirm their email first. | Use the link in your confirmation email. |
| **This server is locked down after a burst of new members, and you joined during it.** | A raid was spotted, the server is locked down, and you joined during it (0.9.18). Voice is closed to you too. | Wait for the lockdown to lift. The moderators may lift it once they've looked. |
| **A moderator looks at your account before you post here.** | This server's moderators look at some new accounts before they post (0.9.18). In calls you listen until then. | You can read and react meanwhile. A moderator lets you in, or doesn't. |
| **Accept (the instance)'s rules to post.** or **(The instance)'s rules changed.** | You haven't accepted the rules and terms on the instance's front page, or they changed in a way that matters. This counts everywhere, DMs too. | **Read and accept**. See [This instance's front page](about.md). |
| **Accept (the server)'s rules to post here.** or **(The server)'s rules changed.** | This server asks members to accept its rules, or they changed in a way that matters. | **Read and accept**, then **Accept**. You can read everything until then. |
| **You're timed out here.** | A moderator has timed you out, or you sent a lot at once (see below). | You can still read. The box says when it ends. |

## Held for a moderator

Some servers hold a message instead of refusing it. Your message stays where you sent it, dimmed and marked **Held for a moderator**. Only you and the server's moderators see it.

- If a moderator posts it, it arrives in the channel as a new message, marked with when you really sent it.
- If a moderator doesn't post it, you get a notice with your text, so it isn't lost, and a note if they wrote one. You aren't told who decided. **Clear the rest**, above your notices, leaves that one until you close it yourself.
- If nobody answers in three days, it's dropped, and you're told.

**Delete it** takes your held message back.

A title, a poll, a nickname or an edit can't wait for a moderator. Where a filter would hold one, it's refused, and you're told why.

## Spam limits

If a server has spam limits on, sending many messages in a few seconds, the same message again and again, or mentioning many people at once times you out for a while (10 minutes, unless the server chose otherwise). The box says for how long.

## When a reaction doesn't go

A reaction you add or take off shows at once. If the instance refuses it, or can't be reached, it's put back as it was, and a short note at the top of the window says why for a few seconds (since 0.10.0):

| What the note says | Why |
|---|---|
| **You can't react here.** | You aren't allowed to react there: your roles don't include **Add reactions** for a new emoji, you're timed out, you haven't yet accepted the instance's rules, or you're an instance Admin looking in read-only. |
| **Too many reactions at once. Try again in a moment.** | A limit on how many reactions one person sends in a short while. |
| **A message can have 20 different reactions at most.** | The message already has 20 different emoji. You can still add to one that's there. |
| **This conversation is encrypted, and this version of Slandr can't react in it. To react here, continue without encryption.** | The conversation was encrypted in an earlier version ([below](#in-a-conversation-that-was-encrypted)). |
| **This message is encrypted, and this version of Slandr can't react to it.** | The message was encrypted in an earlier version. |
| **Couldn't add your reaction. Try again.** / **Couldn't remove your reaction. Try again.** | Anything else: no connection, or the message was deleted. |

One note for each refusal: the same words again while they show replace them.

## In a conversation that was encrypted

[Encrypted messages](encrypted-messages.md) aren't in Slandr 1.0.0. A conversation that was encrypted in an earlier version shows a notice in place of its message box until someone [continues without encryption](encrypted-messages.md#continue-without-encryption). If something reaches it anyway (from another tab, or an app from before 1.0.0), it's refused with one of these:

| What the note says | Why |
|---|---|
| **This conversation is encrypted, and this version of Slandr can't send encrypted messages. To send here, continue without encryption.** | A message, a file or a poll sent there. |
| **This conversation is encrypted, and this version of Slandr can't call in it. To call here, continue without encryption.** | A call started there. |
| **This message is encrypted, and this version of Slandr can't edit it.** | An edit of an encrypted message. |
| **That message is encrypted, and this version of Slandr can't forward it.** / **That conversation is encrypted, and this version of Slandr can't send into it.** | Forwarding an encrypted message, or forwarding into an encrypted conversation. |
| **Encrypted messages aren't in this version of Slandr. Reload Slandr.** | Something encrypted, sent by an app from before 1.0.0. Reloading gets this version. |
| **Encryption is turned off on this instance.** | Anything else an app from before 1.0.0 tries with encryption. |

## Timeouts

While you're timed out in a server, you can read it but can't post, react, join calls or speak. You're told how long, not by whom. Other servers aren't affected.

Moderators are held to all of these like anyone: a timeout, slow mode, the wait for new members, the filters, the link rules, the spam limits and accepting the rules. A server can name roles that a filter, the link rules or the spam limits skip; nobody else is skipped. So is the server's Principal, with one exception: the Principal is never timed out, by a moderator or by the spam limits. The instance's front page is for everyone.
