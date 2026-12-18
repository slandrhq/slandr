import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BoneRows, Bones, useSettle } from '../../components/ui/Bones'
import { SOUND_MAX_BYTES, SOUND_MAX_MS, SOUND_NAME_MAX, SOUND_SLACK_MS, type ServerSound } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { previewSound } from '../../lib/soundboard'
import { soundLength, useSoundStore } from '../../stores/soundStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { Modal, primaryButton, reachPill, secondaryButton } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'
import { WarningIcon } from '../../components/voice/icons'
import { useUnsaved } from '../../lib/leaveGuard'
import { sizeIn } from './sizes'

const TYPES = ['audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'application/ogg']
const ACCEPT = '.mp3,.ogg,.oga,.opus,.wav,audio/mpeg,audio/ogg,audio/wav'
const sizeOf = (bytes: number) => (bytes >= 1024 * 1024 ? sizeIn(bytes / 1024 / 1024, 'megabyte', 1) : sizeIn(Math.max(1, Math.round(bytes / 1024)), 'kilobyte', 0))
/** A file's name as a sound's: "door-bell.ogg" → "Door bell". */
const nameFrom = (file: string) => {
  const words = file.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, SOUND_NAME_MAX).trim()
  return words ? words[0].toUpperCase() + words.slice(1) : ''
}

const PlayIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
const StopIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5" /></svg>

/** One sound playing at a time on this page, and which. */
function usePreview() {
  const [playing, setPlaying] = useState<string | null>(null)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])
  return {
    playing,
    toggle: (key: string, url: string) => {
      const was = playing
      stop.current?.()
      stop.current = null
      if (was === key) return
      setPlaying(key)
      stop.current = previewSound(url, () => setPlaying((now) => (now === key ? null : now)))
    },
  }
}

/**
 * The server's soundboard sounds (0.9.11), on Server settings → Emoji, GIFs
 * and sounds: hear one, add one, rename it, delete it. The server checks
 * each file as it arrives and says what was wrong with one it refuses.
 */
