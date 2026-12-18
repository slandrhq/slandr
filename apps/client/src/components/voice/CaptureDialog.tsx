import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { captureConstraints, captureName, captureOrder, fitWithin, isCallMic, likelyCapture, pairSound, retakeAtStep, type CaptureStep } from '../../lib/capture'
import { levelOf } from '../../lib/audioLevel'
import { refreshDevices, useMediaDevices } from '../../lib/mediaDevices'
import { useVoiceSettings } from '../../lib/voiceSettings'
import { useAuthStore } from '../../stores/authStore'
import { callDevices, useVoiceStore } from '../../stores/voiceStore'
import { mediaProblemText } from './Video'
import { WarningIcon } from './icons'

// Not a device of its own: the system's choice, which follows whatever the computer's default is
const SYSTEM = new Set(['', 'default', 'communications'])
// Asked of a device while the call's own step isn't known (it always is in a call)
const NO_STEP: CaptureStep = { width: 1920, height: 1080, fps: 30 }
type Problem = 'blocked' | 'busy' | 'unplugged' | 'failed'

// What a getUserMedia refusal means here
const refusal = (err: unknown): Problem => {
  const name = (err as Error | null)?.name
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : name === 'NotReadableError' || name === 'AbortError' ? 'busy' : 'failed'
}
const stopTrack = (t: MediaStreamTrack | null) => t?.stop()

/**
 * Share a capture device (0.10.2): a capture card, or any camera, out into the call as a share. Video (the device),
 * Sound (its own, paired; another; or No sound), a live preview with the sound's level (never played), then Go live.
 * The tracks the preview opened are the ones that go live (the device is opened once: many cards can't be opened
 * twice); from Go live on they are the call's, and Cancel, Escape or the dimmed page stop every one of them.
 */
