import { useVoiceSettings } from './voiceSettings'
import { playSound, type SoundSlot } from './soundSets'

// Join, leave, mute and unmute sounds (5.10), from the sound set picked in
// Voice settings (lib/soundSets.ts). Off when "Join and leave sounds" is.
function callSound(slot: SoundSlot) {
  if (!useVoiceSettings.getState().sounds) return
  playSound(slot)
}

export const voiceSounds = {
  // Someone (or you) joined your channel
  join: () => callSound('join'),
  // Someone left it (or you did)
  leave: () => callSound('leave'),
  mute: () => callSound('mute'),
  unmute: () => callSound('unmute'),
  // A place to talk is kept for you, or your new-member wait ended (0.9.18, part seven): said even with the call's
  // sounds off, since the place is kept only 15 seconds. The set's join sound
  turn: () => playSound('join'),
}
