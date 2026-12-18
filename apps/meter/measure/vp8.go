package measure

// VP8 over RTP (RFC 7741). Only the payload descriptor and, on the first packet of a keyframe, the ten bytes of the
// frame's own header are read: the frame tag (keyframe or not, the first partition's length), the start code and the
// size. Nothing past them is looked at, so a picture is never decoded. livekit-client's frame encryption leaves the
// first ten bytes of a keyframe in the clear, so an encrypted call's keyframes still give their size.

// vp8Start is what the first packet of a frame says, or ok=false when the packet doesn't start a frame.
type vp8Start struct {
	ok       bool
	key      bool
	width    int
	height   int
	firstLen int // the first partition's length, from the frame tag (keyframes only)
	frameLen int // bytes of the frame in this packet, after the payload descriptor
}

// vp8Descriptor returns the payload descriptor's length and whether this packet starts partition 0 of a frame, or
// n=-1 when the descriptor runs past the payload.
func vp8Descriptor(p []byte) (n int, start bool) {
	if len(p) < 1 {
		return -1, false
	}
	b0 := p[0]
	x := b0&0x80 != 0
	s := b0&0x10 != 0
	pid := b0 & 0x07
	n = 1
	if x {
		if len(p) < 2 {
			return -1, false
		}
		b1 := p[1]
		n = 2
		if b1&0x80 != 0 { // I: a picture id, one byte or two (M)
			if len(p) < n+1 {
				return -1, false
			}
			if p[n]&0x80 != 0 {
				n += 2
			} else {
				n++
			}
		}
		if b1&0x40 != 0 { // L: TL0PICIDX
			n++
		}
		if b1&0x30 != 0 { // T or K: TID, Y, KEYIDX
			n++
		}
		if len(p) < n {
			return -1, false
		}
	}
	return n, s && pid == 0
}

// parseVP8Start reads the frame header of a packet that starts a VP8 frame.
func parseVP8Start(p []byte) vp8Start {
	n, start := vp8Descriptor(p)
	if n < 0 || !start || len(p) <= n {
		return vp8Start{}
	}
	f := p[n:]
	if len(f) < 3 {
		return vp8Start{}
	}
	tag := uint32(f[0]) | uint32(f[1])<<8 | uint32(f[2])<<16
	out := vp8Start{ok: true, key: tag&1 == 0, frameLen: len(f)}
	if !out.key {
		return out
	}
	// A keyframe: version 0 to 3, then the start code and the size (14 bits each, the top two a scale)
	version := (tag >> 1) & 7
	out.firstLen = int(tag >> 5)
	if version > 3 || len(f) < 10 || f[3] != 0x9d || f[4] != 0x01 || f[5] != 0x2a {
		out.key = false
		out.ok = true
		return withNoSize(out)
	}
	out.width = int(uint16(f[6])|uint16(f[7])<<8) & 0x3fff
	out.height = int(uint16(f[8])|uint16(f[9])<<8) & 0x3fff
	if out.width == 0 || out.height == 0 {
		return withNoSize(out)
	}
	return out
}

func withNoSize(s vp8Start) vp8Start { s.width, s.height = 0, 0; return s }

// vp8FrameBytes is a packet's share of the frame (its payload less the descriptor), or 0 for a broken descriptor.
func vp8FrameBytes(p []byte) int {
	n, _ := vp8Descriptor(p)
	if n < 0 || n > len(p) {
		return 0
	}
	return len(p) - n
}
