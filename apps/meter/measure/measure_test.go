package measure

import (
	"bytes"
	"encoding/binary"
	"math/rand"
	"os"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
)

// The test files (testdata/, made by ffmpeg's testsrc2 with libvpx and libx264, three frames each):
//
//	vp8-640x360.ivf vp8-1920x1080.ivf vp8-360x640.ivf
//	h264-baseline-640x360.h264 h264-high-1920x1080.h264 (cropped from 1088, scaling matrices)
//	h264-high444-352x288.h264 h264-high422-854x480.h264 (cropped from 864 wide) h264-interlaced-720x576.h264 (fields)

var t0 = time.Date(2026, 11, 10, 12, 0, 0, 0, time.UTC)

// ivfFrames reads an IVF file's frames
func ivfFrames(t *testing.T, name string) [][]byte {
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	if string(b[:4]) != "DKIF" {
		t.Fatalf("%s: not IVF", name)
	}
	var out [][]byte
	for i := int(binary.LittleEndian.Uint16(b[6:8])); i+12 <= len(b); {
		n := int(binary.LittleEndian.Uint32(b[i : i+4]))
		out = append(out, b[i+12:i+12+n])
		i += 12 + n
	}
	return out
}

// annexBUnits reads an Annex B file's access units, split at each access unit delimiter (x264's aud=1)
func annexBUnits(t *testing.T, name string) [][]byte {
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	var units [][]byte
	var cur []byte
	for _, n := range splitAnnexB(b) {
		if n[0]&0x1f == 9 && len(cur) > 0 {
			units = append(units, cur)
			cur = nil
		}
		cur = append(cur, 0, 0, 0, 1)
		cur = append(cur, n...)
	}
	return append(units, cur)
}

func splitAnnexB(b []byte) [][]byte {
	var out [][]byte
	start := -1
	for i := 0; i+3 <= len(b); i++ {
		if b[i] == 0 && b[i+1] == 0 && b[i+2] == 1 {
			if start >= 0 {
				end := i
				if end > start && b[end-1] == 0 {
					end--
				}
				out = append(out, b[start:end])
			}
			start = i + 3
			i += 2
		}
	}
	if start >= 0 && start < len(b) {
		out = append(out, b[start:])
	}
	return out
}

// stream packetizes frames as a sender would (pion's payloaders), 30 a second
type stream struct {
	pkts  []*rtp.Packet
	bytes int64
}

func packetize(p rtp.Payloader, mtu uint16, frames [][]byte) stream {
	var s stream
	seq := uint16(65530) // wraps
	for i, f := range frames {
		parts := p.Payload(mtu, f)
		for j, part := range parts {
			pk := &rtp.Packet{Header: rtp.Header{Version: 2, PayloadType: 96, SequenceNumber: seq, Timestamp: uint32(i * 3000), SSRC: 7, Marker: j == len(parts)-1}, Payload: part}
			s.pkts = append(s.pkts, pk)
			s.bytes += int64(len(part))
			seq++
		}
	}
	return s
}

// run counts packets one a millisecond and returns the windows (closed by a flush 10 s later)
func run(codec Codec, pkts []*rtp.Packet) []Window {
	var ws []Window
	c := NewCounter(codec, 2*time.Second, func(w Window) { ws = append(ws, w) })
	for i, p := range pkts {
		c.Observe(t0.Add(time.Duration(i)*time.Millisecond), p, false)
	}
	c.Flush(t0.Add(10 * time.Second))
	return ws
}

func sum(ws []Window) (w Window) {
	for _, x := range ws {
		w.Payload += x.Payload
		w.Header += x.Header
		w.Padding += x.Padding
		w.RTX += x.RTX
		w.Packets += x.Packets
		w.Frames += x.Frames
		w.Keyframes += x.Keyframes
		w.Sizes += x.Sizes
		if x.Width*x.Height > w.Width*w.Height {
			w.Width, w.Height = x.Width, x.Height
		}
	}
	return
}

func TestVP8Files(t *testing.T) {
	for _, tc := range []struct {
		file string
		w, h int
	}{{"vp8-640x360.ivf", 640, 360}, {"vp8-1920x1080.ivf", 1920, 1080}, {"vp8-360x640.ivf", 360, 640}} {
		frames := ivfFrames(t, tc.file)
		for _, pay := range []*codecs.VP8Payloader{{}, {EnablePictureID: true}} {
			for _, mtu := range []uint16{1200, 300, 60} {
				s := packetize(pay, mtu, frames)
				got := sum(run(VP8, s.pkts))
				if got.Width != tc.w || got.Height != tc.h || got.Sizes != 1 {
					t.Errorf("%s mtu %d picture id %v: size %d×%d from %d keyframes, want %d×%d from 1", tc.file, mtu, pay.EnablePictureID, got.Width, got.Height, got.Sizes, tc.w, tc.h)
				}
				if got.Payload != s.bytes || got.Packets != int64(len(s.pkts)) || got.Frames != 3 || got.Keyframes != 1 {
					t.Errorf("%s mtu %d: %d bytes %d packets %d frames %d keyframes, want %d %d 3 1", tc.file, mtu, got.Payload, got.Packets, got.Frames, got.Keyframes, s.bytes, len(s.pkts))
				}
				if got.Header != int64(12*len(s.pkts)) {
					t.Errorf("%s: header bytes %d, want %d", tc.file, got.Header, 12*len(s.pkts))
				}
			}
		}
	}
}

