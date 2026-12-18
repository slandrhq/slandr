import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { SEARCH_DESCRIPTION_MAX, SEARCH_TITLE_HINT, SEARCH_TITLE_MAX, TOUR_MAX_BYTES, TOUR_MAX_MS, VERIFICATION_CODE, tourLength, type ServerTourSettings, type TourPending } from '@slandr/shared'
import { inputClass, primaryButton, reachPill, secondaryButton } from '../ui/Modal'
import { api, ApiError } from '../../lib/api'
import { fileSize } from '../../lib/uploads'
import { shortDate, unitWords } from '../../lib/clock'
import { storageSize } from '../../lib/bytes'
import { TourPlayer } from '../servers/TourPlayer'
import { useVideoJobsStore } from '../../stores/videoJobsStore'
import { Textarea } from '../ui/Textarea'
import { ImageCropDialog, type CroppedImage } from '../dialogs/ImageCropDialog'
import { Mark } from '../brand/Logo'

/**
 * Search and sharing (0.9.18): the pieces Instance admin → Front page and a public server's Overview share. The words
 * search results and shared links use (empty: what goes out without them, shown as the placeholder), a preview image
 * cropped at 1.91 : 1, and a preview of both as you type.
 */

/** "New", beside a section's heading (a component inside, so its word follows the language) */
function NewBadge() {
  const { t } = useTranslation('admin')
  return <span className="ml-2 inline-flex h-[22px] items-center rounded-pill bg-accent px-2 align-middle font-sans text-[11px] font-bold uppercase tracking-[.06em] text-on-accent">{t('New')}</span>
}
export const newBadge = <NewBadge />

/** Automatic (an empty field: made for you) or Yours */
export function SourceTag({ yours }: { yours: boolean }) {
  const { t } = useTranslation('admin')
  return yours
    ? <span className="ml-2 inline-flex h-5 items-center rounded-pill bg-accent-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{t('Yours')}</span>
    : <span className="ml-2 inline-flex h-5 items-center rounded-pill bg-hover px-2 text-[11px] font-bold uppercase tracking-[.06em] text-ink-soft">{t('Automatic')}</span>
}

/** A title or description: its tag and count above, what an empty one becomes below. */
export function SearchWords({ id, kind, value, auto, hint, disabled, onChange }: {
  id: string
  kind: 'title' | 'description'
  value: string
  /** What goes out while it's empty: the placeholder */
  auto: string
  hint: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const { t } = useTranslation('admin')
  const max = kind === 'title' ? SEARCH_TITLE_MAX : SEARCH_DESCRIPTION_MAX
  const long = kind === 'title' && value.trim().length > SEARCH_TITLE_HINT
  const field = `${inputClass} ${disabled ? 'opacity-70' : ''}`
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <label htmlFor={id} className="flex items-center text-[13px] font-semibold text-ink-soft">{kind === 'title' ? t('Title') : t('Description')}<SourceTag yours={!!value.trim()} /></label>
        <span className={`text-[13px] tabular-nums ${long ? 'font-semibold text-ink' : 'text-muted'}`} aria-hidden="true">{value.trim().length} / {max}</span>
      </div>
      {kind === 'title'
        ? <input id={id} value={value} maxLength={max} disabled={disabled} placeholder={auto} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.value)} className={field} />
        : <Textarea id={id} rows={2} value={value} maxLength={max} disabled={disabled} placeholder={auto} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.value)} />}
      <p id={`${id}-hint`} className={`mt-1.5 text-[13px] ${long ? 'text-ink-soft' : 'text-muted'}`}>
        {long && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="-mt-0.5 mr-1 inline text-warn" aria-hidden="true"><path d="M12 3l10 18H2z" /><path d="M12 10v4M12 17.5h.01" /></svg>}
        {/* (two sentences side by side: the length's warning, then the field's own line) */}
        {long ? `${t('{{count}} characters: search results show about {{hint}}, so the end may be cut off.', { count: value.trim().length, hint: SEARCH_TITLE_HINT })} ${hint}` : hint}
      </p>
    </div>
  )
}

/** What the preview image field holds before Save: what's saved, a picked picture, or none (back to automatic). */
export type PendingImage = { kind: 'saved' } | { kind: 'picked'; image: CroppedImage; url: string; name: string } | { kind: 'removed' }

/** A picked picture's still preview as an address, freed when it's replaced */
export function usePickedUrl(pending: PendingImage) {
  const url = pending.kind === 'picked' ? pending.url : null
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return url
}

/**
 * The preview image: the automatic picture (Slandr's icon, or a server's card) with Upload an image…, or one of its
 * own with Replace… and Remove. Saved with the page's Save.
 */
