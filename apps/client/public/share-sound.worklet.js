// A share's sound from the desktop app's Windows 10 helper (lib/shareSound.ts, 0.10.2), on the audio thread. The app
// hands the page a port carrying the computer's sound with Slandr's own left out ({ pcm: ArrayBuffer }, 16-bit
// stereo at 48 kHz, and { silence: frames }); the page passes that port in here, so the sound never goes through the
// page's own thread (a busy page would break it up). What comes in waits in a ring and goes out as the share's
// sound: it starts once START seconds are waiting, plays silence and waits for START again when it runs dry, and
// drops the oldest back to START when more than MOST is waiting (the app's thread was held up, then sent it all at
// once), so the share's sound never falls further behind its picture than that. Nothing here plays on this computer.
const RING = 1 // seconds the ring holds
const START = 0.04 // seconds waiting before it plays (also after running dry)
const MOST = 0.2 // seconds waiting before the oldest is dropped
const LARGEST = 19200 // bytes in one message of sound at most (100 ms; the app's own limit)

class ShareSoundRing {
  constructor(rate) {
    this.size = Math.max(1, Math.round(rate * RING))
    this.start = Math.round(rate * START)
    this.most = Math.round(rate * MOST)
    this.left = new Float32Array(this.size)
    this.right = new Float32Array(this.size)
    this.read = 0 // frames taken out so far
    this.written = 0 // frames put in so far
    this.playing = false
    this.underruns = 0 // times it ran dry while playing
    this.dropped = 0 // frames dropped as too late
    this.frames = 0 // frames that came in
  }

  get waiting() { return this.written - this.read }

  /** 16-bit little-endian stereo, left first: a whole number of frames, or it's refused (false). */
  pcm(buffer) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0 || buffer.byteLength > LARGEST || buffer.byteLength % 4 !== 0) return false
    const v = new DataView(buffer)
    const n = buffer.byteLength / 4
    for (let i = 0; i < n; i++) {
      const at = (this.written + i) % this.size
      this.left[at] = v.getInt16(i * 4, true) / 32768
      this.right[at] = v.getInt16(i * 4 + 2, true) / 32768
    }
    this.put(n)
    return true
  }

  /** Frames the computer played nothing for (a whole number, at most the ring's size). */
  silence(frames) {
    if (!Number.isInteger(frames) || frames <= 0) return false
    const n = Math.min(frames, this.size)
    for (let i = 0; i < n; i++) {
      const at = (this.written + i) % this.size
      this.left[at] = 0
      this.right[at] = 0
    }
    this.put(n)
    return true
  }

  put(n) {
    this.written += n
    this.frames += n
    if (this.waiting > this.most) {
      const drop = this.waiting - this.start
      this.read += drop
      this.dropped += drop
    }
  }

  /** The next `n` frames into the two channels' buffers: silence until START is waiting, and when it runs dry. */
  pull(left, right, n) {
    if (!this.playing) {
      if (this.waiting < this.start) { left.fill(0, 0, n); right.fill(0, 0, n); return }
      this.playing = true
    }
    const have = Math.min(n, this.waiting)
    for (let i = 0; i < have; i++) {
      const at = (this.read + i) % this.size
      left[i] = this.left[at]
      right[i] = this.right[at]
    }
    this.read += have
    if (have < n) {
      left.fill(0, have, n)
      right.fill(0, have, n)
      this.playing = false
      this.underruns++
    }
  }

  stats() {
    return { waiting: this.waiting, playing: this.playing, underruns: this.underruns, dropped: this.dropped, frames: this.frames }
  }
}

class ShareSound extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ring = new ShareSoundRing(sampleRate)
    this.source = null
    this.closed = false
    this.refused = 0 // messages that weren't sound
    this.port.onmessage = (e) => {
      const d = e.data
      if (!d || typeof d !== 'object') return
      // The app's port, once: the sound comes straight here from now on
      if (d.port && !this.source && !this.closed) {
        this.source = d.port
        this.source.onmessage = (m) => this.take(m.data)
      } else if (d.stats) this.port.postMessage({ stats: { ...this.ring.stats(), refused: this.refused, port: !!this.source } })
      else if (d.close) this.close()
    }
  }

  take(d) {
    if (this.closed) return
    const ok = d && typeof d === 'object' && ('pcm' in d ? this.ring.pcm(d.pcm) : 'silence' in d ? this.ring.silence(d.silence) : false)
    if (!ok) this.refused++
  }

  close() {
    this.closed = true
    if (this.source) { this.source.onmessage = null; this.source.close() }
    this.source = null
  }

  process(_inputs, outputs) {
    const out = outputs[0]
    if (this.closed || !out || !out[0]) return !this.closed
    this.ring.pull(out[0], out[1] ?? out[0], out[0].length)
    return true
  }
}

registerProcessor('slandr-share-sound', ShareSound)
