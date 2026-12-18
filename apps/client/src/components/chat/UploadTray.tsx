import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ALT_TEXT_MAX, MAX_ATTACHMENTS_PER_MESSAGE, type AttachmentInfo, type VideoQueuePlace } from '@slandr/shared'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { api } from '../../lib/api'
import { fileKind, fileSize, uploadAttachment } from '../../lib/uploads'
import { sealedUploads, uploadSealed } from '../../lib/e2ee/files'
import { gate, gateNow, type GateAnswer, type GoAnswer } from '../../lib/e2ee/sendGate'
import { useE2eeStore } from '../../stores/e2eeStore'
import { useDmStore } from '../../stores/dmStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { PlayMark, VideoMark, clock } from './VideoPlayer'
import { useVideoJobsStore } from '../../stores/videoJobsStore'
import { queueLine, uploadStage } from '../../lib/videoQueue'

interface Upload {
  key: string
  name: string
  bytes: number
  // A local copy to show while it uploads (images only)
  preview: string | null
  progress: number
  info?: AttachmentInfo
  error?: string
  abort?: AbortController
  // A picture's alt text (0.9.18), written in the tray; it goes out with the message
  alt?: string
  // A PNG the server kept lossy after all: it waited too long for its turn at a lossless encode
  lossy?: boolean
  // What the browser says is an MP4 or a WebM (0.9.18): the server copies it and picks a cover after it arrives
  video?: boolean
  // Not uploaded: the conversation stopped being encrypted without this device's doing (0.10.0), and its sender hasn't said yet
  held?: File
  // Waiting for the send gate's answer (0.10.0 E3-4 fix round 5): not started until it says sealed or plain
  checking?: File
}

// A removed upload this small is left to finish and then taken back (see remove): stopping it can come too late to matter.
const LET_FINISH = 1024 * 1024

/**
 * Files waiting to go out with a message (3.18): each uploads as soon as
 * it's added, with progress; too large or failed ones say why and have to
 * be removed before sending.
 */