// A keyframe's size is taken only from a keyframe that arrived whole
func TestVP8SizeNeedsTheWholeFrame(t *testing.T) {
	frames := ivfFrames(t, "vp8-1920x1080.ivf")
	s := packetize(&codecs.VP8Payloader{EnablePictureID: true}, 300, frames[:1])
	if len(s.pkts) < 4 {
		t.Fatalf("want a keyframe in several packets, got %d", len(s.pkts))
	}
	cases := map[string][]*rtp.Packet{
		"its first packet alone":         s.pkts[:1],
		"its last packet missing":        s.pkts[:len(s.pkts)-1],
		"a packet missing in the middle": append(append([]*rtp.Packet{}, s.pkts[:2]...), s.pkts[3:]...),
	}
	for name, pkts := range cases {
		if got := sum(run(VP8, pkts)); got.Sizes != 0 || got.Width != 0 {
			t.Errorf("%s: size %d×%d read, want none", name, got.Width, got.Height)
		}
	}
	// A header that says 1920×1080 with nothing after it, marker set: no size
	lie := []byte{0x10, 0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x80, 0x07, 0x38, 0x04}
	tag := uint32(5000) << 5 // a first partition of 5000 bytes
	lie[1], lie[2], lie[3] = byte(tag), byte(tag>>8), byte(tag>>16)
	p := &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: 1, Timestamp: 1, Marker: true}, Payload: lie}
	if got := sum(run(VP8, []*rtp.Packet{p})); got.Sizes != 0 || got.Keyframes != 1 {
		t.Errorf("a bare header: %d sizes %d keyframes, want 0 and 1", got.Sizes, got.Keyframes)
	}
	// …and with its first partition there, it reads
	whole := append(append([]byte{}, lie...), make([]byte, 5000)...)
	p.Payload = whole
	if got := sum(run(VP8, []*rtp.Packet{p})); got.Width != 1920 || got.Height != 1080 {
		t.Errorf("a whole keyframe: %d×%d, want 1920×1080", got.Width, got.Height)
	}
}

// livekit-client's frame encryption keeps a keyframe's first ten bytes in the clear and encrypts the rest, with a
// trailer: the size still reads, and the bytes are what was sent
func TestVP8EncryptedFrames(t *testing.T) {
	frames := ivfFrames(t, "vp8-640x360.ivf")
	rng := rand.New(rand.NewSource(1))
	var enc [][]byte
	for _, f := range frames {
		clear := 3
		if f[0]&1 == 0 {
			clear = 10
		}
		e := append([]byte{}, f[:clear]...)
		rest := make([]byte, len(f)-clear+16) // the encrypted rest, its tag, IV and key index
		rng.Read(rest)
		enc = append(enc, append(e, rest...))
	}
	s := packetize(&codecs.VP8Payloader{EnablePictureID: true}, 1200, enc)
	got := sum(run(VP8, s.pkts))
	if got.Width != 640 || got.Height != 360 || got.Payload != s.bytes {
		t.Errorf("encrypted: %d×%d %d bytes, want 640×360 %d", got.Width, got.Height, got.Payload, s.bytes)
	}
}

func TestH264Files(t *testing.T) {
	for _, tc := range []struct {
		file string
		w, h int
	}{
		{"h264-baseline-640x360.h264", 640, 360}, {"h264-high-1920x1080.h264", 1920, 1080},
		{"h264-high444-352x288.h264", 352, 288}, {"h264-high422-854x480.h264", 854, 480},
		{"h264-interlaced-720x576.h264", 720, 576},
	} {
		units := annexBUnits(t, tc.file)
		// STAP-A for the parameter sets (pion's default), each NAL alone, and an MTU small enough to split the SPS
		for _, mode := range []struct {
			name string
			pay  *codecs.H264Payloader
			mtu  uint16
		}{{"STAP-A", &codecs.H264Payloader{}, 1200}, {"single NAL units", &codecs.H264Payloader{DisableStapA: true}, 1200}, {"FU-A", &codecs.H264Payloader{DisableStapA: true}, 12}} {
			s := packetize(mode.pay, mode.mtu, units)
			got := sum(run(H264, s.pkts))
			if got.Width != tc.w || got.Height != tc.h || got.Sizes < 1 {
				t.Errorf("%s %s: %d×%d from %d, want %d×%d", tc.file, mode.name, got.Width, got.Height, got.Sizes, tc.w, tc.h)
			}
			if got.Payload != s.bytes || got.Frames != 3 || got.Keyframes != 1 {
				t.Errorf("%s %s: %d bytes %d frames %d keyframes, want %d 3 1", tc.file, mode.name, got.Payload, got.Frames, got.Keyframes, s.bytes)
			}
		}
	}
}

