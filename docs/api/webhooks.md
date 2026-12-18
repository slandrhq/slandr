# Webhooks

Two kinds: an **incoming** webhook is a URL a program posts to, and its message appears in a channel; an **outgoing** webhook is your address, which Slandr calls when something happens in a server ([below](#outgoing-webhooks)).

## Incoming webhooks

A webhook is a URL that posts into one channel. Anything that can send JSON over HTTPS can use it: a build server, a monitor, a form, a script. Someone with **Manage channels** makes one in **Channel settings → Webhooks** and gives you its URL.

> Webhooks are part of Slandr's Public Interface. This page is their documentation; what's on it is kept stable, and changes are announced in the CHANGELOG.

### Posting

```
POST https://chat.example.com/api/webhooks/<id>/<token>
Content-Type: application/json

{ "content": "Build **passed** on main" }
```

- `content` is chat Markdown, up to 4,000 characters. `text` is accepted in its place, for tools that speak Slack's shape.
- What was sent to a Discord webhook works as it is (since 0.9.10, [below](#from-a-discord-webhook)).
- A webhook made in a **forum** (0.9.11) starts a post with each message: `thread_name` is the post's title, as on Discord, and without one the message's first line is.
- The reply is `201` with `{ id, channelId, createdAt }`, the message that was posted.
- The message comes from the webhook's name and picture, with a **Bot** tag. Everyone who can see the channel sees it, and notifications go out as for any message.
- `@everyone`, `@here` and mentions of roles that aren't set as mentionable are written out as plain text: a webhook can't ping everyone. Mentioning a person (`<@userId>`) works, and so does a role that is set as mentionable (it pings, as when a member mentions it).

```sh
curl -X POST -H 'Content-Type: application/json' \
  -d '{"content": "Deployed 1.4.2"}' \
  'https://chat.example.com/api/webhooks/<id>/<token>'
```

### From a Discord webhook

A service that posted to a Discord webhook is moved by changing one address: Slandr takes Discord's shape.

- `username` is said first, in bold, so a service that posts under several names keeps them apart.
- `embeds` (up to ten) are written out as text and links: the author, the title (linked to its `url`), the description, each field as **name:** value, an image or thumbnail as its link, and the footer. Colors, timestamps and provider details are dropped.
- `avatar_url`, `tts`, `allowed_mentions`, `flags`, `components` and `attachments` are accepted and ignored: the message comes from the webhook's own name and picture here, and a webhook never pings everyone.
- `embeds` alone are enough; a post with nothing to say in any of them is a `400`.
- The reply is Slandr's `201` with the message, not Discord's `204`; `?wait=true` changes nothing.

```sh
curl -X POST -H 'Content-Type: application/json' \
  -d '{"username": "Deploy Bot", "content": "Deployed **1.4.2**", "embeds": [{"title": "Release notes", "url": "https://example.org/notes", "description": "Three fixes."}]}' \
  'https://chat.example.com/api/webhooks/<id>/<token>'
```

### Answers

| Status | Meaning |
|---|---|
| `201` | Posted |
| `400` | No content, or more than 4,000 characters |
| `404` | No webhook by that URL: the id or token is wrong, or it was reset or deleted |
| `409` | The channel is gone or no longer takes messages |
| `429` | Too fast: 30 posts a minute per webhook. `Retry-After` says how long to wait |
| `503` | `STORE_UNAVAILABLE` (0.10.0): the instance's database or Redis didn't answer in time; nothing was posted. Try again after `Retry-After` (5 seconds) |

### Keeping it safe

The URL is the only secret. Anyone holding it can post as the webhook, in that one channel and nowhere else. If it leaks, **Reset URL** in Channel settings → Webhooks makes a new one at once; **Delete** stops it for good. What a webhook posted stays, from a deleted account, after it's gone.

A webhook can't do anything a token or a bot can: it holds no account to sign in with, reads nothing, and its token isn't accepted anywhere but its own URL. For a program that needs to read, or to post in several places, make a [bot](index.md) instead.

## Outgoing webhooks

Since 0.9.2. Someone with **Manage server** makes one in **Server settings → Webhooks**: a name, your address, the events to send, and the channels whose messages may be sent. Slandr then POSTs one JSON event to your address each time one of those things happens.

```
POST https://example.org/hooks/slandr
Content-Type: application/json
User-Agent: Slandr-Webhooks/0.9.2
X-Slandr-Event: message.posted
X-Slandr-Delivery: 0199a1c2-…
X-Slandr-Timestamp: 1791014400
X-Slandr-Signature: v1=5f2c…

{
  "version": 1,
  "id": "0199a1c2-…",
  "event": "message.posted",
  "createdAt": "2026-10-03T16:00:00.000Z",
  "instance": "https://chat.example.com",
  "serverId": "…",
  "data": { "message": { "id": "…", "channelId": "…", "parentId": null, "content": "Glue-up done", "createdAt": "…", "author": { "id": "…", "name": "Jonas", "bot": false } } }
}
```

Answer with any `2xx`, and finish the answer, within 5 seconds: a `200` whose body is still arriving at 5 seconds counts as no answer. What you send back isn't read.

### Events

| Event | `data` |
|---|---|
| `message.posted` | `message`: `id`, `channelId`, `parentId` (the thread's first message, or null), `content`, `createdAt`, `author` (`id`, `name`, `bot`) |
| `message.edited` | `message`: `id`, `channelId`, `content`, `editedAt` |
| `message.deleted` | `message`: `id`, `channelId` |
| `member.joined` | `member`: `id`, `name`, `bot` |
| `member.left` | `member`: `id` |
| `channel.created`, `channel.updated` | `channel`: `id`, `name`, `type` |
| `channel.deleted` | `channel`: `id` |
| `ping` | `message`: sent by **Send a test call**, never retried |

`version` is the payload's version; a change that would break a receiver raises it and is announced in the CHANGELOG. Fields may be added without that.

**What leaves, and what doesn't.** Message events are sent only for the channels ticked on the webhook, and a private channel's being made, changed or deleted only to webhooks that tick it. One person answers for each webhook: whoever gave it its address (only someone who can see every channel it ticks can give it one, or change its channels). A channel's events are sent only while that person can see the channel, as the app decides it for them (roles, the channel's and its category's permissions, a ban from the channel, the age question), and nothing is sent once they've left the server or their account is deactivated: the webhook is then turned off. A channel's events not sent because they can't see it show in the webhook's deliveries as "Not sent: the person responsible for this webhook can't see #channel", once an hour at most. Server-wide events (`member.joined`, `member.left`) need only that person to still be in the server. Direct messages are never sent.

### Checking the signature

Every call is signed with the webhook's secret (`whsec_…`, shown once when the webhook is made; **Reset secret** makes a new one). The signature is the HMAC-SHA256 of `<timestamp>.<body>`, in hex, after `v1=`. Check it against the body exactly as received, and refuse a timestamp more than a few minutes old so a recorded call can't be replayed:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

function fromSlandr(secret, headers, rawBody) {
  const timestamp = headers['x-slandr-timestamp'], given = headers['x-slandr-signature'] ?? ''
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false
  const expected = `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}
```

`@slandr/interface` has the same check as `verifyWebhook(secret, { timestamp, signature }, body)`, the event names (`WebhookEvents`) and the payload's types (`WebhookEvent`).

### Retries

A call that fails (no `2xx`, no answer in 5 seconds, or no connection) is tried again after 1 minute, 5 minutes, 30 minutes, then every hour. Each try has a new timestamp and signature; `id` and `X-Slandr-Delivery` stay the same, so a receiver can drop an event it already has. Events arrive at least once and not always in order. Each try is checked again just before it's sent: a call goes out only to the address it was queued for, while the same person answers for the webhook and is still in the server and, for a channel's event, can still see the channel. If not, it isn't sent or tried again, and its line in the webhook's deliveries says why. A webhook whose calls all fail for 24 hours is turned off, the server's Principal and the person who answers for it are told (if they're still in the server), and events from then on aren't kept; **Turn back on** in Server settings starts it again. A webhook is sent at most 300 events a minute; more are dropped.

Since 0.10.0 at most **100 calls wait** for one webhook, 500 for one server's webhooks together, and 2,000 for the whole instance (so it takes four servers whose receivers are down to fill it): a call waits from its event until it's delivered or given up. Past either, a new event isn't sent, and its line in the webhook's deliveries says so ("Not sent: too many calls were waiting for this webhook", "…for this server’s webhooks" or "…on this instance"); so a receiver that's down for a while gets the first 100 events it missed when it's back, not every one. An event Redis can't queue just then says "Not sent: the server couldn’t queue it just now". The instance makes up to 25 calls at once: at most 10 to one webhook whose last call went through, 2 to one that hasn't answered yet or whose last call failed, and webhooks whose last call failed share at most 10 of those. Each free place goes to the server with the fewest calls out, and within it to the webhook with the fewest (the oldest event first among equals), and 5 of the 25 are kept for servers with no call out, so a server's slow webhooks can't hold every place while another server's wait. So a receiver that never answers holds 2, and one that takes a second to answer still keeps up with 5 events a second. A call cut off by the server restarting is made again about 2 minutes later, so it may arrive twice (drop it by its `id`).

### Where Slandr will call

HTTPS addresses out on the internet only: nothing on a private network, a loopback, a link-local address or a range set aside from the internet, checked each time the name is looked up (an IPv6 address that carries a private IPv4 one, as 6to4 does, counts as that one). A name must be found within 3 seconds, at saving and at each try; one that isn't counts as a failed try. At most two of webhooks' lookups are with the machine's resolver at once, and one that ran past its 3 seconds still counts until the resolver answers it. Another waits for its turn within its own 3 seconds, so slow names can hold up other webhooks' lookups; a try still waiting when its 3 seconds end counts as failed too. Calls to one name at the same moment share one lookup. Webhooks' lookups are counted apart from the server's others (the OIDC check, the scam-site list). Redirects aren't followed, and an address with a sign-in in it (`https://user:pass@…`) is refused. An instance not running in production also allows `http://localhost` and `http://127.0.0.1`, for trying a receiver on the same machine.

### Answers from the settings API

Outgoing webhooks are managed in the app; the routes behind it (`/api/servers/:serverId/outgoing-webhooks`) aren't part of the public API yet.