export function useUploads(channelId: string) {
  const { t } = useTranslation()
  const [uploads, setUploads] = useState<Upload[]>([])
  // Its pictures marked Sensitive (0.9.18): the sender's switch, for the whole message
  const [sensitive, setSensitive] = useState(false)
  const limitMb = useInstanceStore((s) => s.info?.attachmentLimitMb ?? 25)
  const live = useRef(uploads)
  live.current = uploads
  // Uploads on their way, and the ones whose every byte has been sent.
  const sending = useRef(new Map<string, Promise<AttachmentInfo>>())
  const sent = useRef(new Set<string>())
  // What each finished upload brought back, from the moment it lands. The list above has it only after the next
  // drawing, and a file removed in between (its upload no longer on its way, its row not yet saying so) was
  // left on the server with nothing pointing at it.
  const landed = useRef(new Map<string, AttachmentInfo>())
  const patch = (key: string, change: Partial<Upload>) => setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...change } : u)))

  // (fix round 6, R7-S2: started only with the send gate's answer, sealed or plain, so no path starts one without asking it)
  const start = (key: string, file: File, abort: AbortController, answer: GoAnswer) => {
    // In an encrypted conversation (0.9.2) a file is sealed on this device first.
    const upload = (answer.go === 'sealed' ? uploadSealed : uploadAttachment)(channelId, file, (p) => { if (p >= 1) sent.current.add(key); patch(key, { progress: p }) }, abort.signal)
    sending.current.set(key, upload)
    upload
      .then(({ lossy, queue, ...info }: AttachmentInfo & { lossy?: boolean; queue?: VideoQueuePlace }) => {
        // A video waiting its turn (0.9.19, part twelve): its place, then preparing and ready, come by video:job
        if (queue) useVideoJobsStore.getState().track(info.id, queue)
        landed.current.set(key, info)
        patch(key, { info, progress: 1, abort: undefined, lossy })
      })
      .catch((err: Error) => { if (err.message !== 'Cancelled') patch(key, { error: err.message, abort: undefined }) })
      .finally(() => { sending.current.delete(key); sent.current.delete(key) })
  }

  const add = (files: File[]) => {
    const room = MAX_ATTACHMENTS_PER_MESSAGE - live.current.length
    // (0.10.0 E3-4 fix round 5: the send gate, lib/e2ee/sendGate.ts, says how each goes: sealed, plain, held for its sender
    // (Send unencrypted) or, before this tab has checked the conversation, not started until it has. It went by the box's
    // `textOnly`, which the call page's box didn't pass, so an upload there went in the clear into an encrypted one)
    const now = gateNow(channelId, 'upload')
    const waiting: [string, File][] = []
    const next = files.map((file, i): Upload => {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      const isImage = /^image\/(jpeg|png|gif|webp)$/.test(file.type)
      const base: Upload = { key, name: file.name || t('file'), bytes: file.size, preview: isImage ? URL.createObjectURL(file) : null, progress: 0, video: /^video\/(mp4|webm)$/.test(file.type) }
      if (i >= room) return { ...base, error: t('At most {{count}} files a message', { count: MAX_ATTACHMENTS_PER_MESSAGE }) }
      if (file.size > limitMb * 1024 * 1024) return { ...base, error: t('{{size}}: over the {{mb}} MB limit', { size: fileSize(file.size), mb: limitMb }) }
      if (file.size === 0) return { ...base, error: t('Empty file') }
      if (now.go === 'ask') return { ...base, held: file }
      if (now.go === 'hold') { waiting.push([key, file]); return { ...base, checking: file } }
      const abort = new AbortController()
      start(key, file, abort, now)
      return { ...base, abort }
    })
    setUploads((list) => [...list, ...next])
    if (waiting.length) later(waiting)
  }

  /** What the gate said, for one waiting file: held, asked (Send unencrypted), or started sealed or plain */
  const go = (a: GateAnswer, key: string, file: File) => {
    if (a.go === 'hold') return patch(key, { checking: undefined, held: undefined, error: a.words })
    if (a.go === 'ask') return patch(key, { checking: undefined, held: file })
    const abort = new AbortController()
    patch(key, { checking: undefined, held: undefined, abort })
    start(key, file, abort, a)
  }
  /** Files not started until the gate has checked the conversation: each goes as it says then */
  const later = (waiting: [string, File][]) => {
    void gate(channelId, 'upload').then((a) => { for (const [key, file] of waiting) if (live.current.some((u) => u.key === key && u.checking)) go(a, key, file) })
  }
  /** (fix round 6, R7-S2) Held files go as the gate says now: still asked, they stay held; otherwise sealed, plain or held */
  const follow = (a: GateAnswer) => {
    const held = live.current.filter((u) => u.held).map((u): [string, File] => [u.key, u.held!])
    if (!held.length || a.go === 'ask') return
    // (marked at once, so a second change before the next drawing doesn't start them twice)
    live.current = live.current.map((u) => (u.held ? { ...u, held: undefined, checking: u.held } : u))
    for (const [key, file] of held) patch(key, { held: undefined, checking: file })
    if (a.go === 'hold' && (a.why === 'checking' || a.why === 'unchecked')) return later(held)
    for (const [key, file] of held) go(a, key, file)
  }

  /**
   * Send unencrypted, on a file held back: its sender has said so, for this and the conversation's next. (fix round 6,
   * R7-S2: asked of the gate again first. The conversation encrypted again meanwhile, the file is sealed, and the lock
   * stays; still asked, the sender's answer lets it go plainly; held, it says why. It used to upload in the clear whatever
   * the conversation had become)
   */
  const release = () => {
    if (gateNow(channelId, 'upload').go === 'ask') useE2eeStore.getState().acceptLockDropped(channelId)
    follow(gateNow(channelId, 'upload'))
  }

  // (fix round 6, R7-S2: when the gate's answer moves off `ask` while a file is held, the held files follow it, as the
  // tray did before fix round 5 for a conversation encrypted again: the tray's "isn't encrypted any more" isn't left
  // standing over a conversation that is)
  useEffect(() => {
    const changed = () => { if (live.current.some((u) => u.held)) follow(gateNow(channelId, 'upload')) }
    const stopE2ee = useE2eeStore.subscribe(changed), stopDms = useDmStore.subscribe(changed)
    return () => { stopE2ee(); stopDms() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId])

  const remove = (key: string) => {
    const u = live.current.find((x) => x.key === key)
    if (!u) return
    const takeBack = (id: string) => { sealedUploads.delete(id); void api.delete(`/api/attachments/${id}`).catch(() => {}) }
    const upload = sending.current.get(key)
    // Still uploading. Once every byte has gone the server may already have
    // stored it, and stopping then left it there with nothing pointing at it
    // (until the daily sweep): let it finish and take it back. Before that,
    // stopping is enough: the server never gets a whole file. A small file
    // is the exception: it can be whole on the server before the browser
    // says its last byte has gone (Chromium and WebKit say so late), so it
    // is never stopped. It finishes and is taken back.
    if (upload && (sent.current.has(key) || u.bytes <= LET_FINISH)) void upload.then((info) => { landed.current.delete(key); takeBack(info.id) }).catch(() => {})
    else u.abort?.abort()
    if (u.preview) URL.revokeObjectURL(u.preview)
    // Uploaded but not sent: take it back.
    const info = u.info ?? landed.current.get(key)
    if (info) takeBack(info.id)
    landed.current.delete(key)
    setUploads((list) => list.filter((x) => x.key !== key))
  }

  /** The uploaded files, in the tray's order, each with the alt text written for it, the tray left as it is (a post the server may still refuse). */
  const peek = (): AttachmentInfo[] => live.current.flatMap((u) => (u.info ? [{ ...u.info, altText: u.alt?.trim() || null }] : []))
  /** The same, handed over for sending; the tray empties. */
  const take = (): AttachmentInfo[] => {
    const done = peek()
    live.current.forEach((u) => u.preview && URL.revokeObjectURL(u.preview))
    landed.current.clear()
    // Handed over: nothing left for leaving the channel to take back, even before the next drawing
    live.current = []
    setUploads([])
    setSensitive(false)
    return done
  }
  /** A picture's alt text (0.9.18). */
  const setAlt = (key: string, alt: string) => setUploads((list) => list.map((u) => (u.key === key ? { ...u, alt } : u)))
  /** One moved to another place in the order (a gallery's post: the first is its card's). */
  const move = (key: string, to: number) => setUploads((list) => {
    const from = list.findIndex((u) => u.key === key)
    if (from < 0 || to < 0 || to >= list.length || from === to) return list
    const next = [...list]
    const [u] = next.splice(from, 1)
    next.splice(to, 0, u)
    return next
  })

  // Lent to a post on its way (0.9.18): the page may be left before the server answers, and the files mustn't be taken
  // back from under it then. Whatever the answer is, settle() says it: taken, they're gone from the tray; refused, they
  // stay, or are taken back if the tray has gone meanwhile.
  const lent = useRef(false), here = useRef(true)
  const lend = (): AttachmentInfo[] => { lent.current = true; return peek() }
  const settle = (taken: boolean) => {
    lent.current = false
    if (taken) take()
    else if (!here.current) live.current.forEach((u) => remove(u.key))
  }

  // Another channel: what was waiting here is dropped (and taken back), unless a post on its way has it.
  useEffect(() => {
    here.current = true
    return () => { here.current = false; if (!lent.current) live.current.forEach((u) => remove(u.key)) }
  }, [channelId])

  // A video that couldn't be prepared (0.9.19, part twelve) holds the message back as an error does: it has to go first.
  // One still waiting its turn never does: it's sent as it is, and fills in when it's ready
  const jobs = useVideoJobsStore((s) => s.attachments)
  const failed = (u: Upload) => !!u.info && uploadStage(u.info, jobs[u.info.id]) === 'failed'
  return {
    uploads, add, remove, release, take, peek, lend, settle, limitMb, setAlt, move, sensitive, setSensitive,
    busy: uploads.some((u) => !u.info && !u.error),
    blocked: uploads.some((u) => !!u.error || failed(u)),
    ready: uploads.some((u) => !!u.info),
  }
}

