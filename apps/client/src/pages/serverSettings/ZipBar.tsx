import { useRef, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { MEDIA_ZIP_MAX_BYTES, OTHER_ARCHIVE, zipInstead, type MediaZipKind, type MediaZipResult } from '@slandr/shared'
import { inBackground } from '../../lib/api'
import { useEmojiStore } from '../../stores/emojiStore'
import { useGifStore } from '../../stores/gifStore'
import { useSoundStore } from '../../stores/soundStore'
import { secondaryButton } from '../../components/ui/Modal'
import { WarningIcon } from '../../components/voice/icons'
import { sizeIn } from './sizes'

const BASE = import.meta.env.VITE_API_URL ?? ''
const mb = (bytes: number) => sizeIn(bytes / 1024 / 1024, 'megabyte', bytes < 10 * 1024 * 1024 ? 1 : 0)

/** Upload with progress: fetch can't say how much of a body has gone. */
function send(url: string, file: File, onProgress: (fraction: number) => void) {
  return new Promise<MediaZipResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const form = new FormData()
    form.append('file', file, file.name)
    xhr.open('POST', url)
    xhr.withCredentials = true
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    xhr.onerror = () => reject(new Error(i18n.t('The upload was cut off. Check your connection and try again.')))
    xhr.onload = () => {
      let body: Partial<MediaZipResult> & { message?: string } = {}
      try { body = JSON.parse(xhr.responseText) } catch { /* not JSON: a proxy's own error page */ }
      if (xhr.status === 200 && typeof body.added === 'number') resolve(body as MediaZipResult)
      else reject(new Error(body.message ?? (xhr.status === 413 ? i18n.t('That zip is larger than {{size}}. Split it into smaller ones.', { size: mb(MEDIA_ZIP_MAX_BYTES) }) : i18n.t('That zip couldn’t be uploaded.'))))
    }
    xhr.send(form)
  })
}

/**
 * Many at once (0.9.12), on each tab of Server settings → Emoji, GIFs and
 * sounds: upload a zip and every file in it is added as a single upload
 * would be, named by its file; download everything the server has as one
 * zip, which uploads again as it is, here or on another server. The answer
 * to an upload says how many were added and, file by file, what wasn't.
 */
