# Troubleshooting

## Start here

On the machine, from the Slandr folder:

```bash
deploy/slandr doctor
```

It checks the machine, every container's health (and whether one was stopped for using too much memory, or started again by Docker), that the site and the API answer at your domain, the DNS, the newest backup and voice. Each line says what it checked, ✓, ! or ✗, and what to do.

To ask someone for help (from 0.10.0):

```bash
deploy/slandr report
```

It writes `deploy/support-report-<time>.txt`, readable by you alone, and sends it nowhere. It holds Slandr's version and how it was installed, the machine's size, doctor's checks, voice, Health as the server sees it, every `deploy/.env` setting by name with set or unset (only five with their values: `STORAGE_DRIVER`, `PUBLIC_URL`'s host name, `DOMAIN`, and `SLANDR_INSTALL` and `COMPOSE_PROFILES` in forms Slandr knows), the mail server's host, port and encryption, and the last day's errors from the server and each service (the newest 60 of each). Secrets are taken out twice: on the machine, with every value in `deploy/.env` and the shapes of tokens and keys, then by the server, with the secrets it keeps in the database. When Postgres doesn't answer, those can't be looked up, so no log line goes in, only how many there were; when the server can't run at all, the report says what the machine knows alone. **Read it before you share it**: a secret in a shape nobody listed could still be there. `deploy/slandr report --print` shows it on the screen instead of writing the file.

In the app, **Control panel → Health** shows the same from inside: every service, the certificate and its days left, voice tested from your browser, memory and disk, and the last day's errors, each problem in plain words with what to do. See [Health](../admins/health.md). Its **Recent errors** has **Copy for a bug report**, which copies the lines with every secret, token and address taken out.

`deploy/slandr logs <service>` follows a service's log: `server`, `web`, `backup`, `caddy`, `postgres`, `redis` or `livekit`.

**Requests are logged by the web container, in files kept 30 days at most** (from 0.9.19). Each request's line, with the visitor's address, and nginx's own errors go to `/var/log/nginx/slandr` in the `web` container: `access.log` and `error.log` for today, and a file for each earlier day (`2026-10-25.access.log`), cut after midnight UTC. A day 30 days back is deleted, and the oldest go first past 30 MB together (a busy day's files are cut early past 10 MB). An update starts them afresh. Read them with `docker compose -f deploy/compose.yml exec web tail -f /var/log/nginx/slandr/access.log`, or `ls` the folder for the days kept. So `deploy/slandr logs web` shows only nginx starting (Control panel → Health's web panel reads the error file through the host helper), and the server's log has no line for each request and no visitor's address (in production; its errors are still there). From 0.10.0 a request's line is the visitor's address, the time, the method, the path, the status, the size and how long it took: never the query string (a sign-in link's token, what someone searched for), the page it came from or the browser, and an incoming webhook's token and a reset link's code show as `-` in the path. The server's own log has no line for each live connection (it's at the debug level, off in production), and every warning and error it logs while running is cleaned as Health's Recent errors are: secrets, tokens, what a failed query was given, email addresses taken out, network addresses cut to their /24 (IPv6 /48); an error names the account it happened to by its id. A mail that couldn't be sent says only its kind (its `code`, the mail server's answer's number and the command it was on, such as `EENVELOPE`, `550` and `RCPT`), never the address or the mail server's words. Caddy, LiveKit and the tunnel's cloudflared log warnings and errors only, since at their usual level LiveKit logs each connection's addresses; `deploy/slandr logs livekit` is quieter for it. For a call problem, set `logging: level: info` in LiveKit's settings in `deploy/compose.yml` for a while.

## The certificate doesn't arrive

With Caddy, check that `dig +short your.domain` shows the machine's public address, and that ports 80 and 443 reach it: open in the VPS's firewall and the provider's, or forwarded in your router. `deploy/slandr logs caddy` says what Let's Encrypt saw. Too many failed tries get you rate-limited for an hour. With Cloudflare, the name must be DNS only, the grey cloud.

## 502 Bad Gateway

The server isn't up yet, or has stopped. Check `deploy/slandr status` and `deploy/slandr logs server`. The server starts by applying migrations, and a failed migration shows there. During an update, the site shows its updating page instead.

## Sign-in does nothing

`PUBLIC_URL` in `deploy/.env` must be exactly the `https://` address people open, with no slash at the end. Slandr's cookies only work over HTTPS. After changing it, run `deploy/update.sh --no-pull`.

## Behind a proxy you run

