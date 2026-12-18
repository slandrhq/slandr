package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"

	"slandr.app/meter/measure"
)

// The service's settings, from the environment:
//
//	METER_API               where the server is (default http://server:3000)
//	VIDEO_METER_SECRET      the secret it signs its requests with (the server's own; at least 32 characters)
//	VIDEO_METER_SECRET_FILE …or a file holding it (CasaOS's secrets folder), read when VIDEO_METER_SECRET is unset
//	METER_LIVEKIT_URL       LiveKit's signalling, as the meter reaches it (ws://…)
//	VIDEO_METER_LOOK_EVERY  reserved (the meter no longer takes turns; kept so setting it isn't an error): 5s to 10m
//	METER_LOG               its log level: debug, info, warn (default) or error. Info names each call joined and left
type settings struct {
	api, secret, livekit string
	lookEvery            time.Duration
	logLevel             string
}

// How it watches (0.10.0, K11, fix 1: it stays subscribed always): it subscribes to every layer of every
// video track (one hidden listener a layer, fix 2) and every sound track for as long as it's published, without pause.
// It takes no turns, so a sender sees no keyframe request after the ones its first subscriptions need, and can't tell
// a look is coming (round 1, B2).
const (
	askEvery   = 2 * time.Second
	windowLen  = 2 * time.Second
	askTimeout = 5 * time.Second
	maxReports = 5000
	// A window shorter than this (its last moment, when a track ends) says too little to judge
	minWindow = 500 * time.Millisecond
)

// readFile reads VIDEO_METER_SECRET_FILE (a variable, for the tests)
var readFile = os.ReadFile

// errOff: the server answers 404, its meter off
var errOff = errors.New("the server has the meter off")

func settingsFromEnv(getenv func(string) string) (settings, error) {
	s := settings{api: strings.TrimRight(getenv("METER_API"), "/"), secret: getenv("VIDEO_METER_SECRET"), livekit: getenv("METER_LIVEKIT_URL"), lookEvery: 20 * time.Second, logLevel: getenv("METER_LOG")}
	if f := getenv("VIDEO_METER_SECRET_FILE"); s.secret == "" && f != "" {
		b, err := readFile(f)
		if err != nil {
			return s, fmt.Errorf("VIDEO_METER_SECRET_FILE: %w", err)
		}
		s.secret = strings.TrimSpace(string(b))
	}
	if s.api == "" {
		s.api = "http://server:3000"
	}
	if len(s.secret) < 32 {
		return s, errors.New("VIDEO_METER_SECRET is unset or shorter than 32 characters")
	}
	if !strings.HasPrefix(s.livekit, "ws://") && !strings.HasPrefix(s.livekit, "wss://") {
		return s, errors.New("METER_LIVEKIT_URL must be LiveKit's signalling, ws:// or wss://")
	}
	if v := getenv("VIDEO_METER_LOOK_EVERY"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil {
			if n, err2 := strconv.Atoi(v); err2 == nil {
				d, err = time.Duration(n)*time.Second, nil
			}
		}
		if err != nil || d < 5*time.Second || d > 10*time.Minute {
			return s, errors.New("VIDEO_METER_LOOK_EVERY is a duration from 5s to 10m")
		}
		s.lookEvery = d
	}
	if s.logLevel == "" {
		s.logLevel = "warn"
	}
	return s, nil
}

// A report: one window of one track, with the window before it on the same layer when they follow each other
type report struct {
	Room    string      `json:"room"`
	Track   string      `json:"track"`
	Who     string      `json:"who"`
	Source  string      `json:"source"`
	Mime    string      `json:"mime"`
	Layer   string      `json:"layer"`
	Start   int64       `json:"start"`
	End     int64       `json:"end"`
	Payload int64       `json:"payload"`
	Header  int64       `json:"header"`
	Packets int64       `json:"pkts"`
	Frames  int64       `json:"frames"`
	Keys    int64       `json:"keys"`
	Width   int         `json:"w"`
	Height  int         `json:"h"`
	Prev    *prevWindow `json:"prev,omitempty"`
}
type prevWindow struct {
	Start   int64 `json:"start"`
	End     int64 `json:"end"`
	Payload int64 `json:"payload"`
	Header  int64 `json:"header"`
	Packets int64 `json:"pkts"`
}

type askIn struct {
	Room string   `json:"room"`
	Who  []string `json:"who"`
	// Its own identities in that call, one a layer (round 2, S3): anyone else there with a meter's identity is a token
	// someone else holds, and the server takes them out
	Me []string `json:"me"`
}
type ask struct {
	In      []askIn  `json:"in"`
	Reports []report `json:"reports"`
	// Which LiveKit its listeners joined: "slandr" (Slandr's image: its listeners left out of dynacast, k11d-lk) or "stock";
	// empty until its first join
	LiveKit string `json:"livekit,omitempty"`
}

