// The LiveKit source Slandr's LiveKit image builds (docker/livekit/Dockerfile): the module only names it, and go.sum
// holds Go's checksum database's record of it, so the build stops if the source isn't exactly that release.
// LiveKit v1.13.11 is tag v1.13.11 of github.com/livekit/livekit-server, commit 385aa40f9292fe1db8caad87301e4b285b7c198a.
module slandr.app/livekit-source

go 1.26

require github.com/livekit/livekit-server v1.13.11