export function PreviewImageField({ id, saved, pending, auto, disabled, onPick, onRemove, busy }: {
  id: string
  /** The image saved now, if any */
  saved: string | null
  pending: PendingImage
  /** What shows without one: its picture, a name for it, and a line saying what it is */
  auto: { picture: ReactNode; name: string; line: string }
  disabled?: boolean
  busy?: boolean
  onPick: (image: CroppedImage, name: string) => void
  onRemove: () => void
}) {
  const { t } = useTranslation('admin')
  const [cropping, setCropping] = useState(false)
  const shown = pending.kind === 'picked' ? pending.url : pending.kind === 'removed' ? null : saved
  const name = pending.kind === 'picked' ? pending.name : t('Your picture')
  return (
    <div>
      <div id={`${id}-label`} className="mb-1.5 flex items-center text-[13px] font-semibold text-ink-soft">{t('Preview image')}<SourceTag yours={!!shown} /></div>
      <div role="group" aria-labelledby={`${id}-label`} className="flex flex-wrap items-center gap-4 rounded-14 border border-line bg-surface p-3">
        {shown
          ? <img src={shown} alt="" className="aspect-[1.91/1] w-[154px] shrink-0 rounded-10 object-cover" />
          : <div className="flex aspect-[1.91/1] w-[154px] shrink-0 items-center justify-center overflow-hidden rounded-10 bg-hover">{auto.picture}</div>}
        <div className="min-w-0 flex-1 basis-[200px]">
          <div className="truncate text-[15px] font-semibold">{shown ? name : auto.name}</div>
          <div className="text-[13px] text-muted">{busy && pending.kind === 'picked' ? t('Uploading…') : shown ? t('1200 × 630 · shared links show it large') : auto.line}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={disabled || busy} onClick={() => setCropping(true)} className={`${secondaryButton} h-9 text-sm`}>{shown ? t('Replace…') : t('Upload an image…')}</button>
            {shown && <button type="button" disabled={disabled || busy} onClick={onRemove} className={`${secondaryButton} h-9 text-sm`}>{t('Remove')}</button>}
          </div>
        </div>
      </div>
      {cropping && (
        <ImageCropDialog kind="preview" onClose={() => setCropping(false)}
          onSave={async (image) => { onPick(image, image.file instanceof File ? image.file.name : t('Your picture')) }} />
      )}
    </div>
  )
}

/**
 * A search engine's code: the pasted meta tag or the code alone, kept as a plain token (letters, digits, - and _, at
 * most 100). Null for empty; false for something that isn't one, with what's wrong in words.
 */
