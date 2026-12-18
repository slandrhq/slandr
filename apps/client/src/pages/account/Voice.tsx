import { Link } from 'react-router-dom'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { onDevice } from '../../lib/devicePrefs'
import { OnThisComputer } from '../../components/account/OnThisComputer'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Switch } from '../../components/ui/Switch'
import { Select } from '../../components/ui/Select'
import { Avatar } from '../../components/ui/Avatar'
import { MicLostAlert, MicQuietNote } from '../../components/voice/VoiceSidebar'
import { namePill } from '../../components/voice/icons'
import { QUIET, levelOf, roomNoise } from '../../lib/audioLevel'
import { useTouch } from '../../lib/media'
import { keyName, useVoiceSettings, type VoiceSettings } from '../../lib/voiceSettings'
import { SOUND_NAMES, SOUND_SETS, SOUND_SLOTS, hasSound, playSound, soundSetOf } from '../../lib/soundSets'
import { useVoiceStore } from '../../stores/voiceStore'
import { PageHeader } from '../../components/layout/SettingsPage'
import { blockedHelp } from '../../lib/pwa'

const deviceWidth = 'w-40 md:w-60'
// Where the browser can pick a speaker (not Safari or Firefox on some systems)
const canPickSpeaker = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype

function Row({ id, title, hint, children }: { id?: string; title: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-t border-line py-4">
      <div className="min-w-0">
        <div id={id} className="text-[15px] font-semibold">{title}</div>
        <div className="mt-0.5 text-[13px] leading-snug text-muted">{hint}</div>
      </div>
      {children}
    </div>
  )
}
const Heading = ({ children }: { children: React.ReactNode }) => <h2 className="mb-1 mt-10 font-display text-[22px] font-semibold tracking-tight">{children}</h2>

// A blocked microphone or camera (0.10.2): the steps for where you are (lib/blockedMedia), or a browser's own words
const blockedWords = (device: 'microphone' | 'camera', browser: string) => {
  const help = blockedHelp(device)
  return help ? (device === 'microphone' ? i18n.t('Your microphone is blocked. {{steps}}', { steps: help }) : i18n.t('Your camera is blocked. {{steps}}', { steps: help })) : browser
}

/** The devices this browser will name (names need the microphone allowed once). */
function useDevices() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const refresh = useCallback(() => {
    navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => setDevices([]))
  }, [])
  useEffect(() => {
    refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh)
  }, [refresh])
  return { devices, refresh }
}

/**
 * "Test my microphone": the level of what the microphone hears, with the
 * current sound options, played back on your speaker.
 */
function useMicTest(active: boolean, settings: VoiceSettings) {
  const [level, setLevel] = useState(0)
  // Where automatic sensitivity puts the bar for this room, as a call would
  const [autoBar, setAutoBar] = useState(QUIET)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!active) { setLevel(0); setAutoBar(QUIET); return }
    let stopped = false
    let cleanup = () => {}
    setError('')
    navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: settings.microphone ? { exact: settings.microphone } : undefined,
        noiseSuppression: settings.noiseSuppression, echoCancellation: settings.echoCancellation, autoGainControl: settings.autoGain,
        // Mono, as in a call (see lib/voiceRoom.ts)
        channelCount: 1,
      },
    }).then((stream) => {
      if (stopped) { stream.getTracks().forEach((track) => track.stop()); return }
      const context = new AudioContext()
      const analyser = context.createAnalyser()
      analyser.fftSize = 1024
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      const room = roomNoise()
      const timer = setInterval(() => { analyser.getFloatTimeDomainData(samples); const now = levelOf(samples); setLevel(now); setAutoBar(room(now)) }, 60)
      const playback = new Audio()
      playback.srcObject = stream
      const sink = settings.speaker && (playback as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId
      ;(sink ? sink.call(playback, settings.speaker) : Promise.resolve()).catch(() => {}).then(() => playback.play()).catch(() => {})
      cleanup = () => { clearInterval(timer); playback.pause(); playback.srcObject = null; stream.getTracks().forEach((track) => track.stop()); void context.close() }
    }).catch((err: Error) => setError(err.name === 'NotAllowedError' ? blockedWords('microphone', i18n.t('This browser isn’t letting Slandr use your microphone.')) : i18n.t('Couldn’t open that microphone.')))
    return () => { stopped = true; cleanup() }
  }, [active, settings.microphone, settings.speaker, settings.noiseSuppression, settings.echoCancellation, settings.autoGain])
  return { level, autoBar, error }
}

