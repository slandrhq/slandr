// The meter's look (k11a's tool, kept for measuring by hand): joins one room with the token in METER_TOKEN (or
// -token-file), subscribes to the tracks published there and prints, for each track every two seconds, what it really
// received, as JSON lines (identities, never a name).
//
//	meter look -url ws://127.0.0.1:7880 [-quality high|medium|low] [-cycle 8s] [-tracks TR_a,TR_b] [-seconds 30] [-log warn]
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/livekit/protocol/livekit"
	protoLogger "github.com/livekit/protocol/logger"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"

	"slandr.app/meter/measure"
)

var qualities = map[string]livekit.VideoQuality{"high": livekit.VideoQuality_HIGH, "medium": livekit.VideoQuality_MEDIUM, "low": livekit.VideoQuality_LOW}
var cycleOrder = []string{"high", "medium", "low"}

// The codecs calls carry (deploy's room.enabled_codecs): Opus and RED, so a microphone's redundancy reaches the meter
// as it reaches a browser; VP8 and H.264
var codecs = []livekit.Codec{
	{Mime: "audio/red"}, {Mime: "audio/opus"}, {Mime: "video/VP8"},
	{Mime: "video/H264", FmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"},
	{Mime: "video/H264", FmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032"},
}

type out struct {
	mu  sync.Mutex
	enc *json.Encoder
}

func (o *out) line(v any) {
	o.mu.Lock()
	defer o.mu.Unlock()
	_ = o.enc.Encode(v)
}

type windowLine struct {
	Ev      string  `json:"ev"`
	Start   int64   `json:"start"`
	End     int64   `json:"t"`
	Track   string  `json:"track"`
	Who     string  `json:"who"`
	Source  string  `json:"src"`
	Mime    string  `json:"mime"`
	Quality string  `json:"q,omitempty"`
	Settled bool    `json:"settled"`
	Payload int64   `json:"payload"`
	Header  int64   `json:"header"`
	Padding int64   `json:"padding"`
	RTX     int64   `json:"rtx"`
	Packets int64   `json:"pkts"`
	Frames  int64   `json:"frames"`
	Keys    int64   `json:"keys"`
	Width   int     `json:"w"`
	Height  int     `json:"h"`
	Sizes   int     `json:"sizes"`
	Kbps    float64 `json:"kbps"`
}

func look(args []string) {
	flag := flag.NewFlagSet("look", flag.ExitOnError)
	url := flag.String("url", os.Getenv("METER_LIVEKIT_URL"), "LiveKit's signalling address (default METER_LIVEKIT_URL; required)")
	tokenFile := flag.String("token-file", "", "a file holding the token (else METER_TOKEN)")
	quality := flag.String("quality", "high", "the layer to ask for: high, medium or low")
	cycle := flag.Duration("cycle", 0, "ask for each layer in turn (high, medium, low), this long each")
	tracks := flag.String("tracks", "", "only these track ids (comma-separated); else every track")
	seconds := flag.Int("seconds", 0, "leave after this many seconds (0: until stopped)")
	window := flag.Duration("window", 2*time.Second, "the length of a window")
	logLevel := flag.String("log", "warn", "LiveKit's SDK and pion's log level, to stderr: debug, info, warn or error")
	_ = flag.Parse(args)
	if *url == "" {
		fmt.Fprintln(os.Stderr, "meter look: -url is required (or set METER_LIVEKIT_URL)")
		os.Exit(2)
	}
	if l, err := protoLogger.NewZapLogger(&protoLogger.Config{Level: *logLevel}); err == nil {
		lksdk.SetLogger(l)
	}

	token := os.Getenv("METER_TOKEN")
	if *tokenFile != "" {
		b, err := os.ReadFile(*tokenFile)
		if err != nil {
			fmt.Fprintln(os.Stderr, "meter: can't read the token file:", err)
			os.Exit(2)
		}
		token = strings.TrimSpace(string(b))
	}
	if token == "" {
		fmt.Fprintln(os.Stderr, "meter: no token (METER_TOKEN or -token-file)")
		os.Exit(2)
	}
	if _, ok := qualities[*quality]; !ok {
		fmt.Fprintln(os.Stderr, "meter: -quality is high, medium or low")
		os.Exit(2)
	}
	only := map[string]bool{}
	for _, t := range strings.Split(*tracks, ",") {
		if t = strings.TrimSpace(t); t != "" {
			only[t] = true
		}
	}
	o := &out{enc: json.NewEncoder(os.Stdout)}
	done := make(chan struct{})
	var closing atomic.Bool
	var wg sync.WaitGroup

	cb := lksdk.NewRoomCallback()
	cb.OnTrackPublished = func(pub *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
		if len(only) > 0 && !only[pub.SID()] {
			return
		}
		o.line(map[string]any{"ev": "published", "t": time.Now().UnixMilli(), "track": pub.SID(), "who": rp.Identity(), "src": pub.Source().String(), "mime": pub.MimeType()})
		if err := pub.SetSubscribed(true); err != nil {
			o.line(map[string]any{"ev": "error", "track": pub.SID(), "err": err.Error()})
		}
	}
	cb.OnTrackUnpublished = func(pub *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
		o.line(map[string]any{"ev": "unpublished", "t": time.Now().UnixMilli(), "track": pub.SID(), "who": rp.Identity()})
	}
	cb.OnTrackSubscribed = func(track *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
		mime := track.Codec().MimeType
		codec := measure.CodecOf(mime)
		var label atomic.Value
		label.Store("")
		var settledAt atomic.Int64 // the window must start after the last layer change
		var cut atomic.Int64       // a layer change, for the reader to cut its window at
		if codec.Video() {
			q := *quality
			label.Store(q)
			_ = pub.SetVideoQuality(qualities[q])
			settledAt.Store(time.Now().UnixMilli())
			if *cycle > 0 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					t := time.NewTicker(*cycle)
					defer t.Stop()
					for i := 1; ; i++ {
						select {
						case <-done:
							return
						case <-t.C:
							q := cycleOrder[i%len(cycleOrder)]
							now := time.Now().UnixMilli()
							cut.Store(now)
							label.Store(q)
							settledAt.Store(now)
							_ = pub.SetVideoQuality(qualities[q])
							o.line(map[string]any{"ev": "quality", "t": time.Now().UnixMilli(), "track": pub.SID(), "q": q})
						}
					}
				}()
			}
		}
		o.line(map[string]any{"ev": "subscribed", "t": time.Now().UnixMilli(), "track": pub.SID(), "who": rp.Identity(), "src": pub.Source().String(), "mime": mime, "rtx": track.HasRTX()})
		src := pub.Source().String()
		who := rp.Identity()
		// A window's layer is the one asked for when it opened (windows are cut at each change)
		winLabel := label.Load().(string)
		// The first keyframe after a layer change says the layer has arrived
		var keyAfterChange atomic.Bool
		var lastChange atomic.Int64
		c := measure.NewCounter(codec, *window, func(w measure.Window) {
			change := settledAt.Load()
			if change != lastChange.Load() {
				lastChange.Store(change)
				keyAfterChange.Store(false)
			}
			settled := !codec.Video() || keyAfterChange.Load() && w.Start.UnixMilli() >= change
			if codec.Video() && w.Keyframes > 0 && w.Start.UnixMilli() >= change {
				keyAfterChange.Store(true)
			}
			d := w.End.Sub(w.Start).Seconds()
			o.line(windowLine{Ev: "w", Start: w.Start.UnixMilli(), End: w.End.UnixMilli(), Track: pub.SID(), Who: who, Source: src, Mime: mime,
				Quality: winLabel, Settled: settled, Payload: w.Payload, Header: w.Header, Padding: w.Padding, RTX: w.RTX,
				Packets: w.Packets, Frames: w.Frames, Keys: w.Keyframes, Width: w.Width, Height: w.Height, Sizes: w.Sizes,
				Kbps: float64(int64(float64(w.Payload)*8/d/100)) / 10})
		})
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				p, attrs, err := track.ReadRTP()
				if err != nil {
					if !closing.Load() {
						o.line(map[string]any{"ev": "ended", "t": time.Now().UnixMilli(), "track": pub.SID(), "why": err.Error()})
					}
					return
				}
				rtx := attrs != nil && attrs.Get(webrtc.AttributeRtxSsrc) != nil
				if at := cut.Swap(0); at != 0 {
					c.Cut(time.UnixMilli(at))
					winLabel = label.Load().(string)
				}
				c.Observe(time.Now(), p, rtx)
			}
		}()
	}
	cb.OnDisconnected = func() {
		if !closing.Load() {
			o.line(map[string]any{"ev": "disconnected", "t": time.Now().UnixMilli()})
		}
	}

	room, err := lksdk.ConnectToRoomWithToken(*url, token, cb, lksdk.WithAutoSubscribe(false), lksdk.WithCodecs(codecs))
	if err != nil {
		fmt.Fprintln(os.Stderr, "meter: can't join:", err)
		os.Exit(1)
	}
	o.line(map[string]any{"ev": "joined", "t": time.Now().UnixMilli(), "room": room.Name()})

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	var timeout <-chan time.Time
	if *seconds > 0 {
		timeout = time.After(time.Duration(*seconds) * time.Second)
	}
	select {
	case <-sig:
	case <-timeout:
	}
	closing.Store(true)
	close(done)
	room.Disconnect()
	o.line(map[string]any{"ev": "left", "t": time.Now().UnixMilli()})
}
