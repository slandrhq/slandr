import { useEffect, useId, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { HOST_NOTE_MAX, type EarnedProgress, type MyHosting } from '@slandr/shared'
import { Modal, primaryButton, secondaryButton } from '../ui/Modal'
import { Sheet } from '../ui/Sheet'
import { Textarea } from '../ui/Textarea'
import { HouseIcon } from './HouseIcon'
import { ApiError, inBackground } from '../../lib/api'
import { useDesktop } from '../../lib/media'
import { timeAgo } from '../../lib/time'
import { conditionHint, conditionLabel, dayWord } from '../../lib/hosting'
import { useAuthStore } from '../../stores/authStore'
import { useHostingStore } from '../../stores/hostingStore'
import { useInstanceStore } from '../../stores/instanceStore'

/**
 * How the Host role spreads (0.9.20), the person's side: Ask to host a server (a dialog, a sheet on a phone), Earned
 * automatically's conditions with their own progress, and Profile's Instance rank while they're a User.
 */

/** Your side of hosting, asked for once and kept (hosting:mine asks again). */
export function useMyHosting() {
  const mine = useHostingStore((s) => s.mine)
  const signedIn = useAuthStore((s) => !!s.user)
  useEffect(() => { if (signedIn && !useHostingStore.getState().mine) inBackground(useHostingStore.getState().loadMine()) }, [signedIn])
  return mine
}

const Tick = ({ ok }: { ok: boolean }) => ok
  ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0 text-ok"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="mt-0.5 shrink-0 text-muted"><circle cx="12" cy="12" r="8.5" /></svg>

/** Earned's conditions, each ticked or not, with what's left of it for you (`hints`). `inline`: spans, for a popover inside a line of text. */
export function ConditionList({ conditions, hints = true, inline = false }: { conditions: EarnedProgress[]; hints?: boolean; inline?: boolean }) {
  const { t } = useTranslation()
  const List = inline ? 'span' : 'ul'
  const Item = inline ? 'span' : 'li'
  return (
    <List className="block">
      {conditions.map((c) => {
        const hint = hints ? conditionHint(c) : null
        return (
          <Item key={c.key} className="flex min-h-12 items-start gap-3 border-b border-line py-2.5 last:border-b-0">
            <Tick ok={c.ok} />
            <span className="min-w-0 flex-1 text-[15px]">
              <span className="sr-only">{c.ok ? t('Holds:') : t('Not yet:')}{' '}</span>{conditionLabel(c.key, c.days)}
              {hint && <span className="block text-[13px] text-muted">{hint}</span>}
            </span>
          </Item>
        )
      })}
    </List>
  )
}

/** Ask to host a server: a short note, optional; one request at a time. A sheet on a phone. */
export function AskToHostDialog({ onClose, onSent }: { onClose: () => void; onSent?: () => void }) {
  const { t } = useTranslation()
  const ask = useHostingStore((s) => s.ask)
  const name = useInstanceStore((s) => s.info?.name)
  const desktop = useDesktop()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const id = useId()
  const send = async () => {
    setBusy(true)
    setError('')
    try {
      await ask(note.trim())
      onSent?.()
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t go. Try again.'))
      setBusy(false)
      // Asking was turned off, or who can ask changed, since this was loaded: Profile and the + catch up
      if (err instanceof ApiError && (err.body.code === 'NOT_QUALIFIED' || err.body.code === 'ASK_OFF')) inBackground(useHostingStore.getState().refreshMine())
    }
  }
  const field = (
    <>
      <div className="mt-4 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-[13px] font-semibold text-muted">{t('What’s it for?')}</label>
        <span className="text-[13px] text-muted">{t('{{used, number}} of {{max, number}}', { used: note.length, max: HOST_NOTE_MAX })}</span>
      </div>
      <Textarea id={id} rows={4} maxLength={HOST_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1.5 box-border min-h-[120px] w-full rounded-10 border border-edge bg-surface px-4 py-3 text-[15px] text-ink outline-none focus:border-accent" />
      <p className="mt-1.5 text-[13px] text-muted">{desktop ? t('Optional, but it helps. One request at a time.') : t('Optional, but it helps. They’ll answer on your Dashboard.')}</p>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </>
  )
  const buttons = (
    <div className="mt-6 flex flex-wrap justify-end gap-3">
      <button type="button" onClick={onClose} className={`${secondaryButton} max-md:flex-1`}>{t('Cancel')}</button>
      <button type="button" disabled={busy} onClick={() => void send()} className={`${primaryButton} max-md:flex-[2]`}>{t('Send request')}</button>
    </div>
  )
  if (!desktop) return (
    <Sheet label={t('Ask to host a server')} onClose={onClose}>
      <div className="px-3 pb-3">
        <h2 className="text-lg font-semibold">{t('Ask to host a server')}</h2>
        <p className="mt-0.5 text-sm text-muted">{name ? t('{{instance}}’s Admins decide who hosts servers here.', { instance: name }) : t('This instance’s Admins decide who hosts servers here.')}</p>
        {field}
        {buttons}
      </div>
    </Sheet>
  )
  return (
    <Modal title={t('Ask to host a server')} onClose={onClose} width={560}>
      <p className="text-[15px] leading-relaxed text-ink-soft">{name
        ? t('{{instance}}’s Admins decide who hosts servers here. Say what you have in mind; they’ll answer here and on your Dashboard.', { instance: name })
        : t('This instance’s Admins decide who hosts servers here. Say what you have in mind; they’ll answer here and on your Dashboard.')}</p>
      {field}
      {buttons}
    </Modal>
  )
}

const noteBox = 'mt-3 flex gap-2.5 rounded-12 bg-selected px-4 py-3 text-sm leading-normal'
const ClockIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="mt-px shrink-0 text-muted"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
const InfoIcon = () => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="mt-px shrink-0 text-muted"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.01" /></svg>

/** What's left before asking, and that the Admins still answer: whole sentences, by whether there's a soonest day and the instance's name is known */
function askLeftWords(t: typeof i18n.t, left: number, soonest: string | null, name: string | undefined) {
  // (English says "to go" for any number: one form, the translations their own)
  if (name) return soonest
    ? t('{{count}} to go; the soonest you can ask is {{day}}. {{instance}}’s Admins still answer every request.', { count: left, day: soonest, instance: name })
    : t('{{count}} to go. {{instance}}’s Admins still answer every request.', { count: left, instance: name })
  return soonest
    ? t('{{count}} to go; the soonest you can ask is {{day}}. This instance’s Admins still answer every request.', { count: left, day: soonest })
    : t('{{count}} to go. This instance’s Admins still answer every request.', { count: left })
}

/** Profile → Account → Instance rank, for a User while a way is on (0.9.20): asking, waiting, declined, and Earned's progress. */
export function RankHosting({ mine }: { mine: MyHosting }) {
  const { t } = useTranslation()
  const withdraw = useHostingStore((s) => s.withdraw)
  // The instance's name; while it isn't known, whole sentences that say "This instance" (never a stand-in dropped into
  // a sentence's start)
  const name = useInstanceStore((s) => s.info?.name)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const r = mine.request
  const waiting = r?.status === 'open'
  const declined = r?.status === 'declined' && !!r.againAt
  // Beside Earned's list on a computer, asking is a link in its last line; on a phone (and without the list) a button
  const desktop = useDesktop()
  // Who can ask is "only people who meet conditions" and they don't yet: their progress in place of the button
  const notYet = mine.ways.ask && !waiting && !declined && mine.askConditions && mine.askConditions.left > 0 ? mine.askConditions : null
  const askButton = mine.canAsk && (!mine.earned || !desktop) && (
    <button type="button" onClick={() => setAsking(true)} className={`${secondaryButton} mt-3 h-10 gap-2 text-sm max-md:w-full`}><HouseIcon size={18} />{t('Ask to host a server')}</button>
  )
  return (
    <>
      <div className="text-[13px] text-muted">{t('Users can join servers. Hosts can make servers of their own.')}</div>
      {waiting && (
        <div className={noteBox}>
          <ClockIcon />
          <span className="min-w-0">
            {name
              ? <Trans t={t}><strong className="font-semibold">You asked to host servers {{ when: timeAgo(r.createdAt) }}.</strong> {{ instance: name }}’s Admins will answer here and on your Dashboard.</Trans>
              : <Trans t={t}><strong className="font-semibold">You asked to host servers {{ when: timeAgo(r.createdAt) }}.</strong> This instance’s Admins will answer here and on your Dashboard.</Trans>}
            {r.note && <span className="mt-0.5 block break-words text-muted">{t('“{{note}}”', { note: r.note.length > 64 ? `${r.note.slice(0, 64).trimEnd()}…` : r.note })}</span>}
            <button type="button" onClick={() => withdraw().catch((err) => setError(err instanceof ApiError ? err.message : t('Couldn’t withdraw it.')))}
              className="mt-0.5 inline-flex min-h-11 items-center font-semibold text-accent md:min-h-0">{t('Withdraw the request')}</button>
          </span>
        </div>
      )}
      {declined && (
        <div className={noteBox}>
          <InfoIcon />
          <span className="min-w-0">
            <strong className="font-semibold">{name
              ? t('{{instance}}’s Admins said no to hosting, on {{day}}.', { instance: name, day: dayWord(r.answeredAt ?? r.createdAt) })
              : t('This instance’s Admins said no to hosting, on {{day}}.', { day: dayWord(r.answeredAt ?? r.createdAt) })}</strong>{r.reply && <> {t('They wrote: “{{reply}}”', { reply: r.reply })}</>}
            <span className="mt-0.5 block text-muted">{t('You can ask again from {{day}}.', { day: dayWord(r.againAt!) })}</span>
          </span>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {notYet && (
        <div className="mt-3 rounded-14 border border-line bg-surface px-4 pb-3 pt-1">
          <p className="mb-1 mt-2.5 text-sm font-semibold">{t('You can ask to host a server once all of these hold')}</p>
          <ConditionList conditions={notYet.conditions} />
          <p className="mt-2.5 text-[13px] leading-normal text-muted">
            {askLeftWords(t, notYet.left, notYet.soonest ? dayWord(notYet.soonest) : null, name)}
          </p>
        </div>
      )}
      {mine.earned && (
        <div className="mt-3 rounded-14 border border-line bg-surface px-4 pb-3 pt-1">
          <p className="mb-1 mt-2.5 text-sm font-semibold">{t('You’ll become a Host by yourself once all of these hold')}</p>
          <ConditionList conditions={mine.earned.conditions} />
          <p className="mt-2.5 text-[13px] leading-normal text-muted">
            {/* (English says "to go" for any number: one form, the translations their own) */}
            {!mine.canAsk ? (mine.earned.soonest
              ? t('Checked once a day. {{count}} to go; the soonest you can is {{day}}.', { count: mine.earned.left, day: dayWord(mine.earned.soonest) })
              : t('Checked once a day. {{count}} to go.', { count: mine.earned.left }))
              : mine.earned.soonest
                ? <Trans t={t} count={mine.earned.left}>Checked once a day. {{ count: mine.earned.left }} to go; the soonest you can is {{ day: dayWord(mine.earned.soonest) }}. Or <button type="button" onClick={() => setAsking(true)} className="font-semibold text-accent">ask to host a server</button> now.</Trans>
                : <Trans t={t} count={mine.earned.left}>Checked once a day. {{ count: mine.earned.left }} to go. Or <button type="button" onClick={() => setAsking(true)} className="font-semibold text-accent">ask to host a server</button> now.</Trans>}
          </p>
        </div>
      )}
      {askButton}
      {asking && <AskToHostDialog onClose={() => setAsking(false)} />}
    </>
  )
}

/**
 * The add choice's first row for a User (0.9.20): what hosting offers them now, or null when nothing does. `name` is the
 * instance's name; unknown (null, undefined or ''), the row says "This instance" in sentences of its own. Words from the
 * app's i18next: the components that draw them call useTranslation, so a change of language draws them again.
 */
export function hostingRow(mine: MyHosting | null, name?: string | null): { label: string; sub: string; action: 'ask' | 'profile' | null } | null {
  if (!mine || mine.rank !== 'user') return null
  const t = i18n.t.bind(i18n)
  const r = mine.request
  const left = mine.earned ? mine.earned.left : null
  const toGo = left !== null ? t('{{count}} things to go', { count: left, defaultValue_one: '{{count}} thing to go' }) : null
  if (mine.ways.ask) {
    if (r?.status === 'open') return { label: t('Asked to host · waiting'), sub: t('Sent {{when}}. You’ll see the answer here.', { when: timeAgo(r.createdAt) }), action: null }
    if (r?.status === 'declined' && r.againAt) {
      const sub = name
        ? (toGo ? t('{{instance}}’s Admins said no for now. Or become a Host by yourself: {{toGo}}', { instance: name, toGo }) : t('{{instance}}’s Admins said no for now', { instance: name }))
        : (toGo ? t('This instance’s Admins said no for now. Or become a Host by yourself: {{toGo}}', { toGo }) : t('This instance’s Admins said no for now'))
      return { label: t('Ask again from {{day}}', { day: dayWord(r.againAt) }), sub, action: toGo ? 'profile' : null }
    }
    // Only people who meet conditions may ask, and they don't yet: what's left, in Profile
    const askLeft = mine.askConditions?.left ?? 0
    if (askLeft > 0) return { label: t('Ask to host: {{count}} things to go', { count: askLeft, defaultValue_one: 'Ask to host: {{count}} thing to go' }), sub: toGo ? t('See what’s left in Profile. Or become a Host by yourself: {{toGo}}', { toGo }) : t('See what’s left in Profile'), action: 'profile' }
    return { label: t('Ask to host a server'), sub: toGo ? t('Or become a Host by yourself: {{toGo}}', { toGo }) : name ? t('{{instance}}’s Admins decide', { instance: name }) : t('This instance’s Admins decide'), action: 'ask' }
  }
  if (mine.ways.earned && toGo) return { label: t('Become a Host: {{toGo}}', { toGo }), sub: t('See what’s left in Profile'), action: 'profile' }
  return null
}
