import type { VoiceSound } from '@slandr/shared'
import { useVoiceStore } from '../stores/voiceStore'
import { useVoiceSettings } from './voiceSettings'

/**
 * The soundboard (0.9.11): the server tells everyone in a call that someone
 * played a sound, and each device plays the file itself, at the volume its
 * person chose (or not at all). It stops when whoever played it leaves, or
 * a moderator mutes them for everyone, the way their voice would.
 *
 * A sound plays to its own end (0.9.12). It used to be stopped by a clock
 * started when the server's word arrived, and at the first change in the
 * call if its player wasn't in this device's list of people: so a file slow
 * to load lost its tail, and with a join this device never heard of (the
 * server just imported, before a reload) every sound was cut short.
 */
type Output = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }

// What's sounding now, each with the way to stop it, so a change to the soundboard's volume or switch reaches it
const sounding = new Map<Output, () => void>()

// How long "played Ta-da" stays on their tile after a short sound has ended
const LINGER_MS = 900
// A file that never ends (it can't, at five seconds; this is for one that stalls) is let go
const GIVE_UP_MS = 15_000

export function soundPlayed(e: VoiceSound) {
  const { connection, deafened, participants } = useVoiceStore.getState()
  if (connection?.channelId !== e.channelId || connection.status === 'connecting') return

  const settings = useVoiceSettings.getState()
  // "Mute for me" covers what they play as well as what they say.
  const hear = settings.soundboard && settings.soundboardVolume > 0 && !deafened && !settings.volumes[e.userId]?.muted
  let audio: Output | null = null
  let unsubscribe = () => {}
  const quiet = () => {
    if (!audio) return
    audio.pause()
    sounding.delete(audio)
    audio = null
    window.clearTimeout(giveUp)
    unsubscribe()
  }
  const giveUp = window.setTimeout(quiet, GIVE_UP_MS)
  if (hear) {
    try {
      audio = new Audio(e.sound.url)
      audio.volume = Math.min(1, settings.soundboardVolume / 100)
      if (settings.speaker && audio.setSinkId) void audio.setSinkId(settings.speaker).catch(() => {})
      audio.addEventListener('ended', quiet)
      audio.addEventListener('error', quiet)
      sounding.set(audio, quiet)
      void audio.play().catch(quiet)
    } catch {
      audio = null
    }
  }

  // The mark on their tile: the newest sound's, for as long as the sound is said to run.
  const sound = { userId: e.userId, id: e.sound.id, name: e.sound.name, until: Date.now() + e.sound.durationMs }
  useVoiceStore.setState({ sound })
  window.setTimeout(() => { if (useVoiceStore.getState().sound === sound) useVoiceStore.setState({ sound: null }) }, e.sound.durationMs + LINGER_MS)

  if (!audio) { window.clearTimeout(giveUp); return }
  // Their voice would stop here, so their sound does: they left the call, a moderator muted them for everyone, you
  // left or deafened. "They left" means they were seen in the call and then weren't: someone this device never
  // saw join (a missed announcement) hasn't left.
  let seen = !!participants[e.channelId]?.some((p) => p.userId === e.userId)
  unsubscribe = useVoiceStore.subscribe((s) => {
    const them = s.participants[e.channelId]?.find((p) => p.userId === e.userId)
    if (them) seen = true
    if (s.connection?.channelId !== e.channelId || s.deafened || them?.serverMuted || (seen && !them)) quiet()
  })
}

/** The soundboard's volume or switch changed while a sound plays: it follows. */
useVoiceSettings.subscribe((s) => {
  for (const [audio, stop] of [...sounding]) {
    if (!s.soundboard || s.soundboardVolume === 0) stop()
    else audio.volume = Math.min(1, s.soundboardVolume / 100)
  }
})

/** A sound on its own, outside a call: the preview in server settings and before an upload. */
export function previewSound(url: string, onEnd?: () => void) {
  const settings = useVoiceSettings.getState()
  const audio: Output = new Audio(url)
  if (settings.speaker && audio.setSinkId) void audio.setSinkId(settings.speaker).catch(() => {})
  audio.addEventListener('ended', () => onEnd?.())
  audio.addEventListener('error', () => onEnd?.())
  void audio.play().catch(() => onEnd?.())
  return () => { audio.pause(); onEnd?.() }
}
