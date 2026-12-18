import { useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import type { Track } from 'livekit-client'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { andList } from '../../lib/clock'
import { blockedHelp } from '../../lib/pwa'
import { useVoiceStore, type MediaProblem } from '../../stores/voiceStore'

/**
 * A camera or screen share (0.5.0). LiveKit attaches the track itself, so it
 * sees how big the video is shown and sends only that much (adaptive
 * stream). Sound comes separately, so the element is always muted.
 *
 * `cover` and `contain` fill the box that holds it. `whole` (0.9.13) is the
 * picture at its own shape, as large as its box allows, with corners of its
 * own: the box must be a size container that centers it
 * (`flex items-center justify-center [container-type:size]`).
 */
export function VideoView({ track, mirror, fit = 'cover', label, onShape, onFrame }: {
  track: Track; mirror?: boolean; fit?: 'cover' | 'contain' | 'whole'; label?: string
  // Told the picture's shape (width over height), 16:9 until the video says: the stage sizes itself by it. Pass a function that stays the same (a state setter)
  onShape?: (ratio: number) => void
  // Told when this element has a frame of the track to show: a camera nobody was drawing is paused, and has none for a moment
  // after it is asked for (the speaker's stage keeps the last picture until then). Pass a function that stays the same
  onFrame?: (track: Track) => void
}) {
  const ref = useRef<HTMLVideoElement>(null)
  // Width over height, which only the video knows; 16:9 until it says
  const [ratio, setRatio] = useState(16 / 9)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    track.attach(el)
    const ready = () => onFrame?.(track)
    if (onFrame) {
      if (el.readyState >= 2 && el.videoWidth) ready()
      else el.addEventListener('loadeddata', ready, { once: true })
    }
    return () => { el.removeEventListener('loadeddata', ready); track.detach(el) }
  }, [track, onFrame])
  const watched = !!onShape
  // Apart from attaching: a new shape must never detach and attach the track again.
  useEffect(() => {
    const el = ref.current
    if (!el || (fit !== 'whole' && !watched)) return
    // The sizes LiveKit switches between differ by a pixel: only a real change of shape counts.
    const read = () => {
      if (!el.videoWidth || !el.videoHeight) return
      const now = el.videoWidth / el.videoHeight
      setRatio((was) => (Math.abs(now - was) / was < 0.01 ? was : now))
    }
    read()
    el.addEventListener('loadedmetadata', read)
    el.addEventListener('resize', read)
    return () => { el.removeEventListener('loadedmetadata', read); el.removeEventListener('resize', read) }
  }, [fit, watched])
  useEffect(() => { onShape?.(ratio) }, [ratio, onShape])
  const whole = fit === 'whole'
  return (
    // Not a stop for the Tab key: Firefox makes every <video> one, and nothing can be done on it. A screen reader still finds it by its name
    <video ref={ref} autoPlay playsInline muted tabIndex={-1} aria-label={label}
      style={whole ? { aspectRatio: String(ratio), width: `min(100cqw, 100cqh * ${ratio})` } : undefined}
      className={`${whole ? 'shrink-0 rounded-10 object-cover' : `absolute inset-0 h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain'}`} ${mirror ? '-scale-x-100' : ''}`} />
  )
}

/**
 * Your camera and screen share in the call you're in: whether you may, what
 * a moderator stopped (3.46), and whether the channel's screen-share places
 * are all taken (the instance's screenSharesPerChannel).
 */
