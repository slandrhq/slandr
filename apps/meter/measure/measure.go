// Package measure counts what one received RTP stream carries, in windows of a fixed length: bytes (payload, headers,
// padding and retransmissions apart), packets, frames, keyframes and the largest real picture size read from a
// keyframe (VP8's frame header, H.264's SPS). It never decodes a picture or a sound and keeps no payload: each packet
// is looked at once, as it arrives, and only its counts stay.
package measure

import (
	"strings"
	"time"

	"github.com/pion/rtp"
)

type Codec uint8

const (
	Other Codec = iota
	VP8
	H264
	Opus
	RED
)

// CodecOf names a stream's codec by its MIME type (video/VP8, video/H264, audio/opus, audio/red).
func CodecOf(mime string) Codec {
	switch strings.ToLower(mime) {
	case "video/vp8":
		return VP8
	case "video/h264":
		return H264
	case "audio/opus":
		return Opus
	case "audio/red":
		return RED
	}
	return Other
}

func (c Codec) Video() bool { return c == VP8 || c == H264 }

// Window is what one stream carried from Start to End.
type Window struct {
	Start, End time.Time
	// Payload is the media's bytes (RTP payload, padding not included); Header the RTP headers' with their
	// extensions; Padding the padding's, in media packets and padding-only ones; RTX whole retransmitted packets
	Payload, Header, Padding, RTX       int64
	Packets, PaddingPackets, RTXPackets int64
	// Frames counts each new RTP timestamp; Keyframes those that start a keyframe (VP8) or carry an IDR or SPS (H.264)
	Frames, Keyframes int64
	// Width and Height are the largest picture read from a keyframe in the window (0 when none was read); Sizes how
	// many keyframes gave one
	Width, Height, Sizes int
}

// Bits is the window's media rate in bits a second: payload and headers, as the stream costs the server to forward
// (padding and retransmissions are the server's own and not counted)
func (w Window) Bits() float64 {
	d := w.End.Sub(w.Start).Seconds()
	if d <= 0 {
		return 0
	}
	return float64(w.Payload+w.Header) * 8 / d
}

// Counter counts one stream. Observe is called for each packet as it's read; each window is handed to Emit as it
// closes. Not safe for use from more than one goroutine.
type Counter struct {
	Codec  Codec
	Length time.Duration
	Emit   func(Window)

	cur       Window
	open      bool
	lastTS    uint32
	haveTS    bool
	h264      h264Reader
	keyTS     uint32
	haveKeyTS bool
	vp8       vp8Pending
	lastSeq   uint16
	seqs      [4096]uint16
	seqOK     [4096]bool
}

// vp8Pending is a keyframe's size waiting for its frame to arrive whole: a size is taken only from a keyframe whose
// packets came in order up to the marker bit and hold at least the first partition the header says it has, so a
// header sent alone, with no picture after it, gives no size.
type vp8Pending struct {
	active        bool
	ts            uint32
	width, height int
	need, got     int
}

func NewCounter(codec Codec, length time.Duration, emit func(Window)) *Counter {
	return &Counter{Codec: codec, Length: length, Emit: emit}
}

// Observe counts one packet that arrived at now. rtx is a retransmission (pion's RTX stream): counted apart, and not
// read for frames or sizes (its payload was counted when it first came).
func (c *Counter) Observe(now time.Time, p *rtp.Packet, rtx bool) {
	c.roll(now)
	w := &c.cur
	head := int64(p.Header.MarshalSize())
	pad := int64(0)
	if p.Header.Padding {
		pad = int64(p.Header.PaddingSize)
	}
	if rtx {
		w.RTX += head + int64(len(p.Payload)) + pad
		w.RTXPackets++
		return
	}
	if c.seen(p.SequenceNumber) {
		// sent again on the stream itself (no RTX stream): a retransmission, counted apart
		w.RTX += head + int64(len(p.Payload)) + pad
		w.RTXPackets++
		return
	}
	w.Packets++
	if len(p.Payload) == 0 {
		// padding only (a probe of the server's), or an empty packet: still a place in the sequence
		w.Padding += head + pad
		w.PaddingPackets++
		c.lastSeq = p.SequenceNumber
		return
	}
	w.Header += head
	w.Payload += int64(len(p.Payload))
	w.Padding += pad
	newFrame := !c.haveTS || p.Timestamp != c.lastTS
	if newFrame {
		w.Frames++
	}
	c.haveTS, c.lastTS = true, p.Timestamp
	switch c.Codec {
	case VP8:
		c.observeVP8(p)
	case H264:
		r := c.h264.packet(p.SequenceNumber, p.Payload)
		if r.key && (!c.haveKeyTS || p.Timestamp != c.keyTS) {
			w.Keyframes++
			c.haveKeyTS, c.keyTS = true, p.Timestamp
		}
		if r.width > 0 {
			c.size(r.width, r.height)
		}
	}
	c.lastSeq = p.SequenceNumber
}

func (c *Counter) observeVP8(p *rtp.Packet) {
	v := &c.vp8
	if v.active && (p.Timestamp != v.ts || p.SequenceNumber != c.lastSeq+1) {
		v.active = false // the frame ended without its marker, or a packet went missing
	}
	if s := parseVP8Start(p.Payload); s.ok {
		if s.key {
			c.cur.Keyframes++
			if s.width > 0 {
				*v = vp8Pending{active: true, ts: p.Timestamp, width: s.width, height: s.height, need: 10 + s.firstLen, got: s.frameLen}
			}
		} else {
			v.active = false
		}
	} else if v.active {
		v.got += vp8FrameBytes(p.Payload)
	}
	if v.active && p.Marker {
		if v.got >= v.need {
			c.size(v.width, v.height)
		}
		v.active = false
	}
}

// seen says whether this sequence number came in the last few thousand packets, and notes it.
func (c *Counter) seen(seq uint16) bool {
	i := seq % uint16(len(c.seqs))
	if c.seqOK[i] && c.seqs[i] == seq {
		return true
	}
	c.seqs[i], c.seqOK[i] = seq, true
	return false
}

func (c *Counter) size(w, h int) {
	c.cur.Sizes++
	if w*h > c.cur.Width*c.cur.Height {
		c.cur.Width, c.cur.Height = w, h
	}
}

// roll closes the open window if now is past its end, and the empty ones after it (at most a minute of them), then
// opens the one now falls in.
func (c *Counter) roll(now time.Time) {
	if !c.open {
		c.cur = Window{Start: now, End: now.Add(c.Length)}
		c.open = true
		return
	}
	for i := 0; !now.Before(c.cur.End); i++ {
		if c.Emit != nil {
			c.Emit(c.cur)
		}
		next := c.cur.End
		if i >= int(time.Minute/c.Length) {
			next = now
		}
		c.cur = Window{Start: next, End: next.Add(c.Length)}
	}
}

// Cut closes the open window at now, early, and opens the next there: a window then never spans a change the caller
// made (asking for another layer).
func (c *Counter) Cut(now time.Time) {
	if !c.open {
		return
	}
	c.roll(now)
	if now.After(c.cur.Start) {
		c.cur.End = now
		if c.Emit != nil {
			c.Emit(c.cur)
		}
	}
	c.cur = Window{Start: now, End: now.Add(c.Length)}
}

// Flush closes the windows that ended by now (a stream gone quiet still gives its last windows).
func (c *Counter) Flush(now time.Time) {
	if c.open {
		c.roll(now)
	}
}