// What Slandr's LiveKit says in its answer to every join (docker/livekit/meter.patch): the meter's listeners there make
// no camera send a layer for them alone, and ask for no keyframe but a capped few as they join
const slandrLiveKit = "slandr-meter-listener/1"

type answer struct {
	Rooms []struct {
		Room   string   `json:"room"`
		Tokens []string `json:"tokens"`
		Struck []string `json:"struck"`
	} `json:"rooms"`
}

// The layers it holds in each call, one hidden listener each (its own token and identity), all the time (round 2,
// R2-B1). LiveKit forwards a subscriber one layer of a simulcast track, the one it asks for (or the nearest below it),
// so a lie confined to the low or middle layer reaches the small tiles and phones that ask for it and nobody who asks
// for the top; holding every layer sees it. The first listener also takes every sound. A track with one layer reaches
// all three as the same stream, each judged alone.
var layers = []struct {
	name string
	q    livekit.VideoQuality
}{{"high", livekit.VideoQuality_HIGH}, {"medium", livekit.VideoQuality_MEDIUM}, {"low", livekit.VideoQuality_LOW}}

type track struct {
	pub    *lksdk.RemoteTrackPublication
	who    string
	source string
	label  string  // the layer it holds, for video; "" for sound
	prev   *report // the last window, for the next one's 4-s rate (this listener's alone)
}

// One hidden listener in a call, holding one layer of every video track (and, the first, every sound)
type listener struct {
	layer  string
	q      livekit.VideoQuality
	sound  bool
	room   *lksdk.Room
	tracks map[string]*track // under the call's mu
}

type call struct {
	name      string
	mu        sync.Mutex
	listeners []*listener
	reports   []report
	struck    map[string]bool
	dropped   int
	gone      atomic.Bool
}

type service struct {
	livekit atomic.Value // "slandr" or "stock", from the last join
	s       settings
	log     *slog.Logger
	http    *http.Client
	mu      sync.Mutex
	calls   map[string]*call
	joinin  map[string]bool
}

func serve() int {
	s, err := settingsFromEnv(os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, "meter:", err)
		return 2
	}
	level := map[string]slog.Level{"debug": slog.LevelDebug, "info": slog.LevelInfo, "warn": slog.LevelWarn, "error": slog.LevelError}[s.logLevel]
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	// LiveKit's SDK's own lines: errors only, unless debugging, one line each, the same at most once a minute (sdklog.go)
	lksdk.SetLogger(sdkLogger(s.logLevel))
	m := &service{s: s, log: log, http: &http.Client{Timeout: askTimeout}, calls: map[string]*call{}, joinin: map[string]bool{}}
	log.Info("the video meter is running", "api", s.api, "livekit", s.livekit, "version", version)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	t := time.NewTicker(askEvery)
	defer t.Stop()
	failing := 0
	off, skip := false, 0
	for {
		select {
		case <-ctx.Done():
			m.leaveAll("stopping")
			return 0
		case <-t.C:
			// The server has the meter off (VIDEO_METER=off, or no secret): idle, out of every call, asking once a minute
			if off && skip > 0 {
				skip--
				continue
			}
			err := m.ask(ctx)
			if errors.Is(err, errOff) {
				if !off {
					log.Warn("the server has the video meter off; it idles and asks again each minute")
					m.leaveAll("the meter is off")
				}
				off, skip, failing = true, 29, 0
				continue
			}
			if off {
				log.Warn("the server has the video meter on again")
				off = false
			}
			if err != nil {
				failing++
				// The server restarting, or not up yet: stay where it is, keep measuring, ask again
				if failing == 1 || failing%30 == 0 {
					log.Warn("the server didn't answer the meter", "err", err.Error(), "times", failing)
				}
			} else {
				if failing > 0 {
					log.Warn("the server answers the meter again", "after", failing)
				}
				failing = 0
			}
		}
	}
}

// sign makes a request's three headers: its time, a nonce, and HMAC-SHA256("<time>.<nonce>.<body>") in hex
func sign(secret string, body []byte, now time.Time) (string, string, string) {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	nonce := base64.RawURLEncoding.EncodeToString(b)
	ts := strconv.FormatInt(now.UnixMilli(), 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(ts + "." + nonce + "."))
	mac.Write(body)
	return ts, nonce, hex.EncodeToString(mac.Sum(nil))
}