export function ZipBar({ serverId, serverName, kind, count }: { serverId: string; serverName: string; kind: MediaZipKind; count: number | undefined }) {
  const { t } = useTranslation('admin')
  const picker = useRef<HTMLInputElement>(null)
  // null: nothing going; below 1: uploading; 1: sent, the server is going through the files
  const [progress, setProgress] = useState<number | null>(null)
  const [result, setResult] = useState<(MediaZipResult & { file: string }) | null>(null)
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  const busy = progress !== null

  const upload = async (file: File | undefined) => {
    if (!file) return
    setResult(null); setError(''); setAll(false)
    // A .rar or a .7z: nothing is sent, and the page says what to do with it
    if (OTHER_ARCHIVE.test(file.name)) return setError(zipInstead(file.name, t))
    if (file.size > MEDIA_ZIP_MAX_BYTES) return setError(t('{{file}} is {{size}}, and a zip can be {{max}} at most. Split it into smaller ones.', { file: file.name, size: mb(file.size), max: mb(MEDIA_ZIP_MAX_BYTES) }))
    setProgress(0)
    try {
      const done = await send(`${BASE}/api/servers/${serverId}/${kind}/zip`, file, setProgress)
      setResult({ ...done, file: file.name })
      // The list on the page (the server tells everyone else's by itself)
      if (kind === 'emoji') inBackground(useEmojiStore.getState().load(serverId))
      else if (kind === 'gifs') inBackground(useGifStore.getState().loadServer(serverId))
      else inBackground(useSoundStore.getState().load(serverId))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('That zip couldn’t be uploaded.'))
    } finally {
      setProgress(null)
    }
  }
  const shown = result ? (all ? result.skipped : result.skipped.slice(0, 6)) : []
  // Whole messages per kind (the kind's word is its own in each language)
  const size = mb(MEDIA_ZIP_MAX_BYTES)
  const hint = kind === 'emoji' ? t('Each picture in the zip becomes an emoji, named by its file: wood_glue.png is :wood_glue:. A zip can be up to {{size}}.', { size })
    : kind === 'gifs' ? t('Each picture in the zip becomes a GIF in the picker, called by its file’s name. A zip can be up to {{size}}.', { size })
      : t('Each MP3, Ogg or WAV file in the zip becomes a sound, named by its file. A zip can be up to {{size}}.', { size })
  const label = kind === 'emoji' ? t('Many emoji at once') : kind === 'gifs' ? t('Many GIFs at once') : t('Many sounds at once')
  const fileLabel = kind === 'emoji' ? t('A zip of emoji') : kind === 'gifs' ? t('A zip of GIFs') : t('A zip of sounds')
  const added = (n: number, file: string) => (kind === 'emoji' ? t('{{count}} emoji added from {{file}}.', { count: n, file })
    : kind === 'gifs' ? t('{{count}} GIFs added from {{file}}.', { count: n, file, defaultValue_one: '{{count}} GIF added from {{file}}.' })
      : t('{{count}} sounds added from {{file}}.', { count: n, file, defaultValue_one: '{{count}} sound added from {{file}}.' }))
  const notTried = (n: number, full: boolean) => (!full
    ? t('{{count}} more files weren’t tried: a zip’s files are looked at 500 at a time.', { count: n, defaultValue_one: '{{count}} more file wasn’t tried: a zip’s files are looked at 500 at a time.' })
    : kind === 'emoji' ? t('{{count}} more files weren’t tried: that’s all the emoji {{server}} can keep.', { count: n, server: serverName, defaultValue_one: '{{count}} more file wasn’t tried: that’s all the emoji {{server}} can keep.' })
      : kind === 'gifs' ? t('{{count}} more files weren’t tried: that’s all the GIFs {{server}} can keep.', { count: n, server: serverName, defaultValue_one: '{{count}} more file wasn’t tried: that’s all the GIFs {{server}} can keep.' })
        : t('{{count}} more files weren’t tried: that’s all the sounds {{server}} can keep.', { count: n, server: serverName, defaultValue_one: '{{count}} more file wasn’t tried: that’s all the sounds {{server}} can keep.' }))

  return (
    <section aria-label={label} className="mb-5 rounded-14 border border-line bg-surface px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-[15px] font-semibold">{t('Many at once')}</h2>
          <p className="mt-0.5 text-[13px] leading-snug text-muted">{hint}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => picker.current?.click()} className={`${secondaryButton} h-10 text-sm disabled:opacity-60`}>
            {progress === null ? t('Upload a zip') : progress < 1 ? t('Uploading… {{percent}}%', { percent: Math.round(progress * 100) }) : t('Checking the files…')}
          </button>
          <input ref={picker} type="file"  // Other archives can be picked too, so that picking one gets an answer and not a greyed-out file
            accept=".zip,application/zip,application/x-zip-compressed,.rar,.7z,.tar,.gz,.tgz,.bz2,.xz" className="sr-only" aria-label={fileLabel}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void upload(f) }} />
          {count
            ? <a href={`${BASE}/api/servers/${serverId}/${kind}/zip`} download className={`${secondaryButton} h-10 text-sm`}>{t('Download all {{count}} as a zip', { count })}</a>
            : <button type="button" disabled className={`${secondaryButton} h-10 text-sm opacity-50`}>{t('Download all as a zip')}</button>}
        </div>
      </div>
      {busy && (
        <div role="progressbar" aria-label={t('Uploading the zip')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((progress ?? 0) * 100)} className="mt-3 h-1.5 overflow-hidden rounded-pill bg-selected">
          <div className={`h-full rounded-pill bg-accent ${progress === 1 ? 'animate-pulse' : ''}`} style={{ width: `${Math.max(4, (progress ?? 0) * 100)}%` }} />
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 flex items-start gap-2.5 rounded-xl border border-danger-line bg-danger-soft px-3.5 py-2.5 text-sm text-danger-ink">
          <span className="mt-px flex shrink-0"><WarningIcon /></span><span>{error}</span>
        </p>
      )}
      {result && (
        <div role="status" className="mt-3 rounded-xl bg-selected px-3.5 py-3 text-sm leading-snug">
          <div className="flex items-start gap-3">
            <p className="min-w-0 flex-1">
              <strong className="font-semibold">{result.added === 0 ? t('Nothing was added from {{file}}.', { file: result.file }) : added(result.added, result.file)}</strong>{' '}
              {t('{{server}} has {{made}} of {{limit}}.', { server: serverName, made: result.count, limit: result.limit })}
              {result.notTried > 0 && <>{' '}{notTried(result.notTried, result.count >= result.limit)}</>}
            </p>
            <button type="button" onClick={() => setResult(null)} aria-label={t('Dismiss')} className="-mr-1 -mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          {result.skipped.length > 0 && (
            <>
              <p className="mt-2 font-semibold">{t('{{count}} files weren’t added:', { count: result.skipped.length, defaultValue_one: 'One file wasn’t added:' })}</p>
              <ul className="mt-1 space-y-0.5">
                {shown.map((s, i) => <li key={`${s.file}-${i}`} className="break-words"><span className="font-semibold">{s.file}</span> <span className="text-ink-soft">{s.why}</span></li>)}
              </ul>
              {result.skipped.length > shown.length && <button type="button" onClick={() => setAll(true)} className="mt-1.5 font-semibold text-accent hover:underline">{t('Show the other {{count}}', { count: result.skipped.length - shown.length })}</button>}
            </>
          )}
        </div>
      )}
    </section>
  )
}