export function readVerification(input: string, engine: 'Google' | 'Bing'): { code: string | null } | { error: string } {
  const text = input.trim()
  if (!text) return { code: null }
  // (in the app's language, as it is when asked: the field's answer is shown at once)
  const t = i18n.getFixedT(null, 'admin')
  if (/^https?:\/\//i.test(text)) return { error: engine === 'Google' ? t('That’s an address, not the code. In Search Console choose HTML tag, then paste the tag it shows.') : t('That’s an address, not the code. In Webmaster Tools choose HTML tag, then paste the tag it shows.') }
  const tag = /^<meta\b[^>]*\bcontent\s*=\s*(["'])([^"']*)\1[^>]*>$/i.exec(text)
  if (/^</.test(text) && !tag) return { error: t('That tag has no content="…" in it. Paste the whole tag, or only the code in it.') }
  const code = tag ? tag[2].trim() : text
  if (!VERIFICATION_CODE.test(code)) return { error: t('That isn’t a code: they’re letters, digits, - and _ only. Paste the HTML tag, or only the code in it.') }
  return { code }
}

/** A search result and a chat app's card for a page, as it would go out now. */
export function SharePreview({ site, address, title, description, image, smallImage, hidden, note, row }: {
  /** The site's name (the instance) and the page's address */
  site: string
  address: string
  title: string
  description: string
  /** A wide picture (shared links show it large), else the small one beside the words */
  image: string | null
  smallImage: ReactNode
  /** Out of search engines: no search result */
  hidden: boolean
  note: string
  /** Side by side (wide pages), else stacked */
  row?: boolean
}) {
  const { t } = useTranslation('admin')
  const cut = useMemo(() => (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text), [])
  return (
    <section aria-label={t('How it shows')} className="rounded-16 border border-line bg-surface p-4 md:p-5">
      <div className={row ? 'grid gap-5 md:grid-cols-2' : 'flex flex-col gap-5'}>
        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-[.08em] text-muted">{t('In search results')}</h3>
          {hidden ? (
            <div className="flex items-start gap-3 rounded-12 border border-line bg-paper px-4 py-3.5 text-sm text-ink-soft">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-muted" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.2 2.3-2.4 3.5M6.6 6.6C4.5 8 3 10 2 12c1 2.5 5 7 10 7 1.7 0 3.3-.5 4.6-1.3M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>
              <span><Trans t={t}><strong className="text-ink">Not in search results.</strong> Search engines are asked not to list this page; pages listed already drop out as they visit again.</Trans></span>
            </div>
          ) : (
            <div className="preview-search rounded-12 border border-line px-4 py-3.5" data-preview="search">
              <div className="flex items-center gap-2.5">
                <span className="ps-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-full"><Mark size={18} /></span>
                <span className="min-w-0 leading-tight">
                  <span className="block truncate text-[14px]">{site}</span>
                  <span className="ps-soft block truncate text-[12px]">{address}</span>
                </span>
              </div>
              <div className="ps-title mt-1.5 truncate text-[20px] leading-snug">{cut(title, 60)}</div>
              <p className="ps-soft mt-0.5 line-clamp-2 text-[14px] leading-[1.55]">{description}</p>
            </div>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-[.08em] text-muted">{t('As a shared link')}</h3>
          <div className="max-w-[440px] rounded-r-10 border-l-4 border-faint bg-paper px-3.5 py-3" data-preview="link">
            <div className="flex gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[12px] text-muted">{site}</div>
                <div className="preview-link-title mt-0.5 text-[15px] font-semibold leading-snug">{title}</div>
                <p className="mt-1 line-clamp-3 text-[13.5px] leading-normal text-ink-soft">{description}</p>
              </div>
              {!image && <div className="h-[72px] w-[72px] shrink-0 overflow-hidden rounded-10">{smallImage}</div>}
            </div>
            {image && <img src={image} alt="" className="mt-2.5 aspect-[1.91/1] w-full rounded-8 object-cover" />}
          </div>
        </div>
      </div>
      <p className="mt-3 text-[13px] leading-normal text-muted">{note}</p>
    </section>
  )
}

// ---------------------------------------------------------------- a public server's tour video (0.9.19)

/**
 * Where the field is: saved (or none), a file going up, sent and waiting for the server's answer, or refused with why.
 * Once taken (0.9.19, part twelve) it waits its turn on the server: `pending` says where it stands.
 */
type TourPhase =
  | { kind: 'idle' }
  | { kind: 'uploading'; name: string; loaded: number; total: number }
  | { kind: 'preparing'; name: string }
  | { kind: 'refused'; name: string; code: string; message: string; file: File }

// (Preparing while a new one waits its turn, 0.9.19 part twelve)
const tourChip = (on: boolean, preparing = false) => preparing
  ? <span className="ml-2 inline-flex h-5 items-center rounded-pill bg-hover px-2 text-[11px] font-bold uppercase tracking-[.06em] text-ink-soft">{i18n.t('Preparing')}</span>
  : on
    ? <span className="ml-2 inline-flex h-5 items-center rounded-pill bg-accent-soft px-2 text-[11px] font-bold uppercase tracking-[.06em] text-accent-ink">{i18n.t('Yours')}</span>
    : <span className="ml-2 inline-flex h-5 items-center rounded-pill bg-hover px-2 text-[11px] font-bold uppercase tracking-[.06em] text-ink-soft">{i18n.t('None')}</span>
const fieldButton = 'h-11 text-sm md:h-9'
const spinner = <span aria-hidden="true" className="inline-block h-7 w-7 shrink-0 animate-spin rounded-full border-[2.5px] border-accent/30 border-t-accent motion-reduce:animate-none" />
// The largest and longest a tour video may be, in words ("100 MB", "2 minutes")
const tourMax = () => storageSize(TOUR_MAX_BYTES)
const tourLongest = () => unitWords(TOUR_MAX_MS / 60_000, 'minute')
/**
 * Why a tour video couldn't be prepared, as Search and sharing says it (0.9.19, part twelve): a whole message per reason,
 * with its file's name or without.
 */
function failedWords(reason: NonNullable<TourPending['reason']>, name: string | null) {
  const t = i18n.getFixedT(null, 'admin')
  switch (reason) {
    case 'unreadable': return name
      ? t('{{name}} couldn’t be prepared: the file may be damaged, or its picture or sound isn’t a kind browsers play. Export it again as MP4 (H.264 with AAC sound) or WebM. Nothing of it was kept.', { name })
      : t('It couldn’t be prepared: the file may be damaged, or its picture or sound isn’t a kind browsers play. Export it again as MP4 (H.264 with AAC sound) or WebM. Nothing of it was kept.')
    case 'cut-off': return name
      ? t('{{name}} couldn’t be prepared: the server was too busy to finish it, twice. Try again in a few minutes. Nothing of it was kept.', { name })
      : t('It couldn’t be prepared: the server was too busy to finish it, twice. Try again in a few minutes. Nothing of it was kept.')
    case 'too-large': return name
      ? t('{{name}} couldn’t be prepared: its copy came out over {{max}}. Export it at a lower quality. Nothing of it was kept.', { name, max: tourMax() })
      : t('It couldn’t be prepared: its copy came out over {{max}}. Export it at a lower quality. Nothing of it was kept.', { max: tourMax() })
    case 'refused': return name
      ? t('{{name}} couldn’t be prepared: it wasn’t accepted here. Nothing of it was kept.', { name })
      : t('It couldn’t be prepared: it wasn’t accepted here. Nothing of it was kept.')
    case 'hevc': return name
      ? t('{{name}} couldn’t be prepared: it’s H.265 (HEVC), which plays only in Safari and Edge. Export it as H.264 instead. Nothing of it was kept.', { name })
      : t('It couldn’t be prepared: it’s H.265 (HEVC), which plays only in Safari and Edge. Export it as H.264 instead. Nothing of it was kept.')
    case 'long': return name
      ? t('{{name}} couldn’t be prepared: it’s longer than {{max}}. Trim it, or cut a shorter one. Nothing of it was kept.', { name, max: tourLongest() })
      : t('It couldn’t be prepared: it’s longer than {{max}}. Trim it, or cut a shorter one. Nothing of it was kept.', { max: tourLongest() })
    case 'gone': return name
      ? t('{{name}} couldn’t be prepared: its file was lost while it waited (the server stopped). Add it again. Nothing of it was kept.', { name })
      : t('It couldn’t be prepared: its file was lost while it waited (the server stopped). Add it again. Nothing of it was kept.')
    case 'no-keyframe': return name
      ? t('{{name}} couldn’t be prepared: this video can’t be played in a browser as it is. Export it again with keyframes (most editors’ default export does). Nothing of it was kept.', { name })
      : t('It couldn’t be prepared: this video can’t be played in a browser as it is. Export it again with keyframes (most editors’ default export does). Nothing of it was kept.')
    default: return name
      ? t('{{name}} couldn’t be prepared: something went wrong on the server. Try again. Nothing of it was kept.', { name })
      : t('It couldn’t be prepared: something went wrong on the server. Try again. Nothing of it was kept.')
  }
}
const warnIcon = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0"><path d="M12 3l10 18H2z" /><path d="M12 10v4M12 17.5h.01" /></svg>

/** How long a picked file plays, read by the browser before it's sent (null: it can't tell, and the server will) */
function durationOf(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const v = document.createElement('video')
    let done = false
    const finish = (ms: number | null) => { if (done) return; done = true; clearTimeout(timer); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); resolve(ms) }
    const timer = setTimeout(() => finish(null), 4000)
    v.preload = 'metadata'
    v.muted = true
    v.onloadedmetadata = () => finish(Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration * 1000) : null)
    v.onerror = () => finish(null)
    v.src = url
  })
}

/** The refusal's first sentence in bold, as the boards draw it (its words all drawn as they are, only the emphasis split) */
function Refusal({ message }: { message: string }) {
  const cut = message.search(/[.!?](\s|$)/)
  const head = cut >= 0 ? message.slice(0, cut + 1) : message
  const rest = cut >= 0 ? message.slice(cut + 1) : ''
  return (
    <p role="alert" className="mt-2.5 flex gap-2.5 rounded-12 border border-danger-line bg-danger-soft px-3.5 py-2.5 text-sm leading-normal text-danger-ink">
      {warnIcon}<span><strong className="font-semibold">{head}</strong>{rest}</span>
    </p>
  )
}

/**
 * Server settings → Search and sharing's Tour video (0.9.19, boards 19.24-1 to 8, 19.26): saved as soon as it's ready,
 * like the banner. None yet; uploading, with how much has gone and Cancel; getting it ready (the server copies it
 * without its details and takes a poster; leaving the page doesn't stop it, Cancel does); ready, with Choose its
 * poster…, Replace… and Remove; or refused with why (too long, a kind it can't play, too large, too busy). A file over
 * 100 MB or 2 minutes is refused here before it's sent, when the browser can tell.
 */
export function TourVideoField({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const [tour, setTour] = useState<ServerTourSettings | null | undefined>(undefined)
  const [phase, setPhase] = useState<TourPhase>({ kind: 'idle' })
  // Added here just now: Choose its poster… leads (board 19.24-4)
  const [fresh, setFresh] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The frame being picked for its poster, shown in the tile while choosing
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => { if (!choosing) setPreview(null) }, [choosing])
  const xhr = useRef<XMLHttpRequest | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  // A tour video on its way (0.9.19, part twelve): waiting its turn, being prepared, or failed, until it's dismissed
  const [pending, setPending] = useState<TourPending | null>(null)
  const load = useCallback(() => api.get<{ tour: ServerTourSettings | null; pending?: TourPending | null }>(`/api/servers/${serverId}/tour`)
    .then((r) => { setTour(r.tour); setPending(r.pending ?? null) }).catch(() => setTour((was) => was ?? null)), [serverId])
  useEffect(() => { void load() }, [load])
  // Its place, preparing, ready or failed, by video:job: asked again each time
  const heard = useVideoJobsStore((s) => s.tours[serverId])
  useEffect(() => { if (heard) void load().then(() => { if (heard.state === 'ready') setFresh(true) }) }, [heard, load])
  // Leaving the page while it goes up stops it (the words say so); once it has gone, the server finishes it
  useEffect(() => () => xhr.current?.abort(), [])

  const send = (file: File) => {
    setPhase({ kind: 'uploading', name: file.name, loaded: 0, total: file.size })
    const req = new XMLHttpRequest()
    xhr.current = req
    req.open('POST', `/api/servers/${serverId}/tour`)
    req.withCredentials = true
    req.responseType = 'json'
    req.upload.onprogress = (e) => { if (e.lengthComputable) setPhase({ kind: 'uploading', name: file.name, loaded: e.loaded, total: e.total }) }
    req.upload.onload = () => setPhase({ kind: 'preparing', name: file.name })
    req.onload = () => {
      xhr.current = null
      const body = req.response as { tour?: ServerTourSettings | null; pending?: TourPending | null; code?: string; message?: string } | null
      // Taken (0.9.19, part twelve): it waits its turn, and Search and sharing says so until it's ready
      if (req.status === 202 && body) { setTour(body.tour ?? null); setPending(body.pending ?? null); setPhase({ kind: 'idle' }); return }
      if (req.status === 201 && body?.tour) { setTour(body.tour); setFresh(true); setPhase({ kind: 'idle' }); return }
      if (body?.code === 'CANCELLED') { setPhase({ kind: 'idle' }); return }
      setPhase({ kind: 'refused', name: file.name, file, code: body?.code ?? (req.status === 413 ? 'TOO_LARGE' : 'FAILED'),
        message: body?.message ?? (req.status === 413 ? t('A tour video can be up to {{max}}: that one is larger. Nothing was kept.', { max: tourMax() }) : t('It couldn’t be saved. Try again.')) })
    }
    req.onerror = () => { xhr.current = null; setPhase({ kind: 'refused', name: file.name, file, code: 'NETWORK', message: t('The upload stopped. Check your connection, then try again; the upload starts over.') }) }
    req.onabort = () => { xhr.current = null }
    const form = new FormData()
    form.append('file', file, file.name)
    req.send(form)
  }
  const start = async (file: File) => {
    setError('')
    setChoosing(false)
    setFresh(false)
    const refused = (code: string, message: string) => setPhase({ kind: 'refused', name: file.name, file, code, message })
    if (file.size > TOUR_MAX_BYTES) return refused('TOO_LARGE', t('It’s {{size}}. A tour video can be up to {{max}}: trim it, or export it at a lower quality. Nothing was kept.', { size: fileSize(file.size), max: tourMax() }))
    const ms = await durationOf(file)
    if (ms !== null && ms > TOUR_MAX_MS + 500) return refused('TOO_LONG', t('It’s {{length}} long. A tour video is at most {{max}}: trim it, or cut a shorter one. Nothing was kept.', { length: tourLength(ms), max: tourLongest() }))
    send(file)
  }
  const cancel = async () => {
    const wasPreparing = phase.kind === 'preparing' || !!pending
    xhr.current?.abort()
    setPhase({ kind: 'idle' })
    // Gone up already: the server has it waiting its turn, and only asking stops it (or dismisses one that failed)
    if (wasPreparing) { await api.delete(`/api/servers/${serverId}/tour/upload`).catch(() => {}); await load() }
  }
  const remove = async () => {
    setBusy(true)
    setError('')
    try {
      await api.delete(`/api/servers/${serverId}/tour`)
      setTour(null)
      setChoosing(false)
      setPhase({ kind: 'idle' })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not remove it.'))
    } finally {
      setBusy(false)
    }
  }

  const waiting = pending && pending.state !== 'failed' ? pending : null
  const failed = pending?.state === 'failed' && phase.kind === 'idle' ? pending : null
  const going = phase.kind === 'uploading' || phase.kind === 'preparing' || !!waiting
  const refusal = phase.kind === 'refused' ? phase : null
  const pick = () => picker.current?.click()
  let tile: ReactNode
  if (phase.kind === 'preparing' || waiting) {
    tile = <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-sidebar text-[13px] font-semibold text-ink-soft">{spinner}{waiting?.state === 'waiting' ? t('Waiting its turn') : phase.kind === 'preparing' ? t('Sending') : t('Preparing')}</div>
  } else if (tour) {
    tile = <TourPlayer key={tour.url + tour.posterUrl} tour={tour} name={serverName} fill className="h-full w-full" rounded="rounded-10" />
  } else {
    tile = <div className="flex h-full w-full items-center justify-center rounded-10 border border-dashed border-faint bg-sidebar text-[13px] text-muted">{t('No tour video')}</div>
  }
  // In whole megabytes ("0 MB", "87 MB"), as lib/bytes' storageSize says them
  const mb = (n: number) => storageSize(Math.round(n / 1024 / 1024) * 1024 * 1024)
  return (
    <div>
      <div id="tour-video-label" className="mb-1.5 flex items-center text-[13px] font-semibold text-ink-soft">{t('Tour video')}{tourChip(!!tour, !!waiting)}</div>
      <div role="group" aria-labelledby="tour-video-label" className="flex flex-col gap-3.5 rounded-14 border border-line bg-surface p-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="aspect-video w-full shrink-0 overflow-hidden rounded-10 sm:w-[240px]">{choosing && tour && preview ? <img src={preview} alt={t('The frame picked for its poster')} className="h-full w-full bg-black object-contain" /> : tile}</div>
        <div className="min-w-0 flex-1" aria-live="polite">
          {phase.kind === 'uploading' && (
            <>
              <div className="truncate text-[15px] font-semibold">{phase.name}</div>
              <div className="text-[13px] text-muted">{t('Uploading, {{done}} of {{total}}. Keep this page open until it’s sent.', { done: mb(phase.loaded), total: mb(phase.total) })}</div>
              <div role="progressbar" aria-label={t('Uploading {{name}}', { name: phase.name })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(phase.loaded / Math.max(1, phase.total) * 100)} className="mt-2 h-1.5 w-full max-w-[320px] overflow-hidden rounded-full bg-track">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${phase.loaded / Math.max(1, phase.total) * 100}%` }} />
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2"><button type="button" onClick={() => void cancel()} className={`${secondaryButton} ${fieldButton}`}>{t('Cancel')}</button></div>
            </>
          )}
          {phase.kind === 'preparing' && !waiting && (
            <>
              <div className="truncate text-[15px] font-semibold">{phase.name}</div>
              <div className="text-[13px] leading-normal text-muted">{t('Sent: the server is taking it in.')}</div>
              <div className="mt-2.5 flex flex-wrap gap-2"><button type="button" onClick={() => void cancel()} className={`${secondaryButton} ${fieldButton}`}>{t('Cancel')}</button></div>
            </>
          )}
          {waiting && phase.kind !== 'uploading' && (
            <>
              <div className="truncate text-[15px] font-semibold">{waiting.fileName ?? t('Its new tour video')}</div>
              <div className="text-[13px] leading-normal text-muted">
                {[
                  waiting.state === 'waiting' ? (waiting.ahead ? t('Waiting its turn · {{count}} ahead.', { count: waiting.ahead }) : t('Waiting its turn · next.')) : t('Preparing: copying it without its details and taking a poster frame.'),
                  tour ? t('Its page keeps the one before until it’s ready.') : t('Its page shows it once it’s ready.'),
                  t('You can leave this page.'),
                ].join(' ')}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2"><button type="button" onClick={() => void cancel()} className={`${secondaryButton} ${fieldButton}`}>{t('Cancel')}</button></div>
            </>
          )}
          {!going && tour && !refusal && (
            <>
              <div className="truncate text-[15px] font-semibold">{tour.fileName ?? t('Its tour video')}</div>
              <div className="text-[13px] leading-normal text-muted">
                {[tourLength(tour.durationMs), tour.width && tour.height ? `${tour.width} × ${tour.height}` : null, fileSize(tour.bytes),
                  fresh ? t('ready, and shown on its page') : tour.posterAtMs !== null ? t('poster at {{time}}', { time: tourLength(tour.posterAtMs) }) : null,
                  !fresh && tour.uploadedBy ? t('added by {{name}}, {{date}}', { name: tour.uploadedBy.name, date: shortDate(tour.createdAt) }) : null].filter(Boolean).join(' · ')}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button type="button" aria-expanded={choosing} onClick={() => { setChoosing(!choosing); setError('') }} className={`${fresh ? primaryButton : secondaryButton} ${fieldButton}`}>{t('Choose its poster…')}</button>
                <button type="button" onClick={pick} disabled={busy} className={`${secondaryButton} ${fieldButton}`}>{t('Replace…')}</button>
                <button type="button" onClick={() => void remove()} disabled={busy} className={`${secondaryButton} ${fieldButton}`}>{t('Remove')}</button>
              </div>
            </>
          )}
          {!going && (!tour || refusal) && (
            <>
              <div className="text-[15px] font-semibold">{tour && refusal ? t('Its tour video stays as it was') : t('No tour video')}</div>
              <div className="text-[13px] leading-normal text-muted">{refusal ? t('Nothing was kept from {{name}}.', { name: refusal.name }) : t('A minute or two that shows the channels. Visitors see it before they make an account.')}</div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {refusal && (refusal.code === 'VIDEO_BUSY' || refusal.code === 'NETWORK' || refusal.code === 'VIDEOS_PREPARING')
                  ? <><button type="button" onClick={() => send(refusal.file)} className={`${secondaryButton} ${fieldButton}`}>{t('Try again')}</button><button type="button" onClick={pick} className={`${secondaryButton} ${fieldButton}`}>{t('Add another…')}</button></>
                  : <button type="button" onClick={pick} className={`${secondaryButton} ${fieldButton}`}>{tour ? t('Replace…') : t('Add a tour video…')}</button>}
                {tour && refusal && <button type="button" onClick={() => setPhase({ kind: 'idle' })} className={`${secondaryButton} ${fieldButton}`}>{t('Keep it')}</button>}
              </div>
            </>
          )}
        </div>
      </div>
      {choosing && tour && <PosterChooser serverId={serverId} tour={tour} onPreview={setPreview} onClose={() => setChoosing(false)} onSaved={(saved) => { setTour(saved); setChoosing(false); setFresh(false) }} />}
      {refusal && <Refusal message={refusal.message} />}
      {failed && !refusal && (
        <div>
          <Refusal message={failedWords(failed.reason ?? 'error', failed.fileName ?? null)} />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => void cancel()} className={`${secondaryButton} ${fieldButton}`}>{t('Dismiss')}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <p className="mt-1.5 text-[13px] leading-normal text-muted">{t('Shown on its page under Join, with its poster; it plays only when someone presses play, and only then with sound. MP4 or WebM, up to 2 minutes and 100 MB. Its location, camera and dates are taken out; nothing is re-encoded.')}</p>
      <input ref={picker} type="file" accept="video/*,.mp4,.webm,.mov" className="hidden" tabIndex={-1} aria-hidden="true"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void start(f) }} />
    </div>
  )
}

/**
 * Choose its poster… (board 19.24-4, 19.26-3): six frames across its length and a scrubber for any other, taken in the
 * browser from a hidden copy of the video drawn on a canvas (the video is this site's own, so the canvas can be read);
 * Use this frame sends that frame. "Upload a picture instead…" sends a picture of one's own, and is all there is when
 * this browser can't show the video's frames.
 */
function PosterChooser({ serverId, tour, onClose, onSaved, onPreview }: {
  serverId: string
  tour: ServerTourSettings
  onClose: () => void
  onSaved: (tour: ServerTourSettings) => void
  onPreview: (url: string | null) => void
}) {
  const { t } = useTranslation('admin')
  const video = useRef<HTMLVideoElement>(null)
  const picture = useRef<HTMLInputElement>(null)
  const times = useMemo(() => Array.from({ length: 6 }, (_, i) => Math.round(tour.durationMs * (i + 0.25) / 6)), [tour.durationMs])
  const [frames, setFrames] = useState<Record<number, string>>({})
  const [at, setAt] = useState(() => tour.posterAtMs ?? times[0])
  const [state, setState] = useState<'loading' | 'ready' | 'cant'>('loading')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // One seek at a time: each grab waits for the one before
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const grab = useCallback((ms: number, width: number) => {
    const run = () => new Promise<HTMLCanvasElement>((resolve, reject) => {
      const v = video.current
      if (!v || !v.videoWidth) return reject(new Error('no video'))
      const draw = () => {
        const w = Math.min(width, v.videoWidth), h = Math.round(w * v.videoHeight / v.videoWidth)
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        try {
          const ctx = c.getContext('2d')!
          ctx.drawImage(v, 0, 0, w, h)
          ctx.getImageData(0, 0, 1, 1) // throws if the frame can't be read
          resolve(c)
        } catch (err) { reject(err) }
      }
      const seconds = Math.min(ms, tour.durationMs - 50) / 1000
      if (Math.abs(v.currentTime - seconds) < 0.001 && v.readyState >= 2) return draw()
      const timer = setTimeout(() => { v.removeEventListener('seeked', onSeeked); reject(new Error('seek timed out')) }, 8000)
      const onSeeked = () => { clearTimeout(timer); draw() }
      v.addEventListener('seeked', onSeeked, { once: true })
      v.currentTime = Math.max(0, seconds)
    })
    const next = queue.current.then(run, run)
    queue.current = next.catch(() => {})
    return next
  }, [tour.durationMs])
  const ready = useRef(false)
  // Given up on after 10 s without its six frames (below): frames that come later change nothing
  const gaveUp = useRef(false)
  const startFrames = async () => {
    if (ready.current || gaveUp.current) return
    ready.current = true
    try {
      const got: Record<number, string> = {}
      for (const time of times) {
        got[time] = (await grab(time, 320)).toDataURL('image/jpeg', 0.8)
        if (gaveUp.current) return
        setFrames({ ...got })
      }
      if (gaveUp.current) return
      setState('ready')
      onPreview((await grab(at, 640)).toDataURL('image/jpeg', 0.85))
    } catch {
      if (!gaveUp.current) setState('cant')
    }
  }
  // The scrubber's frame, shown in the tile. Seeks are coalesced: while one is drawn, only the latest place asked for
  // waits, so a fast drag seeks a few times, not once a step
  const wanted = useRef(at)
  const drawing = useRef(false)
  const drawWanted = async () => {
    if (drawing.current) return
    drawing.current = true
    try {
      for (let ms = wanted.current; ; ms = wanted.current) {
        const url = await grab(ms, 640).then((c) => c.toDataURL('image/jpeg', 0.85), () => null)
        if (wanted.current === ms) { if (url) onPreview(url); break }
      }
    } finally { drawing.current = false }
  }
  const show = (ms: number) => {
    setAt(ms)
    wanted.current = ms
    if (state === 'ready') void drawWanted()
  }
  // A video that doesn't load its frames in 10 s (a phone that won't fetch it ahead, a slow 100 MB): a picture instead
  useEffect(() => {
    if (state !== 'loading') return
    const timer = setTimeout(() => { gaveUp.current = true; setState('cant') }, 10_000)
    return () => clearTimeout(timer)
  }, [state])
  useEffect(() => () => onPreview(null), [onPreview])
  const save = async (file: Blob, atMs: number | null) => {
    setBusy(true)
    setError('')
    try {
      const { tour: saved } = await api.uploadForm<{ tour: ServerTourSettings }>(`/api/servers/${serverId}/tour/poster`, atMs === null ? {} : { atMs: String(atMs) }, file)
      onSaved(saved)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not save the poster.'))
      setBusy(false)
    }
  }
  const takeFrame = async () => {
    try {
      const c = await grab(at, 1280)
      const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/jpeg', 0.9))
      if (!blob) throw new Error('no blob')
      await save(blob, at)
    } catch {
      setError(t('This frame couldn’t be taken. Pick another, or upload a picture instead.'))
    }
  }
  return (
    <section aria-labelledby="poster-h" className="mt-3 rounded-14 border border-line bg-surface p-4">
      <div className="flex flex-col gap-0.5 md:flex-row md:items-baseline md:gap-3">
        <h3 id="poster-h" className="text-[15px] font-semibold">{t('Its poster')}</h3>
        <p className="text-[13px] text-muted">{t('The frame shown before anyone presses play, and while the video loads.')}</p>
      </div>
      {/* A copy of the video, out of sight, that the frames are drawn from */}
      <video ref={video} src={tour.url} muted playsInline preload="auto" aria-hidden="true" tabIndex={-1}
        className="pointer-events-none fixed left-0 top-0 h-px w-px opacity-0"
        onLoadedData={() => void startFrames()} onError={() => setState('cant')} />
      {state === 'cant' ? (
        <p className="mt-3 text-sm leading-normal text-ink-soft">{t('This browser can’t show the video’s frames, or they didn’t load in time, so a frame can’t be picked here. Upload a picture instead, or choose a frame in another browser.')}</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2 md:grid-cols-6">
            {times.map((time) => {
              const on = Math.abs(at - time) < 250
              return (
                <button key={time} type="button" aria-pressed={on} aria-label={t('The frame at {{time}}', { time: tourLength(time) })} disabled={state !== 'ready'} onClick={() => show(time)}
                  className={`relative aspect-video overflow-hidden rounded-10 border-2 bg-sidebar ${on ? 'border-accent' : 'border-transparent hover:border-edge'}`}>
                  {frames[time] ? <img src={frames[time]} alt="" className="h-full w-full object-cover" /> : <span className="flex h-full w-full items-center justify-center">{spinner}</span>}
                  <span aria-hidden="true" className="absolute bottom-1 left-1 inline-flex h-[18px] items-center rounded-[5px] bg-[rgba(20,18,16,.8)] px-1.5 text-[11px] font-semibold leading-none text-white">{tourLength(time)}</span>
                </button>
              )
            })}
          </div>
          <input type="range" min={0} max={tour.durationMs} step={100} value={at} disabled={state !== 'ready'} onChange={(e) => show(Number(e.target.value))}
            aria-label={t('Pick any frame')} aria-valuetext={tourLength(at)} className="mt-3 h-11 w-full cursor-pointer accent-accent md:h-6" />
          <div className="flex justify-between text-[13px] text-muted"><span>{`${tourLength(at)} · ${t('drag to pick any frame')}`}</span><span>{tourLength(tour.durationMs)}</span></div>
        </>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {state !== 'cant' && <button type="button" disabled={busy || state !== 'ready'} onClick={() => void takeFrame()} className={`${primaryButton} ${fieldButton}`}>{t('Use this frame')}</button>}
        <button type="button" disabled={busy} onClick={() => picture.current?.click()} className={`${state === 'cant' ? primaryButton : secondaryButton} ${fieldButton}`}>{t('Upload a picture instead…')}</button>
        <button type="button" disabled={busy} onClick={onClose} className={`${reachPill} h-11 rounded-pill px-4 text-sm font-semibold text-ink-soft hover:bg-hover md:h-9`}>{t('Cancel')}</button>
      </div>
      <input ref={picture} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" tabIndex={-1} aria-hidden="true"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void save(f, null) }} />
    </section>
  )
}