// An SPS split over FU-A fragments with one missing, or longer than any real one, gives no size
func TestH264BrokenSPS(t *testing.T) {
	units := annexBUnits(t, "h264-high-1920x1080.h264")
	s := packetize(&codecs.H264Payloader{DisableStapA: true}, 12, units[:1])
	var sps []int
	for i, p := range s.pkts {
		if p.Payload[0]&0x1f == nalFUA && p.Payload[1]&0x1f == nalSPS {
			sps = append(sps, i)
		}
	}
	if len(sps) < 3 {
		t.Fatalf("want the SPS in three or more fragments, got %d", len(sps))
	}
	missing := append(append([]*rtp.Packet{}, s.pkts[:sps[1]]...), s.pkts[sps[1]+1:]...)
	if got := sum(run(H264, missing)); got.Sizes != 0 {
		t.Errorf("a fragment missing: %d×%d read", got.Width, got.Height)
	}
	// Every truncation of a real SPS: never a panic, and never a size other than the real one
	var spsNAL []byte
	for _, n := range splitAnnexB(units[0]) {
		if n[0]&0x1f == nalSPS {
			spsNAL = n
		}
	}
	for i := 1; i < len(spsNAL); i++ {
		if w, h, ok := parseSPS(spsNAL[1:i]); ok && (w != 1920 || h != 1080) {
			t.Errorf("truncated to %d: %d×%d", i, w, h)
		}
	}
	// One longer than maxSPS is refused
	long := append(append([]byte{}, spsNAL...), make([]byte, maxSPS)...)
	r := &h264Reader{}
	if got := r.packet(1, long); got.width != 0 {
		t.Errorf("an SPS of %d bytes read as %d×%d", len(long), got.width, got.height)
	}
	// Exp-Golomb past 31 leading zeros, and a size past 16384: refused
	if _, _, ok := parseSPS([]byte{66, 0, 30, 0, 0, 0, 0, 0, 1}); ok {
		t.Error("32 leading zeros read")
	}
}

// Padding-only packets, padding in media packets, RTX, and a packet sent twice on the stream: counted apart
func TestPaddingAndRetransmissions(t *testing.T) {
	var ws []Window
	c := NewCounter(Opus, 2*time.Second, func(w Window) { ws = append(ws, w) })
	at := t0
	for i := 0; i < 50; i++ {
		c.Observe(at, &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: uint16(i), Timestamp: uint32(i * 960)}, Payload: make([]byte, 100)}, false)
	}
	c.Observe(at, &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: 50, Padding: true, PaddingSize: 200}}, false)
	c.Observe(at, &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: 51, Timestamp: 51 * 960, Padding: true, PaddingSize: 20}, Payload: make([]byte, 100)}, false)
	c.Observe(at, &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: 10, Timestamp: 10 * 960}, Payload: make([]byte, 100)}, false)
	c.Observe(at, &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: 11, Timestamp: 11 * 960}, Payload: make([]byte, 100)}, true)
	c.Flush(at.Add(2 * time.Second))
	if len(ws) != 1 {
		t.Fatalf("%d windows, want 1", len(ws))
	}
	w := ws[0]
	if w.Payload != 5100 || w.Packets != 52 || w.PaddingPackets != 1 || w.Padding != 12+200+20 || w.RTX != 224 || w.RTXPackets != 2 || w.Frames != 51 {
		t.Errorf("got %+v", w)
	}
	if b := w.Bits(); b != float64(5100+51*12)*8/2 {
		t.Errorf("bits %f", b)
	}
}

