# Slandr: how it's built

**For engineers reading the project:** reviewers, contributors, and anyone deciding whether to trust an instance with their community. This describes the system as of 0.9.7 (2026-10-07). It says what each part does and how the parts fit, not the reasons behind each choice. Paths are relative to the repository root. Where a detail is easy to get wrong, the file that holds it is named so you can check.

## 1. In one paragraph

Slandr is a self-hosted community chat in Discord's shape: servers with text, voice, video and pages channels, roles and permissions, threads, DMs and group DMs. One community runs one instance on one machine, from a Raspberry Pi 5 to a small VPS, as a handful of Docker containers: a Node server (Fastify and Socket.IO in one process), Postgres, Redis, nginx serving a React client, Caddy for HTTPS, and LiveKit for calls. Members use it in a browser, as an installed web app with push notifications, or in an Electron desktop app for Windows and Linux. Nothing phones home: no telemetry, no license check, no service the instance depends on. The code is AGPL; a small MIT package holds the types outside programs see.

| Measure | As of 0.9.7 |
|---|---|
| Commits | 407, from 2026-03-04 |
| Tagged releases | 0.1.0 (2026-09-26) to 0.9.7 (2026-10-06) |
| TypeScript | about 59,000 lines across server, client, shared packages, bot |
| Go | about 36,000 lines, the LiveKit load tester (kept with the maintainer's load tests, outside the public repository) |
| Database migrations | 78 SQL files |
| Tables | 66, in 13 schema files |
| Route plugins | about 47, one per feature |
| Socket event names | about 70 |
| Test suites | about 70 API and socket suites, run in CI against the production image; 50 browser suites run locally |

## 2. Repository layout

```
apps/
  server/        Fastify + Socket.IO API, Drizzle schema and migrations, scripts
  client/        React + Vite web client, service worker
  desktop/       Electron shell for Windows and Linux
packages/
  shared/        Zod schemas, constants, chat Markdown, link matching (AGPL; part of Slandr)
  interface/     The Public Interface's types and schemas (MIT; what outside programs see)
deploy/          setup.sh, update.sh, backup.sh, restore.sh, voice.sh, tunnel.sh, slandr, compose.yml, Caddyfile
docker/          nginx.conf and header templates, the Caddy image, Postgres init
docs/            The documentation site's source, one page per feature
```

A pnpm workspace. The server imports the shared package's built output; the client's dev server reads its source. `CONTRIBUTING.md` sets the conventions: no `any`, environment variables read only in `apps/server/src/config.ts`, validation through shared Zod schemas, a migration with every schema change, additive changes only to Better Auth's tables.

## 3. The deployment picture

```
                 Internet
                    │
          ┌─────────┴─────────┐  443/80 (TCP), 443 (UDP for TURN)
          │   Caddy (+ l4)    │  TLS for the domain; TLS for turn.<domain> is split off
          └───┬───────────┬───┘  to LiveKit's TURN port with a PROXY header
              │ HTTP      │ TURN
   ┌──────────┴───────┐   │
   │ nginx ("web")    │   │   serves the built client; security headers (CSP);
   │  /api /auth      │   │   /media cache; /socket.io upgrade; /livekit proxy;
   │  /media /socket  │   │   /desktop installers; per-request DNS of "server"
   └───┬─────────┬────┘   │
       │         │ /livekit (signaling, WebSocket)
   ┌───┴──────┐  │        │
   │ server   │  │        │   one Node process: API + Socket.IO + background work
   │ :3000    │  │        │   migrates on start; restarts itself when told to
   └─┬─────┬──┘  │        │
     │     │     │        │
 ┌───┴──┐ ┌┴────┐│   ┌────┴─────────────────────────┐
 │ Post │ │Redis││   │ LiveKit (network_mode: host) │  UDP 7882 or a range, TCP 7881
 │ gres │ │     ││   │ bound to 127.0.0.1 + bridge  │  media goes straight here
 └──────┘ └─────┘│   └──────────────────────────────┘
                 └────────────────────────────┘ (host's bridge address, 172.17.0.1)
```

`deploy/compose.yml` defines it. Profiles switch the optional parts on: `caddy` (automatic HTTPS), `tunnel` (a Cloudflare Tunnel instead of open ports), `voice` (LiveKit and the video meter), `meter` (the video meter alone, for a LiveKit elsewhere). **The video meter** (0.10.0, `apps/meter`, Go): a container on Slandr's network beside the server, with no port of its own; it joins each call LiveKit carries as three hidden listeners (one a layer), signalling at the bridge address and media over UDP like anyone's, counts what each track really sends and posts it, signed with `VIDEO_METER_SECRET`, to `POST /api/voice/meter`, whose answer is the calls to be in and a token for each. It's built with LiveKit's Go SDK patched so that it links none of the SDK's end-to-end encryption code (1.0.0, `apps/meter/patches`). LiveKit is Slandr's own build (`docker/livekit`: 1.13.11 with `meter.patch`), which leaves the meter's listeners out of dynacast. Without `caddy` the web container listens on a plain HTTP port for a proxy or tunnel the deployer runs. Every container has a memory limit and a health check; the server image's health check fetches `/health`.

Images are built per release for amd64 and arm64 and published to GitHub's container registry: `slandr-server`, `slandr-web`, `slandr-backup`, `slandr-video` (0.10.0), `slandr-caddy`, `slandr-livekit` and `slandr-meter` (0.10.0). `update.sh` pulls them on a release tag and builds locally on a branch or a changed copy.

**Ports a deployer opens:** 80 and 443; for voice, UDP 7882 (or the range 40000 to 49999) and TCP 7881. LiveKit's signaling (7880) and TURN (7883) ports are bound only to localhost and the Docker bridge address, so the containers reach them and the internet doesn't.

## 4. The server process

### Boot
`apps/server/src/app.ts` builds the app in this order: CORS (origin `CLIENT_URL`, credentials on), cookies, multipart; then the plugins `db`, `redis`, `auth`, `socket`, `storage`; a global hook that rate-limits every `/api/*` request per address (600 a minute); a hook that answers 404 for any route parameter that should be a UUID and isn't; about 47 route plugins, each with a prefix; the socket handlers; an error handler that turns a held deletion into 423; then optional modules (section 17); then `GET /health`.

The container's command is `node dist/db/migrate.js && exec node dist/app.js`: Drizzle's migrator applies pending SQL files, tracked in its own table, then the server starts. On first run it logs the setup code, applies the call sizes `setup.sh` wrote to the environment, starts the outgoing-webhook worker, three hourly sweeps (unsent attachments, expired data exports, expired archives), and rebuilds voice state from LiveKit if voice is on.

### Configuration
`config.ts` loads the nearest `.env` and parses the environment with a Zod schema; a bad configuration exits before anything listens. `BETTER_AUTH_SECRET` (at least 32 characters) is the root of every derived key: the setup code, the encryption of stored secrets, the sign-in cookie. Voice is on when both LiveKit keys are set. `LIVEKIT_URL` defaults to `wss://<your domain>/livekit`, so browsers reach signaling through the same name and certificate as the site.

### One process, state outside it
The API, the live connections (Socket.IO on the same port) and the background work run in one Node process. Everything that has to survive a restart or be shared is outside it: Postgres for what lasts, Redis for what's live (presence, voice state, rate limits, the webhook queue, the socket adapter). A restart loses nothing that matters. Most code is written for more than one node (the Redis adapter, Lua scripts for atomic counters, a job claim that removes the job so two nodes never send one twice); the one known single-node assumption is that presence counters are wiped at boot.

### Stopping and restarting itself
`lib/restart.ts` handles SIGTERM and SIGINT with `app.close()`, closes the database pool, and force-exits after 10 seconds. It also subscribes to a Redis channel; a message there makes every node exit, and Docker's `restart: unless-stopped` brings them back. The one thing that uses this is saving a sign-in provider: Better Auth builds its provider list once at boot, so the Sign-in page's Save validates, stores, and restarts.

## 5. Data

### Postgres
One database holds everything that lasts, search included. Tables by area (`apps/server/src/db/schema/`):

| Area | Tables |
|---|---|
| Accounts (Better Auth's, plus Slandr's) | `user`, `session`, `account`, `two_factor`, `passkey`, `verification`, `password_reset_requests`, `push_subscriptions` |
| Instance | `instance_settings` (one row), `sign_in_providers`, `instance_roles` |
| Servers | `servers`, `roles`, `server_members`, `member_roles`, `invites`, `ownership_transfers`, `notification_settings`, `channel_notifications`, `server_emoji`, `server_gifs`, `saved_gifs`, `setting_locks` |
| Channels | `channels` (text, voice, pages, category; also DMs and groups), `dm_participants`, `channel_overrides`, `channel_moderators`, `channel_reads`, `category_folds`, `voice_compact` |
| Messages | `messages`, `attachments`, `message_reactions`, `link_previews`, `thread_reads`, `voice_invites`, `polls`, `poll_answers`, `poll_votes` |
| Pages | `pages`, `page_versions`, `page_reads` |
| People | `friends`, `friend_requests`, `blocks`, `thread_follows` |
| Moderation | `server_bans`, `audit_log`, `admin_views`, `word_filters`, `reports`, `report_reporters`, `user_notices`, `data_exports` |
| Extending | `bot_tokens`, `webhooks`, `outgoing_webhooks`, `webhook_deliveries`, `instance_themes`, `server_archives` |
| Encryption (kept, unused in 1.0.0) | `e2ee_devices`, `e2ee_backups`, `e2ee_key_packages`, `e2ee_commits`, `e2ee_welcomes`, `e2ee_epoch_keys` |

Choices visible in the schema:

- **IDs** are UUIDs. Messages use time-ordered UUIDv7 (a Postgres function added in migration 0050) so new rows land at the end of the primary key's index. History still pages on `(created_at, id)` because imported or backdated rows carry their own time.
- **Timestamps** are `timestamptz`; Postgres doesn't have to run in UTC.
- **Permissions** are 64-bit: bigint columns, BigInt in code, decimal strings in JSON (a `BigInt.prototype.toJSON` patch is imported first in `app.ts`).
- **A DM is a channel with no server**, so messages, files, reactions and search are shared code. A group DM is the same row with `is_group`, up to 10 people; the manager hands over to the longest-standing member on leaving.
- **Authors outlive accounts.** `messages.author_id` and similar columns are `set null` on delete and render as "Deleted User"; personal rows (sessions, memberships, settings) cascade. `servers.owner_id` has no `onDelete` on purpose: deleting an account is refused while it owns servers.
- **Messages soft-delete** (`deleted_at`); a deleted parent stays as a placeholder while its thread has replies.
- **Deactivation** is a column (`deactivated_at`, `deactivated_by`): it deletes sessions, drops sockets, ends calls, declines transfers and cascades to the person's bots; a deactivated account can sign in only to reactivate.
- **Search** is a generated `tsvector` column on messages with a GIN index, configuration `simple` (prefix matching on every word, no stemming, so it works in any language). Encrypted messages are excluded in SQL.
- **Better Auth's tables only ever gain columns**, so the library's own upgrades keep working.

### Redis
Presence (a hash of user to open-socket count, decremented by a Lua script that deletes at zero), idle and active marks, voice state (section 11), rate-limit windows, slow-mode timers, pending provider sign-ins, "just proved it's you" marks, the outgoing-webhook queue, and the Socket.IO adapter's pub/sub. Production runs it with `noeviction` and append-only persistence. It isn't backed up: nothing in it is the source of truth.

### Files
`lib/storage.ts` has two drivers behind one interface: disk (the production default, under a path-traversal guard, written to a temp name and renamed so a reader never sees half a file) and S3-compatible through the MinIO client (any bucket; SeaweedFS in development). Uploads are a volume in Compose.

Profile and server images go through `lib/media.ts`: sharp decodes (JPEG, PNG, GIF, WebP only, animation allowed up to a per-kind length), crops, resizes to the kind's size and re-encodes to WebP, which drops all metadata. Animated images are re-encoded at falling quality until under a stored cap, with a first-frame still beside them. Every upload gets a new random name, so a changed image never shows a cached one, and nginx can cache `/media/` for a week with `immutable`. `/media/*` is public (names are unguessable).

**Videos** (`lib/video.ts`, `lib/videoQueue.ts`): ffmpeg and ffprobe copy each one without its metadata and take its cover. In the published images (0.10.0 F6, S104) they run in the `video` service (`slandr-video`, the Dockerfile's `video` stage: the two static programs and `docker/video/runner.c`, nothing else), as uid 990 with no network, no environment from `deploy/.env`, no capabilities, a read-only filesystem and one volume, `video_work`, shared with the server only. The server (`VIDEO_SERVICE_DIR=/video`) writes each step as a job file in its process's folder there (`proc-<id>/jobs/<id>.job`: the tool, its time, output and file limits, the arguments); the runner claims it by renaming it, runs the tool with the limits the server used to set through prlimit (address space, CPU, open files, file size, no core), at nice 10, kills it at its wall clock or on a `.cancel`, and writes `.out` (stdout) and `.done` (how it ended, stderr). The modes keep each side to its own: the volume and each process's folder are the server's (2750, the service's group may only look), the jobs folder and a video's folder once its input is in it are the service's to write (2770), and a result's folder is closed to the service before the server reads it (`lstat`, a plain file, one link; job answers opened with `O_NOFOLLOW`). A queued original stays in `UPLOADS_DIR/.video/queue` and is copied in for each run. The server gives a run its time plus 15 s to be answered (then it's taken back or cancelled, cut off as busy), and asks the service with `-version` every 30 s while it answers, every 5 s while it doesn't: while it doesn't, videos are refused and Health shows a `video-service` problem. With `VIDEO_SERVICE_DIR` unset (from source) the tools run in the server's process as before.

Message attachments (`lib/attachments.ts`) are detected by decoding, not by name: images are re-encoded (capped at 4096 px, a 1280 px preview, a 64-megapixel decompression-bomb guard); everything else is stored byte for byte and served as `application/octet-stream`, `Content-Disposition: attachment`, under a `sandbox` CSP, so nothing uploaded can run as a page of the site. Serving an attachment checks View and Read history on its channel and that the message isn't deleted. The size limit is an instance choice (5 to 100 MB), read through the entitlement seam.

## 6. Accounts and sessions

**Better Auth** handles passwords, sessions, email links, two-factor codes, passkeys and other providers; Slandr doesn't write those itself. `lib/auth.ts` configures it with the Drizzle adapter, secure cookies when the public URL is HTTPS, a two-factor plugin (TOTP plus ten backup codes), the passkey plugin (relying party is the site's hostname), generic OAuth for OpenID Connect, and any plugins a module adds.

**The session is a database row, read on every request.** Better Auth's cookie cache is off since 0.9.4; routes and sockets call `getSession` with the cache disabled. Signing out, a new password or a deactivation takes effect at once, everywhere: a `sessionsChanged` event finds the person's sockets through their `user:<id>` room and disconnects any whose session row is gone or expired. Instance permissions are also loaded fresh per request, so a role change applies immediately.

**Sign-up is gated.** Before first-run setup, only a request carrying the setup code can sign up, and it becomes the Creator; the code is derived from the secret (HKDF, about 60 bits, formatted `XXXX-XXXX-XXXX`), checked with a constant-time compare, printed in the log until setup completes. After setup, registration is invite-only unless an Admin opens it; invites are claimed atomically and refused during a raid lockdown; the instance's About page, if there is one, must be accepted. Fields that grant power (`role`, `instanceRoleId`, `deactivatedAt`, `isBot`) are `input: false`, so no request body can set them. Avatar URLs are refused: avatars are only ever uploaded.

**Other accounts.** Google, Discord, GitHub and any OIDC provider, read from `sign_in_providers` at boot. Implicit linking is off: someone whose email already has an account signs in with their password to connect a provider, and a pending provider sign-in waits in Redis for ten minutes behind an `httpOnly` cookie (`__Host-slandr_pending` over https) until they choose. A provider's picture is never used. An OIDC issuer's discovery document is validated before a provider is saved, so a bad setting can't restart the server into a broken sign-in.

**Without email.** Reset and verification emails go out in the background with failures only logged, so the reply never says whether an address has an account. Admins answer forgotten-password requests with one-time links, never for the Creator or themselves; whoever runs the server prints a reset link for any account with `deploy/slandr reset-link`. Email verification is an instance setting with three states and, where required, blocks posting only.

**Bots** are accounts with `is_bot`, an owner, a `@bot.invalid` address and no password. A token is `slandr_` plus 40 characters; only its SHA-256 hash and a prefix are stored. It's presented as a bearer header or as the socket's `auth.token`, and its "session" is `token:<id>`, checked the same way (not revoked, bot not deactivated). Bots get half a person's rate limits and can't do what `requirePerson` routes protect.

**Secrets at rest** (`lib/secrets.ts`): AES-256-GCM with a key derived from the server secret per purpose (the SMTP password, provider client secrets, the VAPID private key, webhook signing secrets, the GIF API key). If the secret changes they become unreadable and are made again or asked for again.

## 7. Permissions

Every route and socket handler asks `lib/access.ts`, so the rules live in one place. List queries can't ask per row, so the same visibility rules exist again as SQL fragments in the same file, and a change to who sees a channel is made in both.

**Server side, five layers:**

1. **The Master** (owner) is a column on `servers`, not a role: every permission, infinite rank, moved only by a transfer.
2. **Roles** are a bitwise OR of the member's roles' 64-bit permissions. `ADMINISTRATOR` grants everything. Rank is the highest role's position. New servers get Ministrator and Moderator above `@everyone`.
3. **Channel overrides** per role or person: allow, deny or inherit, as Discord's, applied as `@everyone`'s, then the roles' with deny winning, then the person's own. A category's overrides apply to channels synced to it. A private channel is a View deny.
4. **Channel moderators** always see their channel and can manage and pin messages there.
5. **Instance locks** (`setting_locks`): an instance Admin can withhold permission bits from one server or all; a locked bit is subtracted from everyone's effective permissions, the Master included, and setting a lock strips the bits from roles at once.

**The rank rule** governs every change of power: you act only on roles and people below your highest role, and you can only toggle bits you effectively hold. Without it anyone with Manage roles could make themselves an Administrator.

**Instance side:** 32-bit permissions, with bits 24 to 30 reserved for Candr modules. One instance role per account (seeded Admin, Host, User; custom ones allowed); the Creator is a flag, not a role, holds everything, and nobody can act on it. Admins can grant their own role (promote) but by default not take it away (demote). An instance Admin may open a server they're not in through an audited `admin_views` row: read-only, or moderating with their posts marked as such; it expires after two hours and is re-checked on every request.

**Not found, never forbidden.** A server or channel someone can't see returns 404; the socket gives the same answer for "no such channel" and "not a member"; a non-UUID id is 404 before it reaches Postgres. A DM is its participants' alone: no instance permission opens one.

**Middleware** (`middleware/`): `requireAuth`, `requirePerson`, `requireSignedIn` (deactivated accounts, for reactivation), `requireInstancePermission`, `requireMember` (404), `requireOwner`, `requirePermission` (404 for non-members, 403 otherwise).

## 8. Realtime

### Design
Nearly everything a person does is HTTP. A route makes the change, then emits to a room. Only a few things travel over the socket itself: `message:send` (acknowledged), `channel:join` and `channel:leave`, typing, idle and active marks, and your own mute and deafen state. Edits and deletes are HTTP.

Socket.IO's connection-state recovery is off. On reconnect the client rejoins its rooms and refetches what it had loaded; the server keeps no per-socket backlog.

### Authentication and rooms
A socket authenticates once at connect: a bot token, or the session cookie read against the session table. Deactivated accounts are refused. Rooms:

| Room | Who | How |
|---|---|---|
| `user:<id>` | every connection of one person | at connect |
| `server:<id>` | every member's connections | at connect; kept in step across nodes when membership changes; also an Admin actively viewing |
| `channel:<id>` | sockets that asked | only on `channel:join`, after a rate limit, a live-session check, and View on the channel |
| `instance-admins` | Creator and Admins | re-evaluated when roles change |

Message content and typing go only to channel rooms, so a channel someone can't see never reaches their browser. Activity events (a channel has something new) go to the server room, or to individual user rooms when some members are denied View on that channel.

### Presence
Counted per connection in Redis so closing one of two tabs doesn't mark you offline, incremented before any `await` so a socket that drops mid-lookup can't leak. Status is Online, Invisible, or Away (by hand, or ten minutes idle on every device). Presence goes only to people who share a server with you, plus friends and DM partners.

### The client side
One Socket.IO connection, cookie-authenticated (`lib/socket.ts`). Listeners are mounted once (`hooks/useSocket.ts`) and push into Zustand stores; pages read stores. Small changes arrive whole; for larger ones the event only says "this changed" and the store refetches, so the server's filtered answer is the only version there is. `channel:join` is acknowledged with a timeout and retries, and the room is joined before the latest page is loaded so nothing in between is missed. On `socket:ready` after a reconnect the app refetches everything loaded. Your own message is the only optimistic thing: appended at once under a nonce, swapped for the real id on acknowledgement, dropped with the draft restored on a safety refusal; a retry reuses the nonce so the server dedupes.

## 9. A message's path

`socket/handlers/message.ts`, in order:

1. Validate the payload with the shared schema.
2. Rate limit (20 per 10 seconds, half for bots); confirm the session is still live.
3. Channel access with View (an unknown channel and a forbidden one give the same answer), then Send messages.
4. Verification, About acceptance, and the DM block check.
5. The encryption gate (1.0.0): anything sealed is refused, and a conversation still encrypted from an earlier version takes nothing until someone continues it without encryption.
6. Rewrite `@everyone`, `@here` and role mentions the sender may not make into plain text.
7. Nonce dedupe, scoped to the author.
8. The posting limits (`lib/safety.ts`): rules accepted, not timed out, past the new-member wait, verified if required, slow mode (a Redis timer), word filters (which can file a report), spam limits (burst, repeats, mention floods; tripping one times the person out for ten minutes and files a report). Moderators are exempt; DMs have none.
9. Thread, pages, poll and attachment checks (the attachments must be the sender's, and sealed or not to match the conversation).
10. One transaction inserts the message, any poll, and binds the attachments.
11. Emit `message:new` to the channel room; enqueue outgoing webhooks; for a thread reply, tell the channel and the thread's followers; for a top-level message, emit `channel:activity` to the audience.
12. Acknowledge, then fan out notifications without waiting.

## 10. Notifications and push

`lib/notify.ts` loads the channel's audience with their server-level and channel-level notification settings (all, mentions, nothing; muting), computes mentions (ids, `@everyone`, `@here` as online-not-away from Redis, role holders), excludes the author, blockers and deactivated accounts, re-checks channel access per recipient, and yields every hundred recipients so a big fan-out never blocks. Each recipient gets a `notification` in their user room with a 140-character plain-text preview, and a push if they're not active now.

Unread state is in Postgres, not Redis: `channel_reads` holds the last-read time per person and channel, moved forward only (`greatest()`), and the channel list computes unread and mentioned in SQL. The client marks read at once locally and folds a burst of reads into one request.

**Web Push** (`lib/push.ts`): VAPID keys are generated on first need and kept in `instance_settings`, the private one encrypted; no setup step. Pushes carry who and where, never the text ("Mara mentioned you in #chat"; an encrypted message says only "Encrypted message"). Subscriptions are tied to sessions, so signing out ends them. Endpoints are allowed only on the browsers' known push services (Google, Mozilla, Apple, Windows), never an arbitrary address. The service worker (`apps/client/sw/service-worker.js`) shows the notification, sets the app badge, focuses an existing window on click, and re-registers on `pushsubscriptionchange`.

## 11. Voice and video

**LiveKit is the source of truth.** A room name is the channel id; a participant identity is the user id. LiveKit's webhooks (joined, left, aborted, room finished, track published or unpublished), verified against the shared key, update state in Redis under `voice:*` keys: who is in which channel, each person's current channel, self mute and deafen, moderator mute, deafen, video-off and screen-off, who has a camera or screen on, and the counts of people, cameras and screens per server and for the whole instance. At boot the server wipes `voice:*` and rebuilds it from LiveKit's room list. Nothing about voice is in Postgres except voice invites and the limit settings. One call at a time per person: joining a second channel removes you from the first.

**Joining.** `POST .../channels/:id/voice` checks View on a voice channel, that voice is on, Connect voice, not timed out, the channel's member limit (bypassed by channel moderators, Move members, or a moderator's move marker), and the server's and instance's people capacity (nobody bypasses that). It returns a ten-minute LiveKit token whose grants follow the person's permissions and moderation state: microphone if Speak and not muted, camera and screen share if Video and a claimed place, no data channel, no metadata changes. The response names the LiveKit URL and the video quality steps.

**Call limits** (0.9.0) are enforced where they can be: a camera or a screen share is a place claimed atomically with a Lua script against every applicable set (per channel for screens; per server and per instance for both), and LiveKit's participant permissions are updated live. Video quality (720p camera, 1080p30 screen by default) is honoured by the app, since bandwidth, not safety, is what it manages. `setup.sh` sizes these from the machine's cores, memory, whether it's a Pi or at home, and a measured upload, and `deploy/voice.sh size` does it again later.

**Moderation:** mute, deafen, stop video, stop screen, move, disconnect, each needing its permission and rank (or channel moderation over people of equal or lower rank), never against the Master. Self-hosted LiveKit can't move a participant, so a moved person's app switches channels itself with a fallback.

**Networking.** Browsers reach signaling at `/livekit` through nginx on the site's own domain; media goes straight to UDP 7882 (or a port per connection from a range, which roughly doubles capacity on a Pi) with TCP 7881 as a fallback. LiveKit runs on the host network because Docker's port mapping capped it at about 45,000 packets a second on a Pi, half of what the host network carries; its signaling and TURN ports are bound to localhost and the bridge address only. For networks that block UDP and unusual ports, TURN runs on 443: the Caddy image carries the layer-4 plugin, splits TLS for `turn.<domain>` off before the website sees it, and hands it to LiveKit's TURN port with a PROXY header so LiveKit knows the real address. LiveKit's memory cap (1 GB by default, sized up with the machine) has `GOMEMLIMIT` at 85% so Go cleans up before Docker kills it, which would end every call. The measurements behind these numbers are in `LOAD-TESTS.md`. Calls are not end-to-end encrypted.

**In the client** (`lib/voiceRoom.ts`, loaded on first join because the SDK is large), the room is created with adaptive streaming, dynacast, simulcast and the quality steps from the grant; the microphone is asked for first so a refusal shows before connecting; Opus with DTX and redundancy; an optional noise gate as a track processor. Your own speaking ring comes from a local analyser (about 60 to 90 ms) and everyone else's from LiveKit's active-speaker list. Screen shares ask for `restrictOwnAudio` so a share with sound doesn't feed the call back into itself. Device choices, push-to-talk key, sensitivity and per-person volumes are per device: `localStorage` in a browser, the preferences file in the desktop app. A `relayOnly` switch in `sessionStorage` forces TURN for testing.

## 12. Messages, files and content

**Chat Markdown** (`packages/shared/src/markdown.ts`): bold, italic, strikethrough, inline code, code blocks, quotes, bullet and numbered lists, spoilers, bare `http(s)` links, `<@id>` mentions and `<:name:id>` emoji. No headings, tables, images or `[text](url)`, so a link always shows where it goes. It's parsed to a tree and rendered as React elements, never as HTML. Pages channels and the About page use Document Markdown, which adds headings, rules, tables, task lists, links and images from the instance's own uploads only.

**Mentions** are stored as user-id tokens and rendered with the current name ("Deleted User" if gone); names resolve only for server members, so a hand-typed id can't reveal anyone.

**Link previews** exist only for YouTube, Vimeo, Spotify, SoundCloud, GitHub and Wikipedia through their oEmbed APIs, at most three per message; the server only ever asks those fixed addresses, so it can't be pointed at an internal one. Thumbnails are proxied through the instance and players load on click, YouTube from `youtube-nocookie.com`. There's an instance switch and a per-user switch.

**Reactions, pins, polls, threads.** Reactions are optimistic with rollback. Polls (one or more answers, anonymous or not, a duration) show results after you vote or the poll ends and never list anonymous voters. Threads root at a top-level message; followers are the author, repliers and anyone who followed, minus anyone who unfollowed; replies notify followers and mentioned people only, and don't mark the channel unread. Pages are versioned documents with one editor at a time and a discussion thread rooted at a hidden message.

**GIFs** come from a server's own uploads, saved GIFs, or Klipy search through the instance with no user identifier; results aren't stored.

## 13. Encrypted conversations (not in 1.0.0)

Versions 0.9.2 to 0.10.2 could encrypt a DM or group DM, opt-in per conversation, marked Experimental. **1.0.0 carries none of that code** (batch 100-no-e2ee): the cryptography, its libraries and its tests come back in a later version. What 1.0.0 has in their place:

- **Stand-ins, not removals.** Shared keeps only the constants and types other code imports; the client's `stores/e2eeStore.ts` keeps its member names with nothing behind them; `lib/e2ee/store.ts` keeps `holdsDevice` and `forgetAll` (the sign-out box). Components show placeholders (`components/e2ee/NotShown.tsx`), the notice in place of the composer (`EncryptionControl.tsx`) and Security's note (`EncryptionSection.tsx`).
- **The server refuses everything sealed.** Every `/api/e2ee/*` route an older app calls answers `409 E2EE_OFF` (`GET /` too: an older app deletes its own keys on reading an account without its device), but `GET /held` (whether the account has a recovery key). `lib/e2eeSend.ts` keeps the conversation flag: anything sealed is `ENCRYPTION_UNAVAILABLE`, and a plain send to an `on` conversation is `ENCRYPTED_ONLY`. Sealed edits, reactions, reports, forwards and call grants are refused with their own words. The instance reports `e2eeEnabled: false` whatever `instance_settings.e2ee_enabled` holds.
- **Continue without encryption** (`POST /api/dms/:channelId/unencrypted`): `on` or `waiting` → `off` under the send guard's row lock, one `unencrypted` event with `unavailable: true`, announced with `e2ee:conversation`, a running encrypted call ended. Either person in a DM, a group's starter only. The line is the instance's own: no device sealed it, unlike a turn-off before 1.0.0, so the version that brings encryption back has to treat it as the instance's word.
- **What stays stored, untouched:** the encryption's tables (`apps/server/src/db/schema/e2ee.ts`), sealed messages and their files, the channels' encryption columns; in browsers and the desktop app's keystore, each device's keys. No migration changed them. `lib/e2eeRoster.ts` stays (bookkeeping when people join or leave).
- **The guards that keep it out:** the public export's encryption stop rules (labels, imports, manifest keys, lockfile entries, the removed files' paths) stop it; `scripts/check-no-e2ee.mjs` reads built output (the client's, server's and shared's `dist`, the desktop's `app.asar` and `resources/client`) in CI and the release run. LiveKit's own end-to-end encryption is cut from the client's bundle at build time (`apps/client/livekit-e2ee-cuts.mjs`), and LiveKit's Go SDK's from the video meter (`apps/meter/patches`: `sdk.sh` patches the SDK in a vendor folder made at build; `check.sh` stops the meter's image build for each platform if `go list -deps`, `go tool nm` or the binary's bytes find any of it; CI and the release run read the meter's binary with `scripts/check-no-e2ee.mjs`).

## 14. The web client

**Boot.** `index.html` loads `/appearance.js`, a separate file because the CSP forbids inline scripts, which applies the last saved theme before anything draws. `main.tsx` starts the exit-animation observer, the service worker (not in the desktop app) and the scrollbar behaviour, then renders. There are no React context providers; the only wrapper is the router, and all state is in Zustand stores. `App.tsx` gates everything on `/api/instance` (an unreachable server shows an offline page that reloads when the network returns; an unfinished setup redirects to `/setup`), mounts the socket listeners once, and lazy-loads every page. Guards: `RequireAuth` (a deactivated user goes to reactivation), `GuestOnly`, `RequireAdmin`.

**Stores** (`stores/`): auth (the signed-in user, appearance, the server version), instance, servers and channels (with unread and mention state), messages (per channel and per thread, paging flags, optimistic sends, reactions, polls), people (a paged member cache that never loads everyone), presence, DMs, friends and blocks, typing, notification settings, safety (refusals, timeouts, lockdowns), onboarding, pages, emoji and GIFs, followed threads, transfers, voice, encryption.

**HTTP** goes through one `fetch` wrapper (`lib/api.ts`) with credentials, a typed error carrying the whole response body (refusals come with codes), and upload helpers that send a crop as a form field so the server crops. The Better Auth client adds the two-factor and passkey plugins.

**Theming.** Tokens are CSS custom properties holding `R G B` triplets so Tailwind's opacity modifiers work; Light, Dark and Midnight define the surfaces; nine accents override the accent tokens per theme. A theme file (section 16) is turned into inline properties on the root by one function in the interface package, the single path from file to page, and remembered in `localStorage` for the pre-paint script. A theme can be tried before it's kept; a reader can keep their own accent over a theme's. In the desktop app, appearance comes from the device's preferences and never writes back to an account.

**Layout.** Tailwind breakpoints mirrored in JS (`md` for a channel column, `lg` for right-hand panels, `hover: none` for touch). The channel sidebar is a resizable column on desktops (widths kept in `localStorage`) and a drawer on phones; the members panel is a column when wide and a sheet otherwise; thread, pins and followed threads share the right slot. Every settings and admin page has a phone layout.

**Service worker.** Precaches every built file under a content-hash version; `/api/`, `/auth/`, `/socket.io/`, `/media/`, `/livekit/` and `/desktop/` are never cached. Navigations get the cached page re-headered with the server's current CSP (a HEAD request with a short timeout), so a moved LiveKit host isn't blocked; without network or cache, an inline offline page. A new release waits for "Reload" rather than changing under someone mid-conversation; it unregisters itself if the server stops serving a worker.

**Security headers** are nginx's, not the app's: `default-src 'self'`, scripts from self only, frames only for the four players, `frame-ancestors 'none'`, `connect-src` `'self'` (the same bytes whatever Host a request names, 0.10.0) with the LiveKit host added at container start if it's elsewhere, COOP, Permissions-Policy limiting camera, microphone and display capture to the site and refusing what the app never uses, HSTS when the scheme is HTTPS (from Caddy too, 0.10.0). `apps/server/test/security-headers.json` lists what each path answers, and CI compares the web image with it. The service worker copies the six security headers from a fresh HEAD of `/index.html` onto the cached page; its offline page has a policy of its own. The desktop app runs a page under the last policy it read from that instance (`policies.json` in its data folder) when the read fails, and under a stand-in (`apps/desktop/src/policy.js`) for one it has never read; the stand-in is the web's, held to it by `packages/shared/test/policies.test.mjs`.

## 15. The desktop app

`apps/desktop` is an Electron shell for Windows and Linux (macOS after launch). Its model: the app carries its own copy of the built client and shows it for each instance under that instance's real origin. `protocol.handle` answers `https://<instance>/` for known instances from the bundled files and passes `/api`, `/auth`, `/media`, `/socket.io`, `/livekit` and `/desktop` through to the network (as whom, since 0.10.0 DA, `apps/desktop/src/forward.js`: one session holds every instance's cookies and the shell makes each request itself, so it goes with the instance's cookies only when the instance's own page made it, judged by the request's referrer, and then gets the instance's `Origin` on a write, which the server's check of where a write comes from needs: Better Auth's on `/api/auth/`, Slandr's own on the rest of `/api/` and on the socket's handshake. From any other page, a frame inside one, or no page, it goes signed out, with that page's `Origin` or `null` on every method, so a cookie that rode along anyway would meet that check; a GET or HEAD goes as `no-cors`, so another instance's pictures still load, signed out. Instances are told apart by their whole origin: http and https on one host are two, with their own keys. The live connection's WebSocket handshake isn't the handler's: Chromium sends it with the page's own `Origin`). The page's origin is the instance's, so cookies, passkeys, the socket and the instance's CSP work unchanged, each instance keeps its own storage, and the server needed nothing new. Since 0.10.0 DA the window shows only that copy: a view's main frame may go to a client path of its own instance's origin and nowhere else (`apps/desktop/src/paths.js`: `/api`, `/auth`, `/media`, `/socket.io`, `/livekit`, `/desktop` and `/sw.js`, read percent-decoded, with dot segments resolved and in any case, are the instance's), whether a page asks (`will-navigate`, `will-frame-navigate`), a redirect leads there (`will-redirect`) or it lands there some other way (`did-navigate` sends it back to the copy's front page); the instance's own addresses open in the system browser. Every answer the handler takes from the network carries a second policy, `sandbox`, so it can't run as a page in the window or in a frame; the copy's page carries the shell's own floor beside the instance's policy (`script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`; two policies are both enforced); the preload exposes `window.slandrDesktop` only on the copy's pages and the app's own; and the web client follows a Better Auth answer's `{ redirect, url }` only from the three calls that leave for a provider (`disableDefaultFetchPlugins`), where before any answer, get-session's at every start included, could send the window there. No service worker runs: the handler refuses any request for a worker's script (`Service-Worker: script`), and at start, and as soon as one registers, the app clears every instance's. With `SLANDR_DEV_CLIENT` (pages from the network, unpackaged) a client path's answer is the page, under the floor without its script rule (Vite's dev server writes a script into its page), and its redirects go back to the window to be followed rather than followed in the handler. An instance can hand the app out (its `/desktop/` folder) but can't replace what runs: updates come from one fixed address compiled into the build.

One sandboxed `WebContentsView` per instance, kept alive with background throttling off so hidden instances keep their sockets and calls; off-origin navigation opens the system browser. A `contextBridge` exposes a small `window.slandrDesktop` (on the copy's pages only, above): instances, device preferences (appearance, voice, notifications, shortcuts, startup, closing, updates; a sync read for first paint), the keychain (`safeStorage`-sealed records per origin), global shortcuts, tray state, theme reporting, and updates. Since 0.10.0 DA each of its channels answers only the callers its table allows (`apps/desktop/src/callers.js`): a caller is the main frame of a view, on a client path of the origin that view is bound to (by the view, not by the page's URL or host), or the app's welcome page; a frame inside a page, a view that went elsewhere or a frame that's gone is refused, with one log line a minute per channel (`bridge: refused <channel> from <origin><path>`). The kinds of page are the copy (every instance by default, and the development client), the welcome page, and an instance's own pages. Since 0.10.0 P1 an instance's own pages are shown when the person chose them (`pages: 'instance'` in `instances.json`, set by hand until the app's switch) and its client build's `/client.json` says it has plugins (`src/marker.js`: `{ version, plugins }`, written by every client build since 0.10.0, read by the shell past its own handler with no cookie and no redirect followed, as the instance is added, after the first page at each start and as its view loads, at most every 30 s, and kept as `client` in `instances.json`; only the boolean `true` from a client of 0.10.0 or later counts). The kind is decided once, as the view is made (`callers.js pagesOf`), and kept for that view's life (`src/served.js`): the handler answers that instance's client paths from the network under the whole floor only while its view was made so, the preload tells the page (`instance.pages: 'copy' | 'instance'`, `bridgeVersion: 1`), and the bridge goes by the view's kind, never by what `instances.json` says now, so a marker read later can't make a page that came from the network the copy; it takes effect when the view is next made. The copy reads and reports about its own instance, lists, adds, switches and probes instances, removes its own (another one only after the app's own question), resets the microphone answers, sets the appearance, voice, notifications, closing, updates and zoom sections (each a plain object under 16 KB, the look under 1 MB; the zoom a number), and alone sets start at login, shortcuts and updates and uses the keychain, for its own instance's host. The welcome page probes and adds and sets the look. An instance's own pages report about themselves, use the keychain for their own instance (the same records the copy keeps, so changing between the two keeps the device), list the instances (the others' names and addresses only; their own as the copy hears it) and switch between them (while on screen, and only within 1.5 s of the person's own click or tap in that view (never a key; the keyboard stays where it was), as the main process saw it: `input-event`), open the app's own page for adding one (`instances.openAdd`: the welcome page with a Cancel back; they can't probe or add an address themselves), remove their own instance only after the app's own question in the copy's words, and set the look (other instances' themes kept as they were) and zoom; nothing that changes the computer (start at login, shortcuts, updates, the voice, notifications, closing and updates sections: their client keeps its own voice and notification settings in the origin's storage) and nothing about another instance. The answer (`pages`) is the person's, given on the copy only (slice 3: the strip asks once, This computer's Pages row changes it, `instances:pages`, the copy's own instance, refused without plugins), and changing it makes the view again (`views.remake`); own pages open This computer on a view made as the copy for now (`instances:openAppPages`). When an instance's own pages fail to load or answer 502, 503 or 504, the view is made again as the copy at once (slice 4, `views.js standInWhenDown`), its page told so (`instance.standIn`, a strip above `InstanceGate`), and every 30 s the app asks the front page and `/client.json` (`lookAgain`): both answering, the view is made again as its own pages. A return whose own pages fail again before they load doubles the next wait, up to 10 min (`served.js standInWait`); a load of its own pages resets it. Their `window.show` (a notification's click) works only while the window isn't in use (hidden, minimized, not focused, or theirs on screen), and when several pages report a call the copy's counts before one an instance's own pages report (`callers.js firstCall`: the tray, its menu and the global shortcuts go to it). The closing question and an unknown link's question take an answer only from the page they were put to, once. A global shortcut's press goes to the page in a call, or the one on screen, not to every page. The test bridge (`debug.*`) is registered only in an unpackaged app, and the preload exposes it only with `--slandr-debug=1`, which views pass only then and never to an instance's own pages. Global push-to-talk uses the xdg GlobalShortcuts portal over D-Bus on Wayland (press and release), a keyboard hook on Windows and X11, and Electron's press-only `globalShortcut` as a fallback. Screen sharing uses PipeWire's portal picker on Wayland and the app's own picker (windows first, thumbnails as they arrive, system sound as an option) elsewhere. What a page may use is judged by the frame that asks (`permissions.js`, 0.10.0): the microphone, camera and screen only for the main frame of the view bound to that instance on one of the copy's paths, and only after the app's own question, asked once per instance and kept as `media` in `instances.json` (This computer shows it and resets it); notifications and the clipboard for that page with no question; full screen also for a frame in it; everything else, and any other frame, refused. Windows gets a 30 px title strip painted in the page's theme with the OS caption buttons overlaid; Linux keeps the desktop's own frame. Closing hides to the tray by default. `slandr://` links open or add an instance. Since 0.10.0 DA a request to a host that isn't an instance (a player's, say) goes signed out with its page's Origin, a write as a CORS request, and a local host (judged by name, by every resolved address, and by the address the connection used; `src/client.js foreign`) answers nothing to a page that isn't local. Redirects go back to Chromium hop by hop. A name that rebinds between the check and the connection still reaches the host once (a simple write too), and its answer is refused. The address check is per request (`src/watch.js`), fails closed when no address is reported, and skips the browser cache.

Packaging is electron-builder (AppImage and .deb, an NSIS installer), built on Linux and Windows runners in the release workflow; the updater is electron-updater with a generic provider, checking at start and every six hours, installing on quit; from 1.0.0 it reads signed update files at `https://slandr.dev/desktop` and downloads the packages from the public repository's GitHub release, with no session. Packages are unsigned for now. Since 0.10.0 DA a packaged build has Electron's fuses flipped (no `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` or `--inspect`, cookies encrypted on disk, the code only from its archive, the archive's hash checked on Windows, no extra powers for `file:`; `release.yml` reads them back from each package with `scripts/fuses.mjs`), reads its development switches (`SLANDR_DEV_CLIENT`, `SLANDR_UPDATE_URL`, `SLANDR_INSTANCE`, `SLANDR_SPIKE_OUT`) only when run from source (`src/env.js`), spells with Chromium's English dictionary shipped in the app instead of one fetched from Google (`src/spelling.js`), and keeps its keys folder at 0700 and its files at 0600 (`src/keyfiles.js`). Linux's `basic_text` safe-storage backend (Chromium's fixed key) counts as no keyring. The shell was chosen by a spike against Tauri: Ubuntu's WebKitGTK has no `RTCPeerConnection`, so LiveKit can't run in it; the spike's harness and the write-up are in `apps/desktop/README.md` and `spike/`.

## 16. The Public Interface

What outside programs may rely on, documented in `docs/api/`, with its types in `packages/interface` (MIT, depends on `zod` alone). Documented fields are kept; new ones may appear; removals are announced in the CHANGELOG under API at least one minor release ahead. Undocumented `/api/` routes may change.

**Bots** (section 6) read the documented routes (me, servers, channels, paged members with filters, messages with `before`, `after` and `around`, users, DMs), join channels and hear `message:new`, edited and deleted, typing, member and channel events, `channel:activity` and `dms:changed`; they send with `message:send` and a nonce, upload files, react, and type. They can't make servers or bots, befriend, accept invites, open DMs or export data; a channel they can't see is 404.

**Incoming webhooks:** `POST /api/webhooks/<id>/<token>` with `{content}` or Slack-style `{text}`, posting into one channel as a webhook author with a Bot tag, mentions neutralised, 30 a minute. **Outgoing webhooks** (0.9.2): signed POSTs (`X-Slandr-Signature: v1=` HMAC-SHA256 of `<timestamp>.<body>`; `verifyWebhook` in the interface package does the constant-time check with a 300-second window) for message, member and channel events on ticked channels, never DMs. The server resolves every address and requires all of them public (private, carrier-grade NAT, link-local, documentation and NAT64 ranges refused; IPv4-mapped forms unwrapped), pins the connection to the checked address, follows no redirects, times out at 5 seconds, reads at most 4 KB, and delivers from a Redis queue so a slow receiver never holds up the request that caused the event. Retries at 1, 5 and 30 minutes then hourly with the same delivery id; off after 24 hours of failures, audited, owner told; the last 50 deliveries kept.

**Themes** are data, never CSS: JSON with `slandrTheme: 1 | 2 | 3` (3, since 0.9.10, is the number for what 0.9.8 added to backdrops and display type; a file that says 2 and uses it still loads), a base (light, dark, midnight) and values for the 31 documented tokens (29 colors as `R G B`, two font-family lists with no `url()`), validated by a strict schema. Format 2 adds corners, backdrops (one to three layers of linear, radial or grid, with motion since 0.9.8), a glow, display type, and fonts, which come only from Admin-installed packages: a zip of `theme.json` plus up to six WOFF2 files (600 KB each, 2 MB total), checked for the zip and font magic numbers and for a 4.5 contrast ratio between ink and paper. A file is at most 16 KB. The app generates every line of CSS.

**Server archives** (0.9.2) export a server as a zip: a manifest, one JSON-lines file per channel, optional files, people as pseudonyms with no account ids or addresses, and a summary written last so truncation is detectable; capped at 4 GB. Import reads it behind a source interface designed for a live Discord source later: a strict manifest with bounds, permissions masked, ids replaced, images re-encoded, dates clamped, and a partial import deleted on failure.

**A bot** is the usual shape of such a program: a separate process signed in with a bot token, joining the channels its roles let it see and the conversations people have with it, and answering through the routes above. A key it holds for another service stays in its own process; the server never sees it.

## 17. The module seam

`apps/server/src/modules/` lets optional code load at start, named by `SLANDR_MODULES`, so a commercial edition can live in its own packages and upgrade with each Slandr release without a fork. A module exports a name, Better Auth plugins (built into the one plugin list before the server starts), its own Drizzle migrations in its own journal table, and a `register` function that receives Fastify, the database, the event bus, the audit log, the entitlement provider hook, the deletion guard and the signed-event registry. It runs after every core route and before listen; a module that fails to load stops the server.

The seams Slandr itself uses: an event bus (`audit` for every audit entry, `deleting` for every deletion that went ahead); entitlements, through which every per-server limit and per-person extra is read, so a provider can raise one with an expiry and a lapsed grant falls back on its own; a say before deleting, where a guard can hold a message, channel, server, page, account, bot or group deletion with a reason the route returns as 423; signed events from outside at `POST /api/events/<source>`; reserved instance permission bits; and branding in one place on each side. On the client, modules register admin pages and server-settings sections before the app renders. A test module exercises every seam in CI. None of this is Public Interface; it's the shape of Slandr's own code.

0.9.19 added what an edition's counting needs, without Slandr storing anything new. The bus tells what people do under dotted names (`page.served`, `page.pressed`, `account.created`, `account.gone`, `member.joined`, `member.left`, `person.connected`, `message.posted`, `reaction.added`, `poll.voted`, `call.joined`), through `lib/tell.ts`: ids, flags (`demo`, `bot`, `crawler`) and kinds only, emitted after the change commits, and returning at once when nobody listens. The public pages' Join and Create an account go through `/api/public/press/*`, a 303 that counts the press (the pages carry no script). A module's context gains `access`, `directory`, `people` and `counts` (`modules/ask.ts`): exact counts of people over any window, read from each account's last active time and from messages, reactions and votes, demo accounts and bots left out; Slandr gives instants and the module decides where a day starts. On the client, `SLANDR_CLIENT_MODULES` compiles a module's client code into the app's own Vite build (a virtual module imported by `main.tsx`, its folder added to Tailwind's content, React and the router deduplicated), and Server settings opens a module's sections, for someone who has only those too. `deploy/lib.sh` explains another registry's missing images, and the release workflow can start a downstream build.

## 18. Operations

| Script | Does |
|---|---|
| `deploy/setup.sh` | Asks for the domain, how HTTPS works (Caddy, a Cloudflare Tunnel, handled outside) and whether voice is on; checks the machine (64-bit, disk, memory, ports, DNS pointing here before Caddy asks Let's Encrypt); sizes calls to the machine; writes `deploy/.env` with fresh secrets; pulls or builds images; starts everything; prints the setup code |
| `deploy/update.sh` | Backs up, moves to the newest release tag (or pulls the branch), hands over to that release's own scripts, pulls its images, restarts; migrations run as the server starts |
| `deploy/backup.sh` | Dumps Postgres, tars uploads, copies `.env` and the version, keeps the newest 14; `--schedule` adds a nightly cron line |
| `deploy/restore.sh` | Replaces the database and uploads with a backup's and restarts; warns when the secret differs (everyone signed out) |
| `deploy/voice.sh` | Turns voice on or off, checks reachability, TURN on 443, LiveKit's memory, a LiveKit elsewhere, a port per connection (with the NIC queue raised at boot through a small systemd unit), sizing |
| `deploy/tunnel.sh` | A Cloudflare Tunnel instead of open ports |
| `deploy/slandr` | One command: status, logs, restart, update, backup, restore, voice, tunnel, reset-link, setup-code, and `doctor`, which checks the machine, every container, the site, DNS, the newest backup and voice and says what to do |

Moving to another machine is a backup, the saved `.env`, and a restore. Redis isn't backed up. The deploy guide, `deploy/README.md`, covers all of it, including email (optional, any SMTP provider, the DNS records that keep mail out of spam), other sign-ins, push, and handing out the desktop app.

**Rate limits** are on in production, keyed per address (IPv6 by its /64, since a home or phone holds a whole /64) or per person, fixed windows in Redis, bots at half, with separate limits for sign-in, sign-up, 2FA attempts and reset requests. IPv6 is on for the Compose network so each visitor arrives with their own address.

**Release.** A tag `v*.*.*` builds and pushes the four images for amd64 and arm64 (the tag must match `package.json`), and builds the desktop packages on Linux and Windows runners as artifacts; the `desktop-release` job attaches the packages to the release, and `apps/desktop/scripts/upload.mjs` signs the update files: `--feed` for slandr.dev (committed in slandr-site), or a folder over SSH (slandr.app's 1.0.0 bridge for 0.10.x apps).

## 19. Testing and CI

`.github/workflows/ci.yml` runs on every push and pull request to main:

1. **Check:** install, build shared, ESLint, the shared package's tests (chat Markdown, link matching), typecheck every package, and a license check that every production dependency is permissive (sharp's LGPL libvips is the named exception).
2. **Images and API tests:** build the server, web and Caddy images; confirm the Caddy image has the layer-4 module and both TURN configurations validate; start LiveKit, Postgres, Redis and Mailpit; start the server image with the test module loaded (restarting like production); run first-run setup (which tests the setup-code flow itself); run every API suite.
3. **ARM64:** cross-build the three images (no ARM runner, so no tests there).

**The suites** (`apps/server/test/integration/`) run against a live server, each as its own process, sequentially. Every suite creates its own accounts and servers through the API and deletes them at the end; a suite interrupted halfway is cleaned up on its next run. They speak HTTP with cookies and `socket.io-client`; a direct database client is used only for read-only checks and fixtures the API can't make. The runner reports a suite without a result line as crashed and always prints skips, so a missing browser engine can't hide behind a green total. About 70 API and socket suites are tracked; 50 browser suites (Playwright on Chromium, Firefox and WebKit) are run locally and not tracked.

Public-field suites (registration, sockets, users, presence history) assert the exact field set a response carries, so a new field has to be added deliberately.

## 20. Known limits and loose ends

Stated so a reader doesn't have to find them. Four lines that stood here (nginx's limit for pictures, the storage default, three documentation drifts, the bot's two events) were fixed on 2026-10-07; the rest is planned work.

- **One node.** Presence counters are wiped at boot, which is only right with a single server process. Everything else is written for more than one, but it isn't tested that way; running on more than one machine is deliberately out of scope for Slandr.
- **Visibility rules exist twice:** once in `lib/access.ts` for a single check and once as SQL for lists. A change has to be made in both.
- **Encrypted messages aren't in 1.0.0** (section 13). What earlier versions stored stays as it was; when encryption comes back it is Experimental until it has been tested and reviewed.
- **Browser tests are local only** and gitignored; the tracked tests are server-side.
- **On Windows 10 a screen share's sound carries the call back to the people watching it.** Keeping the call out of the computer's sound (`restrictOwnAudio`, 0.9.7) works on Windows 11 only. Since 2026-10-07 the share's sound starts off there with the reason given, and a share is watched by choice; taking the call out of the captured sound in the app isn't attempted.
- **The desktop packages are unsigned**, and the updater's address is `https://slandr.dev/desktop` from 1.0.0 (0.10.x apps cross over once through `https://slandr.app/desktop`).
- **Accepted limits of the platform:** push to talk only while the tab is focused in a browser; no earpiece selection; iPhones stop web audio when locked; self-hosted LiveKit can't move people between rooms.