- **Refused ("That was a lot at once") with `RATE_LIMITS=off` (0.10.0 and later):** in production `RATE_LIMITS=off` lifts only the API's ceilings (the requests a minute from one address and from one account); every named limit (signing in, sign-up, guesses, mail, calls out, creating and joining, live events) stays on. Many people behind one address: see below. An unset `NODE_ENV` is production too.
- **Live updates don't arrive:** the proxy must pass WebSocket upgrades for `/socket.io/`, and for `/livekit` for calls.
- **A bot's live connection keeps dropping and coming back (0.10.2 and later):** the server reads a live connection at 200 packets a second at most, and a faster one waits (it's slowed, not closed). It's closed when it stays over that for more than 10 seconds running, gets 1,000 packets ahead of what's read, or leaves 10,000 packets or 4 MiB sent to it unread. The server's log says each minute what it slowed and closed, naming the accounts by id (`Live connections in the last minute: …`). The app never comes near it; a bot that does is asking again and again after its rate limits refused it ([the API](../api/index.md)): it should stop at `Too many requests` and ask again a minute later.
- **Everything answers `502`, or the "updating" page, for a minute or so under a burst of requests:** nginx opens a new connection to the server for every request it passes on, and each of its local ports then waits 60 seconds before it's used again, so about 470 requests a second for a minute use up all 28,232. Slandr's Compose files (0.10.2 and later) let the web container reuse them at once (`net.ipv4.tcp_tw_reuse: 1` under its `sysctls:`): with it, 12,216 a second from one address went through for 40 seconds with none failing. If you run the web image another way, give it the same sysctl.
- **Live updates are slow to come back for some, now and then, and the server's log says `refused at the handshake while 11946 sessions here waited to connect` (0.10.2 and later):** the server holds live connections that have started and not yet asked for their namespace, from every address together, up to a quarter of its heap at about 12 kB each: 11,946 on the image with 1 GB, 9,216 with the default 768m, 20,000 at most (Node sizes the heap from the container's limit; given `--max-old-space-size`, a quarter of that: 4,266 at 200) (the server's log says its number as it starts, `Live connections: at most …`). Past that, a handshake from an address (or IPv6 /48) that already has one waiting is answered `503` with `Retry-After: 10` until some connect or are closed (one that never asks is closed after 10 seconds), and one from an address with none waiting is still let in, up to half as many again (the line's `let in past …`). People's apps connect within milliseconds of starting, so that many waiting is a flood from many addresses; the apps ask again by themselves, and in floods from 600 and 3,000 addresses each got in within about a second. A flood from many IPv6 /48s that comes fast enough to fill the second number too keeps them waiting longer: on the image at 512m, 7 to 9 seconds each while it lasted. It holds the server's memory: 73,315 such sessions in a minute from a new IPv6 /48 every 120 kept the image at 320 to 395 MiB. `deploy/slandr logs server` shows the minute's line.
- **Live updates stop for everyone at once, now and then (0.10.0 and later):** whatever `RATE_LIMITS` says, Slandr takes 120 new live connections a minute from one address (`SOCKET_CONNECTS_PER_MINUTE`; from 0.10.2 it also sets how many may start from one address, twice that a minute, and how many may wait to connect at once, as many as it, an IPv6 address by its /64 and its /48 at twice both; Slandr's nginx refuses handshakes past twice the server's numbers, so set it in `deploy/.env`, where both read it; on CasaOS, which keeps each service's settings apart once the app is installed, set it in both the server's and the web's), and behind your own proxy every visitor has the proxy's address unless the server is told to believe it: `TRUST_PROXY` set to the proxy's address, range or name (Slandr's own Compose files set it to `web`, their nginx), with the proxy setting `X-Forwarded-For` to the visitor's address. The server takes the last address in that header, the one your proxy saw, and believes it only from what `TRUST_PROXY` names (0.10.0); `TRUST_PROXY=true` believes anyone who reaches the server's port, so use it only where nothing but your proxy can. The same address is what a session keeps. A server built from source behind a proxy, with `TRUST_PROXY` unset, now keeps the proxy's address for every session, where before it kept whatever the request's `X-Real-IP` said, and that costs three things: Security's list of sessions and the data download show the proxy's address; with the proxy on the same machine (`127.0.0.1`) ban evasion loses its address signal, since it never counts the machine's own address; and with the proxy anywhere else (a container, another machine), every account shares that one address, so everyone who joins a server where someone has been banned is flagged to its moderators as maybe that person (a weak flag, which doesn't hold them). The server's log says it once, when the first request with `X-Forwarded-For` comes: `TRUST_PROXY isn't set, and a request came with X-Forwarded-For`. Set `TRUST_PROXY` to the proxy's address and restart. `1`, `yes`, `on` and `TRUE` aren't forms it takes: they stop the server at start with a line naming it and what it takes (only `true` believes anyone). One account holds at most 32 live connections at once (a tab each, the desktop app, a phone); an app refused one asks again a little later. From 0.10.2, `SOCKET_CONNECTS_PER_MINUTE` must be a whole number from 1 to 1000000, written plainly (600, not 0600, 6e2 or 600.0): anything else stops both the server and the web container at start, so the whole site is down. `deploy/update.sh` checks it first and, if it's wrong, changes nothing and says what to set; the Coolify, Dokploy, umbrelOS and CasaOS templates don't check it.
- **Everyone counts as one address, and signing in or live updates are refused for all at once (0.10.0 and later):** nginx believes `X-Forwarded-For` only from the addresses in `REAL_IP_FROM` in `deploy/.env`, and your proxy connects from another, so every visitor has the proxy's address. With a proxy elsewhere, set `REAL_IP_FROM` to the address it connects from (or a range holding it), then `deploy/update.sh --no-pull`. With Caddy or a tunnel, `deploy/update.sh --no-pull` writes it again; `deploy/slandr doctor` says when nginx counted their own address as a visitor's ([Whom nginx believes](https.md#whom-nginx-believes-real_ip_from)).
- **Many people share one address (a campus, an office, a school; 0.10.0 and later):** with rate limits on, what people do signed in is counted for each account (1,200 requests a minute each; one person's five tabs on a busy server asked 339), whatever address it comes from. What one address shares is what comes before signing in (the sign-in page, an invite opened signed out), signing in itself (with a password, through a provider, the 2FA step), and opening live connections. Three settings in `deploy/.env` size it, then `deploy/update.sh --no-pull`:

  | People behind one address | `API_REQUESTS_PER_ADDRESS` | `SOCKET_CONNECTS_PER_MINUTE` | `SOCKETS_PER_ADDRESS` |
  |---|---|---|---|
  | up to 50 | 600 (the default) | 120 (the default) | 1000 (the default) |
  | 300 | 3600 | 600 | 1000 |
  | 1,000 | 12000 | 2000 | 3000 |
  | 3,000 | 36000 | 6000 | 9000 (past the 4000 the web container holds: a second machine) |

  `API_REQUESTS_PER_ADDRESS` is the signed-out requests a minute from one address (not counting LiveKit's call events, which it posts from one address however many are in calls: since 1.0.0 only posts there without a token LiveKit signed for an event count (such as none, a call's join token, an expired one or one signed with another key), 60 a minute from one address, and past them only those posts are refused), and every signed-out limit there grows with it over 600: signing in with a password (10 a minute at 600), through a provider (18), the 2FA step and a passkey (100), invites opened before signing in (60), and the confirmation and reset links in emails (100). 12 for each person lets a fifth of them sign in within one minute. Signing up and Forgot password (0.10.0 and later):

  | From one address | Check off | Sign-up check on |
  |---|---|---|
  | Signing up through a [group invite](../admins/invites.md#group-invites) (ticked "for a group", on Control panel → Access or, where Access allows it, a server's) | its uses count the accounts; one address, only the tries that fail, 500 an hour (grows) | the same |
  | Signing up with Open registration, or through any other invite (unticked, whatever its uses), a vanity link or a Join link | 10 an hour, failed tries included | 10 an hour, growing (60 at 3600) |
  | Forgot password | 5 in 10 minutes and 10 an hour | both growing (30 and 60 at 3600) |
  | Forgot password, for one email | 3 an hour, from any address | the same |
  | A new confirmation link | none for the address: 3 an hour for each account (signed in only) | the same |

  An invite keeps the address's count unless it's a group invite, which only someone trusted with it can tick. So a campus signs a lecture up through one group invite made for it (**For a group signing up together**, **Number of uses** 500 for a lecture of 300, the next size above it): sign-ups that make their account, typing mistakes and a burst at once don't use up the hour. Through Open registration or a server's invite the address has 10 an hour, and ten failed tries there use it up for everyone behind it. What a group invite doesn't lift are the per-minute counts above (signed-out requests, invites opened before signing in, the sign-up check's 300 challenges a minute): a whole hall at once meets those, so set the row for the hall's size. Measured on one address through a 300-use group invite (made through the API, which takes any number up to 1,000), each student's page asking the instance, the invite and a challenge before signing up, the check on: at the default (600), one student every 2 seconds, 300 made in 10 minutes and none refused; all at once at the default, 150 made in 21 s and the rest refused by the per-minute counts; at 3600, all at once, 300 made in 41 s and none refused. With the per-minute counts set aside, all 300 at once, and 300 one after another with one in 15 mistyping a password first: all 300 made at the default. With the check on, through Open registration the 11th in the hour is refused at the default and the 61st at 3600; 30 people asking for reset links in a minute, 5 sent at the default and all 30 at 3600; 30 people signed in asking for their confirmation link, none refused (10 before 0.10.0).
- **Many people share one address, and some never get live updates (0.10.0 and later):** one address holds at most 1000 live connections open at once (an IPv6 address counts by its /64, and a /48 holds twice as many, 2000, in all), always, whatever `RATE_LIMITS` says. A handful of addresses can still fill the at least 4000 the web container holds. Each person holds two or three: a tab or two, the desktop app, a phone. Past it, nginx answers 429 (a warning in its error log, `deploy/slandr logs web`) and the app keeps asking. Set `SOCKETS_PER_ADDRESS` in `deploy/.env` to about three times the people online there at once (6000 for two thousand), and `SOCKET_CONNECTS_PER_MINUTE` as above, then `deploy/update.sh --no-pull`. The web container holds at least 4000 live connections in all, in its 256 MB: past that a campus needs more than one machine. Behind a proxy whose address isn't in `REAL_IP_FROM` (0.10.0 and later; empty, any private address), nginx sees the proxy's address for everyone, so they all share the 1000.
- **"That file is too large" for a picture well under the limit:** your proxy has a smaller body limit than Slandr's. It needs to take 11 MB for pictures and 101 MB for files in messages.

See [A proxy in front](https.md#a-proxy-in-front).

## Redis's password

Since 0.10.0 the Redis `deploy/` runs asks for a password: `REDIS_PASSWORD` in `deploy/.env`, 64 hex characters, which the server's `REDIS_URL` carries (`redis://:password@redis:6379`). Setup writes it, and every `deploy/` script writes one when `deploy/.env` has none, before it starts anything ("Made a password for Redis"). Only the server and Redis are given it. `deploy/slandr doctor` checks that Redis refuses whoever hasn't it ("Redis asks for its password"); when it doesn't ("Redis answers without its password", after going back to an older version or a `docker compose up` by hand with another file), Control panel → Health shows it among its most urgent problems, with the way out.

