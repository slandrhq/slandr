import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ALT_TEXT_MAX, type AttachmentInfo } from '@slandr/shared'
import { i18n } from '../../lib/i18n'
import { api, ApiError } from '../../lib/api'
import { useEditBar } from '../../lib/editing'
import { gate } from '../../lib/e2ee/sendGate'
import { useE2eeStore } from '../../stores/e2eeStore'
import { fullOrder, inStrip, moved, pickedRing, saveOrder, useMayRearrange, useReorder } from './PictureOrder'
import { PlayMark, clock, willPlay } from './VideoPlayer'

/** An edit the server didn't take, with what to say (an alt text's reason, 0.9.18; an order's, 0.10.2) */
export class NotSaved extends Error {
  constructor(message: string, public code?: string) { super(message) }
}

/** One empty list for a message with no files (a new one each draw would read as its files changing) */
export const NO_FILES: AttachmentInfo[] = []

const isVideo = (f: AttachmentInfo) => !!f.video || willPlay(f) || (!!f.removed && f.contentType.startsWith('video/'))

/**
 * A message's pictures in Edit (0.9.18: each one's alt text; 0.10.2, boards 18.48–18.53: their order). One picture
 * keeps its alt text row; two or more pictures or videos are the new-post composer's cards, in a strip that drags,
 * moves by ← and → on each handle, and on a touch screen picks one up for the bar's Move earlier, Move later and Make
 * first. What changes on the message meanwhile (its files event) is said above the cards.
 */
