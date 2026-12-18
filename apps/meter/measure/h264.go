package measure

// H.264 over RTP (RFC 6184): single NAL units, STAP-A and FU-A. Only NAL headers are read, and the sequence parameter
// set (SPS) whole, for the picture's size; no slice is ever looked into. An FU-A's fragments are put back together
// only for an SPS, and only up to maxSPS bytes.

const (
	nalIDR   = 5
	nalSPS   = 7
	nalSTAPA = 24
	nalFUA   = 28
	maxSPS   = 256 // a real SPS is a few dozen bytes; one longer than this is refused
)

// h264Read is what one packet held: a keyframe (an IDR slice or an SPS) and the size from an SPS that read cleanly.
type h264Read struct {
	key           bool
	width, height int
}

// h264Reader keeps the one thing that spans packets: an SPS split over FU-A fragments.
type h264Reader struct {
	sps     []byte
	inSPS   bool
	lastSeq uint16
}

func (r *h264Reader) packet(seq uint16, p []byte) h264Read {
	var out h264Read
	if len(p) < 1 {
		r.inSPS = false
		return out
	}
	switch t := p[0] & 0x1f; {
	case t >= 1 && t <= 23:
		r.inSPS = false
		r.nal(p, &out)
	case t == nalSTAPA:
		r.inSPS = false
		for i := 1; i+2 <= len(p); {
			n := int(p[i])<<8 | int(p[i+1])
			i += 2
			if n == 0 || i+n > len(p) {
				break
			}
			r.nal(p[i:i+n], &out)
			i += n
		}
	case t == nalFUA:
		if len(p) < 2 {
			r.inSPS = false
			break
		}
		fu := p[1]
		start, end, inner := fu&0x80 != 0, fu&0x40 != 0, fu&0x1f
		if start {
			r.inSPS = false
			if inner == nalIDR {
				out.key = true
			}
			if inner == nalSPS {
				r.inSPS = true
				r.sps = append(r.sps[:0], (p[0]&0xe0)|inner)
			}
		} else if !r.inSPS || seq != r.lastSeq+1 {
			// a fragment of something else, or one missed: nothing to put back together
			r.inSPS = false
			break
		}
		if r.inSPS {
			if len(r.sps)+len(p)-2 > maxSPS {
				r.inSPS = false
				break
			}
			r.sps = append(r.sps, p[2:]...)
			if end {
				r.inSPS = false
				r.nal(r.sps, &out)
			}
		}
	default:
		r.inSPS = false
	}
	r.lastSeq = seq
	return out
}

func (r *h264Reader) nal(n []byte, out *h264Read) {
	if len(n) < 1 || n[0]&0x80 != 0 { // forbidden_zero_bit set: not a NAL unit
		return
	}
	switch n[0] & 0x1f {
	case nalIDR:
		out.key = true
	case nalSPS:
		out.key = true
		if len(n) > maxSPS {
			return
		}
		if w, h, ok := parseSPS(n[1:]); ok && w*h > out.width*out.height {
			out.width, out.height = w, h
		}
	}
}

// bits reads an RBSP (emulation prevention bytes taken out) bit by bit; any read past its end sets bad.
type bits struct {
	b   []byte
	pos int
	bad bool
}

func (r *bits) u(n int) uint32 {
	var v uint32
	for i := 0; i < n; i++ {
		if r.pos >= len(r.b)*8 {
			r.bad = true
			return 0
		}
		v = v<<1 | uint32(r.b[r.pos/8]>>(7-r.pos%8)&1)
		r.pos++
	}
	return v
}

// ue is an unsigned Exp-Golomb number, refused past 31 leading zeros
func (r *bits) ue() uint32 {
	z := 0
	for r.u(1) == 0 {
		if r.bad || z == 31 {
			r.bad = true
			return 0
		}
		z++
	}
	if z == 0 {
		return 0
	}
	return (1<<z - 1) + r.u(z)
}

