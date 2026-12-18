// The voice gate (lib/voiceRoom.ts, noiseGate), on the audio thread. Sound
// quieter than the bar is sent as silence; the bar is a set sensitivity, or
// with automatic sensitivity a little above the room's own noise. It runs
// here, not on a timer in the page, because a browser slows a page's timers
// in a tab that isn't in front (to once a second), and a busy page delays
// them too: a gate that opens a second late cuts the start of every
// sentence. This thread keeps the audio's own time.
//
// The numbers are lib/audioLevel.ts's (levelOf's 0–100 scale, roomNoise):
// keep the two in step.
const QUIET = 18 // about −49 dBFS: nothing quieter counts as talking
const ABOVE_THE_ROOM = 12 // the bar sits about 7 dB over the room's noise
const LOUDEST_BAR = 55 // about −27 dBFS: a voice near the microphone always gets through
const LOOK_BACK = 3 // seconds: the room is about the quietest the microphone has been over this long
// …"about": the level that the quietest twentieth of that time was under. The very quietest moment is too often
// a gap in the sound (a device hiccup, a dropped buffer), and one gap would put the bar under the room for seconds.
const QUIETEST_SHARE = 0.05
const WINDOW = 0.02 // seconds of sound in one reading of the level
const LOOK_AHEAD = 0.04 // what's sent runs this far behind what's measured, so the gate is open before a word arrives
const HOLD = 0.35 // and stays open this long after the last sound over the bar
const EASE = 0.015 // seconds: how quickly it opens and closes (no click)

class VoiceGate extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const o = (options && options.processorOptions) || {}
    this.auto = o.auto !== false
    this.sensitivity = typeof o.sensitivity === 'number' ? o.sensitivity : 40
    this.port.onmessage = (e) => {
      if (typeof e.data.auto === 'boolean') this.auto = e.data.auto
      if (typeof e.data.sensitivity === 'number') this.sensitivity = e.data.sensitivity
    }
    // What's waiting to be sent, LOOK_AHEAD behind what came in
    this.line = new Float32Array(Math.ceil(sampleRate * LOOK_AHEAD) + 1)
    this.at = 0
    this.sum = 0
    this.count = 0
    this.windowSize = Math.round(sampleRate * WINDOW)
    this.readings = [] // { at, level } over the last LOOK_BACK seconds, smoothed and rounded
    this.counts = new Uint16Array(101) // how many of them at each level, so the bar is found without sorting
    this.smooth = null
    this.started = null
    this.bar = QUIET
    this.openUntil = -1
    this.gain = 0
    this.step = 1 - Math.exp(-1 / (EASE * sampleRate))
    this.told = 0
  }

  /** One reading of the level: where the bar is now, and whether the gate opens. */
  heard(level, now) {
    if (this.started === null) this.started = now
    // Silence counts as a reading: a microphone that is already cleaned (a headset's own gate, noise removal in
    // the system) is silent between words, and its room is silence. A stray gap is what QUIETEST_SHARE is for.
    this.smooth = this.smooth === null ? level : this.smooth + (level - this.smooth) * 0.5
    const rounded = Math.round(this.smooth)
    this.readings.push({ at: now, level: rounded })
    this.counts[rounded]++
    while (this.readings.length > 1 && this.readings[0].at < now - LOOK_BACK) this.counts[this.readings.shift().level]--
    // For its first seconds it lets through anything over QUIET, so a first word isn't lost to a guess.
    if (now - this.started < LOOK_BACK) this.bar = QUIET
    else {
      let floor = 0
      for (let under = 0, want = Math.floor(this.readings.length * QUIETEST_SHARE); floor < 100; floor++) {
        under += this.counts[floor]
        if (under > want) break
      }
      this.bar = this.readings.length ? Math.max(QUIET, Math.min(LOUDEST_BAR, floor + ABOVE_THE_ROOM)) : QUIET
    }
    if (level >= (this.auto ? this.bar : this.sensitivity)) this.openUntil = now + HOLD
    // The page shows the bar (your own glow follows it): a few times a second is plenty.
    if (++this.told >= 10) { this.told = 0; this.port.postMessage({ bar: this.bar, level }) }
  }

  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0]
    if (!out) return true
    const input = inputs[0] && inputs[0][0]
    const line = this.line
    for (let i = 0; i < out.length; i++) {
      const v = input ? input[i] : 0
      this.sum += v * v
      if (++this.count >= this.windowSize) {
        const db = 20 * Math.log10(Math.sqrt(this.sum / this.count) || 1e-8)
        this.heard(Math.max(0, Math.min(100, Math.round(((db + 60) / 60) * 100))), currentTime + i / sampleRate)
        this.sum = 0
        this.count = 0
      }
      const delayed = line[this.at]
      line[this.at] = v
      this.at = (this.at + 1) % line.length
      const open = currentTime + i / sampleRate < this.openUntil ? 1 : 0
      this.gain += (open - this.gain) * this.step
      out[i] = delayed * this.gain
    }
    return true
  }
}
registerProcessor('slandr-voice-gate', VoiceGate)