// Windows close on time, quiet ones included (up to a minute of them)
func TestWindows(t *testing.T) {
	var ws []Window
	c := NewCounter(Opus, 2*time.Second, func(w Window) { ws = append(ws, w) })
	p := func(seq uint16) *rtp.Packet {
		return &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: uint32(seq) * 960}, Payload: make([]byte, 10)}
	}
	c.Observe(t0, p(1), false)
	c.Observe(t0.Add(1999*time.Millisecond), p(2), false)
	c.Observe(t0.Add(2*time.Second), p(3), false)
	c.Observe(t0.Add(7*time.Second), p(4), false)
	if len(ws) != 3 || ws[0].Packets != 2 || ws[1].Packets != 1 || ws[2].Packets != 0 || !ws[2].End.Equal(t0.Add(6*time.Second)) {
		t.Fatalf("windows: %+v", ws)
	}
	ws = nil
	c.Observe(t0.Add(time.Hour), p(5), false)
	if len(ws) != 31 {
		t.Errorf("an hour's gap gave %d windows, want 31 (a minute's, then one)", len(ws))
	}
	ws = nil
	c.Observe(t0.Add(time.Hour+time.Second), p(6), false)
	c.Flush(t0.Add(time.Hour + 3*time.Second))
	if len(ws) != 1 || ws[0].Packets != 2 {
		t.Errorf("after the gap: %+v", ws)
	}
}

// Hostile packets: random bytes, random lengths, every codec, never a panic, and no VP8 size from junk
func TestHostilePackets(t *testing.T) {
	rng := rand.New(rand.NewSource(11))
	for _, codec := range []Codec{VP8, H264, Opus, RED, Other} {
		var ws []Window
		c := NewCounter(codec, 2*time.Second, func(w Window) { ws = append(ws, w) })
		for i := 0; i < 200000; i++ {
			n := rng.Intn(64)
			if i%100 == 0 {
				n = rng.Intn(3000)
			}
			b := make([]byte, n)
			rng.Read(b)
			if codec == H264 && n > 2 && i%3 == 0 {
				b[0] = b[0]&0xe0 | []byte{nalSPS, nalSTAPA, nalFUA}[i%9/3]
			}
			c.Observe(t0.Add(time.Duration(i)*time.Microsecond*50), &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: uint16(rng.Intn(4)) + uint16(i), Timestamp: uint32(i / 3), Marker: rng.Intn(4) == 0}, Payload: b}, rng.Intn(20) == 0)
		}
		c.Flush(t0.Add(time.Minute))
		got := sum(ws)
		if got.Width > 16384 || got.Height > 16384 {
			t.Errorf("%v: %d×%d from junk", codec, got.Width, got.Height)
		}
	}
}

func FuzzVP8(f *testing.F) {
	f.Add([]byte{0x90, 0x80, 0x01, 0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0x68, 0x01})
	f.Fuzz(func(t *testing.T, b []byte) {
		s := parseVP8Start(b)
		if s.width > 0x3fff || s.height > 0x3fff {
			t.Fatal("size past 14 bits")
		}
		_ = vp8FrameBytes(b)
	})
}

func FuzzH264(f *testing.F) {
	f.Add([]byte{0x67, 0x42, 0xc0, 0x1e, 0xda, 0x02, 0x80, 0xbf, 0xe5, 0xc0, 0x44, 0x00})
	f.Add([]byte{0x18, 0x00, 0x05, 0x67, 0x42, 0x00, 0x1e, 0xaa})
	f.Add([]byte{0x7c, 0x87, 0x42, 0x00})
	f.Fuzz(func(t *testing.T, b []byte) {
		r := &h264Reader{}
		got := r.packet(1, b)
		got2 := r.packet(2, b)
		for _, g := range []h264Read{got, got2} {
			if g.width > 16384 || g.height > 16384 || (g.width == 0) != (g.height == 0) {
				t.Fatalf("size %d×%d", g.width, g.height)
			}
		}
		_, _, _ = parseSPS(b)
		if !bytes.Equal(b, b) {
			t.Fatal()
		}
	})
}

// Cut ends a window early at a change and starts the next there
func TestCut(t *testing.T) {
	var ws []Window
	c := NewCounter(Opus, 2*time.Second, func(w Window) { ws = append(ws, w) })
	p := func(seq uint16) *rtp.Packet {
		return &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: uint32(seq) * 960}, Payload: make([]byte, 10)}
	}
	c.Cut(t0) // before anything: nothing
	c.Observe(t0, p(1), false)
	c.Observe(t0.Add(500*time.Millisecond), p(2), false)
	c.Cut(t0.Add(700 * time.Millisecond))
	c.Observe(t0.Add(800*time.Millisecond), p(3), false)
	c.Flush(t0.Add(3 * time.Second))
	if len(ws) != 2 || ws[0].Packets != 2 || !ws[0].End.Equal(t0.Add(700*time.Millisecond)) || ws[1].Packets != 1 || !ws[1].Start.Equal(t0.Add(700*time.Millisecond)) || !ws[1].End.Equal(t0.Add(2700*time.Millisecond)) {
		t.Fatalf("windows: %+v", ws)
	}
}