function CaptureDialog({ chosen, onClose }: { chosen: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const ids = { video: useId(), sound: useId(), about: useId(), waiting: useId() }
  const devices = useMediaDevices()
  const me = useAuthStore((s) => s.user?.id)
  const cameraOn = useVoiceStore((s) => s.camera)
  // The call reconnecting: nothing can go live until it's back (the dialog stays, its preview still open)
  const connected = useVoiceStore((s) => s.connection?.status === 'connected')
  // A moderator turned off your share's sound in this call: the picture goes out alone
  const soundOff = useVoiceStore((s) => !!(s.connection && s.participants[s.connection.channelId]?.find((p) => p.userId === me)?.serverScreenSoundOff))
  const call = callDevices()
  const step = call?.step ?? NO_STEP

  const videos = captureOrder(devices.filter((d) => d.kind === 'videoinput' && !SYSTEM.has(d.deviceId)))
  const audioInputs = devices.filter((d) => d.kind === 'audioinput')
  const sounds = audioInputs.filter((d) => !SYSTEM.has(d.deviceId))
  const [listed, setListed] = useState(false)
  const [videoId, setVideoId] = useState<string | null>(null)
  const [soundId, setSoundId] = useState<string>('none')
  const [paired, setPaired] = useState<string | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [soundProblem, setSoundProblem] = useState(false)
  const [showing, setShowing] = useState(false)
  const [soundReady, setSoundReady] = useState(false)
  const [facts, setFacts] = useState<{ width: number; height: number; fps: number } | null>(null)
  const [level, setLevel] = useState(0)
  const [going, setGoing] = useState(false)
  // Try again: the same device opened afresh
  const [attempt, setAttempt] = useState(0)

  // The tracks the preview holds, until they go live or the dialog closes; a newer open makes an older one's answer stale
  const picture = useRef<MediaStreamTrack | null>(null)
  const sound = useRef<MediaStreamTrack | null>(null)
  const pictureAsk = useRef(0)
  const soundAsk = useRef(0)
  const closed = useRef(false)
  const view = useRef<HTMLVideoElement>(null)

  const deviceName = (id: string | null) => captureName(videos.find((d) => d.deviceId === id)?.label ?? '')

  // The sound that goes with a device: the one chosen last time with it, else its own (paired), else none
  const soundFor = (id: string, list: MediaDeviceInfo[]) => {
    const info = list.find((d) => d.kind === 'videoinput' && d.deviceId === id)
    const audio = list.filter((d) => d.kind === 'audioinput')
    const callMic = callDevices()?.mic ?? ''
    const pair = pairSound(info ?? { deviceId: id, label: '' }, audio, callMic)
    const saved = useVoiceSettings.getState()
    // (a remembered sound that is your microphone in this call now can't be its sound: as if none was remembered)
    const remembered = saved.captureVideo === id && !isCallMic(saved.captureSound, audio, callMic) ? saved.captureSound : ''
    setPaired(pair)
    setSoundId(remembered === 'none' ? 'none' : remembered && audio.some((d) => d.deviceId === remembered) ? remembered : pair ?? 'none')
  }

  // As it opens: the devices listed again; with none named yet (the camera not allowed here), one opened to ask, then
  // listed again. Then the device it starts on: the one chosen in the desktop app's picker, else the one shared last
  // time, else one that looks like a capture card, else the first that isn't your camera in this call
  useEffect(() => {
    let gone = false
    void (async () => {
      let list = await refreshDevices()
      const cams = list.filter((d) => d.kind === 'videoinput')
      if (cams.length && !cams.some((d) => d.label)) {
        try {
          const asked = await navigator.mediaDevices.getUserMedia({ video: true })
          asked.getTracks().forEach((tr) => tr.stop())
        } catch (err) {
          if (!gone) { setProblem(refusal(err)); setListed(true) }
          return
        }
        list = await refreshDevices()
      }
      if (gone) return
      const named = list.filter((d) => d.kind === 'videoinput' && !SYSTEM.has(d.deviceId))
      const saved = useVoiceSettings.getState()
      const has = (id: string | null) => !!id && named.some((d) => d.deviceId === id)
      const start = has(chosen) ? chosen : has(saved.captureVideo) ? saved.captureVideo : likelyCapture(named, callDevices()?.camera || saved.camera)
      setListed(true)
      if (start) { setVideoId(start); soundFor(start, list) }
    })()
    return () => { gone = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // The picture: opened at the call's screen step whenever the device changes (or Try again)
  useEffect(() => {
    if (!videoId) return
    const ask = ++pictureAsk.current
    stopTrack(picture.current)
    picture.current = null
    setShowing(false); setFacts(null); setProblem(null)
    if (view.current) view.current.srcObject = null
    const open = () => navigator.mediaDevices.getUserMedia({ video: captureConstraints(step, videoId, null).video })
    open().then(async (stream) => {
      let track = stream.getVideoTracks()[0]
      if (ask !== pictureAsk.current || closed.current || !track) { stream.getTracks().forEach((tr) => tr.stop()); return }
      // Scaled to the step as it will go out (the share's own scaleToStep), so the preview and its size line are what's sent
      const opened = track.getSettings()
      const size = fitWithin(opened.width ?? 0, opened.height ?? 0, step)
      if (size) await track.applyConstraints({ ...track.getConstraints(), width: { ideal: size.width, max: size.width }, height: { ideal: size.height, max: size.height }, resizeMode: 'crop-and-scale' } as MediaTrackConstraints).catch(() => {})
      // ...and opened again at the step where the engine kept its size, as the share's own check does (goOut); a device
      // that won't open that small is shown as it opens, and Go live then says it's too big
      if (ask === pictureAsk.current && !closed.current) {
        try {
          track = await retakeAtStep(track, step).catch(async () => (await open()).getVideoTracks()[0])
        } catch (err) {
          if (ask === pictureAsk.current && !closed.current) setProblem(refusal(err))
          return
        }
      }
      if (ask !== pictureAsk.current || closed.current || !track) { track?.stop(); return }
      track.contentHint = 'motion'
      picture.current = track
      // Unplugged (or taken by the system) while it shows
      track.addEventListener('ended', () => { if (picture.current === track) { track.stop(); picture.current = null; setShowing(false); setFacts(null); setProblem('unplugged') } })
      if (view.current) view.current.srcObject = new MediaStream([track])
      const s = track.getSettings()
      // (only when the browser gives all three: a source that reports no frame rate would read "at 0 fps")
      if (s.width && s.height && Math.round(s.frameRate ?? 0) > 0) setFacts({ width: s.width, height: s.height, fps: Math.round(s.frameRate ?? 0) })
    }, (err) => { if (ask === pictureAsk.current && !closed.current) setProblem(refusal(err)) })
  }, [videoId, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  // The sound, on its own: changing it leaves the picture as it is
  useEffect(() => {
    const ask = ++soundAsk.current
    stopTrack(sound.current)
    sound.current = null
    setSoundReady(false); setSoundProblem(false); setLevel(0)
    if (soundId === 'none' || !videoId) return
    const audio = captureConstraints(step, videoId, soundId).audio
    navigator.mediaDevices.getUserMedia({ audio }).then((stream) => {
      const track = stream.getAudioTracks()[0]
      if (ask !== soundAsk.current || closed.current || !track) { stream.getTracks().forEach((tr) => tr.stop()); return }
      sound.current = track
      track.addEventListener('ended', () => { if (sound.current === track) { track.stop(); sound.current = null; setSoundReady(false); setSoundProblem(true) } })
      setSoundReady(true)
    }, () => { if (ask === soundAsk.current && !closed.current) setSoundProblem(true) })
  }, [soundId, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  // The sound chosen became your microphone in this call while the dialog is open (changed in Voice settings, or the
  // system's default moved to it): it can't go out, so the sound is chosen again as on opening (its own, paired, or No
  // sound), and the field shows what Go live will send
  const callMic = call?.mic ?? ''
  useEffect(() => {
    if (videoId && soundId !== 'none' && isCallMic(soundId, audioInputs, callMic)) soundFor(videoId, devices)
  }, [soundId, callMic, devices]) // eslint-disable-line react-hooks/exhaustive-deps

  // The sound's level, a bar only: measured, never played
  useEffect(() => {
    const track = sound.current
    if (!soundReady || !track) return
    const context = new AudioContext()
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    context.createMediaStreamSource(new MediaStream([track])).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    const tick = window.setInterval(() => { analyser.getFloatTimeDomainData(samples); setLevel(levelOf(samples)) }, 100)
    return () => { window.clearInterval(tick); void context.close() }
  }, [soundReady])

  // A device that went away from the list: unplugged; back again, opened again
  useEffect(() => {
    if (!listed || !videoId) return
    const there = videos.some((d) => d.deviceId === videoId)
    if (!there && devices.some((d) => d.kind === 'videoinput' && d.label)) {
      pictureAsk.current++
      stopTrack(picture.current)
      picture.current = null
      setShowing(false)
      // (the size line no longer describes a picture: the step's sentence alone)
      setFacts(null)
      setProblem('unplugged')
    } else if (there && problem === 'unplugged') setAttempt((n) => n + 1)
  }, [devices]) // eslint-disable-line react-hooks/exhaustive-deps

  // Closed: whatever the preview still holds is stopped (nothing, after Go live: the call has it). Open again on a
  // second mount (React's development mode mounts twice)
  useEffect(() => {
    const [pictures, sounds] = [pictureAsk, soundAsk]
    closed.current = false
    return () => {
      closed.current = true
      pictures.current++
      sounds.current++
      stopTrack(picture.current)
      stopTrack(sound.current)
      picture.current = null
      sound.current = null
    }
  }, [])

  const goLive = async () => {
    const video = picture.current
    if (!video || going) return
    const audio = soundId === 'none' ? null : sound.current
    // The call's from here on: the dialog lets go of them (closing it stops nothing), and any open still on its way is stale
    picture.current = null
    sound.current = null
    pictureAsk.current++
    soundAsk.current++
    setGoing(true)
    const label = videos.find((d) => d.deviceId === videoId)?.label
    await useVoiceStore.getState().shareCapture({ video, sound: audio, label, soundChoice: soundId === 'none' ? 'none' : soundId === paired ? '' : soundId })
    onClose()
  }

  const name = deviceName(videoId)
  const isCamera = !!videoId && cameraOn && !!call?.camera && call.camera === videoId
  const none = listed && !videos.length && !problem
  const ready = showing && !problem && (soundId === 'none' || soundReady || soundProblem)
  const waiting = !none && !connected
  const problemText = problem === 'blocked' ? mediaProblemText({ kind: 'camera-blocked' }, () => undefined)
    : problem === 'busy' ? (name ? t('Another app is using {{device}}. Close it there (OBS, or the device’s own app), then try again.', { device: name }) : t('Another app is using the capture device. Close it there (OBS, or the device’s own app), then try again.'))
    : problem === 'unplugged' ? (name ? t('{{device}} was unplugged. Plug it back in, or choose another.', { device: name }) : t('The capture device was unplugged. Plug it back in, or choose another.'))
    : problem === 'failed' ? (name ? t('Couldn’t open {{device}}. Try again, or choose another.', { device: name }) : t('Couldn’t open the capture device. Try again, or choose another.'))
    : null

  return (
    <Modal title={t('Share a capture device')} onClose={onClose} width={560} describedBy={ids.about}>
      <p id={ids.about} className="-mt-2 mb-4 text-sm text-muted">{t('A capture card, or any camera, shared like a screen: the others choose to watch it.')}</p>
      {none ? (
        <p role="status" className="mb-5 rounded-xl border border-line bg-surface px-4 py-3 text-sm">{t('No capture device or camera is plugged in. Plug one in and it shows here.')}</p>
      ) : (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor={ids.video} className={labelClass}>{t('Video')}</label>
              <Select id={ids.video} variant="field" className="w-full" label={t('Video')} value={videoId ?? ''} placeholder={listed ? '' : t('Loading…')} disabled={!listed || going}
                onChange={(id) => { if (id !== videoId) { setVideoId(id); soundFor(id, devices) } }}
                options={videos.map((d, i) => ({ value: d.deviceId, label: captureName(d.label) || t('Camera {{number}}', { number: i + 1 }),
                  ...(cameraOn && d.deviceId === call?.camera ? { hint: t('Your camera in this call') } : {}) }))} />
            </div>
            <div className="min-w-0">
              <label htmlFor={ids.sound} className={labelClass}>{t('Sound')}</label>
              <Select id={ids.sound} variant="field" className="w-full" label={t('Sound')} value={soundId} disabled={!videoId || going} onChange={setSoundId}
                options={[{ value: 'none', label: t('No sound') }, ...sounds.map((d, i) => ({ value: d.deviceId, label: captureName(d.label) || t('Microphone {{number}}', { number: i + 1 }),
                  // Your microphone in this call (its own id, or the device the system's choice stands for) is listed and
                  // can't be chosen: the voice would go out twice, once raw on the share
                  ...(isCallMic(d.deviceId, audioInputs, call?.mic ?? '') ? { hint: t('Your microphone in this call'), disabled: true } : d.deviceId === paired ? { hint: t('Comes with this device') } : {}) }))]} />
            </div>
          </div>
          {/* 16:9, and shorter in a short window (the picture letterboxed), so Go live stays near */}
          <div className="relative mb-2 aspect-video max-h-[34vh] w-full overflow-hidden rounded-xl bg-black">
            <video ref={view} autoPlay playsInline muted tabIndex={-1} aria-label={name ? t('Preview of {{device}}', { device: name }) : t('Preview')}
              onPlaying={() => setShowing(!!picture.current)} className="absolute inset-0 h-full w-full object-contain" />
            {!showing && !problem && videoId && <p role="status" className="absolute inset-0 flex items-center justify-center text-sm text-on-pill/80">{name ? t('Opening {{device}}…', { device: name }) : t('Opening the capture device…')}</p>}
          </div>
          <p className="mb-3 min-h-5 text-[13px] text-muted">
            {facts ? t('{{width}}×{{height}} at {{fps}} fps. Calls here send shares at up to {{step}}.', { width: facts.width, height: facts.height, fps: facts.fps, step: call?.stepLabel ?? '' }) : call ? t('Calls here send shares at up to {{step}}.', { step: call.stepLabel }) : ''}
          </p>
          {soundId !== 'none' && (
            <div className="mb-3">
              <div role="meter" aria-label={t('Sound level')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={level} className="relative h-2.5 overflow-hidden rounded-full bg-track">
                <div className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width] duration-75" style={{ width: `${level}%` }} />
              </div>
              <p className="mt-1.5 text-[13px] text-muted">{soundProblem ? t('Couldn’t open this sound. Choose another, or No sound.') : t('Its sound goes out as the device gives it, not cleaned up like a microphone. You don’t hear it here.')}</p>
            </div>
          )}
          {soundOff && soundId !== 'none' && <p role="status" className="mb-3 text-sm">{t('A moderator turned off the sound of your share in this call. The picture goes live alone.')}</p>}
          {isCamera && <p role="status" className="mb-3 text-sm">{t('This is your camera in this call. Going live turns your camera off.')}</p>}
        </>
      )}
      {/* Kept in sight at the foot of the dialog while what's above it scrolls (a short window: the desktop app's can be 480 px).
          Held 28 px lower than 0 (the dialog's own padding, which a sticky box keeps clear of), so it covers that too */}
      <div className="sticky -bottom-7 z-10 -mx-7 -mb-7 mt-2 bg-panel px-7 pb-7 pt-3">
        {/* What's wrong (busy, unplugged, couldn't open, blocked) is why Go live is off: said beside it, in sight with it */}
        {problemText && (
          <div role="alert" className="mb-3 flex items-start gap-2.5 rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2.5 text-sm text-danger-ink">
            <span className="mt-px flex"><WarningIcon /></span>
            <span className="flex-1">{problemText}</span>
            {problem !== 'blocked' && videoId && <button type="button" onClick={() => setAttempt((n) => n + 1)} className="shrink-0 font-semibold underline">{t('Try again')}</button>}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          {!none && <button type="button" onClick={() => void goLive()} disabled={!ready || going || waiting} aria-describedby={waiting ? ids.waiting : undefined} className={primaryButton}>{t('Go live', { context: 'capture' })}</button>}
        </div>
        {waiting && <p id={ids.waiting} role="status" className="mt-2 text-right text-[13px] text-muted">{t('The call is reconnecting. You can go live once it’s back.')}</p>}
      </div>
    </Modal>
  )
}

/** The capture dialog, wherever it was asked for (Share's menu, the desktop app's picker): drawn once, over the app, while its call is there. */
export function CaptureHost() {
  const ask = useVoiceStore((s) => s.captureAsk)
  const here = useVoiceStore((s) => !!s.captureAsk && s.connection?.channelId === s.captureAsk.channelId)
  const close = useVoiceStore((s) => s.closeCapture)
  // A new ask (another device chosen in the picker) is a new dialog
  return ask && here ? <CaptureDialog key={`${ask.channelId}:${ask.deviceId ?? ''}`} chosen={ask.deviceId} onClose={close} /> : null
}
