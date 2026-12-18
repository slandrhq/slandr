# Webhooks

A webhook lets a program post into one channel without an account: a build server reporting a result, a monitor raising an alarm, a form sending what someone filled in. Each one is a URL; whatever is sent to it appears in the channel from a name you choose, with a **Bot** tag. Making and managing them takes **Manage channels**.

## Making one

Open the channel's settings and choose **Webhooks**, then **New webhook**. Give it a name: its messages come from that name. The URL appears once; copy it into the tool that will use it. Click its picture to give it one.

Text channels and [forums](forums.md#webhooks-and-the-import) have webhooks, and a channel can have ten.

## The URL is the key

Anyone who has the URL can post as the webhook. It can't read anything or post anywhere else, but it can spam that channel, so:

- Give it only to the tool that needs it, not to people.
- **Reset URL** if it leaks or you're unsure. The old one stops working at once, and you get the new one to put in the tool.
- **Delete** when the tool is gone. What it posted stays, from a deleted account.
- **When someone who made webhooks loses Manage channels, is banned or leaves, Reset URL on the webhooks they made.** The URL keeps working whoever made it: anyone still holding it can post until it's reset.

The list shows each webhook's first characters, how many messages it has posted and when it last did, so an unexpected burst is easy to spot.

## What it can and can't do

A webhook's messages are plain messages: people can react, reply in a thread, pin, report and delete them like any other. The webhook can't mention @everyone or @here, or a role that isn't set as mentionable (they're written out as text); a role that is set as mentionable is pinged, as it is when a member mentions it, it respects no slow mode since it never joins the server, it follows the server's filters and link rules like anyone (a message a filter would hold is refused: a webhook can't wait for a moderator), and it's limited to 30 posts a minute.

The webhook's author isn't a member: it doesn't show in the members list and holds no roles. It can't be added to other servers as a bot either.

## For the tool's side

Send it to the person setting up the tool: [Incoming webhooks](../api/webhooks.md) says exactly what to POST. A tool that already posts to a Discord webhook needs nothing but the new address: what it sends to Discord (a name, text, embeds) posts here as it is, the embeds written out as text and links.

## In the audit log

Making a webhook, renaming it, giving it a picture or removing it (from 0.10.0), resetting its URL and deleting it are recorded under the server's entries, with the channel's name. Its URL never is.

## Outgoing webhooks: telling a program what happens

Since 0.9.2, a server can also call out. In **Server settings → Webhooks** (Manage server), **New webhook** takes a name, the address of your program, the events to send (a message posted, edited or deleted; someone joining or leaving; a channel made, changed or deleted) and the channels whose messages may be sent. A server can have ten.

- **Only ticked channels send their messages,** and you can only tick channels you can see. Ticking a private channel shows a warning: its messages will leave the instance for that address. A private channel being made, changed or deleted is sent only to webhooks that tick it. Direct messages are never sent.
- **One person answers for each webhook:** whoever gave it its address, when it was made or since (the audit log keeps who made it). Changing its channels, renaming it or turning it off or on doesn't change who. It sends a channel's messages and its being made, changed or deleted only while that person can see the channel: their roles, the channel's permissions and its category's, a ban from the channel and the age question all count, as they do in the app. When they can't see a ticked channel (they lost access, or someone who can see it ticked it), the webhook's **Deliveries** shows "Not sent: the person responsible for this webhook can't see #channel" (once an hour at most, and only to people who can see that channel). To send it, someone who can see every channel it ticks gives the webhook their own address, or unticks the channel. Keeping one member out of a channel doesn't stop anyone else's webhook there.
- **A webhook ticking a channel you can't see** shows it counted, not named. You can rename it, turn it off or delete it, but you can't change its channels, its address or its secret, or turn it on: only someone who can see every channel it ticks can. A deleted channel comes off its ticks.
- **When the person who answers for a webhook leaves the server, is removed or banned, or deletes their account,** it stops sending and is turned off, and the list says why. A deactivated account counts as gone. It comes back on only once someone gives it an address: **Edit** it, type in its address (the same one is fine) and save, then **Turn back on**; you answer for it from that save. You need to see every channel it ticks. (Through the API, `PATCH` with `enabled: true` and a `url`, the same one included, does both at once.)
- **Saving at the same moment as someone else:** if someone changes a webhook's address or channels while you're saving yours, one of the two saves is refused, and the list is read again, saying so. Check it and save again. A save made from a list that someone changed earlier isn't refused: what it changes replaces what's there.
- **The secret** is shown once, when the webhook is made. The program uses it to check each call really came from this instance. If it leaks, **Reset secret**.
- **Deliveries** lists the last 50 calls: when, which event, and what the program answered. It never keeps what was sent. **Send a test call** sends a `ping` now.
- **When calls fail**, they're tried again for a day (after 1 minute, 5 minutes, 30 minutes, then hourly). Each try is checked again just before it's sent: it goes only to the address it was first meant for, while the same person answers for the webhook, is still in the server and can still see the channel. If not, it's dropped and **Deliveries** says why. After a day of nothing but failures the webhook is turned off and the Principal and the person who answers for it are told (if they're still in the server); fix the address and **Turn back on**.
- **Where it may call:** HTTPS addresses on the internet only, nothing on a private network or this machine's loopback. Each address's name must be found within 3 seconds, and one person can give webhooks 20 new addresses in 10 minutes.

Send the person writing the program to [Outgoing webhooks](../api/webhooks.md#outgoing-webhooks). Making, changing, resetting, deleting and the instance turning one off are in the audit log.