export function useVideoControls() {
  const me = useAuthStore((s) => s.user?.id)
  const connection = useVoiceStore((s) => s.connection)
  const camera = useVoiceStore((s) => s.camera)
  const sharing = useVoiceStore((s) => s.sharing)
  const people = useVoiceStore((s) => (s.connection ? s.participants[s.connection.channelId] : undefined))
  const limit = useInstanceStore((s) => s.info?.screenSharesPerChannel ?? 1)
  // Call capacity (0.9.0): the server's cameras and screen shares at once, and the instance's
  // A call in a DM or a group (0.9.18) has no server's capacity to say: its places are the instance's, refused as they run out
  const capacity = useVoiceStore((s) => (s.connection?.serverId ? s.capacity[s.connection.serverId] : undefined))
  const mine = people?.find((p) => p.userId === me)
  const sharers = people?.filter((p) => p.screen && p.userId !== me) ?? []
  const connected = connection?.status === 'connected'
  // Where the places ran out, if they did: the server's, or the instance's across all servers
  const fullAt = (kind: 'cameras' | 'screens'): 'server' | 'instance' | null => {
    if (!capacity) return null
    if (capacity[kind].used >= capacity[kind].limit) return 'server'
    if (capacity.instance[kind].used >= capacity.instance[kind].limit) return 'instance'
    return null
  }
  const cameraFullAt = camera ? null : fullAt('cameras')
  const shareFullAt = sharing ? null : sharers.length >= limit ? 'channel' as const : fullAt('screens')
  return {
    canVideo: !!connection?.canVideo,
    connected,
    camera,
    sharing,
    cameraLocked: !!mine?.serverVideoOff,
    shareLocked: !!mine?.serverScreenOff,
    // Everyone's places are taken (you'd be told "Someone is already sharing"), and where
    shareFull: !!shareFullAt,
    shareFullAt,
    cameraFull: !!cameraFullAt,
    cameraFullAt,
    capacity,
    sharers,
    toggleCamera: () => void useVoiceStore.getState().toggleCamera(),
    toggleSharing: () => void useVoiceStore.getState().toggleSharing(),
  }
}

/** What went wrong with your camera or screen share, in words (the reader's language; a refusal's message as the server wrote it). */
export function mediaProblemText(problem: MediaProblem, nameOf: (id: string) => string | undefined) {
  const t = i18n.t.bind(i18n)
  switch (problem.kind) {
    case 'camera-blocked': {
      const help = blockedHelp('camera')
      return help ? t('Your camera is blocked. {{steps}}', { steps: help }) : t('Your camera is blocked. Click the icon to the left of the address, allow the camera, then try again.')
    }
    case 'camera-failed': return t("Couldn't turn on your camera. Another app may be using it.")
    case 'camera-refused': return problem.message
    case 'share-taken': {
      // Who's sharing, listed as the language lists them (lib/clock's andList): "Ana and Ben", "Ana, Ben and Cy"; one
      // whose name isn't known is "Someone", a sentence of its own when alone (a pronoun isn't a name), a name in a list
      const who = problem.sharing.map(nameOf)
      return who.length === 1 ? (who[0] ? t('{{name}} is already sharing. You can share when a place is free.', { name: who[0] }) : t('Someone is already sharing. You can share when a place is free.'))
        : who.length ? t('{{people}} are already sharing. You can share when a place is free.', { people: andList(who.map((name) => name ?? t('Someone'))) })
        : t('Someone is already sharing. You can share when they stop.')
    }
    case 'share-refused': return problem.message
    case 'share-failed': return t("Couldn't share your screen. Try again.")
    case 'camera-too-big': return t('Your camera can’t send video as small as calls here allow ({{step}}), so it stayed off.', { step: problem.step })
    case 'share-too-big': return t('This screen can’t be sent as small as calls here allow ({{step}}), so it isn’t shared.', { step: problem.step })
    case 'capture-failed':
      if (problem.busy) return problem.device ? t('Another app is using {{device}}. Close it there (OBS, or the device’s own app), then try again.', { device: problem.device }) : t('Another app is using the capture device. Close it there (OBS, or the device’s own app), then try again.')
      return problem.device ? t('Couldn’t share {{device}}. Try again.', { device: problem.device }) : t('Couldn’t share the capture device. Try again.')
    case 'share-no-sound': return t('Your screen is shared without its sound: the app couldn’t take the computer’s sound this time.')
    case 'share-sound-stopped': return t('Your share’s sound stopped: the app lost the computer’s sound. The picture is still shared.')
    case 'capture-too-big': return problem.device
      ? t('{{device}} can’t be sent as small as calls here allow ({{step}}), so it isn’t shared.', { device: problem.device, step: problem.step })
      : t('This capture device can’t be sent as small as calls here allow ({{step}}), so it isn’t shared.', { step: problem.step })
  }
}

/** Whose screen is showing, for a label ("Jonas's screen"), in the reader's language; "Someone’s screen" while the name isn't known. */
export const screenLabel = (name: string | undefined) => (name ? i18n.t('{{name}}’s screen', { name }) : i18n.t('Someone’s screen'))
