# Call limits

Calls are what a Slandr machine spends most of itself on. From 0.9.0, **Control panel → Voice and video** sets what each server's calls may take and what the whole instance may carry, so one busy server can't crowd out the rest.

## The three limits

Each limit counts across all of a server's voice channels together:

- **People in calls**: how many may be in its calls at once.
- **Cameras on**: how many cameras may be on at once.
- **Screen shares**: how many screens may be shared at once. The per-channel setting on the same page (**Screen shares at once, in each channel**) still applies inside it.

The same three limits exist for **the whole instance**, across every server, under **What \<instance\> may carry**.

**A capture device is a screen share** (0.10.2: a capture card or camera shared from **Share**, [Sharing a capture device](../using-slandr/screen-sharing.md#sharing-a-capture-device)). It takes one of the **Screen shares** places and the channel's, it's sent at the **Screen shares** step below, and the server checks it as it checks any screen share: LiveKit is told it's one. Someone's camera in the call is counted apart, as before.

**Calls in direct messages and groups** (0.9.18) belong to no server, so only the instance's limits count them: each person in one is one of the instance's **People in calls**, a camera on one of its **Cameras on**, and a screen share one of its **Screen shares** (with the per-channel setting applying to each conversation as to a channel). Starting or joining one when the instance's calls are full says so; their video and voice quality are the instance's. A call in a conversation is never named in **Call reports**: who talks with whom is nobody's business ([Calls in direct messages and groups](../using-slandr/calls-in-messages.md)).

## What people see

Nobody is surprised by a limit: the call shows what's left before anyone hits it.

- The call view says **"28 of 30 in calls in Workshop"**, and adds the instance's count when the instance is closer to its limit than the server is.
- The **Camera** and **Share** buttons turn off when their places are all in use, and say why on hover: whose limit it is (the server's or the instance's) and what's in use.
- Joining when the server's calls are full says **"Workshop's calls are full right now"**, with the limit; when the instance's are, it says so instead. Both open again by themselves when someone leaves.
- Joining a call at the instance's number of people in one call (below) says **"lounge is full"**: one call on the instance takes so many at most. Its count in the channel list turns red ("60/60").

Channel member limits (a channel's own **Limit how many people can join** setting) still apply within these, and nobody bypasses the capacity limits, not even moderators moving people.

## Defaults

The defaults are a small VPS's (two cores, 4 GB): **30 people, 5 cameras and 3 screen shares** per server, and **150 people, 25 cameras and 15 screen shares** for the whole instance. The small VPS's numbers come from the 0.5.1 load test on slandr.app; video costs bandwidth more than CPU, so a home connection's upload is what runs out first there.

A limit of **0** stops that thing entirely (no cameras, say) for the server or the instance. The highest limit is 10,000.

## A server's own limits

**Control panel → Servers → ⋯ → Call limits…** gives one server its own limits, higher or lower than the defaults. Leave a field blank to take the instance's default. The server's members are told at once, and the change is in the **Audit log** (`instance.server-call-limits`). A server's own staff can't change these.

## Video quality

The same page has two sliders, **Cameras** and **Screen shares**, for how much video calls send: the top resolution, frame rate and bitrate the app publishes at. Each position says what it is and what one viewer costs an hour, since video is what a home's upload and a VPS's monthly transfer pay for. Viewers still get only what their window needs (the app sends video in layers), so turning the slider down costs the sender's quality, not the viewers' smoothness.

| Cameras | Screen shares |
|---|---|
| 360p, 540p, **720p** (the default), 1080p | 360p at 15 fps, 720p at 5, 15 or 30 fps, 1080p at 15, **30** (the default) or 60 fps |

**Servers → ⋯ → Call limits…** gives one server its own steps, higher or lower. A change reaches a call at its next join: someone already in the call is held to the step they joined with, or the new one if it's higher, so lowering a step never takes down a camera that was within it.

**What the server holds video to (0.10.0).** The voice server forwards whatever a sender publishes, so Slandr checks what each camera and screen share says it sends, as LiveKit hands it over: when it's published, and every 5 seconds after. Its size, long side to long side and short to short (a phone held upright counts as a landscape camera), within 8 pixels of the step's; at most three layers, none bigger than the video itself; each layer's bitrate within 10% of the step's; VP8 or H.264. Video is taken only as a camera or a screen, never as a microphone or a share's sound. A camera or share past its step is taken down within a second of its publish (in testing, about 100 ms), or within 5 seconds when its claim changes later. Its place goes back, and the sender is told: "Your camera was turned off. It was sending more than calls here allow (360p)." A second time in the same call within the hour, sound sent as a camera or a screen included, takes them out of the call, and they can't join that call again for a minute. Leaving, dropping or reconnecting in between doesn't start the count over: it's kept for the account and the call for an hour. Calls in DMs and groups are held to the instance's steps the same way.

The app keeps itself within the step: a camera or a screen that hands over more than was asked (a camera's nearest mode, a wide display) is asked again for the step's size before it's sent, and one that can't be made that small stays off and says so. In tests with simulated cameras and screens in Chromium, Firefox and WebKit at every step, an unchanged app's video was never taken down.

**What really goes out: the video meter (0.10.0).** Everything above is the sender's own claim. A hidden listener of
the server's own, the **video meter**, checks what each camera, screen share, microphone and share's sound really sends,
as LiveKit forwards it, in every call where someone could receive it. It counts sizes and bytes and reads picture sizes
from the frames' headers; it never decodes a picture or a sound, and keeps nothing.

**It's off unless you turn it on.** It takes down video sent past the call's limits within seconds, and it costs CPU in
every call it's in (below), so it's recommended for bigger instances that want calls protected against abuse, and
setup says so on machines above a Small VPS. To turn it on, on the machine: `deploy/voice.sh meter on` (and `meter off`
to turn it off again); on a one-click platform, `VIDEO_METER=on` in the app's settings. With it on, setup's camera
places are fewer, to leave it room (below).

- **What it checks.** Each camera and screen, in each of its layers (the meter holds all three, one hidden listener a
  layer), against the step the person joined with: its rate over 2 and 4 seconds, past a margin above what honest apps
  send (measured in Chrome, Firefox and Safari's engine); a flood of tiny packets, which costs the voice server as much
  as a big rate; and a picture past its size. Microphones and a share's sound against the voice step.
- **What it does.** A camera, microphone or share's sound past it is taken down, as a claim past the step is, and the
  person is told. A screen share (`VIDEO_METER_SHARES`, **ceiling** by default) is taken down only past twelve times its
  step, for a picture past its size, or for a flood of tiny packets; between its margin and that it's logged, since
  WebKit (Safari's engine) doesn't hold a share to its rate: a busy screen there sent 1.15 times its step, and a screen
  of per-pixel noise, the worst case, 8.6 times. `watch` logs shares only; `on` holds them to the margin like cameras.
  `VIDEO_METER=watch` logs everything and takes down nothing.
- **Strikes.** A second takedown in the same call within the hour takes the person out of it for a minute; a third, for
  the rest of the hour. Tracks of different kinds taken down within 2 seconds of each other (a camera and a microphone
  found together) are **one incident and one strike**.
- **How fast.** Usually 3 to 6 seconds after the lie begins. A lie that keeps the picture size and arrives without a
  keyframe is caught by its rate alone, within **about 8 seconds**. Measured on a Small VPS: a camera sending 8 or
  20 Mbit/s under a 360p claim was taken down 4.6 s after its publish and taken out of the call at 10.6 s; six at once,
  with the box saturated by them, 6 to 10 s. Until the meter has been in its first call of two or more, it doesn't join a call of
  one (it doesn't yet know the voice server is Slandr's own): a camera alone in its call is checked once a second person
  joins.
- **What it costs.** On Slandr's own LiveKit (`docker/livekit`), nothing on anyone's upload: the meter receives only the
  layers someone else receives (24 calls at once sent the same with it as without). On the server it grows with the
  calls it's in, since it keeps three hidden listeners in each: on a Small VPS (2 vCPUs, 4 GB), about 5 points of its
  CPU and 15 MB in a call of 30 with one camera, and about 29 points and 80 MB in 24 calls with a camera each (the meter
  a third of a core, the rest LiveKit forwarding to it and the server reading its reports), with LiveKit using about 9
  MB more memory for each call it's in. With every camera place of a Small VPS in use at setup's places without it (25
  cameras and 5 screens in five calls of 20), it took a box already at 88% of its CPU to 100%, and video froze 7.7% of
  the time instead of 0.1%. On another Small VPS under the same load, at 83% without the meter, 5 cameras in those
  calls with it (the places `meter on` leaves on a Small VPS) kept the box at 79%. With another LiveKit (elsewhere, LiveKit Cloud) it costs more there
  ([Voice](../self-hosting/voice.md#the-video-meter)).
- **Camera places with it on.** The meter's cost is close to fixed: a quarter to a third of a core in five calls,
  whether 5 cameras were in them or 20. So with it on, `deploy/voice.sh meter on` (and `deploy/voice.sh size` while it's on) takes the same **20 camera
  places** off the whole instance
  on every machine, and one server's calls lose the same share of theirs, at least one each. On a Small VPS that's 1
  camera in one server's calls and 5 on the instance, from 5 and 25, and that was measured: under a Small VPS's busiest
  honest load (five calls of 20 at 720p, each with a 1080p30 screen share, 5 minutes a step), without the meter 25
  cameras sat at 82.4–82.8% of its CPU in three runs; with it, 20 cameras took the box to 95%, 15 to 83% and 91% in two
  runs, 10 to 87% and 86%, and 5 to 79% both times. 5 was the largest step at or under the box's CPU without the meter.
  The meter itself took a quarter to a third of a core in every step (23% with 5 cameras, 32% with 20).
  **Larger machines aren't measured**: their numbers are worked out from the meter's cost on the Small VPS. A Medium
  machine keeps 6 and 30, from 10 and 50; a Large one 16 and 80, from 20 and 100; a Raspberry Pi 1 and 1, from 3 and 15
  (its 15 places are fewer than the meter costs). A larger machine has more calls for the meter to be in, so it may cost
  more there than on the Small VPS. Places a slow upload already holds below what the processor carries lose only what
  takes them under it, since the meter costs the processor, not the upload. Screen-share places stay as they were: the
  five 1080p30 screens were in every step. `deploy/voice.sh meter on` makes the change, in `deploy/.env` and on the
  instance, and `meter off` puts them back; a number an Admin set by hand is left as it is, and the script says what
  fits. **On a one-click platform** there are no scripts to do it: when you turn the meter on there, lower the camera
  places yourself in **Control panel → Voice and video**, and put them back if you turn it off. On a machine the size of a
  Small VPS (2 vCPUs, 4 GB), from the defaults (5 in one server's calls, 25 on the instance) that's **1 and 5**. On a
  larger machine the defaults are already under what it carries with the meter on (a Medium machine 6 and 30, a Large
  one 16 and 80), so leave them; if you raised them, take 20 off the instance's and the same share off one server's (10
  and 50 become 6 and 30), never below those numbers for your machine. With every camera place in use and the
  meter on, a Small VPS saturated.
- **Its tokens.** The meter asks the server for each call's tokens with a secret only the two share
  (`VIDEO_METER_SECRET`). Anyone else in a call with a meter's identity is taken out as they join, each time they try.
- **What it still can't see.** A lower layer can send up to the whole step's rate before it's past it (each layer is
  held to the step, not to its own share). A share between its margin and the ceiling is logged, not taken down. After
  the meter restarts mid-call, a sender that answers no keyframe request at all keeps the meter from starting until it
  sends one, and meanwhile can send the people already watching more at the same picture size.

**With the meter off** (as it is unless turned on), the checks above on what each app claims still apply, and nothing
checks what it really sends: an app changed to claim the step while sending more reaches everyone at whatever it sends,
and costs the machine what it did before the meter, measured on a Small VPS: one camera at 20 Mbit/s to a call of 30 took 78% of its CPU and
640 Mbit/s out; six at 8 Mbit/s took it to 100% and froze every video on it, though voices kept going.

Setup measures the machine's upload (a few seconds of data to Cloudflare's speed test) or asks you for it, and proposes starting values from it; after moving to a bigger machine or a faster connection, `deploy/voice.sh size` measures and proposes again.

## Voice quality

Below the two video sliders is one for **Voices**: how much a microphone sends, from 16 to 96 kbps. Each position says how it sounds and what one listener costs in an hour of talking.

| Voices |
|---|
| 16, 24, 32, **48** (the default, and what calls always sent), 64 or 96 kbps |

A voice is small beside video (a camera at 720p is about 35 voices at 48 kbps) and goes out only while someone talks, so this slider matters at the edges: turn it down for a thin connection, such as a home upload shared with the rest of the house, or up where people play music through a microphone. About as much again is sent as a copy against lost packets, which is what keeps voices whole on a poor connection.

**Servers → ⋯ → Call limits…** gives one server its own step, as with video, and a change reaches a call at its next join. It sets people's microphones; a screen share's sound isn't changed by it. Setting `VOICE_QUALITY` in `deploy/.env` before first-run setup (or with `deploy/voice.sh size`) starts the instance at a step of your choosing; setup's own sizing leaves it at 48.

## People talking at once

A call sends every voice to everyone listening, so its cost grows with the number of people talking times the number listening. On a small VPS (2 vCPUs), one channel of 30 people all talking took 74% of the processor, while 200 people across channels of ten, two talking in each, ran clean. A group of accounts joining one voice channel and all talking at once would slow every call on the instance.

From 0.9.18, **Voice and video → People talking at once in one channel** is the most microphones on at once in any one voice channel, in every server:

- **The number.** `deploy/voice.sh size` proposes half of what the load tests' "one channel, everyone talking" row carried on a machine that size: **15** on a small VPS (2 vCPUs, which carried 30) and on a Raspberry Pi 5 (30 as Slandr ships), **30** on 4 vCPUs (which carried 60), and **60** on 8 cores or more, where no machine was tested and twice the 4-core number is a projection. An instance that was never sized starts at the same proposal, worked out from the machine's cores and memory. Half leaves room for everyone else's calls while one room is at its edge.
- **Lowering it** never cuts off anyone talking now: whoever holds a place keeps it until they stop, and nobody new takes one until the channel is under the new number.
- **Raising it.** An Admin can raise it toward what was tested. At the tested number the field says what it costs (one channel that full can slow every other call while it lasts); past it, the warning is stronger: the test broke up there. The box under the field says what the test carried on a machine this size, marks its row, and says when `deploy/voice.sh size` proposed the number. Saved from the page's bar with the other limits; a lower number reaches the calls running now at once.
- **A channel's own number.** A server can set a lower number for a voice channel in its settings (**Limit how many people talk at once**, 2 to 10), never above yours, and a default for its new voice channels (Server settings → Safety → Spam, raids and new members → Voice). Where the instance's number is under 10, the channel's stepper stops there and says why.
- **Stages** keep their own speakers and have none of this. Calls in direct messages and groups don't either.
- **Moderators** (anyone with **Mute others** in the channel, or its moderators) are never held and take no place.

In a channel at its number, someone who unmutes stays muted and may join a line; when someone stops, the place is kept 15 seconds for the first in line ([Talking in a call](../using-slandr/talking-in-calls.md)).

**What the server enforces.** Talking is an unmuted microphone. While a channel has free places nothing changes for anyone. When its last place is taken, everyone in it without a place (and who isn't a moderator) loses the microphone (and a screen share's sound) from LiveKit's grants, the way a screen share's place works: LiveKit itself refuses their microphone, whatever their page does. **Whoever is held out stays so until they ask for a place**: they unmute (or push to talk's key goes down), and if a place is free it's theirs and the microphone comes back to them alone; the first in line gets it with the place kept for them. A place that frees never gives the microphone back to everyone held out at once: pages scripted to publish the moment they may would talk past the number together, as a load test showed (20 voices heard against 15 for about 3 seconds, before this rule). Someone who joins while anyone is held out joins held out too and asks like them. A microphone LiveKit says went out unmuted is counted against the places before it's accepted: with none free, it's muted in LiveKit at once and taken down.

**How far past the number a call can go.** In a call too big for everyone in it to talk within the voices this machine carried (people × (people − 1) above the budget under **People in one call**: 870 on a small VPS, so from 31 people), nobody without a place holds a microphone grant at all: they ask for a place first, and LiveKit refuses anything else. In a smaller call, people who haven't been held out keep their grant while places are free, and LiveKit sends no event when a microphone already published muted is unmuted; a page that does that without saying so is counted by the next sweep, within about 5 seconds, and held out if there's no place. So a call can pass its number only for one sweep, and only in a call small enough that everyone in it talking stays within what the machine carried. A place held with a microphone LiveKit carries muted for 10 seconds goes back. Grants are put right as someone joins (a token lives ten minutes, and a mute or a full channel may have come since it was made) and checked against LiveKit's listing every few seconds, so a token kept from before, or an update LiveKit didn't take, is corrected within one sweep. Sound sent as a camera or a screen is taken down. A place is taken as someone unmutes, or as LiveKit says their microphone went out unmuted, and given back as they mute (once LiveKit agrees the microphone is muted), leave, drop, unpublish it or are muted by a moderator. Every few seconds each call's microphones are counted from LiveKit's own listing, so a page that unmutes without saying so takes a place, or is stopped when there is none. After a restart the places are rebuilt from the same listing.

`deploy/voice.sh size` writes the number to `deploy/.env` as `CALL_TALKING` (with `CALL_SIZED_CORES`, the cores it was worked out for), and applies it with the rest of the call sizes.

## People in one call

The number of people talking bounds the talkers, not the call: every voice goes to everyone else, so 15 talking to 150 people is 2,235 voices sent, and on a small VPS (2 vCPUs) that call lost a third of its sound while the talking limit held exactly. The same box carried 15 talking to 60 people cleanly (885 voices sent, 77% of the processor) and was saturated at 90 (a load test on a 2-vCPU droplet, 2026-10-21).

From 0.9.18, **Voice and video → People in one call** is the most people in any one voice channel's call, in every server:

- **The number** is worked out from the voices sent that the load tests' "one channel, everyone talking" row carried on a machine that size, **carried × (carried − 1)**: 30 × 29 = **870** on a small VPS and a Raspberry Pi 5, 3,540 on 4 vCPUs, 14,280 projected on 8 cores. With **T** people talking at once (the number above), a call of **P** people sends at most T × (P − 1) voices, so the proposal is **870 ÷ T + 1**, rounded to 5: **60** with 15 talking on 2 vCPUs, **120** with 30 on 4, **240** with 60 on 8. `deploy/voice.sh size` proposes it with the talking number (on a slow upload, each voice sent counts as the voice quality's bitrate plus about 20 kbit/s; when you change the talking number there, the people in one call follow it) and writes it to `deploy/.env` as `CALL_CHANNEL_PEOPLE`. An instance that was never sized works it out from the machine and the talking number now.
- **Changing it** (2 to 2,000) is saved from the page's bar with the other limits. **Use this machine's proposal**, under a number you set (here and under the talking number), goes back to what the machine works out. The box under the field shows the sum for this machine and the biggest call now. When the two numbers together send more voices than were carried (raising the talking number makes each person in a call cost more), the field warns, and says the number that keeps within it. Lowering it takes nobody out of a call: it holds for whoever joins next.
- **Nobody passes it**, moderators included, and a move into a full call is refused: like the server's and the instance's people in calls, it's the machine's. A moderator acts on a call (mute, move out, disconnect, the raid mute) from the channel list without being in it.
- **A channel's own number** (a server's **Limit how many people can join**, 1 to 99) stays under it, and moderators and someone moved there pass that one as before.
- **A stage**'s audience only listens, so its cost is its speakers to everyone else. A stage holds what the two numbers allow in voices sent (talking × (people − 1)) over the people on stage now: with the defaults on 2 vCPUs, a stage of one speaker has room for far more people than a voice channel, one of ten speakers for about 90. Bringing one more on stage, or starting one with many, is refused when it would pass that.
- **Calls in direct messages and groups** aren't counted.

**What the server enforces.** The join token is refused when the call is at its number ("lounge is full: one call on *instance* takes 60 people at most"), and a place is held for 10 seconds for whoever was given a token, so a burst of joins at once can't pass it before anyone arrives (asking again doesn't renew it, someone given two without arriving gets no more, and at most 5 are counted beyond the people in the call, so tokens nobody uses can't keep a call full). When LiveKit says someone new joined a call already at its number (counting the places held for others on their way) (a token kept from before, or the number lowered since), they're taken out at once and their page says the call is full.

## In use now

**Voice and video → In use now** shows what the whole instance and each server with anyone in a call (or limits of its own) take at the moment, refreshed every few seconds. A number in red is at its limit. **Most talking** (0.9.18) is the most people talking in any one channel of the server, against the number that holds there, and the channel. The biggest call now is under **People in one call**.

## What the server enforces

Counts are kept on the server (in Redis) and checked when someone asks to join, turn on a camera or share a screen, the same way a channel's screen-share places have worked since 0.5.0: a camera or share needs a place before LiveKit lets it through. A restart rebuilds the counts from LiveKit's rooms. Since 0.10.0 the video steps are held too: see [What the server holds video to](#video-quality).

Both pages need the **Manage access** instance permission.
