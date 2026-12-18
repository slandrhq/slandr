import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { captureName, soundSources } from '../../lib/capture'
import { placeBeside } from '../../lib/keepInside'
import { refreshDevices, useMediaDevices } from '../../lib/mediaDevices'
import { callDevices, useVoiceStore } from '../../stores/voiceStore'
import { useMenu } from '../layout/useMenu'
import { SpeakerIcon } from './icons'

const item = 'flex min-h-12 w-full items-center gap-3 rounded-10 px-2.5 py-1.5 text-left text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none'
const check = <svg className="shrink-0 text-accent" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>

/**
 * "Sound from" on your own share (0.10.2): where its sound comes from, changed while it goes on. The shared screen's own
 * sound (when it captured one, or holds one back on Windows 10), any input by its name (a second microphone, a capture
 * card's sound, a virtual cable carrying one program), or No sound; the call's microphone is listed and can't be chosen.
 * The same menu in each place your share has controls: the stage's bar under your preview (`bar`), the line that says
 * you're sharing when the preview is hidden (`line`), beside the picture in a short window (`side`), and in the Windows
 * 10 note (`note`). Its menu is placed against the window, so a short stage doesn't cut it off.
 *
 * On the bar and the line it takes only the room left beside what the share is called and who watches: its words while
 * they fit there (up to the button's own limit), else the icon alone with its name for a screen reader, so neither of
 * those is cut for it (at 1080 px wide they were). `compact` is the bar's narrow form: the icon, always.
 */
