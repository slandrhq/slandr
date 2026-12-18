package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

// TestSlandrLiveKit proves Slandr's LiveKit image (docker/livekit, meter.patch) against a running LiveKit: a meter in a
// call makes no camera send a layer for it alone, asks for no keyframe of its own once it has started, and still
// receives the layers others receive; and LiveKit says it is Slandr's. CI's livekit job runs it against the image it
// built; against LiveKit as it ships it fails, which is the point. Skipped unless SLANDR_LIVEKIT_URL (ws://…),
// SLANDR_LIVEKIT_KEY and SLANDR_LIVEKIT_SECRET name one.
//
// The sender is the Go SDK's simulcast publisher, which honours dynacast (a layer no one asks for isn't sent) and,
// like a browser, sends a keyframe only at its start and when asked.
func TestSlandrLiveKit(t *testing.T) {
	url, key, secret := os.Getenv("SLANDR_LIVEKIT_URL"), os.Getenv("SLANDR_LIVEKIT_KEY"), os.Getenv("SLANDR_LIVEKIT_SECRET")
	if url == "" || key == "" || secret == "" {
		t.Skip("no LiveKit named (SLANDR_LIVEKIT_URL, SLANDR_LIVEKIT_KEY, SLANDR_LIVEKIT_SECRET)")
	}
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	room := "slandr-livekit-test-" + hex.EncodeToString(b)
	token := func(identity string, grant *auth.VideoGrant, attrs map[string]string) string {
		grant.Room, grant.RoomJoin = room, true
		at := auth.NewAccessToken(key, secret).SetIdentity(identity).SetValidFor(5 * time.Minute).SetVideoGrant(grant)
		if attrs != nil {
			at.SetAttributes(attrs)
		}
		s, err := at.ToJWT()
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	yes, no := true, false
	connect := func(tok string) *lksdk.Room {
		cb := lksdk.NewRoomCallback()
		r, err := lksdk.ConnectToRoomWithToken(url, tok, cb, lksdk.WithAutoSubscribe(false))
		if err != nil {
			t.Fatal("connect:", err)
		}
		t.Cleanup(r.Disconnect)
		return r
	}

	// The sender: three layers, keyframes at the start and when asked; the keyframe requests it gets, by when
	sender := connect(token("sender", &auth.VideoGrant{CanPublish: &yes, CanSubscribe: &no}, nil))
	type layer struct {
		q      livekit.VideoQuality
		w, h   int
		kbps   int
		asked  atomic.Bool
		track  *lksdk.LocalTrack
		frames int
	}
	layers := []*layer{{q: livekit.VideoQuality_LOW, w: 320, h: 180, kbps: 150}, {q: livekit.VideoQuality_MEDIUM, w: 640, h: 360, kbps: 250}, {q: livekit.VideoQuality_HIGH, w: 1280, h: 720, kbps: 400}}
	var plisMu sync.Mutex
	var plis []time.Time
	tracks := []*lksdk.LocalTrack{}
	for _, l := range layers {
		l := l
		tr, err := lksdk.NewLocalTrack(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000},
			lksdk.WithSimulcast("camera", &livekit.VideoLayer{Quality: l.q, Width: uint32(l.w), Height: uint32(l.h)}),
			lksdk.WithRTCPHandler(func(p rtcp.Packet) {
				switch p.(type) {
				case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
					l.asked.Store(true)
					plisMu.Lock()
					plis = append(plis, time.Now())
					plisMu.Unlock()
				}
			}))
		if err != nil {
			t.Fatal(err)
		}
		l.track = tr
		tracks = append(tracks, tr)
	}
	if _, err := sender.LocalParticipant.PublishSimulcastTrack(tracks, &lksdk.TrackPublicationOptions{Name: "camera", Source: livekit.TrackSource_CAMERA, VideoWidth: 1280, VideoHeight: 720}); err != nil {
		t.Fatal("publish:", err)
	}
	// Written through the SDK's sample loop, which leaves out a layer dynacast has turned off
	for _, l := range layers {
		l := l
		if err := l.track.StartWrite(&testLayer{next: func() media.Sample {
			key := l.frames == 0 || l.asked.Swap(false)
			l.frames++
			return media.Sample{Data: testFrame(l.kbps*1000/8/30, l.w, l.h, key), Duration: time.Second / 30}
		}}, nil); err != nil {
			t.Fatal("write:", err)
		}
	}
	pliCount := func(from, to time.Time) int {
		plisMu.Lock()
		defer plisMu.Unlock()
		n := 0
		for _, p := range plis {
			if !p.Before(from) && p.Before(to) {
				n++
			}
		}
		return n
	}

	// The meter: three listeners, as apps/meter's service holds them, each with the meter's token (hidden, no publishing,
	// a slandr-meter- identity, the slandr.meter attribute), counting what each receives
	type listener struct {
		bytes atomic.Int64
	}
	var meter []*listener
	for i, q := range []livekit.VideoQuality{livekit.VideoQuality_HIGH, livekit.VideoQuality_MEDIUM, livekit.VideoQuality_LOW} {
		l := &listener{}
		meter = append(meter, l)
		cb := lksdk.NewRoomCallback()
		q := q
		cb.OnTrackPublished = func(pub *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
			_ = pub.SetVideoQuality(q)
			_ = pub.SetSubscribed(true)
		}
		cb.OnTrackSubscribed = func(tr *webrtc.TrackRemote, _ *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
			go func() {
				for {
					p, _, err := tr.ReadRTP()
					if err != nil {
						return
					}
					l.bytes.Add(int64(len(p.Payload)))
				}
			}()
		}
		r, err := lksdk.ConnectToRoomWithToken(url, token("slandr-meter-test"+string(rune('a'+i)), &auth.VideoGrant{Hidden: true, CanSubscribe: &yes, CanPublish: &no, CanPublishData: &no},
			map[string]string{"slandr.meter": "1"}), cb, lksdk.WithAutoSubscribe(false))
		if err != nil {
			t.Fatal("meter connect:", err)
		}
		t.Cleanup(r.Disconnect)
		if i == 0 && !strings.Contains(r.ServerInfo().GetDebugInfo(), slandrLiveKit) {
			t.Errorf("LiveKit doesn't say it's Slandr's (debug_info %q): the meter would take it for another", r.ServerInfo().GetDebugInfo())
		}
		for _, rp := range r.GetRemoteParticipants() {
			for _, p := range rp.TrackPublications() {
				if pub, ok := p.(*lksdk.RemoteTrackPublication); ok {
					cb.OnTrackPublished(pub, rp)
				}
			}
		}
	}
	total := func() (n int64) {
		for _, l := range meter {
			n += l.bytes.Load()
		}
		return
	}

	// 1. Nobody else in the call: past dynacast's pause (5 s) and the meter's capped keyframe requests as it joins (its
	// first 30 s), the camera sends nothing for the meter alone, and nothing asks it for a keyframe
	time.Sleep(32 * time.Second)
	from, before := time.Now(), total()
	time.Sleep(5 * time.Second)
	if got := total() - before; got > 4000 {
		t.Errorf("with only the meter watching, it received %d bytes in 5 s: the camera sends a layer for the meter alone", got)
	}
	if n := pliCount(from, time.Now()); n > 0 {
		t.Errorf("with only the meter watching, the camera was asked for %d keyframes in 5 s", n)
	}

	// 2. Someone watching on the low layer: the meter receives that layer (the top listener the low layer, the best
	// one sent), the camera sends only it, and once the viewer has started, no keyframe is asked for
	viewer := connect(token("viewer", &auth.VideoGrant{CanPublish: &no, CanSubscribe: &yes}, nil))
	for _, rp := range viewer.GetRemoteParticipants() {
		for _, p := range rp.TrackPublications() {
			if pub, ok := p.(*lksdk.RemoteTrackPublication); ok {
				_ = pub.SetVideoQuality(livekit.VideoQuality_LOW)
				_ = pub.SetSubscribed(true)
			}
		}
	}
	time.Sleep(8 * time.Second)
	from = time.Now()
	top := meter[0].bytes.Load()
	low := meter[2].bytes.Load()
	time.Sleep(5 * time.Second)
	topKbps := float64(meter[0].bytes.Load()-top) * 8 / 5 / 1000
	lowKbps := float64(meter[2].bytes.Load()-low) * 8 / 5 / 1000
	if lowKbps < 60 {
		t.Errorf("the meter's low listener received %.0f kbit/s of the layer someone watches: it isn't watching it", lowKbps)
	}
	if topKbps > 220 {
		t.Errorf("the meter's top listener received %.0f kbit/s, more than the low layer sends: the camera sends its top layer for the meter", topKbps)
	}
	if n := pliCount(from, time.Now()); n > 0 {
		t.Errorf("once everyone had started, the camera was asked for %d keyframes in 5 s", n)
	}
	t.Logf("meter alone: %d bytes; with a low viewer: top listener %.0f kbit/s, low listener %.0f kbit/s", total()-before, topKbps, lowKbps)
}

// testLayer: one simulcast layer's frames, for the SDK's sample loop
type testLayer struct{ next func() media.Sample }

func (p *testLayer) NextSample(context.Context) (media.Sample, error) { return p.next(), nil }
func (p *testLayer) OnBind() error                                    { return nil }
func (p *testLayer) OnUnbind() error                                  { return nil }
func (p *testLayer) Close() error                                     { return nil }

// testFrame: a VP8-shaped frame of n bytes (a keyframe's header says its size), random otherwise
func testFrame(n, w, h int, key bool) []byte {
	if n < 20 {
		n = 20
	}
	f := make([]byte, n)
	_, _ = rand.Read(f)
	if key {
		tag := uint32(n-10) << 5
		f[0], f[1], f[2] = byte(tag), byte(tag>>8), byte(tag>>16)
		copy(f[3:], []byte{0x9d, 0x01, 0x2a, byte(w), byte(w >> 8), byte(h), byte(h >> 8)})
	} else {
		f[0] |= 1
	}
	return f
}