/**
 * The camera preview (5.10): only while you ask for it, and only on this
 * page, so the camera light never comes on by surprise.
 */
function useCameraPreview(active: boolean, deviceId: string) {
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!active) return
    let cancelled = false
    let got: MediaStream | null = null
    setError('')
    navigator.mediaDevices?.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : true })
      .then((s) => { if (cancelled) s.getTracks().forEach((track) => track.stop()); else { got = s; setStream(s) } })
      .catch((err: Error) => setError(err.name === 'NotAllowedError' ? blockedWords('camera', i18n.t('Your camera is blocked. Allow it from the icon to the left of the address.')) : i18n.t("Couldn't start your camera. Another app may be using it.")))
    return () => { cancelled = true; got?.getTracks().forEach((track) => track.stop()); setStream(null) }
  }, [active, deviceId])
  return { stream, error }
}

function CameraPreview({ stream, mirror }: { stream: MediaStream; mirror: boolean }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => { if (ref.current) ref.current.srcObject = stream }, [stream])
  return <video ref={ref} autoPlay playsInline muted aria-label={t('Camera preview')} className={`h-full w-full object-cover ${mirror ? '-scale-x-100' : ''}`} />
}

function testSpeaker(deviceId: string) {
  const context = new AudioContext()
  const out = context.createMediaStreamDestination()
  const osc = context.createOscillator()
  const gain = context.createGain()
  osc.frequency.value = 660
  gain.gain.setValueAtTime(0.08, context.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.6)
  osc.connect(gain).connect(out)
  const audio = new Audio() as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
  audio.srcObject = out.stream
  void (deviceId && audio.setSinkId ? audio.setSinkId(deviceId) : Promise.resolve()).catch(() => {}).then(() => audio.play())
  osc.start()
  osc.stop(context.currentTime + 0.65)
  setTimeout(() => { audio.pause(); void context.close() }, 900)
}