/** Whether an upload is a picture: what the server made of it, or before then what the browser says it is. */
export const isPicture = (u: Upload) => (u.info ? u.info.image : !!u.preview)
/**
 * Whether it's a video that plays in the page (0.9.18): what the server made of it, or before then what the browser says;
 * one still waiting its turn (0.9.19, part twelve) by its type
 */
export const isVideo = (u: Upload) => (u.info ? !!u.info.video || (u.info.state === 'preparing' && /^video\/(mp4|webm)$/.test(u.info.contentType)) : !!u.video)

/**
 * The tray above the composer's text. Each picture has an Alt text button (0.9.18, board 18.37) that opens a small box
 * above the tray; and a message with pictures can be marked Sensitive here (`onSensitive`), its sender's switch.
 */
export function UploadTray({ uploads, onRemove, onRelease, onAlt, sensitive, onSensitive }: {
  uploads: Upload[]; onRemove: (key: string) => void
  // Send unencrypted, on a file held back
  onRelease?: () => void
  // Alt text and Sensitive: not in an encrypted conversation, where the server would read the words
  onAlt?: (key: string, alt: string) => void; sensitive?: boolean; onSensitive?: (on: boolean) => void
}) {
  const { t } = useTranslation()
  const [writing, setWriting] = useState<string | null>(null)
  const jobs = useVideoJobsStore((s) => s.attachments)
  if (!uploads.length) return null
  const pictures = uploads.some((u) => isPicture(u) || isVideo(u))
  const editing = uploads.find((u) => u.key === writing)
  return (
    <div className="relative">
      {editing && onAlt && <AltBox name={editing.name} initial={editing.alt ?? ''} onSave={(alt) => { onAlt(editing.key, alt); setWriting(null) }} onCancel={() => setWriting(null)} />}
      <div className="flex items-end">
        <ul aria-label={t('Files to send')} className="flex min-w-0 gap-2.5 overflow-x-auto px-3 pt-3 roomy:flex-wrap roomy:overflow-visible">
          {uploads.map((given) => {
            // A video waiting its turn (0.9.19, part twelve): as it is now, by video:job; its line says where it stands
            const job = given.info ? jobs[given.info.id] : undefined
            const u = job?.attachment ? { ...given, info: job.attachment, bytes: job.attachment.bytes } : given
            const stage = u.info ? uploadStage(u.info, job) : null
            const waiting = stage === 'waiting'
            const failed = !u.error && stage === 'failed'
            const error = u.error ?? (failed ? t('This video couldn’t be prepared. Remove it, then try again.') : u.held ? t('Not sent: this conversation isn’t encrypted any more.') : undefined)
            return (
            <li key={u.key} className={`relative w-[200px] shrink-0 rounded-xl border p-2 ${error ? 'border-danger-line bg-danger-soft' : 'border-line bg-paper'}`}>
              <div className="flex items-center gap-2.5">
                {u.preview
                  ? <img src={u.preview} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" style={sensitive && isPicture(u) ? { filter: 'blur(6px)' } : undefined} />
                  : u.info?.video && u.info.previewUrl
                    ? <span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-black">
                      <img src={u.info.previewUrl} alt="" className="absolute inset-0 h-full w-full object-cover" style={sensitive ? { filter: 'blur(6px)' } : undefined} />
                      <span className="relative"><PlayMark size={22} /></span>
                    </span>
                    : (u.video && !u.info && !u.error) || waiting
                      ? <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-selected text-muted">{waiting && <VideoMark size={20} />}</span>
                      : <span className="flex h-12 w-10 shrink-0 items-end justify-center rounded-md bg-muted pb-1.5 text-[10px] font-bold text-on-accent">{fileKind(u.name)}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{u.name}</span>
                  <span role={error ? 'alert' : undefined} aria-live={waiting ? 'polite' : undefined} className={`block ${error ? 'whitespace-normal leading-snug' : 'truncate'} text-xs ${error ? 'text-danger' : 'text-muted'}`}>
                    {error ?? (waiting
                      ? queueLine(job ?? { state: 'waiting' })
                      : u.info
                        ? `${fileSize(u.bytes)}${u.info.video ? ` · ${clock(u.info.video.duration)}` : u.video ? ` · ${t('plays after a download')}` : ''}${u.lossy ? ` · ${t('kept lossy: the server was busy')}` : ''}`
                        : u.progress >= 1 ? t('Preparing…') : t('Uploading… {{percent}}%', { percent: Math.round(u.progress * 100) }))}
                  </span>
                </span>
              </div>
              {/* A video's copy without its metadata, and its cover, are made in its turn (board 18.39; 0.9.19, part
                  twelve): it can be sent meanwhile, and fills in for everyone when it's ready */}
              {waiting && <p className="mt-2 text-xs leading-snug text-muted">{t('Send it now: it shows as Preparing until its location and camera details are taken off.')}</p>}
              {u.held && <button type="button" onClick={onRelease} className="mt-2 text-xs font-semibold text-danger underline">{t('Send unencrypted')}</button>}
              {!u.info && !u.error && !u.held && (
                <span className="mt-2 block h-1 rounded-full bg-selected" aria-hidden="true">
                  <span className="block h-1 rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(u.progress * 100)}%` }} />
                </span>
              )}
              {onAlt && isPicture(u) && !u.error && (
                <button type="button" onClick={() => setWriting(u.key)} aria-label={u.alt?.trim() ? t('Change the alt text for {{name}}', { name: u.name }) : t('Alt text for {{name}}', { name: u.name })}
                  className={`mt-2 inline-flex h-[26px] items-center gap-1.5 rounded-pill border px-2.5 text-xs font-semibold ${u.alt?.trim() ? 'border-ok/50 bg-ok/10 text-ok' : 'border-edge bg-surface text-ink-soft hover:bg-hover'}`}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={u.alt?.trim() ? 'M5 12.5l4.5 4.5L19 7.5' : 'M12 5v14M5 12h14'} /></svg>
                  {t('Alt text')}
                </button>
              )}
              <button type="button" onClick={() => onRemove(u.key)} aria-label={t('Remove {{name}}', { name: u.name })}
                className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-pill border border-edge bg-surface text-ink-soft hover:bg-hover">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </li>
            )
          })}
        </ul>
        {onSensitive && pictures && (
          <div className="shrink-0 pb-0.5 pr-3">
            <button type="button" aria-pressed={!!sensitive} onClick={() => onSensitive(!sensitive)} title={t('Blurred until someone chooses Show')}
              className={`inline-flex h-9 items-center gap-1.5 rounded-pill border px-3 text-[13px] font-semibold ${sensitive ? 'border-accent bg-accent-soft text-accent-ink' : 'border-edge bg-surface text-ink-soft hover:bg-hover'}`}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>
              {t('Sensitive')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** The small box for a picture's alt text, above the tray: Enter saves, Escape or Cancel leaves it as it was. */
function AltBox({ name, initial, onSave, onCancel }: { name: string; initial: string; onSave: (alt: string) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState(initial)
  return (
    <div role="dialog" aria-label={t('Alt text for {{name}}', { name })} className="absolute bottom-full left-3 z-30 mb-2 w-[360px] max-w-[calc(100%-24px)] rounded-2xl border border-line bg-surface p-4 text-ink shadow-lift-1">
      <h3 className="truncate text-[15px] font-semibold">{t('Alt text for {{name}}', { name })}</h3>
      <label className="sr-only" htmlFor="tray-alt">{t('Alt text for {{name}}', { name })}</label>
      <textarea id="tray-alt" autoFocus rows={4} value={text} maxLength={ALT_TEXT_MAX} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onSave(text) }
        }}
        className="mt-2.5 block min-h-24 w-full resize-none rounded-10 border border-edge bg-surface px-3 py-2.5 text-sm leading-normal text-ink outline-none focus:border-accent focus:outline focus:outline-1 focus:outline-accent" />
      <p className="mt-2 text-[13px] leading-snug text-muted">{t('Say what’s in it for someone who can’t see it. Screen readers read it, and the viewer shows it under the picture.')}</p>
      <div className="mt-2.5 flex items-center gap-2">
        <span className="flex-1 text-[13px] text-muted">{t('{{used, number}} of {{max, number}}', { used: text.length, max: ALT_TEXT_MAX })}</span>
        <button type="button" onClick={onCancel} className={`${secondaryButton} !h-9 !px-4 text-sm`}>{t('Cancel')}</button>
        <button type="button" onClick={() => onSave(text)} className={`${primaryButton} !h-9 !px-4 text-sm`}>{t('Save')}</button>
      </div>
    </div>
  )
}

// Drag files anywhere onto the page (3.18): lib/fileDrop, shared with Appearance's theme file.
export { useFileDrop } from '../../lib/fileDrop'
