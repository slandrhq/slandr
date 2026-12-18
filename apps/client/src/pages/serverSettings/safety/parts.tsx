import { useEffect, useRef, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { radioKeys } from '../../../components/ui/Choice'
import { Link } from 'react-router-dom'
import { FILTER_ACTIONS, FILTER_READS_MAX, FilterWordSchema, TIMEOUT_MINUTES, tk, type FilterAction, type FilterView } from '@slandr/shared'
import type { Channel, Role } from '../../../lib/types'
import { BackChevron } from '../../../components/ui/BackChevron'
import { CheckboxInput } from '../../../components/ui/Checkbox'
import { ChoiceDot, choiceGroup, choiceInput, choiceOption } from '../../../components/ui/Choice'
import { Select, type SelectOption } from '../../../components/ui/Select'
import { menuKeys, takeMenu } from '../../../components/layout/useMenu'
import { unitWords } from '../../../lib/clock'

// The pieces the Safety pages share (0.9.12): what a filter or a rule does
// on a match, the roles it skips, the channels it reads, and a box of words.

export const card = 'rounded-14 border border-line bg-surface'
export const smallButton = 'inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-pill border border-edge px-4 text-sm font-semibold text-ink no-underline hover:bg-hover disabled:opacity-50 md:h-10'
export const smallPrimary = 'inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent no-underline hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-50 md:h-10'

/** A number of minutes in its largest whole unit: 1440 is [1, 'day'], 90 is [90, 'minute']. */
export const inUnits = (minutes: number): [number, 'day' | 'hour' | 'minute'] =>
  (minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'])

/** "10 minutes", "1 day": a length of time in its largest whole unit (lib/clock's unitWords, in the app's language). */
export const spanText = (minutes: number) => unitWords(...inUnits(minutes))

/** The timeout lengths, as a dropdown's options (built when drawn, in the language of the moment). */
export const timeoutOptions = (): SelectOption<number>[] => TIMEOUT_MINUTES.map((m) => ({ value: m, label: spanText(m) }))

/** What a filter does, as its row says it. A timeout's length reads before the noun ("10-minute"): a message per unit. */
export function doesText(f: Pick<FilterView, 'action' | 'timeoutMinutes' | 'report'>) {
  const t = i18n.t.bind(i18n)
  if (f.action === 'timeout') {
    const [count, unit] = inUnits(f.timeoutMinutes)
    return unit === 'day' ? t('Refuses, {{count}}-day timeout', { count }) : unit === 'hour' ? t('Refuses, {{count}}-hour timeout', { count }) : t('Refuses, {{count}}-minute timeout', { count })
  }
  if (f.action === 'hold') return t('Holds for a moderator')
  if (f.action === 'report') return t('Lets through, reports')
  return f.report ? t('Refuses and reports') : t('Refuses')
}

export function DoesTag({ f }: { f: Pick<FilterView, 'action' | 'timeoutMinutes' | 'report'> }) {
  // (drawn again on a language change: doesText's words are i18next's)
  useTranslation('admin')
  const tone = f.action === 'hold' ? 'bg-warn/10 text-warn' : f.action === 'report' ? 'bg-accent-soft text-accent-ink' : 'bg-danger-soft text-danger-ink'
  return <span className={`inline-flex min-h-6 items-center rounded-pill px-2.5 py-0.5 text-xs font-bold ${tone}`}>{doesText(f)}</span>
}

export function BackToSafety({ to, label }: { to: string; label?: string }) {
  const { t } = useTranslation('admin')
  return (
    <Link to={to} className="-ml-1 mb-2 inline-flex h-11 items-center gap-1.5 rounded-pill pl-1 pr-3 text-sm font-semibold text-accent no-underline hover:bg-hover md:h-10">
      <BackChevron />
      {label ?? t('Safety')}
    </Link>
  )
}

/** A few choices, one of them picked: side by side from 768 px, a stack of radio cards on a phone (0.9.13). */
export function Seg<T extends string | number>({ label, labelledBy, value, options, onChange, disabled }: {
  label?: string; labelledBy?: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean
}) {
  return (
    <div role="radiogroup" onKeyDown={radioKeys} aria-label={label} aria-labelledby={labelledBy} className={`${choiceGroup} md:inline-flex md:max-w-full md:flex-wrap`}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v} disabled={disabled} onClick={() => onChange(v)}
          className={`${choiceOption(value === v)} disabled:opacity-50 md:px-3.5`}><ChoiceDot on={value === v} />{text}</button>
      ))}
    </div>
  )
}