/** Voice settings (5.10, 5.14): how you sound and what you hear, saved on this device. */
export function VoiceSettingsPage() {
  const { t } = useTranslation()
  const settings = useVoiceSettings()
  const touch = useTouch()
  const canFull = !!document.fullscreenEnabled
  const { devices, refresh } = useDevices()
  const [testing, setTesting] = useState(false)
  const [recording, setRecording] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const { level, autoBar, error } = useMicTest(testing, settings)
  const preview = useCameraPreview(previewing, settings.camera)
  const inCall = useVoiceStore((s) => !!s.connection)
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
  const speakers = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default')
  const cameras = devices.filter((d) => d.kind === 'videoinput' && d.deviceId && d.deviceId !== 'default')
  const unnamed = devices.some((d) => d.kind === 'audioinput' && !d.label)

  const change = (next: Partial<VoiceSettings>) => {
    settings.set(next)
    void useVoiceStore.getState().applySettings()
  }

  // Changing the push to talk key: the next key pressed (Escape keeps it).
  const keyRecorder = useRef<(e: KeyboardEvent) => void>()
  useEffect(() => {
    if (!recording) return
    keyRecorder.current = (e: KeyboardEvent) => {
      e.preventDefault()
      if (e.code !== 'Escape') change({ pushToTalkKey: e.code })
      setRecording(false)
    }
    const handler = (e: KeyboardEvent) => keyRecorder.current?.(e)
    window.addEventListener('keydown', handler, { capture: true })
    return () => window.removeEventListener('keydown', handler, { capture: true })
  }, [recording]) // eslint-disable-line react-hooks/exhaustive-deps

  const people = Object.entries(settings.volumes)
  // A device the browser hasn't named yet: "Microphone 2"
  const nameOf = (d: MediaDeviceInfo, i: number, unnamed: (number: number) => string) => d.label || unnamed(i + 1)

  return (
    <div className="flow-2">
      <PageHeader tight title={t('Voice')} sub={t('How you sound and what you hear in voice channels. Saved on this device.')} />
      <OnThisComputer />
      {inCall && <p className="mb-2 text-[13px] text-accent">{t('Changes apply to your call as you make them.')}</p>}
      <MicLostAlert className="mb-2" />
      <MicQuietNote className="mb-2" />

      <Heading>{t('Devices')}</Heading>
      <Row title={t('Microphone')} hint={t('What Slandr listens to.')}>
        <Select label={t('Microphone')} className={deviceWidth} placeholder={t('Default')} value={settings.microphone} onChange={(microphone) => change({ microphone })}
          options={[{ value: '', label: t('Default') }, ...mics.map((d, i) => ({ value: d.deviceId, label: nameOf(d, i, (number) => t('Microphone {{number}}', { number })) }))]} />
      </Row>
      <div className="pb-4">
        <div role="meter" aria-label={t('Microphone level')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}
          className="relative h-2.5 overflow-hidden rounded-full bg-track">
          <div className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width] duration-75" style={{ width: `${level}%` }} />
          {settings.mode === 'voiceActivity' && (settings.autoSensitivity ? testing : true) && (
            <div className="absolute inset-y-0 w-0.5 bg-ink transition-[left] duration-200" style={{ left: `${settings.autoSensitivity ? autoBar : settings.sensitivity}%` }} aria-hidden="true" />
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button onClick={() => { setTesting(!testing); if (unnamed) setTimeout(refresh, 800) }} aria-pressed={testing}
            className={`h-11 rounded-pill border border-edge px-4 text-sm font-semibold md:h-10 ${testing ? 'bg-selected' : 'hover:bg-hover'}`}>
            {testing ? t('Stop test') : t('Test my microphone')}
          </button>
          <span className="text-[13px] text-muted">{error || (testing ? t("Talk normally and watch the bar. You'll hear yourself on your speaker.") : t('The bar moves when Slandr hears you.'))}</span>
        </div>
        {unnamed && !testing && <p className="mt-2 text-[13px] text-muted">{t("Device names show once you've let Slandr use your microphone (a test does).")}</p>}
      </div>
      <Row title={t('Speaker')} hint={canPickSpeaker ? t('Where voice plays.') : t("This browser plays voice on your system's speaker.")}>
        <span className="flex items-center gap-2">
          {canPickSpeaker && (
            <Select label={t('Speaker')} className={deviceWidth} placeholder={t('System default')} value={settings.speaker} onChange={(speaker) => change({ speaker })}
              options={[{ value: '', label: t('System default') }, ...speakers.map((d, i) => ({ value: d.deviceId, label: nameOf(d, i, (number) => t('Speaker {{number}}', { number })) }))]} />
          )}
          <button onClick={() => testSpeaker(settings.speaker)} className="h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">{t('Test')}</button>
        </span>
      </Row>

      <Heading>{t('Camera')}</Heading>
      {touch ? (
        <p className="border-t border-line py-4 text-[13px] leading-relaxed text-muted">
          {t('On a phone you switch between the front and back camera in the call.')}
        </p>
      ) : (
        <Row title={t('Camera')} hint={t('What others see when you turn on your camera.')}>
          <Select label={t('Camera')} className={deviceWidth} placeholder={t('Default')} value={settings.camera} onChange={(camera) => change({ camera })}
            options={[{ value: '', label: t('Default') }, ...cameras.map((d, i) => ({ value: d.deviceId, label: nameOf(d, i, (number) => t('Camera {{number}}', { number })) }))]} />
        </Row>
      )}
      <div className="flex flex-col gap-5 pb-4 md:flex-row md:items-start">
        <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-14 bg-selected md:w-[288px]">
          {preview.stream
            ? <CameraPreview stream={preview.stream} mirror={settings.mirror} />
            : <div className="flex h-full items-center justify-center px-6 text-center text-[13px] text-ink-soft">{preview.error || t('Your camera stays off until you preview it here or turn it on in a call.')}</div>}
          {preview.stream && <span className={`absolute bottom-2.5 left-2.5 flex font-semibold backdrop-blur-[6px] ${namePill}`}>{t('Preview, only you see it')}</span>}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div id="mirror" className="text-[15px] font-semibold">{t('Mirror my camera')}</div>
              <div className="mt-0.5 text-[13px] leading-snug text-muted">{t('Only your own view is flipped, like a mirror. Others see you the right way round.')}</div>
            </div>
            <Switch labelledBy="mirror" on={settings.mirror} onChange={(on) => settings.set({ mirror: on })} />
          </div>
          <button onClick={() => { setPreviewing(!previewing); if (!previewing) setTimeout(refresh, 800) }} aria-pressed={previewing}
            className={`mt-4 h-11 rounded-pill border border-edge px-4 text-sm font-semibold md:h-10 ${previewing ? 'bg-selected' : 'hover:bg-hover'}`}>
            {previewing ? t('Stop preview') : t('Preview my camera')}
          </button>
        </div>
      </div>
      <Row title={t('Cameras in a call')} hint={t('Fill crops each camera to its tile. Whole shows all of the picture, with the tile around it. The small tiles beside or under a share always fill.')}>
        <Select label={t('Cameras in a call')} className="shrink-0" value={settings.cameraFit} onChange={(cameraFit) => settings.set({ cameraFit })}
          options={[{ value: 'fill', label: t('Fill the tile') }, { value: 'whole', label: t('Whole picture') }]} />
      </Row>

      {/* The lights row needs full screen, which an iPhone doesn't give a page (an iPad and Android do), nor a frame
          without allow="fullscreen"; Show my own share is desktop only */}
      {(!touch || canFull) && (
        <>
          <Heading>{t('Screen share')}</Heading>
          {!touch && (
            <Row id="show-share" title={t('Show my own share')} hint={t("What you're sharing, on the stage, only to you. Off saves your computer a little work; Hide the preview, under your share, does the same.")}>
              <Switch labelledBy="show-share" on={settings.showMyShare} onChange={(on) => change({ showMyShare: on })} />
            </Row>
          )}
          {canFull && (
            <Row id="full-lights" title={t('Show who’s talking over a full-screen share')} hint={t('Small pictures of the people in the call, you first, at the top of a share you watch in full screen. Each lights up while that person talks.')}>
              <Switch labelledBy="full-lights" on={settings.fullLights} onChange={(on) => settings.set({ fullLights: on })} />
            </Row>
          )}
        </>
      )}

      <Heading>{t('How you talk')}</Heading>
      {touch ? (
        <p className="border-t border-line py-4 text-[13px] leading-relaxed text-muted">
          {t('On a phone Slandr sends your voice while you talk. Push to talk needs a keyboard.')}
        </p>
      ) : (
        <div role="radiogroup" aria-label={t('How you talk')} className="mb-1 mt-3 flex gap-2">
          {([['voiceActivity', tk('Voice activity')], ['pushToTalk', tk('Push to talk')]] as const).map(([id, label]) => (
            <button key={id} role="radio" aria-checked={settings.mode === id} onClick={() => change({ mode: id })}
              className={`h-11 rounded-pill border border-edge px-4 text-sm md:h-10 ${settings.mode === id ? 'bg-selected font-semibold' : 'font-medium hover:bg-hover'}`}>
              {t(label)}
            </button>
          ))}
        </div>
      )}
      {(touch || settings.mode === 'voiceActivity') && (
        <>
          <Row id="auto-sensitivity" title={t('Set sensitivity automatically')} hint={t('Slandr follows the room’s background noise and sends only what’s louder. Test your microphone to see where the bar lands.')}>
            <Switch labelledBy="auto-sensitivity" on={settings.autoSensitivity} onChange={(on) => change({ autoSensitivity: on })} />
          </Row>
          {!settings.autoSensitivity && (
            <div className="pb-4">
              <label htmlFor="sensitivity" className="text-sm font-semibold">{t('Sensitivity')}</label>
              <input id="sensitivity" type="range" min={0} max={100} value={settings.sensitivity}
                onChange={(e) => change({ sensitivity: Number(e.target.value) })} className="mt-2 w-full accent-[rgb(var(--accent))]" />
              <p className="text-[13px] text-muted">{t("Sounds quieter than this aren't sent. Test your microphone to see where you land.")}</p>
            </div>
          )}
        </>
      )}
      {!touch && settings.mode === 'pushToTalk' && (
        <>
          <Row title={t('Shortcut')} hint={t('Hold it to talk. Let go to stop.')}>
            <span className="flex items-center gap-2">
              <kbd className="flex h-9 min-w-9 items-center justify-center rounded-lg border border-edge bg-surface px-2.5 font-sans text-sm font-semibold">{recording ? '…' : keyName(settings.pushToTalkKey)}</kbd>
              <button onClick={() => setRecording(!recording)} className="h-9 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">
                {recording ? t('Press a key…') : t('Change')}
              </button>
            </span>
          </Row>
          <p className="rounded-10 border border-line bg-surface px-4 py-3 text-[13px] leading-relaxed text-muted">
            {onDevice ? <Trans t={t}>In the app the key works in any window: set it under <Link to="/settings/computer" className="font-semibold text-accent">This computer</Link>. The key above works while Slandr is the window you're using.</Trans> : t("Push to talk only works while Slandr is the window you're using. Browsers don't let a website see keys you press in other apps.")}
          </p>
        </>
      )}

      <Heading>{t('Sound quality')}</Heading>
      <Row id="noise" title={t('Noise suppression')} hint={t('Filters out steady background noise like fans and keyboards.')}>
        <Switch labelledBy="noise" on={settings.noiseSuppression} onChange={(on) => change({ noiseSuppression: on })} />
      </Row>
      <Row id="echo" title={t('Echo cancellation')} hint={t('Keeps your speakers from being picked up by your microphone.')}>
        <Switch labelledBy="echo" on={settings.echoCancellation} onChange={(on) => change({ echoCancellation: on })} />
      </Row>
      <Row id="agc" title={t('Automatic volume')} hint={t('Evens you out when you move closer or further away.')}>
        <Switch labelledBy="agc" on={settings.autoGain} onChange={(on) => change({ autoGain: on })} />
      </Row>

      <Heading>{t('Sounds')}</Heading>
      <Row id="sound-set" title={t('Sound set')} hint={`${t(soundSetOf(settings.soundSet).hint)} ${t('For calls, messages and mentions, on this device.')}`}>
        <Select label={t('Sound set')} className="shrink-0" value={soundSetOf(settings.soundSet).id}
          onChange={(soundSet) => { settings.set({ soundSet }); playSound('join', soundSet) }}
          options={Object.values(SOUND_SETS).map((s) => ({ value: s.id, label: s.name }))} />
      </Row>
      <div className="flex flex-wrap items-center gap-2 pb-4" role="group" aria-label={t('Hear the sound set')}>
        <span className="mr-1 text-[13px] text-muted">{t('Hear it:')}</span>
        {SOUND_SLOTS.filter((s) => hasSound(s, settings.soundSet)).map((s) => (
          <button key={s} onClick={() => playSound(s, soundSetOf(settings.soundSet).id)} className="h-11 rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover md:h-10">{t(SOUND_NAMES[s])}</button>
        ))}
      </div>
      <Row id="chimes" title={t('Join and leave sounds')} hint={t('A short sound when people join or leave your channel, and when you mute.')}>
        <Switch labelledBy="chimes" on={settings.sounds} onChange={(on) => change({ sounds: on })} />
      </Row>

      <Heading>{t('Soundboard')}</Heading>
      <Row id="soundboard" title={t('Hear sounds people play')} hint={t('Off, the soundboard is silent for you in every call. Nobody else is told.')}>
        <Switch labelledBy="soundboard" on={settings.soundboard} onChange={(on) => settings.set({ soundboard: on })} />
      </Row>
      <div className={`border-t border-line py-4 ${settings.soundboard ? '' : 'opacity-50'}`}>
        <div className="flex items-center justify-between gap-6">
          <label htmlFor="soundboard-volume" className="text-[15px] font-semibold">{t('Soundboard volume')}</label>
          <span className="text-sm font-semibold text-ink-soft">{settings.soundboardVolume}%</span>
        </div>
        <input id="soundboard-volume" type="range" min={0} max={100} step={5} value={settings.soundboardVolume} disabled={!settings.soundboard} aria-valuetext={`${settings.soundboardVolume}%`}
          onChange={(e) => settings.set({ soundboardVolume: Number(e.target.value) })} className="mt-2 w-full max-w-[360px] accent-[rgb(var(--accent))]" />
        <p className="mt-1 text-[13px] leading-snug text-muted">{t('A sound belongs to whoever pressed it: it stops when they leave the call, and a moderator who mutes them for everyone mutes their sounds too.')}</p>
      </div>

      <Heading>{t("People's volume")}</Heading>
      <p className="mb-2 text-[13px] text-muted">
        {people.length
          ? t("You changed {{count}} people's volume on this device. It only changes what you hear.", { count: people.length, defaultValue_one: "You changed {{count}} person's volume on this device. It only changes what you hear." })
          : t("Change someone's volume from their card in a voice channel. It only changes what you hear.")}
      </p>
      {people.map(([userId, p]) => (
        <div key={userId} className="flex items-center gap-3 border-t border-line py-2.5">
          <Avatar id={userId} name={p.name} size={32} />
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{p.name}</span>
          <span className="text-sm text-ink-soft">{p.muted ? t('Muted') : `${p.volume}%`}</span>
          <button onClick={() => settings.resetPerson(userId)} aria-label={t("Reset {{name}}'s volume", { name: p.name })} className="h-9 rounded-pill border border-edge px-3.5 text-sm font-semibold hover:bg-hover">{t('Reset')}</button>
        </div>
      ))}
    </div>
  )
}