- **A new one:** empty its line (`REDIS_PASSWORD=`) or delete it, then `deploy/update.sh --no-pull`. Redis keeps nothing that needs the old one, so nothing is lost; everyone's live connection drops for the restart, as at any update.
- **`docker compose up` by hand** without it stops with "Set REDIS_PASSWORD in deploy/.env (deploy/update.sh --no-pull writes one)" rather than run Redis open.
- **`docker compose exec redis redis-cli`** still works: it reads the password from the container.

## Redis stopped or not answering

Since 0.10.0 the server keeps running while Redis is stopped or can't be reached, and a server started before its Redis waits for it rather than stopping.

- **While Redis is away,** live updates still reach everyone connected to the same server: what one person does is shown to the others there (typing, for one). With more than one server node, the other nodes miss those updates, and the app fetches what it shows again when it reconnects. Messages are sent as ever: their rate limit and a server's slow mode and spam counts let them through while Redis can't count ([Redis full](#redis-full) says what's refused instead). Joining a server works too (since 1.0.1), but a burst of joins raises no raid alert until Redis is back, and may raise none then, and one person may join the same server again more often than the few times an hour it usually allows. Everyone's live connection stays open.
- **The server's log** (`deploy/slandr logs server`) says so at most once a minute for each of its connections to Redis ("Redis: connection error (40 since it last answered)", "Broadcasts reach only this node's connections: Redis isn't answering"), and once when Redis answers again ("Redis: answering again", "Broadcasts reach the other nodes again").
- **A server started while Redis is away** waits, saying "Waiting for Redis: no answer for 10 s. The server starts once it answers." every 5 seconds, with the address it was given as its `redis` field (`redis:6379` under Compose). Nothing listens meanwhile, so its healthcheck fails and the site answers 502. It starts within a few seconds of Redis answering.
- **Why Redis is away:** `deploy/slandr doctor` checks every container; `deploy/slandr logs redis` says why it stopped (a full disk, too little memory). `deploy/update.sh --no-pull` starts it again.

## Redis full

Redis keeps who's online, the rate limits' counts, the webhook calls waiting and the restart signal, all in memory, up to its most: 192 MB unless `REDIS_MAXMEMORY` in `deploy/.env` says otherwise (the templates take the same setting; CasaOS's file has 192mb written in). At that, it refuses anything new (`OOM command not allowed when used memory > 'maxmemory'`) rather than drop what it holds. Since 0.10.0:

- **Health warns** from 80% ("Redis is 85% full"), and at 100% puts "Redis is full" near the top of its problems ([Health](../admins/health.md)). That's for a Redis that refuses at its most (`maxmemory-policy noeviction`, as Slandr's own is): one of your own that evicts instead (an LRU or LFU policy) shows its memory without a most, and is never called full.
- **While it's full,** the app keeps working: a rate limit that can't count in Redis is counted by each server process on its own, with the same number and window, until Redis counts again, and the server's log says so once a minute ("counting a rate limit failed: Redis is full (its maxmemory); counted by each server process until it can"). While it's full, Redis can still be read, so a count that starts on a process starts from what Redis had for it, and one server process (Compose) holds the limit (on a lane, an account that had made 6 of its 10 servers an hour made 4 more). While Redis is away nothing can be read, so each process counts from 0 again each time it goes away: the same account made 10 more during one outage, 16 in the hour. With several server processes each counts on its own, so up to that many times again. A connection that opens meanwhile works, but its person may show offline to the others until they reconnect. Refused until there's room, with "Slandr is having trouble with its storage right now" (`503`): signing up while the sign-up check is on (it writes down each answer it took, so one can't be used twice), a sign-in with a password, a 2FA code, anything that checks your password, the first-run setup code, and the emails a limit counts (a reset link, a confirmation link, a change of email, the mail settings' test): a count that can't be kept there would be a way round it. A webhook event that can't be queued isn't sent, and its delivery says "Not sent: the server couldn’t queue it just now"; calls already waiting go once there's room.
- **What fills it:** `docker compose exec redis redis-cli info memory` says how much; `--bigkeys` names the largest. Most of what Slandr keeps there runs out by itself within a day (the webhook calls waiting within 26 hours, at most 100 for a webhook and 2,000 for the instance). To give it more, set `REDIS_MAXMEMORY=256mb` (say) in `deploy/.env`, with the machine's memory in mind, and run `deploy/update.sh --no-pull`; kept there, it stays through updates (don't edit `deploy/compose.yml`, which each update replaces). On a platform, set `REDIS_MAXMEMORY` in its environment settings.

## "Slandr is having trouble with its storage right now"

Since 0.10.0 a request the database or Redis doesn't answer in time is answered at once with that sentence (`503`, `STORE_UNAVAILABLE`, and a `Retry-After` of 5 seconds), and the app can try again. Before, it waited for as long as the store was stuck, and requests piled up behind it.

- **How long each store is given:** Redis 2 seconds an answer (a connection 5 seconds). The database 10 seconds for a free connection, 10 seconds for a table or row someone else holds locked, 30 seconds a statement, and 35 seconds for an answer to arrive at all (a database the server can't reach, the route to it cut). A transaction left open with nothing sent for 60 seconds is ended. So most requests are refused within 10 seconds when the database is out of connections, but one held by a locked table can take 30 to 40 seconds (measured: 40 at most). The migrations, and jobs that need longer (deleting a whole server, for one), have their own.
- **The server's log** says so at most once a minute for each thing that failed, with how many more there were: "Answering a request failed: the database didn't answer (and 41 more times in the minute before)", "sweeping the places to talk failed: Redis didn't answer".
- **Why it doesn't answer:** `deploy/slandr doctor` checks every container; `deploy/slandr logs postgres` and `deploy/slandr logs redis` say whether either restarted or ran out of memory or disk. A database that answers but slowly (a disk that's full or failing, a machine short of memory) shows as statements ended at 30 seconds: Health's memory and disk rows show which.
- **A sweep still going when its next turn comes** (the server's regular look at calls, bans, events and the like) is skipped rather than run twice, and the log says so after three turns in a row: "announcing events: a run is still going after 3 more turns came (every 30 s)". Often LiveKit or the database answering slowly; it clears by itself once they answer.

## Permission denied, or a read-only file system

Since 0.10.0 no container runs as root and each one's filesystem is read-only but the folders it writes ([How the containers are locked down](requirements.md#how-the-containers-are-locked-down)). If a log says `Permission denied` or `Read-only file system`:

- **Caddy, after updating with `docker compose` by hand** rather than `deploy/update.sh`: its certificates are still root's, from before. Give them to Caddy's user once, then start it again:

  ```bash
  cd ~/slandr/deploy
  docker compose run --rm --no-deps --user 0 --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --entrypoint chown caddy -R caddy:caddy /data /config
  docker compose up -d caddy
  ```

  `deploy/update.sh` and `deploy/update.sh --no-pull` do this themselves ("Gave /data to Caddy's own user.").
- **A change of your own to `deploy/compose.yml`** that writes somewhere new (a plugin writing beside itself, a folder you mounted): give that place a volume or a `tmpfs` line in its service, rather than taking `read_only` away.
- **A machine whose Docker refuses `sysctls`** (older than 20.10): nginx and Caddy can't open ports 80 and 443 as their own users. Update Docker: Slandr needs 28 or newer ([Updating Docker](requirements.md#updating-docker)).

## Instances sharing one Redis

`deploy/` gives each instance a Redis of its own, so this only matters when several Slandr instances use one Redis server you run. Give each its own database number in `REDIS_URL` (`redis://redis:6379/1`, `redis://redis:6379/2`, and so on), with the Redis's password if it has one (`redis://:password@redis:6379/1`). Since 0.9.21 an instance's restarts and live updates go out on channels named for its database (`slandr:1:`, `slandr:2:`), so one instance saving a sign-in provider no longer restarts the others, and nobody sees another instance's typing or messages arrive. The server nodes of one instance share its database, so they still hear each other, as they must. `REDIS_PREFIX` sets that name yourself, if you need another. Through a Unix socket the number comes from `?db=` (`redis+socket:///run/redis.sock?db=2`); a bare socket path names none, so give each instance its own `REDIS_PREFIX` there.

## Calls

- **"Couldn't connect to voice":** UDP 7882, or your range of ports, and TCP 7881 aren't reaching LiveKit. Open them in the machine's firewall and the provider's, or forward them in your router. Run `deploy/voice.sh check`, and test from outside with **Control panel → Health → Voice from this browser** on a phone on mobile data. `deploy/slandr logs livekit` shows the public address it found once LiveKit logs at info (since 0.9.19 it logs warnings only: set `level: info` under `logging:` in its settings in `deploy/compose.yml`, then `deploy/update.sh --no-pull`).
- **Voice joins, but nobody hears anyone:** the same ports, usually UDP 7882 forwarded to the wrong machine or blocked by a firewall.
- **It works at home but not at school or work:** that network blocks UDP and unusual ports. Turn on [TURN on port 443](voice.md#calls-through-strict-networks-turn-on-port-443).
- **`/livekit` doesn't answer after an update to 0.9.0 or later:** LiveKit listens at the host's address on Docker's bridge (`LIVEKIT_BIND` in `deploy/.env`, usually 172.17.0.1), and a firewall on the machine blocks the containers' way to it unless allowed: `sudo ufw allow proto tcp from <range> to 172.17.0.1 port 7880,7883`, where `<range>` is `LIVEKIT_PROXY_TRUSTED` in `deploy/.env` (from 0.10.0: the range Docker gave Slandr's network, which the rule lets in alone). `deploy/voice.sh check` says which it is, and `deploy/voice.sh on` puts both right.
- **LiveKit won't start, or calls lost their STUN server, after 0.9.19:** another program already holds UDP 3478 (a UniFi Network controller, Nextcloud Talk's own TURN, coturn), where LiveKit's TURN listens since 0.9.19. With `deploy/` the update picks the next free port by itself and writes it as `LIVEKIT_TURN_UDP_PORT` in `deploy/.env`; elsewhere set `LIVEKIT_TURN_UDP_PORT` to a free port (3479, say) yourself: in Coolify's or Dokploy's environment for the app, or in the LiveKit service's settings in CasaOS. `sudo ss -ulpn 'sport = :3478'` says which program holds it. Open the new port in the firewall instead of 3478.
- **Calls stop for everyone at once:** LiveKit may have reached its memory cap. `deploy/voice.sh memory` shows what it uses; raise it on a machine with room.

## Memory

Each container has a ceiling. The six that always run add up to about 3.3 GB (3,328 MB: Postgres 1 GB, the server and the video service 768 MB each, Redis, the backup service and the web container 256 MB each). Caddy adds 256 MB, a tunnel 128 MB, voice (LiveKit) 1 GB, and the video meter 256 MB, each only when it's on: about 4.5 GB with Caddy and voice. Those are ceilings, not what they use: a small instance runs in well under 1 GB. On a 2 GB VPS a swap file is a good safety net. `deploy/slandr doctor` says when a container was stopped for using too much, and which setting its ceiling is: `SERVER_MEMORY` for the server ([below](#the-servers-memory)), `LIVEKIT_MEMORY` for voice (`deploy/voice.sh memory`), `mem_limit` in `deploy/compose.yml` for the others.

## The server's memory

Slandr's server may use 768 MB unless `SERVER_MEMORY` says otherwise (0.10.2). A server that reaches its limit is stopped, and Docker starts it again; **Control panel → Health** warns before that, once the server is over 90% of it.

**Raising it.**

- **With `deploy/`:** set `SERVER_MEMORY=1g` (say) in `deploy/.env`, then run `deploy/update.sh --no-pull`. `deploy/slandr restart` doesn't apply it: that restarts the containers as they were made. Kept in `deploy/.env`, it stays through updates (don't edit `deploy/compose.yml`, which each update replaces). Between no setting and `1g`, what Compose reads differs for the server alone, so the other containers aren't made again.
- **Raised `mem_limit` in `deploy/compose.yml` by hand** (as 0.10.1's Health suggested)? Before updating, run `git checkout deploy/compose.yml` and put `SERVER_MEMORY=<size>` in `deploy/.env`, or the update stops at its checkout, with nothing changed.
- **How to write it:** a whole number with `m` or `g`, 512m at least: `768m`, `1g`, `1536m`, `2g`. `deploy/update.sh`, `deploy/restore.sh`, setup and every script that makes Slandr's containers again (`deploy/voice.sh`, `deploy/tunnel.sh`, `deploy/slandr rotate-secret`, the change of domain on **Control panel → Health**) refuse anything else (`1gb`, `1.5g`, `768`, `64m`, a typo, and a value written with `${…}`, though Compose would read that one) before they stop or start anything, in a sentence that says how to write it, and `deploy/slandr doctor` gives it a ✗. No line, or an empty one, means 768m.
- **On a platform** (Coolify, Dokploy, or anything running `deploy/templates/compose.yml`): set `SERVER_MEMORY` in the app's environment and deploy again. Nothing there checks it before Docker does, so write it the same way.
- **CasaOS** doesn't fill in such settings: its app's file has 768m written in. **umbrelOS's** file reads `SERVER_MEMORY`, but nothing here has been tried for giving an umbrelOS app a setting, so count on 768m there.

**When not to raise it.** A ceiling is only worth raising on a machine with memory to spare. Health's Memory row shows the machine's own memory beside the server's, and `free -m` shows what's available. When the machine itself is short, a higher limit gives the server nothing: the machine runs out instead, and Linux then stops a process of its choosing, Postgres as likely as the server. Add memory or a swap file, or find what else is using it, first. Whatever you add to `SERVER_MEMORY` is added to the ceilings' total [above](#memory).

**What the memory is.**

- **Node's heap,** where the server's own objects live. Node sizes it from the container's limit, so the setting isn't only headroom: its most is 432 MB at `768m`, 560 MB at `1g`, 864 MB at `1536m` and 1,120 MB at `2g` (259 MB at `512m`; measured in 0.10.2's image). Yours says its own:

  ```bash
  docker compose -f deploy/compose.yml exec -T server node -e "console.log(Math.round(require('v8').getHeapStatistics().heap_size_limit / 2 ** 20), 'MB')"
  ```

- **Image work, outside the heap:** avatars, thumbnails, previews and the cards a server draws are resized and encoded by sharp (libvips), several at once, in memory the system's allocator hands out. The allocator (glibc's) keeps a pool, an "arena", for each thread that asks, and what a thread has freed stays in its arena rather than going back to the system: after a burst of image work a server can hold hundreds of megabytes it isn't using.
- **Two defaults in the server's image hold that down (0.10.2).** `MALLOC_ARENA_MAX=2` keeps the allocator to two arenas. `VIPS_CONCURRENCY=1` keeps libvips to one thread per image, which is what every instance ran before: sharp does that by itself only while `MALLOC_ARENA_MAX` isn't set, and with the cap alone it would use every core for each image. Measured for 0.10.2 on one machine (five runs each of 60 rounds of eight images at once, in the image's base): on two cores the process ended at 354 to 359 MB with neither set and at 176 to 209 MB with both; on eight cores, 340 to 345 MB and 203 to 227 MB; with the cap alone on eight cores, 271 to 292 MB. The work took the same time each way. Kept going for 3,000 rounds on two cores (about 13 minutes, one run each), both rose through the first 1,200 rounds and then stood still: at 259 MB with both set, at 414 to 418 MB with neither.
- **Changing either:** they are glibc's and libvips's settings, not Slandr's. With `deploy/`, a line in `deploy/.env` (`MALLOC_ARENA_MAX=4`, say) overrides the image's for the server, at the next `deploy/update.sh --no-pull`. The templates don't pass them on: on a platform they keep the image's values unless the platform lets you set a variable on the server's container itself.

**On slandr.app** (2 cores, 4 GB, one instance, not a controlled test): on 0.10.1 the server stood at 724 of its 768 MiB after three days, with Node's heap limit at 432 MB and the process at 780 MB. With `MALLOC_ARENA_MAX=2` in its `deploy/.env` since 2026-11-26, it stood at 233 MiB four days later, and its peak was 320.

**A Pi without memory limits.** Until a Raspberry Pi's kernel has [memory limits turned on](raspberry-pi.md), Docker ignores every container's limit, the server's too: `SERVER_MEMORY` changes nothing there, and Health shows the server's memory without a limit.

## Running out of room

What fills a disk, in the order it usually happens: files people upload, backups kept on the same disk, data downloads and server archives while they're made, and the database. `df -h` shows how much is left, and **Control panel → Storage** shows what's taking it and cleans up old files ([Storage](../admins/storage.md)).

The server's health check reports the free and total bytes of the fuller disk Slandr writes to, and whether it's under the warning, for a monitor of your own. From 0.10.0 it also asks Postgres (through the server's own connections) and Redis, 2 seconds each, and answers 503 with `"database": false` or `"redis": false` when either doesn't answer, which Docker shows as the server being unhealthy:

```bash
docker compose -f deploy/compose.yml exec -T server node -e "fetch('http://127.0.0.1:3000/health').then((r) => r.text()).then(console.log)"
```

- **Uploads stop before the disk is full.** Under 1 GB free, every upload is refused with "This instance is out of room; its admins have been told." Reading and posting text go on, and Postgres keeps room to run. An import that reaches the floor while it writes files stops and keeps nothing. The warning comes earlier, at 10% of the disk or 2 GB free, whichever is larger: the health check says `low`, and the Control panel tells those who hold Manage storage.
- **Docker's logs are capped.** Each service keeps at most three log files of 10 MB. `LOG_MAX_SIZE` and `LOG_MAX_FILE` in `deploy/.env` change it, and `deploy/update.sh --no-pull` applies a change. Requests aren't in them: the web container keeps those itself, 30 days and 30 MB at most, looked at every minute (above).
- **Backups** are each about the size of the database plus the uploads, and 14 are kept unless the Creator sets fewer in Control panel → Backups. With a [copy off the machine](backups.md#copies-off-the-machine), keeping only a few here loses nothing. A backup won't start without room for one more.
- **Archives waiting for an import** are kept with the uploads for a day at most.
- **Videos waiting their turn** (0.9.19) keep their originals in `uploads/.video/queue` until each is prepared: at most the lesser of 2 GB and a quarter of the free room, or `VIDEO_QUEUE_MAX_BYTES` (in bytes) in `deploy/.env`. Past it, new videos are refused to try again in a moment.

## Videos stay "Preparing"

Since 0.9.19 a video waits its turn after it's sent ([Storage → Videos waiting their turn](../admins/storage.md#videos-waiting-their-turn)), and **Control panel → Health** says how many wait and for how long. One at a time is the default; on a machine with cores to spare, `VIDEO_PREPARES=2` in `deploy/.env` prepares two at once (at most the cores but one), and `deploy/update.sh --no-pull` applies it. `VIDEO_QUEUE_PER_PERSON` (10) is how many of one person's videos may wait at once. A video that can't be prepared says so in its message and isn't kept; the server's log names why (`docker compose logs server`). Videos taken while ffmpeg was missing were refused, not queued, so nothing waits on its return.

## Setup or an update stops

Setup and updates say what stopped them and what to do.

**"Slandr needs Docker 28 or newer"** (from 1.0.0): the Docker on this machine is older, and Slandr's networks for Postgres and Redis and for the tunnel need a setting Docker 27 refuses and Docker 26 ignores. Setup, the update, `get.sh`, `deploy/voice.sh`, `deploy/tunnel.sh` and a restore stop before they change anything, and what was running keeps running (an update from 0.10.2 has made its backup by then, and `get.sh` may have installed git). The message names the command that updates Docker on this machine; [Updating Docker](requirements.md#updating-docker) has the rest. Then run what stopped again. Setup checks the machine before writing anything, so running it again after a fix is safe until `deploy/.env` exists; after that, edit `deploy/.env` and run `deploy/update.sh --no-pull`.

**"Error response from daemon: network … not found"**, or Postgres, Redis and the server left stopped or unhealthy, after a `docker compose` command you ran by hand or after checking out another version by hand: Postgres and Redis's network has another setting in that version's `deploy/compose.yml` than the network Docker has (1.0.0 keeps the machine off it; 0.10.2 and older don't). Docker Compose 2.33 stops there and goes on failing; Compose 2.40 makes the network again by itself, but after 0.10.2's restore (which starts Postgres and Redis on their own first) the server was left unhealthy and the backup service couldn't find Postgres. Slandr's own scripts from 1.0.0 (`deploy/update.sh --no-pull`, an update, a restore, `deploy/voice.sh`, `deploy/tunnel.sh`) make it again before they start anything. A version before 1.0.0 doesn't, so take the project down first, which removes Postgres and Redis's network and never the volumes (if it stops at "is not running", run it again), then start it:

```bash
docker compose -f deploy/compose.yml down
deploy/update.sh --no-pull
```

Going back with a restore, run the restore again after the first line instead of the second.

When Slandr's images don't build, or its containers don't start, setup's last lines say so after Docker's own error. `deploy/.env` is written by then, so setup won't run again: fix what Docker's error names (the build's lines just above it), then start Slandr with `deploy/update.sh --no-pull`. Until it has started, `deploy/slandr doctor` lists every container as never started. For an update that won't start, see [When the new version won't start](updates.md#when-the-new-version-wont-start).

## Locked out

`deploy/slandr reset-link you@example.com` prints a one-time password reset link for any account, the Creator's included. `deploy/slandr setup-code` prints the first-run setup code again, until setup is done. For someone else who can't sign in, see [Helping someone who's locked out](../admins/locked-out.md).

## Asking for help

Ask in [GitHub Discussions](https://github.com/slandrhq/slandr/discussions), in Slandr's repository, where people who run Slandr help each other; a bug goes to [GitHub issues](https://github.com/slandrhq/slandr/issues) ([Getting help](../help.md) says what each is for). The **deployers' server** opens later: when Slandr's release notes name it, setup prints its invite, and Control panel → Health shows it too. Bring the support report (`deploy/slandr report` on the machine, or Health → **Save a support report** in the app, from 0.10.0; read it first), or what `deploy/slandr doctor` said and Health's **Copy for a bug report**.