const FILTER_ACTION_TEXT: Record<FilterAction, [string, string]> = {
  refuse: [tk('Refuse it'), tk('It isn’t posted. The sender is told and can change it.')],
  timeout: [tk('Refuse it and time the sender out'), tk('The same, and a timeout that starts at once.')],
  hold: [tk('Hold it for a moderator'), tk('Only the sender and moderators see it until someone answers, in Reports. A name, a title or a poll can’t wait, so those are refused.')],
  report: [tk('Let it through and report it'), tk('It’s posted as usual, and a report waits in Reports.')],
}

/** What happens on a match: one of four answers, how long the timeout is, and whether a refusal is also reported. */
export function ActionPicker({ id, action, timeoutMinutes, report, onChange, holdText }: {
  id: string; action: FilterAction; timeoutMinutes: number; report: boolean
  onChange: (c: { action?: FilterAction; timeoutMinutes?: number; report?: boolean }) => void
  holdText?: string
}) {
  const { t } = useTranslation('admin')
  const refuses = action === 'refuse' || action === 'timeout'
  return (
    <>
      <div role="radiogroup" aria-labelledby={id} className="mt-3 flex flex-col gap-2">
        {FILTER_ACTIONS.map((a) => (
          <label key={a} className={`flex cursor-pointer flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border px-3.5 py-2.5 ${action === a ? 'border-accent bg-accent-soft' : 'border-edge bg-panel'}`}>
            <input type="radio" name={id} checked={action === a} onChange={() => onChange({ action: a })} className={`-mr-0.5 mt-px ${choiceInput}`} />
            <span className="min-w-0 flex-1 basis-[calc(100%-30px)] md:basis-0">
              <span className="block text-[15px] font-semibold">{t(FILTER_ACTION_TEXT[a][0])}</span>
              <span className="block text-[13px] leading-normal text-muted">{a === 'hold' && holdText ? holdText : t(FILTER_ACTION_TEXT[a][1])}</span>
            </span>
            {a === 'timeout' && (
              <Select label={t('How long the timeout is')} className="ml-[30px] shrink-0 md:ml-0" value={timeoutMinutes} placeholder={spanText(timeoutMinutes)} disabled={action !== 'timeout'} onChange={(m) => onChange({ timeoutMinutes: m })} options={timeoutOptions()} />
            )}
          </label>
        ))}
      </div>
      <label className={`mt-3 flex items-center gap-2.5 text-sm ${refuses ? 'cursor-pointer' : 'text-muted'}`}>
        <CheckboxInput checked={refuses && report} disabled={!refuses} onChange={(e) => onChange({ report: e.target.checked })} />
        {t('Also report it, when it’s refused')}
      </label>
    </>
  )
}

const chip = 'inline-flex h-8 items-center gap-1.5 rounded-pill border px-3 text-[13px]'
// On a phone the × and the add button take a tap in 44 px (0.9.13): nothing is drawn, and rows sit 12 px apart so two areas never meet.
const reach = "relative before:absolute before:content-[''] md:before:hidden"