export function useEditPictures({ files, sensitive, gallery, touch, busy, onEnter, onEscape, onChange }: {
  files: AttachmentInfo[]
  sensitive?: boolean
  gallery: boolean
  touch: boolean
  busy: boolean
  onEnter: () => void
  onEscape: () => void
  // Something was changed (the box's error goes)
  onChange: () => void
}) {
  const { t } = useTranslation()
  const pictures = files.filter((a) => a.image && !a.removed && !a.encrypted)
  const [alts, setAlts] = useState<Record<string, string>>(() => Object.fromEntries(pictures.map((p) => [p.id, p.altText ?? ''])))
  const [focusAlt, setFocusAlt] = useState<string | null>(null)
  const [order, setOrder] = useState<string[]>(() => files.filter(inStrip).map((f) => f.id))
  const strip = useRef<HTMLUListElement>(null)
  const byId = new Map(files.map((f) => [f.id, f]))
  const shown = order.map((id) => byId.get(id)).filter((f): f is AttachmentInfo => !!f)
  // (An older instance, under the desktop app's newer copy, can't take a new order: its alt text rows, as before)
  const may = useMayRearrange()
  const rearranging = may && shown.length >= 2
  const reorder = useReorder({
    items: shown.map((f) => ({ key: f.id, video: isVideo(f) })),
    move: (from, to) => { setOrder((o) => moved(o, from, to)); onChange() },
    gallery, touch, onEnter, onEscape,
  })

  // What changed elsewhere while editing: a picture removed to make room keeps its place; one taken off leaves the
  // order; the order changed on another device is said, and Save keeps this one. (Its own save is heard too: not said.)
  const [note, setNote] = useState<'removed' | 'taken' | 'elsewhere' | null>(null)
  const busyNow = useRef(busy)
  busyNow.current = busy
  const seen = useRef({ strip: order, removed: new Set(files.filter((f) => f.removed).map((f) => f.id)) })
  useEffect(() => {
    const now = files.filter(inStrip).map((f) => f.id), was = seen.current
    seen.current = { strip: now, removed: new Set(files.filter((f) => f.removed).map((f) => f.id)) }
    const here = new Set(now)
    const gone = order.some((id) => !here.has(id)), added = now.filter((id) => !order.includes(id))
    if (gone || added.length) setOrder((o) => [...o.filter((id) => here.has(id)), ...added])
    if (busyNow.current) return
    if (gone) setNote('taken')
    else if (files.some((f) => f.removed && !was.removed.has(f.id))) setNote('removed')
    else if (now.join() !== was.strip.join()) setNote('elsewhere')
  }, [files]) // eslint-disable-line react-hooks/exhaustive-deps

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Escape') { e.preventDefault(); onEscape() } if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() } }
  const noteWords = note === 'removed' ? t('A picture was removed to make room while you were editing. It keeps its place in your order.')
    : note === 'taken' ? t('A picture was taken off this message while you were editing. The rest keep your order. Check it and save again.')
    : note === 'elsewhere' ? t('The order was changed somewhere else while you were editing. Save keeps yours; Cancel shows that one.') : ''
  const lineId = `edit-pictures-${files[0]?.id ?? 'none'}`

  const view: ReactNode = rearranging ? (
    <div className="mt-2.5">
      <div id={lineId} className="mb-2 text-[13px] font-semibold text-ink-soft">{t('Pictures')}<span className="font-normal text-muted"> · {touch
        ? gallery ? t('tap one to move it; the first is the post’s picture in the gallery') : t('tap one to move it')
        : gallery ? t('drag to change their order; the first is the post’s picture in the gallery') : t('drag to change their order')}</span></div>
      {note && <p role="status" className="mb-2 rounded-10 bg-accent-soft px-3 py-2 text-[13px] leading-snug text-ink">{noteWords}</p>}
      <ul ref={strip} aria-labelledby={lineId} {...reorder.list} className="flex flex-wrap gap-3">
        {shown.map((f, i) => {
          const video = isVideo(f)
          const preparing = f.state === 'preparing'
          const cover = f.removed ? null : f.previewUrl ?? (f.image ? f.url : null)
          const alt = alts[f.id] ?? f.altText ?? ''
          return (
            <li key={f.id} data-picture={f.id} {...reorder.card(i)} className="relative w-[calc(50%-6px)] sm:w-[190px]">
              {reorder.bar(i)}
              <div className={`h-full overflow-hidden rounded-14 border bg-surface ${pickedRing(reorder.picked === i)} ${reorder.dragging === f.id ? 'opacity-50' : ''}`}>
                <div {...reorder.tap(i)} className={`relative h-[124px] overflow-hidden ${f.removed ? 'border-b border-dashed border-edge bg-panel' : 'bg-hover'}`}>
                  {f.removed && <span className="absolute inset-0 flex items-center justify-center text-muted"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M9 13l6 6M15 13l-6 6" /></svg></span>}
                  {cover && <img src={cover} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" style={sensitive ? { filter: 'blur(14px)', transform: 'scale(1.1)' } : undefined} />}
                  {video && cover && !preparing && <span className="pointer-events-none absolute inset-0 flex items-center justify-center"><PlayMark size={40} /></span>}
                  <button type="button" {...reorder.handle(i)} className="absolute left-1.5 top-1.5 z-[2] inline-flex h-6 cursor-grab items-center rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                    {i === 0 ? t('First') : <span aria-hidden="true">⠿</span>}
                  </button>
                  {preparing && <span className="absolute bottom-2 left-2 inline-flex h-6 items-center rounded-pill bg-[rgba(18,16,14,.74)] px-2 text-xs font-semibold text-[#f6f1e8]">{t('Getting it ready…')}</span>}
                </div>
                {f.removed ? (
                  <p className="px-2.5 py-2 text-[13px] leading-snug"><b className="block font-semibold text-ink-soft">{video ? t('File removed to make room') : t('Picture removed to make room')}</b><span className="text-muted">{t('It keeps its place.')}</span></p>
                ) : video ? (
                  <p className="border-t border-line px-2.5 py-2 text-xs leading-snug text-muted">
                    {preparing ? t('It keeps its place.') : f.video ? t('A video · {{length}}', { length: clock(f.video.duration) }) : t('A video')}
                    {!gallery && <span className="mt-1 block">{t('In chat, videos show under the pictures.')}</span>}
                  </p>
                ) : (
                  <>
                    <label className="sr-only" htmlFor={`edit-alt-${f.id}`}>{t('Alt text for picture {{number}}', { number: i + 1 })}</label>
                    <textarea id={`edit-alt-${f.id}`} rows={2} value={alt} maxLength={ALT_TEXT_MAX} disabled={busy} placeholder={t('Describe this picture')}
                      onFocus={() => setFocusAlt(f.id)} onBlur={() => setFocusAlt(null)}
                      onChange={(e) => { const v = e.target.value; setAlts((a) => ({ ...a, [f.id]: v })); onChange() }} onKeyDown={keys}
                      className="block min-h-[58px] w-full resize-none border-0 border-t border-line bg-transparent px-2.5 py-2 text-[13px] leading-[1.4] text-ink outline-none placeholder:text-muted focus:shadow-[inset_0_0_0_2px_rgb(var(--accent))]" />
                    <div className={`flex items-center gap-1.5 px-2.5 pb-2 text-xs ${focusAlt !== f.id && alt.trim() ? 'text-ok' : 'text-muted'}`}>
                      {focusAlt === f.id ? t('{{used, number}} of {{max, number}}', { used: alt.length, max: ALT_TEXT_MAX }) : alt.trim() ? <><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{t('Described')}</> : t('Not described yet')}
                    </div>
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {reorder.live}
    </div>
  ) : pictures.length > 0 ? (
    // One picture: nothing to rearrange, its alt text as before (an instance before 0.10.2: each picture's, as before)
    <fieldset className="mt-2 space-y-2">
      <legend className="mb-1 text-[13px] font-semibold text-ink-soft">{may ? t('Picture') : t('Alt text')}</legend>
      {pictures.map((p, i) => (
        <div key={p.id} className="flex items-start gap-2.5">
          <img src={p.previewUrl ?? p.url} alt="" className="h-11 w-11 shrink-0 rounded-lg object-cover" />
          <label className="min-w-0 flex-1">
            <span className="sr-only">{t('Alt text for picture {{number}}', { number: i + 1 })}</span>
            <textarea rows={1} value={alts[p.id] ?? p.altText ?? ''} maxLength={ALT_TEXT_MAX} disabled={busy} placeholder={t('Describe this picture')}
              onChange={(e) => { const v = e.target.value; setAlts((a) => ({ ...a, [p.id]: v })); onChange() }} onKeyDown={keys}
              className="block min-h-11 w-full resize-y rounded-10 border border-edge bg-surface px-3 py-2 text-sm leading-snug text-ink outline-none focus:border-accent" />
          </label>
        </div>
      ))}
    </fieldset>
  ) : null

  return {
    view,
    rearranging,
    moveBar: reorder.moveBar,
    /** What Save sends: each picture's alt text that changed, and the whole list of files when their order changed */
    changes: () => {
      // (A picture that appeared after Edit opened, as when a conversation stops being encrypted meanwhile, has no box
      // value of its own: it shows its alt text and sends nothing until it's typed in, fix round 2, N1)
      const alt = Object.fromEntries(pictures.filter((p) => p.id in alts && alts[p.id].trim() !== (p.altText ?? '')).map((p) => [p.id, alts[p.id].trim()]))
      // The order goes only when it changed (an unchanged one would still meet slow mode and timeouts)
      const full = rearranging ? fullOrder(files, order) : null
      return { alts: alt, order: full && full.join() !== files.map((f) => f.id).join() ? full : null }
    },
    /** A save the server refused because the list wasn't the message's: what's there now is drawn, and the error says so */
    refused: (err: unknown) => { if (err instanceof NotSaved && err.code === 'NOT_ITS_FILES') setNote(null) },
    /** The keyboard on the first picture's handle, the pictures in view */
    focusFirst: () => {
      strip.current?.scrollIntoView({ block: 'center' })
      strip.current?.querySelector<HTMLElement>('li button')?.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
    },
  }
}

/**
 * Saves what Edit changed on a message's files (0.10.2): the order first, then each picture's alt text (0.9.18; words
 * sent, so through the send gate as an edit of a plain message, 0.10.0 E3-4 fix round 5). Throws NotSaved with the
 * words to show.
 */
export async function saveFiles(m: { id: string; channelId: string; parentId?: string | null; sensitive?: boolean }, order: string[] | null, alts: Record<string, string>) {
  if (order) await saveOrder(m, order).catch((err: unknown) => {
    const code = err instanceof ApiError ? (err.body.code as string | undefined) : undefined
    if (code === 'NOT_ITS_FILES') throw new NotSaved(i18n.t('A picture was taken off this message while you were editing. The rest keep your order. Check it and save again.'), code)
    // A refusal that says why (a timeout, slow mode, a pause, a conversation encrypted since) says it; anything else
    // asks to try again
    throw new NotSaved(err instanceof ApiError && (err.status === 403 || err.status === 429 || code === 'ENCRYPTED') && err.message ? err.message : i18n.t('The new order wasn’t saved. Try again.'), code)
  })
  if (Object.keys(alts).length) {
    const answer = await gate(m.channelId, 'edit', { sealedMessage: false })
    if (answer.go === 'hold') throw new NotSaved(answer.words)
    if (answer.go === 'ask' && !(await useE2eeStore.getState().askUnsealed(m.channelId))) throw new NotSaved(i18n.t('Not sent: this conversation isn’t encrypted any more.'))
  }
  for (const [id, altText] of Object.entries(alts)) {
    await api.patch(`/api/attachments/${id}`, { altText }).catch((err) => { throw new NotSaved(err instanceof ApiError && err.message ? i18n.t('The alt text wasn’t saved: {{error}}', { error: err.message }) : i18n.t('The alt text wasn’t saved. Try again.')) })
  }
}

/**
 * The rest of an edit after its new order was saved (0.10.2 fix round 1, S3): the words, then the alt text. When that
 * fails the order stands; Cancel then closes the edit, the order kept and the rest as it was. A refusal that says why
 * says it (an alt text's reason, a filter's or slow mode's words: trying again wouldn't help, fix round 2, S1); only
 * one with no reason says the order was saved and asks to try again.
 */
export async function afterOrder(orderSaved: boolean, rest: () => Promise<void>) {
  try {
    await rest()
  } catch (err) {
    if (!orderSaved || err instanceof NotSaved) throw err
    if (err instanceof ApiError && (err.status === 403 || err.status === 429) && err.message) throw new NotSaved(err.message)
    throw new NotSaved(i18n.t('The new order was saved, but the rest of the edit wasn’t. Try again.'))
  }
}

/**
 * A touch screen's Cancel and Save for an edit (0.10.2, board 18.50: a phone's keyboard has no Escape, and Enter is a
 * new line there): 48 px, where the reply box was, which steps aside until the edit ends; the bar for a picked-up
 * picture above them. Where no reply box is drawn (a locked post), at the foot of the box itself.
 */
export function EditBar({ where, busy, error, moveBar, onCancel, onSave }: {
  where: { channelId: string; parentId: string | null }
  busy: boolean; error?: ReactNode; moveBar?: ReactNode; onCancel: () => void; onSave: () => void
}) {
  const { t } = useTranslation()
  const [owner] = useState(() => Symbol('edit'))
  // The reply box gives its place a draw after it hears of the edit: until a frame has passed, nothing is drawn, so the
  // buttons don't show at the box's foot and then jump to the bottom (and a tap on them doesn't land on one that's gone)
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    useEditBar.getState().take(where.channelId, where.parentId, owner)
    const frame = requestAnimationFrame(() => setSettled(true))
    return () => { cancelAnimationFrame(frame); useEditBar.getState().leave(owner) }
  }, [where.channelId, where.parentId, owner])
  const slot = useEditBar((s) => (s.at?.owner === owner ? s.slot : null))
  const bar = (
    <div className="border-t border-line bg-panel px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
      {moveBar && <div className="mb-3">{moveBar}</div>}
      {error && <div className="mb-2">{error}</div>}
      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={onCancel} disabled={busy} className="h-12 rounded-pill border border-edge bg-surface text-[15px] font-semibold text-ink">{t('Cancel')}</button>
        <button type="button" onClick={onSave} disabled={busy} className="h-12 rounded-pill bg-accent text-[15px] font-semibold text-on-accent disabled:opacity-70">{busy ? t('Saving…') : t('Save')}</button>
      </div>
    </div>
  )
  return slot ? createPortal(bar, slot) : settled ? <div className="sticky bottom-0 z-10 -mx-2 mt-2">{bar}</div> : null
}

/** Where a touch screen's edit draws its Cancel and Save: the reply box's place, while that box steps aside */
export function useEditBarHere(channelId: string, parentId: string | null) {
  const here = useEditBar((s) => !!s.at && s.at.channelId === channelId && s.at.parentId === parentId)
  const setSlot = useEditBar((s) => s.setSlot)
  return { here, slot: here ? <div ref={setSlot} className="shrink-0" /> : null }
}