func (r *bits) se() int32 {
	v := r.ue()
	if v&1 == 1 {
		return int32((v + 1) / 2)
	}
	return -int32(v / 2)
}

func unescape(b []byte) []byte {
	out := make([]byte, 0, len(b))
	zeros := 0
	for _, c := range b {
		if zeros >= 2 && c == 3 {
			zeros = 0
			continue
		}
		if c == 0 {
			zeros++
		} else {
			zeros = 0
		}
		out = append(out, c)
	}
	return out
}

// parseSPS reads the picture's size from an SPS (after its NAL header), cropping included. ok=false for anything
// that doesn't read as an SPS as far as its cropping, or a size no encoder makes.
func parseSPS(b []byte) (w, h int, ok bool) {
	r := &bits{b: unescape(b)}
	profile := r.u(8)
	r.u(8) // constraint flags
	r.u(8) // level
	if r.ue() > 31 {
		return 0, 0, false
	}
	chroma := uint32(1)
	separate := false
	switch profile {
	case 100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135:
		chroma = r.ue()
		if chroma > 3 {
			return 0, 0, false
		}
		if chroma == 3 {
			separate = r.u(1) == 1
		}
		if r.ue() > 6 || r.ue() > 6 { // bit depths, less 8
			return 0, 0, false
		}
		r.u(1)           // qpprime_y_zero_transform_bypass
		if r.u(1) == 1 { // scaling matrices
			lists := 8
			if chroma == 3 {
				lists = 12
			}
			for i := 0; i < lists && !r.bad; i++ {
				if r.u(1) == 1 {
					size := 16
					if i >= 6 {
						size = 64
					}
					last, next := int32(8), int32(8)
					for j := 0; j < size && !r.bad; j++ {
						if next != 0 {
							d := r.se()
							if d < -128 || d > 127 {
								return 0, 0, false
							}
							next = (last + d + 256) % 256
						}
						if next != 0 {
							last = next
						}
					}
				}
			}
		}
	}
	if r.ue() > 12 { // log2_max_frame_num, less 4
		return 0, 0, false
	}
	switch poc := r.ue(); poc {
	case 0:
		if r.ue() > 12 {
			return 0, 0, false
		}
	case 1:
		r.u(1)
		r.se()
		r.se()
		n := r.ue()
		if n > 255 {
			return 0, 0, false
		}
		for i := uint32(0); i < n && !r.bad; i++ {
			r.se()
		}
	case 2:
	default:
		return 0, 0, false
	}
	if r.ue() > 16 { // max_num_ref_frames
		return 0, 0, false
	}
	r.u(1) // gaps_in_frame_num_value_allowed
	mbW := r.ue() + 1
	mapH := r.ue() + 1
	frameOnly := r.u(1)
	if frameOnly == 0 {
		r.u(1) // mb_adaptive_frame_field
	}
	r.u(1) // direct_8x8_inference
	var cl, cr, ct, cb uint32
	if r.u(1) == 1 {
		cl, cr, ct, cb = r.ue(), r.ue(), r.ue(), r.ue()
	}
	if r.bad || mbW > 1024 || mapH > 1024 {
		return 0, 0, false
	}
	// Crop units (7.4.2.1.1): by the chroma format, doubled down the picture for fields
	ux, uy := uint32(1), 2-frameOnly
	if !separate && chroma != 0 {
		subW, subH := uint32(2), uint32(2)
		if chroma == 2 {
			subH = 1
		} else if chroma == 3 {
			subW, subH = 1, 1
		}
		ux, uy = subW, subH*(2-frameOnly)
	}
	fw := mbW * 16
	fh := mapH * 16 * (2 - frameOnly)
	cw, ch := ux*(cl+cr), uy*(ct+cb)
	if cw >= fw || ch >= fh {
		return 0, 0, false
	}
	w, h = int(fw-cw), int(fh-ch)
	if w < 16 || h < 16 || w > 16384 || h > 16384 {
		return 0, 0, false
	}
	return w, h, true
}
