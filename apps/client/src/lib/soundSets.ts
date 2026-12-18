import { tk } from '@slandr/shared'
import { useVoiceSettings } from './voiceSettings'

/**
 * Slandr's sounds, in sets a person picks from (Voice settings): in a call,
 * someone joining or leaving and you muting or unmuting; outside one, a
 * message and a mention; and a call ringing you (0.9.18), a short phrase the
 * ring repeats until it's answered. Every sound is made on the spot with Web Audio, so
 * there are no audio files to fetch or license. A set is a timbre (a tone
 * with an optional overtone, a few milliseconds of filtered noise for the
 * snap, and a filter for brightness) and, for each sound, a few pitched hits.
 * Every set came out of the Sound Lab, which generates, breeds and tunes sets
 * with this same synth (Classic, the set Slandr had until 0.9.18, gave way to Click).
 */

export type SoundSlot = 'join' | 'leave' | 'mute' | 'unmute' | 'message' | 'mention' | 'ring'
export type SoundSetId = 'click' | 'blip' | 'chime' | 'sine' | 'wood'
// A device that hasn't picked a set hears this one (Click since 0.9.18, when it replaced Classic; voiceSettings' default says the same)
export const DEFAULT_SOUND_SET: SoundSetId = 'click'

interface Timbre {
  wave: OscillatorType
  attack: number // seconds to full
  decay: number // seconds from the hit to silence
  drop: number // the pitch it bends to, as a ratio (under 1 falls, over 1 rises)
  glide: number // seconds the bend takes
  toneMix: number
  partialRatio: number // the overtone's pitch, as a ratio
  partialMix: number
  snapType: BiquadFilterType
  snapRatio: number // the snap's filter, as a ratio of the hit's pitch
  snapQ: number
  snapDecay: number
  snapMix: number
  cutoff: number // a low-pass over the whole sound; 19 kHz and up is none
}
interface Sound {
  level: number
  hits: [pitch: number, at: number][]
  // A sound may differ from its set's timbre (the alerts ring longer)
  timbre?: Partial<Timbre>
}
export interface SoundSet {
  id: SoundSetId
  name: string
  hint: string
  trim: number // the set's loudness, matched to the old Classic set's join when it was made
  timbre: Timbre
  sounds: Record<SoundSlot, Sound>
}

export const SOUND_SLOTS: SoundSlot[] = ['join', 'leave', 'mute', 'unmute', 'message', 'mention', 'ring']
// (the slots' names and the sets' hints marked for the catalog, translated where they're drawn; a set's name is a name)
export const SOUND_NAMES: Record<SoundSlot, string> = { join: tk('Join'), leave: tk('Leave'), mute: tk('Mute'), unmute: tk('Unmute'), message: tk('Message'), mention: tk('Mention'), ring: tk('Ring') }

