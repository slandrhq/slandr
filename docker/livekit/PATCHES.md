# Slandr's LiveKit: what differs from LiveKit's own

This image is [LiveKit](https://github.com/livekit/livekit) v1.13.11 (tag `v1.13.11`, commit
`385aa40f9292fe1db8caad87301e4b285b7c198a`), Apache-2.0, built from its published source with one change:
`meter.patch`, made by Slandr (0.10.0). LiveKit's `LICENSE` and `NOTICE` are beside this file in the image
(`/usr/share/doc/livekit-server/`). Everything else is LiveKit's own.

## The change: Slandr's video meter's listeners
Slandr's video meter (`apps/meter`) is a hidden listener in each call that measures what each camera, screen and sound
really sends. It holds every layer of every video track (high, medium and low), one listener a layer, so a sender that
lies in any layer is seen. On LiveKit as it ships, a listener holding a layer makes the sender send that layer
(dynacast), so every camera in a watched call would send every layer, and a listener asks the sender for keyframes,
which a sender can notice. The change does three things, and only for the meter's listeners:

1. **Out of dynacast** (`pkg/rtc/mediatracksubscriptions.go`): a meter listener's subscriptions never tell LiveKit which
   layers to have a sender send. It receives the layers other people receive, and nothing more.
2. **No keyframe requests of its own** (`pkg/sfu/downtrack.go`, `pkg/rtc/subscribedtrack.go`): a meter listener starts
   and switches layers on keyframes someone else causes. The one exception: while it hasn't started on a layer, in its
   first 30 s, it may ask once every 10 s (at most three times). That keeps a meter that joins a call already running
   (a restart) from being blind until someone else causes a keyframe.
3. **A capability the meter reads** (`pkg/service/roommanager.go`): every join's server information says
   `slandr-meter-listener/1` (`debug_info`). The meter tells Slandr's server which LiveKit it found. With any other
   LiveKit, Slandr sends the meter only to calls with two people or more.

### Who counts as the meter
A participant whose token has all of: the `hidden` grant, no publishing, an identity starting `slandr-meter-`, and the
token attribute `slandr.meter=1`. Only Slandr's server mints such a token, and only for the meter (`POST /api/voice/meter`,
signed with the meter's secret). Someone who somehow had one would only receive less: the layers others already
receive, with no keyframe requests of their own.

### Why a sender can't use the exception
The meter's capped keyframe requests come only in the first 30 s of a listener's subscription, and only until it
starts. From then on it holds every layer anyone receives, from the same keyframes they start on, without pause. A
sender that sees them learns only that the meter has arrived, and the meter is always there: there is no later moment
when a layer someone receives goes unwatched. What remains: after a meter restart, a sender that answers no keyframe
request at all keeps the meter from starting until it sends one, and meanwhile can send the people already watching
more than it should at the same picture size (a new picture size needs a keyframe). Anyone who joins or switches
layers needs a keyframe too, and the first one starts the meter.

## Moving LiveKit
`docker/livekit/repatch.sh vX.Y.Z` fetches a release, applies `meter.patch`, builds it and moves `go.mod` and `go.sum`;
it stops loudly if the patch doesn't apply. Then build the image and run its test (`apps/meter`, `TestSlandrLiveKit`,
CI's livekit job), which proves the change: a meter in a call makes no camera send a layer for it alone, and asks for
no keyframe.