export function SoundFrom({ variant, compact = false }: { variant: 'bar' | 'line' | 'side' | 'note'; compact?: boolean }) {
  const { t } = useTranslation()
  const sound = useVoiceStore((s) => s.shareSound)
  const kind = useVoiceStore((s) => s.shareKind)
  const devices = useMediaDevices()
  const { open, setOpen, ref } = useMenu<HTMLSpanElement>()
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const [busy, setBusy] = useState('')
  const [failed, setFailed] = useState('')
  // Its words or the icon, on the bar and the line: tried with the words whenever the room around it may have changed,
  // measured before anything is drawn (layout effects), the icon when the words were squeezed
  const sized = (variant === 'line' || variant === 'bar') && !compact
  const shown = !!sound
  const [fit, setFit] = useState<'try' | 'words' | 'icon'>('try')
  const [again, setAgain] = useState(0)
  useEffect(() => {
    const wrap = ref.current
    if (!sized || !wrap) return
    // Its own room, its line's and what holds the line (the line's other words, the stage, the window): any of them
    // changing is a reason to try again. (In its icon form a line that fits shrinks to it, and the line alone wouldn't
    // change when the window grows)
    const retry = () => setAgain((n) => n + 1)
    const watch = new ResizeObserver(retry)
    watch.observe(wrap)
    for (let el = wrap.parentElement, n = 0; el && n < 4; el = el.parentElement, n++) watch.observe(el)
    window.addEventListener('resize', retry)
    return () => { watch.disconnect(); window.removeEventListener('resize', retry) }
  }, [sized, ref, shown])
  useLayoutEffect(() => { if (sized) setFit('try') }, [sized, again, sound?.from, sound?.label])
  useLayoutEffect(() => {
    if (fit !== 'try') return
    const b = button.current
    const words = b?.querySelector<HTMLElement>('[data-words]')
    if (!b || !words) { setFit('words'); return }
    // The room its words would want (up to the button's limit), against what they were given
    const width = b.getBoundingClientRect().width
    const need = Math.min(parseFloat(getComputedStyle(b).maxWidth) || Infinity, width + words.scrollWidth - words.clientWidth)
    setFit(width + 1 < need ? 'icon' : 'words')
  }, [fit])

  // Measured as drawn (hidden), then put beside the button: under it when that fits in the window, else above
  useLayoutEffect(() => {
    const b = button.current, m = menu.current
    if (!open || !b || !m) { setPlace(null); return }
    const at = b.getBoundingClientRect()
    // Beside the picture in a short window: toward the picture, as the buttons' names open, so it leaves the button clear
    if (variant === 'side' && at.left - m.offsetWidth - 10 >= 8) {
      setPlace({ left: at.left - m.offsetWidth - 10, top: Math.max(8, Math.min(at.top + at.height / 2 - m.offsetHeight / 2, window.innerHeight - 8 - m.offsetHeight)) })
    } else setPlace(placeBeside(at, { width: m.offsetWidth, height: m.offsetHeight }))
  }, [open, devices, failed, variant])
  // Once it's placed the keyboard goes in, on the sound chosen now (it was hidden while it was measured)
  useEffect(() => {
    if (!place) return
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not([aria-disabled="true"])') ?? [])]
    ;(items.find((el) => el.getAttribute('aria-checked') === 'true') ?? items[0])?.focus({ preventScroll: true })
  }, [place])

  if (!sound) return null
  const inputs = devices.filter((d) => d.kind === 'audioinput')
  const sources = soundSources({ screenSound: kind === 'screen' && sound.screen, audioInputs: inputs, callMicId: callDevices()?.mic ?? '' })
  const nameOf = (from: string, label = '') => (from === '' ? t('The shared screen’s sound') : from === 'none' ? t('No sound') : captureName(label) || captureName(inputs.find((d) => d.deviceId === from)?.label ?? '') || t('No sound'))
  const now = nameOf(sound.from, sound.label)
  const label = t('Sound from: {{source}}', { source: now })

  const toggle = () => {
    if (!open) { setFailed(''); void refreshDevices() }
    setOpen(!open)
  }
  const choose = async (from: string, name: string) => {
    if (busy) return
    if (from === sound.from) { setOpen(false); button.current?.focus({ preventScroll: true }); return }
    setBusy(from)
    setFailed('')
    const result = await useVoiceStore.getState().setShareSound(from === '' ? 'screen' : from === 'none' ? 'none' : { deviceId: from })
    setBusy('')
    if (result === 'ok') { setOpen(false); button.current?.focus({ preventScroll: true }) }
    else setFailed(name)
  }

  const icon = compact || (sized && fit === 'icon')
  const look = (variant === 'bar' || variant === 'line') && icon
    ? 'flex h-11 w-11 shrink-0 items-center justify-center rounded-10 text-ink-soft hover:bg-hover hover:text-ink md:h-9 md:w-9'
    : variant === 'bar'
      ? 'flex h-11 min-w-0 max-w-[320px] shrink items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-sm font-semibold text-ink hover:bg-hover md:h-9'
    : variant === 'line'
      ? 'flex h-11 min-w-0 max-w-[240px] shrink items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-sm font-semibold text-ink hover:bg-hover md:h-[34px]'
      : variant === 'side'
        ? 'group/side relative flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink-soft hover:bg-hover hover:text-ink'
        : 'font-semibold text-accent'
  const words = (variant === 'bar' || variant === 'line') && !icon
  // On the bar and the line: a small start (the icon's width) that grows into what's left, never past its words' own
  // width (max-content), so the others keep theirs; the bar's empty middle (flex-1) is given what it doesn't take
  const wrap = variant === 'note' ? 'inline-flex' : variant === 'side' ? 'flex' : icon ? 'flex shrink-0' : `flex min-w-11 max-w-max basis-11 ${variant === 'bar' ? 'grow-[100]' : 'grow'}`
  return (
    <span ref={ref} className={wrap}>
      <button ref={button} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} className={look}
        {...(variant === 'note' ? {} : { 'aria-label': label })} title={variant === 'note' || variant === 'side' ? undefined : label}>
        {variant === 'note' ? t('Take its sound from an input') : (
          <>
            <span className="flex shrink-0 text-ink-soft"><SpeakerIcon size={18} /></span>
            {words && <span data-words="" className="min-w-0 truncate">{label}</span>}
            {/* Its name opens toward the picture, as the other buttons beside it do */}
            {variant === 'side' && !open && <span aria-hidden="true" className="pointer-events-none absolute right-full top-1/2 z-10 mr-2.5 hidden -translate-y-1/2 whitespace-nowrap rounded-10 bg-ink px-3 py-2 text-[13px] font-medium leading-snug text-paper shadow-lift-1 group-focus-visible/side:block [@media(hover:hover)]:group-hover/side:block">{label}</span>}
          </>
        )}
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={t('Sound from')} style={place ?? { left: 0, top: 0, visibility: 'hidden' }}
          className="fixed z-[60] w-max min-w-[240px] max-w-[min(360px,calc(100vw-16px))] rounded-2xl border border-edge bg-surface p-2 text-left font-normal shadow-lift-1">
          <div className="px-2.5 pb-1 pt-1.5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted" aria-hidden="true">{t('Sound from')}</div>
          {failed && <p role="alert" className="px-2.5 pb-1.5 text-[13px] text-danger">{t('Couldn’t open {{device}}. Try again, or choose another.', { device: failed })}</p>}
          {sources.map((s) => {
            const name = nameOf(s.from, s.label)
            const chosen = s.from === sound.from
            return (
              <button key={s.from || 'screen'} type="button" role="menuitemradio" aria-checked={chosen} aria-disabled={s.callMic || undefined} aria-busy={busy === s.from || undefined}
                onClick={() => { if (!s.callMic) void choose(s.from, name) }} className={`${item} ${s.callMic ? 'cursor-not-allowed opacity-60 hover:bg-transparent' : ''}`}>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[15px] ${chosen ? 'font-semibold' : 'font-medium'}`}>{name}</span>
                  {s.callMic && <span className="block text-[12px] text-muted">{t('Your microphone in this call')}</span>}
                </span>
                {chosen && check}
              </button>
            )
          })}
        </div>
      )}
    </span>
  )
}