func (m *service) ask(ctx context.Context) error {
	// What it's in and what it measured since the last ask (put back if the ask fails)
	m.mu.Lock()
	calls := make([]*call, 0, len(m.calls))
	for _, c := range m.calls {
		calls = append(calls, c)
	}
	m.mu.Unlock()
	body := ask{In: []askIn{}, Reports: []report{}}
	if lk, ok := m.livekit.Load().(string); ok {
		body.LiveKit = lk
	}
	taken := map[*call][]report{}
	for _, c := range calls {
		c.mu.Lock()
		who := map[string]bool{}
		in := askIn{Room: c.name, Who: []string{}, Me: []string{}}
		for _, l := range c.listeners {
			for _, t := range l.tracks {
				who[t.who] = true
			}
			in.Me = append(in.Me, l.room.LocalParticipant.Identity())
		}
		for w := range who {
			in.Who = append(in.Who, w)
		}
		body.In = append(body.In, in)
		taken[c] = c.reports
		body.Reports = append(body.Reports, c.reports...)
		c.reports = nil
		c.mu.Unlock()
	}
	raw, _ := json.Marshal(body)
	m.log.Debug("asking", "calls", len(body.In), "reports", len(body.Reports))
	ts, nonce, sig := sign(m.s.secret, raw, time.Now())
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, m.s.api+"/api/voice/meter", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/vnd.slandr.meter+json")
	req.Header.Set("X-Slandr-Meter-Time", ts)
	req.Header.Set("X-Slandr-Meter-Nonce", nonce)
	req.Header.Set("X-Slandr-Meter-Signature", sig)
	res, err := m.http.Do(req)
	if err == nil && res.StatusCode == http.StatusNotFound {
		res.Body.Close()
		return errOff
	}
	if err == nil && res.StatusCode != http.StatusOK {
		err = fmt.Errorf("status %d", res.StatusCode)
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
		res.Body.Close()
	}
	if err != nil {
		for c, rs := range taken {
			c.mu.Lock()
			c.reports = append(rs, c.reports...)
			if over := len(c.reports) - maxReports; over > 0 {
				c.reports = c.reports[over:]
				c.dropped += over
			}
			c.mu.Unlock()
		}
		return err
	}
	defer res.Body.Close()
	var a answer
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&a); err != nil {
		return fmt.Errorf("the answer: %w", err)
	}
	named := map[string]bool{}
	for _, r := range a.Rooms {
		named[r.Room] = true
		struck := map[string]bool{}
		for _, w := range r.Struck {
			struck[w] = true
		}
		m.mu.Lock()
		c, in := m.calls[r.Room]
		joining := m.joinin[r.Room]
		if !in && !joining && len(r.Tokens) >= len(layers) {
			m.joinin[r.Room] = true
			go m.join(r.Room, r.Tokens[:len(layers)])
		}
		m.mu.Unlock()
		if in {
			c.mu.Lock()
			c.struck = struck
			c.mu.Unlock()
		}
	}
	// Leave a call the server no longer names: nothing published in it any more, or it ended
	for _, c := range calls {
		if !named[c.name] {
			m.leave(c, "nothing to watch")
		}
	}
	return nil
}

func (m *service) leaveAll(why string) {
	m.mu.Lock()
	calls := make([]*call, 0, len(m.calls))
	for _, c := range m.calls {
		calls = append(calls, c)
	}
	m.mu.Unlock()
	for _, c := range calls {
		m.leave(c, why)
	}
}

// drop takes a call out of the meter's list and disconnects every listener in it, once; false if it was already gone
func (m *service) drop(c *call) bool {
	m.mu.Lock()
	if m.calls[c.name] == c {
		delete(m.calls, c.name)
	}
	m.mu.Unlock()
	if c.gone.Swap(true) {
		return false
	}
	c.mu.Lock()
	ls := append([]*listener(nil), c.listeners...)
	c.mu.Unlock()
	for _, l := range ls {
		l.room.Disconnect()
	}
	return true
}

func (m *service) leave(c *call, why string) {
	if m.drop(c) {
		m.log.Info("left a call", "call", c.name, "why", why)
	}
}