/** Things picked from a list, as chips, with a menu of the rest. */
function Picker<T extends { id: string }>({ label, add, items, value, onChange, show }: {
  label: string; add: string; items: T[]; value: string[]; onChange: (ids: string[]) => void; show: (item: T) => ReactNode
}) {
  const { t } = useTranslation('admin')
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key) }
  }, [open])
  const picked = items.filter((i) => value.includes(i.id))
  const rest = items.filter((i) => !value.includes(i.id))
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-x-2 gap-y-3 md:gap-y-2">
      {picked.map((i) => (
        <span key={i.id} className={`${chip} border-accent bg-accent-soft font-semibold text-accent-ink`}>
          {show(i)}
          <button type="button" aria-label={t('Remove')} onClick={() => onChange(value.filter((v) => v !== i.id))} className={`${reach} -mr-1.5 flex h-6 w-6 items-center justify-center rounded-pill before:-inset-[10px] hover:bg-hover`}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </span>
      ))}
      <div ref={box} className="relative">
        <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={!rest.length} onClick={() => setOpen(!open)} className={`${chip} ${reach} border-edge bg-surface font-medium text-ink-soft before:-inset-x-px before:-inset-y-[7px] hover:bg-hover disabled:opacity-50`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          {add}
        </button>
        {open && (
          <div ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setOpen(false))} role="menu" aria-label={add} className="absolute left-0 top-9 z-20 max-h-64 w-60 overflow-y-auto rounded-xl border border-line bg-surface p-1.5 shadow-lift-1">
            {rest.map((i) => (
              <button key={i.id} type="button" role="menuitem" onClick={() => { onChange([...value, i.id]); setOpen(false) }}
                className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{show(i)}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function RolePicker({ label, roles, value, onChange }: { label: string; roles: Role[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation('admin')
  return (
    <Picker label={label} add={t('Add a role')} items={roles} value={value} onChange={onChange}
      show={(r) => <><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.color ?? 'rgb(var(--muted))' }} />{r.isEveryone ? t('everyone', { context: 'role' }) : r.name}</>} />
  )
}

export function ChannelPicker({ label, channels, value, onChange }: { label: string; channels: Channel[]; value: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation('admin')
  return <Picker label={label} add={t('Add a channel')} items={channels.filter((c) => c.type !== 'category')} value={value} onChange={onChange} show={(c) => <span># {c.name}</span>} />
}

/**
 * Words or phrases as chips, with a field to add more: Enter or a comma
 * adds one, and a pasted list (one to a line) adds them all. `check`
 * turns one away with a reason (a filter's words take a * only at the end).
 * On a phone each × takes a tap in 44 px, as the role and channel chips do, and the
 * rows sit 16 px apart so two areas never meet (0.9.13).
 */
export function WordsBox({ id, words, onChange, max, placeholder, mono, check = wordProblem }: {
  id: string; words: string[]; onChange: (words: string[]) => void; max: number; placeholder: string; mono?: boolean; check?: (w: string) => string | null
}) {
  const { t } = useTranslation('admin')
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const add = (raw: string[]) => {
    const have = new Set(words.map((w) => w.toLowerCase()))
    const next = [...words]
    let bad = ''
    for (const r of raw) {
      const w = r.trim().replace(/\s+/g, ' ')
      if (!w || have.has(w.toLowerCase())) continue
      const why = check(w)
      if (why) { bad = t('“{{word}}”: {{why}}', { word: w.slice(0, 40), why }); continue }
      if (next.length >= max) { bad = t('{{count}} at most.', { count: max }); break }
      have.add(w.toLowerCase())
      next.push(w)
    }
    setProblem(bad)
    if (next.length !== words.length) onChange(next)
  }
  return (
    <>
      <div className="flex flex-wrap gap-x-1.5 gap-y-4 rounded-xl border border-edge bg-panel p-2.5 focus-within:border-accent md:gap-y-1.5">
        {words.map((w) => (
          <span key={w} className={`inline-flex min-h-7 items-center rounded-lg bg-selected pl-2.5 text-[13px] font-semibold ${mono ? 'font-mono font-medium' : ''}`}>
            {w}
            <button type="button" aria-label={t('Remove {{name}}', { name: w })} onClick={() => onChange(words.filter((x) => x !== w))} className={`${reach} flex h-7 w-7 items-center justify-center rounded-lg text-muted before:-inset-y-2 before:-left-2.5 before:-right-1.5 hover:bg-hover`}>
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </span>
        ))}
        <input id={id} value={text} placeholder={placeholder} aria-describedby={problem ? `${id}-problem` : undefined}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add([text]); setText('') }
            else if (e.key === 'Backspace' && !text && words.length) onChange(words.slice(0, -1))
          }}
          onBlur={() => { if (text.trim()) { add([text]); setText('') } }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text')
            if (!/[\n,]/.test(pasted)) return
            e.preventDefault()
            add(pasted.split(/[\n,]/))
          }}
          className="h-7 min-w-[160px] flex-1 bg-transparent px-1 text-[13px] text-ink outline-none placeholder:text-muted" />
      </div>
      {problem && <p id={`${id}-problem`} role="alert" className="mt-1.5 text-[13px] text-danger">{problem}</p>}
    </>
  )
}

export function wordProblem(w: string): string | null {
  if (w.length > 100) return i18n.t('up to 100 characters.')
  if (w.normalize('NFKC').length > FILTER_READS_MAX) return i18n.t('too long once its special characters are written out.')
  return FilterWordSchema.safeParse(w).success ? null : i18n.t('a * goes only at the end of a word.')
}
