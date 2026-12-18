# Calls over a bad network: the test harness

A second LiveKit whose network can be made worse on purpose, for testing calls
under loss, delay, a capped upload, a cut, and restarts (0.9.16). It runs
beside the development LiveKit, API and Vite and changes none of them.

- `compose.yml`: LiveKit (the same image and version as development) in its
  own Docker networks, and `net`, a small container with `tc` that holds the
  network namespace LiveKit joins. Restarting LiveKit keeps the network and
  whatever impairment is on it.
  - `calls` (172.31.77.0/24) is the browsers' side: signalling and media,
    the side that gets impaired. LiveKit offers browsers only this address.
  - `ctl` (172.31.78.0/24) is the API's side: LiveKit's API and its webhooks.
    Never impaired, as on a real host where the two share a machine.
- `impair.sh`: the impairment, both directions (what LiveKit receives goes
  through an `ifb` device so it can be held too). Add `--ports` with one
  browser's ports to touch only that person's call.
- `harness.mjs`: starts the containers, a second API pointed at this LiveKit,
  and a proxy that serves the app; the suites use it. Also the browsers' side:
  fake media for each engine, and each browser's own call statistics.

The suites that use it are local, like the other browser suites:
`apps/server/test/integration/browser-calls-net.test.mjs` (loss, delay and a
capped upload, measured from `getStats`) and `browser-calls-reconnect.test.mjs`
(cuts, restarts, offline, a frozen page, an expired token).

## Running a suite

Needs Docker, the development Postgres and Redis (`docker compose up -d`),
Vite on 5173 (`pnpm dev:client`), and the development API on 3000, which the
suites make their accounts and servers through. Their calls go only to the
test LiveKit; the development LiveKit can be running or not.

The second API needs a Redis database of its own (it keeps who is in which call there): `CALLS_REDIS_DB` on the
development Redis (1 in `.env.example`, read from `.env` or the environment), or `CALLS_REDIS_URL` for a Redis
elsewhere. Without either, or with the API under test's own database, the harness stops before it starts anything
(0.10.0; it used database 1 whatever the setup). The app is taken from `APP_URL` (5173 unless set), and where
that Vite was given an API of its own (`VITE_API_URL`, as a lane's is), the proxy sends the app's requests here instead.

```sh
cd apps/server/test/integration
TMPDIR=~/.cn node browser-calls-net.test.mjs          # Chromium and Firefox
BROWSERS=firefox ONLY=loss10 node browser-calls-net.test.mjs
TMPDIR=~/.cn node browser-calls-reconnect.test.mjs
```

A suite starts everything and stops it again (`KEEP_CALLS=1` leaves the
containers up for the next run). `TMPDIR` must be short: tsx makes a socket
there, and a socket's path can't be longer than about 100 characters.

## By hand

```sh
cd apps/server/test/calls
set -a; . ../../../../.env; set +a          # LiveKit's key and secret
docker compose up -d --build --wait

# A second API on 3990, pointed at this LiveKit (its own Redis database, so its
# voice state never touches the development API's), as harness.mjs starts it:
cd ../..
PORT=3990 CLIENT_URL=http://localhost:5190 LIVEKIT_HOST=http://172.31.78.10:7880 \
  REDIS_URL=redis://localhost:6379/1 npx tsx src/app.ts
```

The app then needs the proxy on 5190 (in `harness.mjs`: the API and
`/livekit` to these, the rest to Vite), so the browser's calls reach this
LiveKit. `LIVEKIT_TOKEN_TTL=20` on the API gives short tokens, for a call
outliving its token.

```sh
./impair.sh loss 5               # 5% lost each way
./impair.sh delay 200 30         # 200 ms more each way, give or take 30 ms
./impair.sh upload 300kbit       # what LiveKit receives, capped
./impair.sh loss 10 --ports 50211,50212   # only one browser's call
./impair.sh cut                  # nothing gets through
./impair.sh clear
./impair.sh show
docker compose down              # stop it
```

Each figure is applied each way, so 5% loss loses about 5% on the way to
LiveKit and 5% on the way back, and 200 ms of delay adds about 400 ms to the
round trip. Jitter comes from netem, which reorders packets when the jitter
is larger than the gap between them, as a real network seldom does.

## Trying LiveKit's own settings

Two variables change the test LiveKit, and nothing else:

- `LIVEKIT_TAG` runs another LiveKit image (development and deploy pin v1.13.11, by digest; a tag given here is taken as it is).
- `LIVEKIT_CC` sets its congestion control (`rtc.congestion_control`), as one
  line of YAML's flow style. Unset, it's LiveKit's own default.

```sh
cd apps/server/test/integration
LIVEKIT_TAG=v1.13.10 TMPDIR=~/.cn node browser-calls-net.test.mjs
LIVEKIT_CC='enabled: true, use_send_side_bwe: true' TMPDIR=~/.cn node browser-calls-net.test.mjs
```

A suite (or `docker compose up`) with a different value recreates the
LiveKit container with it.

What it found (0.9.16): with LiveKit's default congestion control, once a
person's link has had 100–300 ms of delay or a capped upload, the camera they
receive stays at its base temporal layer (half its frames a second: 720p at
10 fps with two people, 360p at 10 with three) for minutes after the network
is clean again, while what they send recovers in seconds. LiveKit's default
estimate of that person's downlink comes from the receiving browser (its
probes keep "finalizing" without raising it). With
`use_send_side_bwe: true` (LiveKit's own estimate, from transport-wide
feedback) the received camera stays at or returns to 20 fps: the
bad-network suite went from 43 passed and 5 failed (every one the half-rate
video) to 48 of 48 in Chromium, and 48 of 48 in Firefox, the same evening.

## The long call

`long-call.mjs` keeps one call up for hours and watches it every minute for
anything that grows without bound: fake people (browsers with a fake tone, one
of them on camera by default) and one real browser in the app, the one
measured. It runs against the development stack (the app from Vite, the API
on 3000 and its LiveKit container), not the test LiveKit above.

```sh
cd apps/server/test/calls
node long-call.mjs                                   # four hours, three fake people
HOURS=1 PEOPLE=5 CAMERAS=2 OUT=~/long-call node long-call.mjs
```

Each minute it writes a row of `long-call.csv`: the measured browser's
JavaScript heap (after a garbage collection), DOM nodes and event listeners;
LiveKit's memory (`docker stats` of `LIVEKIT_CONTAINER`; unless set, the
container Docker Compose runs as its `livekit` service, which it names
`<folder>-livekit-1` after the clone's folder); the API's resident memory (the process listening on its port);
the events the app's socket received; the presence list's size and the
measured person's sockets (Redis); who the API and LiveKit say is in the call;
and the audio packets the browser received, which must keep rising. At the
end (or on Ctrl+C) `summary.md` and `summary.json` give each one's first and
last value and its growth per hour, a least-squares line through the samples
after the first few minutes. Run it before a release that touches calls, with
nothing else changing the API or the app meanwhile (a watcher restarting the
API, or Vite reloading the page, shows in the numbers). Its accounts start
with `it-long-` and are removed at the end.
