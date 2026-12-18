import { create } from 'zustand'
import { devicePref, onDevice, onDevicePrefs, setDevicePref } from './devicePrefs'
import type { SoundSetId } from './soundSets'

/**
 * Voice settings (5.10): saved on this device, not the account, since
 * microphones, speakers and rooms differ per device.
 */
export interface VoiceSettings {
  // Device ids ('' is the system default)
  microphone: string
  speaker: string
  camera: string
  // Your own camera shown like a mirror (only to you; others see it the right way round)
  mirror: boolean
  // Phones: the front camera (or the back one)
  frontCamera: boolean
  // Voice activity (sends while you talk) or push to talk (while a key is held)
  mode: 'voiceActivity' | 'pushToTalk'
  // Voice activity: automatic, or only sounds louder than `sensitivity` (0–100)
  autoSensitivity: boolean
  sensitivity: number
  // Push to talk: KeyboardEvent.code of the key
  pushToTalkKey: string
  noiseSuppression: boolean
  echoCancellation: boolean
  autoGain: boolean
  // Join and leave sounds, and a click when you mute
  sounds: boolean
  // How those sound, and a message and a mention outside a call (lib/soundSets.ts)
  soundSet: SoundSetId
  // The soundboard (0.9.11): hear what people play, and how loud (0–100 percent). Only what you hear.
  soundboard: boolean
  soundboardVolume: number
  // Your own screen share shown on the stage while you share (only to you); off saves a little work
  showMyShare: boolean
  // Cameras in a call (0.9.13): each cropped to fill its tile, or shown whole with the tile around it
  cameraFit: 'fill' | 'whole'
  // Per person, only what you hear (3.11): 0–200 percent, and muted for you.
  // Names are kept so Voice settings can list them.
  volumes: Record<string, { name: string; volume: number; muted?: boolean }>
  // The same for each person's screen share, apart from their voice: a game can be turned down without them
  shares: Record<string, { volume: number; muted?: boolean }>
  // The capture device last shared (0.10.2) and its sound: '' the sound paired with it, 'none' no sound, or a
  // microphone's deviceId. The dialog starts on them next time (the sound only for the same device).
  captureVideo: string
  captureSound: string
  // Where a screen or window share takes its sound from (0.10.2, "Sound from"): '' the shared screen's own sound, or an
  // input's deviceId, used from the start of the next share when it's listed then
  shareSoundFrom: string
  // Who's talking, as small avatars over a share you watch in full screen (0.10.2)
  fullLights: boolean
}

const DEFAULTS: VoiceSettings = {
  microphone: '', speaker: '', camera: '', mirror: true, frontCamera: true, mode: 'voiceActivity', autoSensitivity: true, sensitivity: 40, pushToTalkKey: 'Backquote',
  noiseSuppression: true, echoCancellation: true, autoGain: true, sounds: true, soundSet: 'click', soundboard: true, soundboardVolume: 60, showMyShare: true, cameraFit: 'fill', volumes: {}, shares: {},
  captureVideo: '', captureSound: '', shareSoundFrom: '',
  fullLights: true,
}

const KEY = 'slandr.voice'

// Click replaced Classic in 0.9.18 (the new set is mostly the same, so everyone moved over to it,
// and then Classic was removed): a device still saying Classic hears Click
const moved = (s: VoiceSettings): VoiceSettings => ((s.soundSet as string) === 'classic' ? { ...s, soundSet: 'click' } : s)

function load(): VoiceSettings {
  // The desktop app keeps these on the computer, for every instance (0.9.7).
  if (onDevice) return moved({ ...DEFAULTS, ...(devicePref('voice') as Partial<VoiceSettings> | undefined) })
  try {
    return moved({ ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') })
  } catch {
    return DEFAULTS
  }
}

interface VoiceSettingsState extends VoiceSettings {
  set: (change: Partial<VoiceSettings>) => void
  // Someone's volume and "Mute for me"; back to 100% and unmuted forgets them
  setPerson: (userId: string, name: string, change: { volume?: number; muted?: boolean }) => void
  resetPerson: (userId: string) => void
  // Someone's share: its volume and "Mute for me"; 100% and unmuted forgets it
  setShare: (userId: string, change: { volume?: number; muted?: boolean }) => void
}

export const useVoiceSettings = create<VoiceSettingsState>((set, get) => {
  const save = (change: Partial<VoiceSettings>) => {
    set(change)
    const { set: _s, setPerson: _p, resetPerson: _r, setShare: _h, ...settings } = get()
    if (onDevice) { void setDevicePref('voice', settings); return }
    try { localStorage.setItem(KEY, JSON.stringify(settings)) } catch { /* private mode: this visit only */ }
  }
  return {
    ...load(),
    set: save,
    setPerson: (userId, name, change) => {
      const before = get().volumes[userId] ?? { name, volume: 100 }
      const next = { ...before, ...change, name }
      const volumes = { ...get().volumes }
      if (next.volume === 100 && !next.muted) delete volumes[userId]
      else volumes[userId] = next
      save({ volumes })
    },
    resetPerson: (userId) => {
      const volumes = { ...get().volumes }
      delete volumes[userId]
      save({ volumes })
    },
    setShare: (userId, change) => {
      const next = { ...(get().shares[userId] ?? { volume: 100 }), ...change }
      const shares = { ...get().shares }
      if (next.volume === 100 && !next.muted) delete shares[userId]
      else shares[userId] = next
      save({ shares })
    },
  }
})

// Other tabs on this device change the same settings; in the app, other instances' pages.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => { if (e.key === KEY) useVoiceSettings.setState(load()) })
  if (onDevice) onDevicePrefs((section) => { if (section === 'voice') useVoiceSettings.setState(load()) })
}

/** "`", "Space", "F" for a KeyboardEvent.code. */
export function keyName(code: string) {
  if (code === 'Backquote') return '`'
  if (code === 'Space') return 'Space'
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Numpad')) return `Numpad ${code.slice(6)}`
  return code.replace(/(Left|Right)$/, ' ($1)')
}

/**
 * Trying calls through strict networks (docs/self-hosting/voice.md, TURN on port 443): with
 * sessionStorage 'slandr.relayOnly' set to '1', a call goes only through
 * TURN, as if the network blocked the voice ports. In sessionStorage since
 * 0.9.4, so it ends with the tab: left on in localStorage, it kept a browser
 * out of every call wherever TURN was off, with nothing saying why.
 */
export function relayOnly() {
  try { return sessionStorage.getItem('slandr.relayOnly') === '1' } catch { return false }
}