export const SOUND_SETS: Record<SoundSetId, SoundSet> = {
  // Click loom, from the Sound Lab (2026-10-20); its ring is its mention's notes as a trill, as Wood's is
  click: {
    id: 'click', name: 'Click', hint: tk('Crisp, bright clicks in a call, a double tap for a message.'), trim: 1.384,
    timbre: { wave: 'triangle', attack: 0.003021, decay: 0.03471, drop: 0.7917, glide: 0.02475, toneMix: 0.8356, partialRatio: 2.173, partialMix: 0, snapType: 'bandpass', snapRatio: 1.969, snapQ: 2.521, snapDecay: 0.01329, snapMix: 0.4886, cutoff: 6687 },
    sounds: {
      join: { level: 0.2, hits: [[1236, 0], [1651, 0.06752]] },
      leave: { level: 0.2, hits: [[1175, 0], [879.9, 0.06752]] },
      mute: { level: 0.12, hits: [[581, 0]] },
      unmute: { level: 0.12, hits: [[922, 0]] },
      message: { level: 0.14, hits: [[1236, 0], [1236, 0.1089]], timbre: { decay: 0.06007 } },
      mention: { level: 0.17, hits: [[1236, 0], [1558, 0.08579], [1855, 0.1716]], timbre: { decay: 0.06131 } },
      ring: { level: 0.19, hits: [[1236, 0], [1558, 0.1], [1236, 0.2], [1558, 0.3], [1236, 0.7], [1558, 0.8], [1236, 0.9], [1558, 1]], timbre: { decay: 0.07 } },
    },
  },
  blip: {
    id: 'blip', name: 'Blip', hint: tk('Soft, low blips, like an old console.'), trim: 4.576,
    timbre: { wave: 'sawtooth', attack: 0.004203, decay: 0.1055, drop: 0.905, glide: 0.03599, toneMix: 0.1592, partialRatio: 2.176, partialMix: 0, snapType: 'highpass', snapRatio: 1.435, snapQ: 0.8836, snapDecay: 0.002, snapMix: 0, cutoff: 3449 },
    sounds: {
      join: { level: 0.2, hits: [[668.7, 0], [838.3, 0.0593]] },
      leave: { level: 0.2, hits: [[577.8, 0], [418.5, 0.0624]] },
      mute: { level: 0.12, hits: [[335, 0]] },
      unmute: { level: 0.12, hits: [[562.5, 0]] },
      message: { level: 0.14, hits: [[750.3, 0], [750.3, 0.09]], timbre: { decay: 0.1477 } },
      mention: { level: 0.17, hits: [[842.6, 0], [1061.6, 0.08], [1263.8, 0.16]], timbre: { decay: 0.1899 } },
      ring: { level: 0.17, hits: [[842.6, 0], [1061.6, 0.09], [1263.8, 0.18], [1061.6, 0.36], [1263.8, 0.45], [1061.6, 0.82], [1263.8, 0.91]], timbre: { decay: 0.17 } },
    },
  },
  chime: {
    id: 'chime', name: 'Chime', hint: tk('Small bells that ring a little longer.'), trim: 0.3894,
    timbre: { wave: 'sine', attack: 0.00867, decay: 0.4036, drop: 1, glide: 0.02, toneMix: 0.8151, partialRatio: 2.5, partialMix: 0.3496, snapType: 'highpass', snapRatio: 2, snapQ: 1, snapDecay: 0.004, snapMix: 0, cutoff: 20000 },
    sounds: {
      join: { level: 0.2, hits: [[802.3, 0], [1071, 0.0927]] },
      leave: { level: 0.2, hits: [[762.2, 0], [571, 0.0927]] },
      mute: { level: 0.12, hits: [[509.5, 0]] },
      unmute: { level: 0.12, hits: [[680.2, 0]] },
      message: { level: 0.14, hits: [[900.2, 0], [900.2, 0.09]], timbre: { decay: 0.565 } },
      mention: { level: 0.17, hits: [[1010.9, 0], [1273.7, 0.08], [1516.3, 0.16]], timbre: { decay: 0.7265 } },
      ring: { level: 0.15, hits: [[1010.9, 0], [1273.7, 0.12], [1516.3, 0.24], [1273.7, 0.62], [1516.3, 0.74]], timbre: { decay: 0.62 } },
    },
  },
  // Chime a53g, from the Sound Lab (2026-10-20): a sine bell whose notes rise as they ring
  sine: {
    id: 'sine', name: 'Sine', hint: tk('Clear, pure tones that lift a little as they ring.'), trim: 0.336,
    timbre: { wave: 'sine', attack: 0.01044, decay: 0.6137, drop: 1.382, glide: 0.04172, toneMix: 0.9052, partialRatio: 2.323, partialMix: 0.2343, snapType: 'highpass', snapRatio: 3.117, snapQ: 2.257, snapDecay: 0.002961, snapMix: 0, cutoff: 20000 },
    sounds: {
      join: { level: 0.2, hits: [[1031, 0], [1307, 0.1034]] },
      leave: { level: 0.2, hits: [[1009, 0], [810.8, 0.1034]] },
      mute: { level: 0.12, hits: [[616.4, 0]] },
      unmute: { level: 0.12, hits: [[826.5, 0]] },
      message: { level: 0.14, hits: [[1132, 0], [1067, 0.1004]], timbre: { decay: 0.8 } },
      mention: { level: 0.17, hits: [[1262, 0], [1605, 0.08923], [2038, 0.1784]], timbre: { decay: 0.4984 } },
      ring: { level: 0.15, hits: [[1262, 0], [1605, 0.12], [2038, 0.24], [1605, 0.62], [2038, 0.74]], timbre: { decay: 0.45 } },
    },
  },
  wood: {
    id: 'wood', name: 'Wood', hint: tk('Short wooden knocks.'), trim: 1.041,
    timbre: { wave: 'triangle', attack: 0.002562, decay: 0.04494, drop: 0.9277, glide: 0.01946, toneMix: 0.9236, partialRatio: 2.925, partialMix: 0.2909, snapType: 'bandpass', snapRatio: 1.414, snapQ: 4.688, snapDecay: 0.01505, snapMix: 0.7292, cutoff: 8258 },
    sounds: {
      join: { level: 0.2, hits: [[520.7, 0], [736.3, 0.06541]] },
      leave: { level: 0.2, hits: [[494.7, 0], [349.8, 0.06541]] },
      mute: { level: 0.12, hits: [[252.8, 0]] },
      unmute: { level: 0.12, hits: [[337.5, 0]] },
      message: { level: 0.14, hits: [[584.2, 0], [584.2, 0.09]], timbre: { decay: 0.06292 } },
      mention: { level: 0.17, hits: [[656.1, 0], [826.7, 0.08], [984.1, 0.16]], timbre: { decay: 0.08089 } },
      ring: { level: 0.19, hits: [[656.1, 0], [826.7, 0.1], [656.1, 0.2], [826.7, 0.3], [656.1, 0.7], [826.7, 0.8], [656.1, 0.9], [826.7, 1]], timbre: { decay: 0.07 } },
    },
  },
}