export function ServerSounds({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const sounds = useSoundStore((s) => s.byServer[serverId])
  const settling = useSettle(!!sounds)
  const limit = useSoundStore((s) => s.limit[serverId] ?? 48)
  const load = useSoundStore((s) => s.load)
  const instanceName = useInstanceStore((s) => s.info?.name)
  const [adding, setAdding] = useState<File | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  // A file that wasn't added, and why
  const [refused, setRefused] = useState<{ file: string; why: string } | null>(null)
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const preview = usePreview()
  const full = !!sounds && sounds.length >= limit

  const pick = (f: File | undefined) => {
    setRefused(null); setError('')
    if (!f) return
    if (f.type && !TYPES.includes(f.type) && !/\.(mp3|ogg|oga|opus|wav)$/i.test(f.name)) return setRefused({ file: f.name, why: t('Sounds are MP3, Ogg or WAV files.') })
    if (f.size > SOUND_MAX_BYTES) return setRefused({ file: f.name, why: t('It’s {{size}}, and a sound is 1 MB at most.', { size: sizeOf(f.size) }) })
    setAdding(f)
  }
  const rename = async (s: ServerSound, name: string) => {
    setError('')
    try { await api.patch(`/api/servers/${serverId}/sounds/${s.id}`, { name }); await load(serverId); setRenaming(null) }
    catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t rename it.')) }
  }
  const remove = async (s: ServerSound) => {
    setError('')
    try { await api.delete(`/api/servers/${serverId}/sounds/${s.id}`); await load(serverId) }
    catch { setError(t('That didn’t delete it.')) }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-72 text-sm text-muted">
          {sounds
            ? t('{{made}} of {{limit}} · up to {{seconds}} seconds and 1 MB each · MP3, Ogg or WAV. Anyone with Use soundboard plays them in a call.', { made: sounds.length, limit, seconds: SOUND_MAX_MS / 1000 })
            : t('Sounds · up to {{seconds}} seconds and 1 MB each · MP3, Ogg or WAV. Anyone with Use soundboard plays them in a call.', { seconds: SOUND_MAX_MS / 1000 })}
        </p>
        <button type="button" disabled={full} onClick={() => picker.current?.click()} className={`${primaryButton} disabled:opacity-50`}>{t('Upload a sound')}</button>
        <input ref={picker} type="file" accept={ACCEPT} className="sr-only" aria-label={t('A sound file')} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pick(f) }} />
      </div>
      {full && <p role="status" className="mb-4 rounded-xl bg-selected px-4 py-3 text-sm">{instanceName
        ? t('{{server}} has all {{count}} sounds {{instance}} allows a server. Delete one to add another.', { server: serverName, count: limit, instance: instanceName, defaultValue_one: '{{server}} has the one sound {{instance}} allows a server. Delete it to add another.' })
        : t('{{server}} has all {{count}} sounds this instance allows a server. Delete one to add another.', { server: serverName, count: limit, defaultValue_one: '{{server}} has the one sound this instance allows a server. Delete it to add another.' })}</p>}
      {refused && (
        <p role="alert" className="mb-4 flex items-start gap-2.5 rounded-xl border border-danger-line bg-danger-soft px-4 py-3 text-sm text-danger-ink">
          <span className="mt-px flex shrink-0"><WarningIcon /></span>
          <span><strong className="font-semibold">{t('{{file}} wasn’t added.', { file: refused.file })}</strong> {refused.why}</span>
        </p>
      )}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!sounds ? <Bones label={t('Loading sounds')}><div className="divide-y divide-line border-y border-line"><BoneRows picture={40} row="min-h-14 items-center gap-x-4 gap-y-1 py-2" /></div></Bones> : sounds.length === 0 ? (
        <EmptyState title={t('No sounds yet')}>{t('Upload a short one, and it’s on the soundboard in every call here.')}</EmptyState>
      ) : (
        <ul aria-label={t('{{server}}’s sounds', { server: serverName })} className={`divide-y divide-line border-y border-line${settling ? ' settle-rows' : ''}`}>
          {sounds.map((s) => (
            <li key={s.id} className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 py-2">
              <button type="button" onClick={() => preview.toggle(s.id, s.url)} aria-label={preview.playing === s.id ? t('Stop {{name}}', { name: s.name }) : t('Play {{name}}', { name: s.name })}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-pill ${preview.playing === s.id ? 'bg-accent text-on-accent' : 'bg-selected text-ink hover:bg-hover'}`}>
                {preview.playing === s.id ? <StopIcon /> : <PlayIcon />}
              </button>
              {renaming === s.id ? (
                <RenameField sound={s} onSave={(name) => void rename(s, name)} onCancel={() => setRenaming(null)} />
              ) : (
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block truncate text-[15px] font-semibold">{s.name}</span>
                  <span className="block text-[13px] text-muted">{soundLength(s.durationMs, true)} · {sizeOf(s.bytes)}</span>
                </span>
              )}
              {renaming !== s.id && (
                <>
                  <span className="text-sm text-ink-soft">{s.createdBy ? t('Added by {{name}}', { name: s.createdBy.name }) : ''}</span>
                  <span className="flex gap-1">
                    <button type="button" onClick={() => setRenaming(s.id)} aria-label={t('Rename {{name}}', { name: s.name })} className="h-9 rounded-pill px-3 text-sm font-semibold hover:bg-hover">{t('Rename')}</button>
                    <button type="button" onClick={() => void remove(s)} aria-label={t('Delete {{name}}', { name: s.name })} className={`${reachPill} h-9 rounded-pill px-3 text-sm font-semibold text-danger hover:bg-danger-soft`}>{t('Delete')}</button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 max-w-[760px] text-[13px] leading-snug text-muted">
        {t('A file is checked as it arrives: that it really is audio, how long it runs, how big it is. Only {{server}}’s own sounds play here: none come from other servers, and Slandr ships none of its own.', { server: serverName })}
      </p>
      {adding && (
        <AddSoundDialog serverId={serverId} serverName={serverName} file={adding} onClose={() => setAdding(null)}
          onRefused={(why) => { setRefused({ file: adding.name, why }); setAdding(null) }} />
      )}
    </>
  )
}

function RenameField({ sound, onSave, onCancel }: { sound: ServerSound; onSave: (name: string) => void; onCancel: () => void }) {
  const { t } = useTranslation('admin')
  const [name, setName] = useState(sound.name)
  // A new name typed and not saved: leaving asks first (0.9.18, 5d)
  useUnsaved(name !== sound.name)
  const valid = !!name.trim()
  return (
    <form className="flex min-w-0 flex-1 basis-60 items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (valid) onSave(name.trim()) }}>
      <label className="sr-only" htmlFor={`rename-${sound.id}`}>{t('New name for {{name}}', { name: sound.name })}</label>
      <input id={`rename-${sound.id}`} autoFocus value={name} maxLength={SOUND_NAME_MAX} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onCancel()}
        className="h-9 min-w-0 flex-1 rounded-lg border border-edge bg-surface px-2.5 text-[15px] outline-none focus:border-accent" />
      <button type="submit" disabled={!valid} className="h-9 rounded-pill bg-accent px-3.5 text-sm font-semibold text-on-accent disabled:opacity-50">{t('Save')}</button>
      <button type="button" onClick={onCancel} className="h-9 rounded-pill px-3 text-sm font-semibold hover:bg-hover">{t('Cancel')}</button>
    </form>
  )
}

/** Add a sound: hear the file first, and name its button. */
function AddSoundDialog({ serverId, serverName, file, onClose, onRefused }: { serverId: string; serverName: string; file: File; onClose: () => void; onRefused: (why: string) => void }) {
  const { t } = useTranslation('admin')
  const load = useSoundStore((s) => s.load)
  const [name, setName] = useState(() => nameFrom(file.name))
  // What the browser makes of it: its length, and how far a preview has run (0 to 1)
  const [seconds, setSeconds] = useState<number | null>(null)
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // A sound picked and not added: leaving (Back, closing the tab, the desktop app's Quit) asks first (0.9.18, 5d)
  useUnsaved(true)
  const audio = useRef<HTMLAudioElement | null>(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    const a = new Audio(url)
    audio.current = a
    const onMeta = () => { if (Number.isFinite(a.duration)) setSeconds(a.duration) }
    const onTime = () => setAt(a.duration ? Math.min(1, a.currentTime / a.duration) : 0)
    const onEnd = () => { setPlaying(false); setAt(0) }
    a.addEventListener('loadedmetadata', onMeta); a.addEventListener('durationchange', onMeta)
    a.addEventListener('timeupdate', onTime); a.addEventListener('ended', onEnd)
    return () => { a.pause(); audio.current = null; URL.revokeObjectURL(url) }
  }, [file])
  const toggle = () => {
    const a = audio.current
    if (!a) return
    if (playing) { a.pause(); a.currentTime = 0; setPlaying(false); setAt(0); return }
    setPlaying(true)
    void a.play().catch(() => setPlaying(false))
  }
  const tooLong = seconds !== null && seconds * 1000 > SOUND_MAX_MS + SOUND_SLACK_MS
  const valid = !!name.trim()
  const save = async () => {
    if (!valid) return
    setBusy(true); setError('')
    try { await api.uploadForm(`/api/servers/${serverId}/sounds`, { name: name.trim() }, file); await load(serverId); onClose() }
    catch (err) {
      // The file itself was refused: the page says so, beside the list.
      if (err instanceof ApiError && (err.body.code === 'BAD_SOUND' || err.status === 413)) return onRefused(err.message)
      setError(err instanceof ApiError ? err.message : t('That didn’t upload.')); setBusy(false)
    }
  }
  return (
    <Modal title={t('Add a sound')} onClose={onClose} width={520}>
      <div className="flex items-center gap-3.5 rounded-14 border border-line bg-panel p-3.5">
        <button type="button" onClick={toggle} aria-label={playing ? t('Stop {{name}}', { name: file.name }) : t('Play {{name}}', { name: file.name })}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-pill bg-accent text-on-accent hover:opacity-90">{playing ? <StopIcon /> : <PlayIcon />}</button>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">{file.name}</span>
          <span className="mt-2 block h-1.5 overflow-hidden rounded-pill bg-selected" aria-hidden="true"><span className="block h-full rounded-pill bg-accent" style={{ width: `${at * 100}%` }} /></span>
        </span>
        <span className="shrink-0 text-[13px] text-muted">{seconds !== null ? `${soundLength(seconds * 1000, true)} · ` : ''}{sizeOf(file.size)}</span>
      </div>
      {tooLong && <p role="status" className="mt-3 text-sm text-danger">{t('It runs {{seconds}} seconds, and a sound is {{max}} at most. Trim it first.', { seconds: seconds!.toFixed(1), max: SOUND_MAX_MS / 1000 })}</p>}
      <label htmlFor="sound-name" className="mb-1.5 mt-5 block text-sm font-semibold">{t('Name on the soundboard')}</label>
      <input id="sound-name" value={name} maxLength={SOUND_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus
        className="h-12 w-full rounded-10 border border-edge bg-surface px-4 text-[15px] outline-none focus:border-accent" />
      <p className="mt-1.5 text-[13px] text-muted">{t('Up to {{max}} letters. People see it on the button and when someone plays it.', { max: SOUND_NAME_MAX })}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" onClick={() => void save()} disabled={!valid || busy || tooLong} className={primaryButton}>{busy ? t('Adding…') : t('Add to {{server}}', { server: serverName })}</button>
      </div>
    </Modal>
  )
}