func (m *service) join(name string, tokens []string) {
	defer func() {
		m.mu.Lock()
		delete(m.joinin, name)
		m.mu.Unlock()
	}()
	c := &call{name: name, struck: map[string]bool{}}
	for i, ly := range layers {
		l := &listener{layer: ly.name, q: ly.q, sound: i == 0, tracks: map[string]*track{}}
		cb := lksdk.NewRoomCallback()
		cb.OnTrackPublished = func(pub *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) { m.published(c, l, pub, rp) }
		cb.OnTrackUnpublished = func(pub *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
			c.mu.Lock()
			delete(l.tracks, pub.SID())
			c.mu.Unlock()
		}
		cb.OnTrackSubscribed = func(tr *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication, _ *lksdk.RemoteParticipant) {
			m.subscribed(c, l, tr, pub)
		}
		cb.OnDisconnected = func() {
			if c.gone.Load() {
				return
			}
			// The call ended (LiveKit closed its room), or LiveKit went away (a restart), or this listener's token ran
			// out: the whole call is left (every layer held or none), and if it goes on the next ask brings new tokens
			why := livekit.DisconnectReason_UNKNOWN_REASON
			if l.room != nil {
				why = l.room.DisconnectReason()
			}
			if !m.drop(c) {
				return
			}
			if why == livekit.DisconnectReason_ROOM_DELETED || why == livekit.DisconnectReason_ROOM_CLOSED {
				m.log.Info("left a call LiveKit closed", "call", name)
			} else {
				m.log.Warn("lost a call; joining again at the next ask if it goes on", "call", name, "layer", l.layer, "why", why.String())
			}
		}
		room, err := lksdk.ConnectToRoomWithToken(m.s.livekit, tokens[i], cb, lksdk.WithAutoSubscribe(false), lksdk.WithCodecs(codecs))
		if err != nil {
			m.log.Warn("couldn't join a call", "call", name, "layer", ly.name, "err", err.Error())
			m.drop(c)
			return
		}
		l.room = room
		if i == 0 {
			kind := "stock"
			if strings.Contains(room.ServerInfo().GetDebugInfo(), slandrLiveKit) {
				kind = "slandr"
			}
			if prev, _ := m.livekit.Swap(kind).(string); prev != kind {
				m.log.Info("LiveKit is "+map[string]string{"slandr": "Slandr's own: the meter's listeners cost no one's upload", "stock": "not Slandr's own: the meter watches calls of two or more"}[kind], "livekit", kind)
			}
		}
		c.mu.Lock()
		c.listeners = append(c.listeners, l)
		c.mu.Unlock()
		if c.gone.Load() {
			// a listener before this one was lost while this one joined
			room.Disconnect()
			return
		}
	}
	m.mu.Lock()
	m.calls[name] = c
	m.mu.Unlock()
	m.log.Info("joined a call", "call", name, "layers", len(c.listeners))
	// Tracks already published when it came
	for _, l := range c.listeners {
		for _, rp := range l.room.GetRemoteParticipants() {
			for _, p := range rp.TrackPublications() {
				if pub, ok := p.(*lksdk.RemoteTrackPublication); ok {
					m.published(c, l, pub, rp)
				}
			}
		}
	}
}

func (m *service) published(c *call, l *listener, pub *lksdk.RemoteTrackPublication, rp *lksdk.RemoteParticipant) {
	video := pub.Kind() == lksdk.TrackKindVideo
	if !video && !l.sound {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := l.tracks[pub.SID()]; ok {
		return
	}
	t := &track{pub: pub, who: rp.Identity(), source: pub.Source().String()}
	if video {
		t.label = l.layer
	}
	l.tracks[pub.SID()] = t
	// Stay subscribed for as long as it's published, at this listener's layer. The subscription needs one keyframe to
	// start (its only keyframe request); after that nothing the meter does asks for another.
	if video {
		_ = pub.SetVideoQuality(l.q)
	}
	_ = pub.SetSubscribed(true)
}

func (m *service) subscribed(c *call, l *listener, tr *webrtc.TrackRemote, pub *lksdk.RemoteTrackPublication) {
	c.mu.Lock()
	t := l.tracks[pub.SID()]
	c.mu.Unlock()
	if t == nil {
		return
	}
	mime := tr.Codec().MimeType
	codec := measure.CodecOf(mime)
	label := t.label
	counter := measure.NewCounter(codec, windowLen, func(w measure.Window) {
		if w.End.Sub(w.Start) < minWindow {
			return
		}
		r := report{Room: c.name, Track: pub.SID(), Who: t.who, Source: t.source, Mime: mime, Layer: label,
			Start: w.Start.UnixMilli(), End: w.End.UnixMilli(), Payload: w.Payload, Header: w.Header, Packets: w.Packets,
			Frames: w.Frames, Keys: w.Keyframes, Width: w.Width, Height: w.Height}
		if p := t.prev; p != nil && p.Layer == r.Layer && p.End >= r.Start-50 && p.End <= r.Start+50 {
			r.Prev = &prevWindow{Start: p.Start, End: p.End, Payload: p.Payload, Header: p.Header, Packets: p.Packets}
		}
		kept := r
		kept.Prev = nil
		t.prev = &kept
		c.mu.Lock()
		if len(c.reports) < maxReports {
			c.reports = append(c.reports, r)
		} else {
			c.dropped++
		}
		c.mu.Unlock()
	})
	go func() {
		for {
			p, attrs, err := tr.ReadRTP()
			if err != nil {
				// unpublished or gone: its last window still counts
				counter.Cut(time.Now())
				return
			}
			counter.Observe(time.Now(), p, attrs != nil && attrs.Get(webrtc.AttributeRtxSsrc) != nil)
		}
	}()
}
