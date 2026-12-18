/** Loudness of some samples, 0–100 (−60 dBFS and below is 0). */
export function levelOf(samples: Float32Array) {
  let sum = 0
  for (const v of samples) sum += v * v
  const db = 20 * Math.log10(Math.sqrt(sum / samples.length) || 1e-8)
  return Math.max(0, Math.min(100, Math.round(((db + 60) / 60) * 100)))
}

/** Loudness of some samples as RMS dBFS, unclamped: digital silence is −Infinity. */
export function dbfsOf(samples: Float32Array) {
  let sum = 0
  for (const v of samples) sum += v * v
  return 10 * Math.log10(sum / samples.length)
}

// Automatic sensitivity, on levelOf's scale (a step is 0.6 dB).
/** Nothing quieter than this ever counts as talking: about −49 dBFS. */
export const QUIET = 18
// The bar sits this far over the room's own noise: about 7 dB.
const ABOVE_THE_ROOM = 12
// However loud the room, a voice close to the microphone gets through: about −27 dBFS.
const LOUDEST_BAR = 55
// The room's noise is about the quietest the microphone has been over this long: speech pauses within it, a fan doesn't.
const LOOK_BACK_MS = 3000
// "About": the level the quietest twentieth of that time was under. The very quietest moment is too often a gap in
// the sound (a device hiccup), and one gap would put the bar under the room for seconds.
const QUIETEST_SHARE = 0.05

/**
 * Follows a room's background noise, for "Set sensitivity automatically":
 * give it the microphone's level as it comes and it answers with the level
 * that counts as talking right now, a little above about the quietest the
 * room has been lately. A fan that starts is the room within a few seconds; a
 * pause between words brings the bar straight back down. For its first
 * few seconds it lets through anything over QUIET, so nobody's first word
 * is lost to a guess.
 */
export function roomNoise() {
  const recent: { at: number; level: number }[] = []
  let smooth: number | null = null
  let started = 0
  return (level: number, now = Date.now()) => {
    if (!started) started = now
    // One reading jumps about; two or three together are the room. Silence counts: a microphone that's already
    // cleaned is silent between words, and its room is silence.
    smooth = smooth === null ? level : smooth + (level - smooth) * 0.5
    recent.push({ at: now, level: smooth })
    while (recent.length > 1 && recent[0].at < now - LOOK_BACK_MS) recent.shift()
    if (now - started < LOOK_BACK_MS || recent.length === 0) return QUIET
    const levels = recent.map((r) => r.level).sort((a, b) => a - b)
    const floor = levels[Math.floor(levels.length * QUIETEST_SHARE)]
    return Math.max(QUIET, Math.min(LOUDEST_BAR, Math.round(floor + ABOVE_THE_ROOM)))
  }
}
