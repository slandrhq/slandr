// Slandr's video meter (0.10.0, K11): a hidden listener of the server's own in each call with anything published,
// which counts what LiveKit forwards to it of each camera, screen and sound (LiveKit forwards whatever a sender
// sends, and tells nobody how much) and reports it to the server, which judges it against the call's steps. It can't
// see what LiveKit drops: padding, retransmissions, a layer nobody asks for, or ingress junk never forwarded.
//
// It holds no LiveKit key. It holds VIDEO_METER_SECRET, and every 2 s asks the server (POST /api/voice/meter, signed)
// which calls to be in; the server answers with a subscribe-only, hidden, one-room, ten-minute token for each. It never
// decodes a picture or a sound, keeps no payload, writes nothing to disk, and logs call ids, never a name.
//
//	meter              run as the service (settings from the environment: see service.go)
//	meter look …       measure one room by hand (look.go)
//	meter version
package main

import (
	"fmt"
	"os"
)

var version = "dev"

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "look":
			look(os.Args[2:])
			return
		case "version":
			fmt.Println(version)
			return
		}
		fmt.Fprintln(os.Stderr, "meter: run with no arguments as the service, or `meter look …` to measure one room")
		os.Exit(2)
	}
	os.Exit(serve())
}