export const soundSetOf = (id: string | undefined): SoundSet => SOUND_SETS[id as SoundSetId] ?? SOUND_SETS[DEFAULT_SOUND_SET]
export const hasSound = (slot: SoundSlot, id?: string) => soundSetOf(id ?? useVoiceSettings.getState().soundSet).sounds[slot].hits.length > 0

let context: AudioContext | null = null
let noise: AudioBuffer | null = null

function noiseBuffer(ctx: BaseAudioContext) {
  if (noise && noise.sampleRate === ctx.sampleRate) return noise
  noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.1), ctx.sampleRate)
  const data = noise.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  return noise
}
const highest = (ctx: BaseAudioContext) => ctx.sampleRate * 0.475

// One pitched tone: up to full in `attack`, gone by `decay`, bending by `drop` over `glide`
function tone(ctx: BaseAudioContext, out: AudioNode, t: number, pitch: number, wave: OscillatorType, T: Timbre, peak: number) {
  const f = Math.min(pitch, highest(ctx))
  const osc = ctx.createOscillator()
  osc.type = wave
  if (Math.abs(T.drop - 1) > 0.001) {
    osc.frequency.setValueAtTime(f, t)
    osc.frequency.exponentialRampToValueAtTime(Math.min(highest(ctx), Math.max(20, f * T.drop)), t + T.glide)
  } else {
    osc.frequency.value = f
  }
  const env = ctx.createGain()
  const end = Math.max(T.decay, T.attack + 0.004)
  env.gain.setValueAtTime(0.0001, t)
  env.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + T.attack)
  env.gain.exponentialRampToValueAtTime(0.0001, t + end)
  osc.connect(env).connect(out)
  osc.start(t)
  osc.stop(t + end + 0.01)
}

// A few milliseconds of filtered noise: the snap of a key or a knock
function snap(ctx: BaseAudioContext, out: AudioNode, t: number, pitch: number, T: Timbre) {
  const src = ctx.createBufferSource()
  src.buffer = noiseBuffer(ctx)
  const filter = ctx.createBiquadFilter()
  filter.type = T.snapType
  filter.frequency.value = Math.min(highest(ctx), Math.max(30, pitch * T.snapRatio))
  filter.Q.value = T.snapQ
  const env = ctx.createGain()
  env.gain.setValueAtTime(T.snapMix, t)
  env.gain.exponentialRampToValueAtTime(0.0001, t + T.snapDecay)
  src.connect(filter).connect(env).connect(out)
  src.start(t)
  src.stop(t + T.snapDecay + 0.008)
}

/** Schedules one sound of a set at `t0` on a context (a live one, or an offline one for a test). */
export function scheduleSound(ctx: BaseAudioContext, destination: AudioNode, set: SoundSet, slot: SoundSlot, t0: number) {
  const sound = set.sounds[slot]
  const T: Timbre = sound.timbre ? { ...set.timbre, ...sound.timbre } : set.timbre
  const out = ctx.createGain()
  out.gain.value = sound.level * set.trim
  if (T.cutoff < 19000) {
    const lowpass = ctx.createBiquadFilter()
    lowpass.type = 'lowpass'
    lowpass.frequency.value = Math.min(T.cutoff, highest(ctx))
    lowpass.Q.value = 0.7
    out.connect(lowpass).connect(destination)
  } else {
    out.connect(destination)
  }
  for (const [pitch, at] of sound.hits) {
    const t = t0 + at
    if (T.toneMix > 0.001) {
      tone(ctx, out, t, pitch, T.wave, T, T.toneMix)
      if (T.partialMix > 0.001) tone(ctx, out, t, pitch * T.partialRatio, 'sine', T, T.toneMix * T.partialMix)
    }
    if (T.snapMix > 0.005) snap(ctx, out, t, pitch, T)
  }
}

/** Plays one sound of a set: the one picked in Voice settings unless another is named (a preview). */
export function playSound(slot: SoundSlot, setId?: SoundSetId) {
  const set = soundSetOf(setId ?? useVoiceSettings.getState().soundSet)
  if (!set.sounds[slot].hits.length) return
  try {
    const ctx = (context ??= new AudioContext())
    if (ctx.state === 'suspended') void ctx.resume()
    scheduleSound(ctx, ctx.destination, set, slot, ctx.currentTime + 0.01)
  } catch {
    // No audio here (or not allowed yet): stay quiet.
  }
}
