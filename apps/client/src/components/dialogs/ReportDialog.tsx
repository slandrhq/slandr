import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChoiceDot, choiceGroup, choiceOption, radioKeys } from '../ui/Choice'
import { ReportReasons, REPORT_REASON_LABELS, TIMEOUT_MINUTES, tk, type MyReportView, type ReportReason } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useInstanceStore } from '../../stores/instanceStore'
import { Modal, labelClass, primaryButton, reachText, secondaryButton } from '../ui/Modal'
import { unitWords, weekdayTime } from '../../lib/clock'
import { timeAgo } from '../../lib/time'
import { Avatar } from '../ui/Avatar'

const REPORT_HINTS: Record<ReportReason, string> = {
  spam: tk('Ads, scams, or the same thing over and over'),
  harassment: tk('Aimed at someone, or at who people are'),
  explicit: tk('That doesn’t belong here'),
  illegal: tk('Threats, stolen things, or worse'),
  other: tk('Say what in the details'),
}

export type ReportTarget =
  | { kind: 'message'; messageId: string; authorName: string; excerpt: string; where: string; inServer: boolean
      /**
       * An encrypted message (0.9.2): what this device read of it and of up to five before it, sent with the report. From
       * 0.9.18, each in the newer format with what opens its commitment, so the instance can check it is what was sent.
       */
      revealed?: { text: string; opening?: { key: string; body: string }; before: { messageId: string; text: string; opening?: { key: string; body: string } }[] } }
  // A person: to that server's moderators when reported from it; with no server (a conversation, a friend), to the
  // instance's Admins (0.9.18), who get their profile as it is now
  | { kind: 'user'; userId: string; name: string; serverId?: string | null }
  // A public server (0.9.10), to the instance's Admins
  | { kind: 'server'; serverId: string; name: string }

/**
 * Reporting a message or a person (3.47): a reason, and anything else the
 * moderators should know. A server's moderators see server reports; DMs go
 * to the instance's Admins. The person reported never sees who.
 */
export function ReportDialog({ target, serverName, onClose }: { target: ReportTarget; serverName?: string; onClose: () => void }) {
  const { t } = useTranslation()
  const named = useInstanceStore((s) => s.info?.name)
  const instanceName = named ?? t('this instance')
  // The instance's name where it starts a sentence: its own stand-in there
  const instanceSubject = named ?? t('This instance')
  const [reason, setReason] = useState<ReportReason | null>(null)
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const name = target.kind === 'message' ? target.authorName : target.name
  // Where it goes, asked beforehand (0.9.18): the server's moderators or the instance's Admins (a report about the
  // server's only moderator goes to the Admins), and whether it reaches the person reported (the Creator, alone)
  const askedServer = target.kind === 'user' ? target.serverId ?? null : null
  const [where, setWhere] = useState<{ to: 'server' | 'instance'; reachesThem: boolean } | null>(null)
  // Someone no longer in the server it was opened from: to the Admins if something else links you, or not at all
  const [left, setLeft] = useState<'instance' | 'nowhere' | null>(null)
  const userServer = left ? null : askedServer
  const whereOf = target.kind === 'message' ? `messageId=${target.messageId}` : target.kind === 'user' ? `userId=${target.userId}` : null
  useEffect(() => {
    if (!whereOf) return
    const ask = (q: string) => api.get<{ to: 'server' | 'instance'; reachesThem: boolean }>(`/api/reports/where?${q}`)
    ask(`${whereOf}${askedServer ? `&serverId=${askedServer}` : ''}`).then(setWhere, () => {
      if (askedServer) ask(whereOf).then((w) => { setLeft('instance'); setWhere(w) }, () => setLeft('nowhere'))
    })
  }, [whereOf, askedServer])
  const toServer = where ? where.to === 'server' : (target.kind === 'user' && !!userServer) || (target.kind === 'message' && target.inServer)
  // A person reported with no server in question: what the Admins will see of them (their profile as it is now)
  const profileOnly = target.kind === 'user' && !userServer
  const [profile, setProfile] = useState<{ name: string; image: string | null; bio: string | null } | 'failed' | null>(null)
  const profileOf = profileOnly ? target.userId : null
  useEffect(() => {
    if (!profileOf) return
    // Their card may not open for you (a friend request or a block is your only link): then the dialog doesn't claim what it shows
    api.get<{ user: { name: string; image: string | null; bio: string | null } }>(`/api/users/${profileOf}`).then((r) => setProfile(r.user), () => setProfile('failed'))
  }, [profileOf])
  const shown = profile && profile !== 'failed' ? profile : null
  // Reporting someone again while your report is open (0.9.18): what you said before, which stays unless you take it back
  const [earlier, setEarlier] = useState<MyReportView | null>(null)
  const [clearNotes, setClearNotes] = useState(false)
  const againOf = target.kind === 'user' && left !== 'nowhere' ? `${target.userId}${userServer ? `?serverId=${userServer}` : ''}` : null
  useEffect(() => {
    if (!againOf) return
    api.get<{ report: MyReportView | null }>(`/api/reports/about/${againOf}`).then((r) => {
      setEarlier(r.report)
      const was = r.report?.reason
      if (was && (ReportReasons as readonly string[]).includes(was)) setReason((now) => now ?? (was as ReportReason))
    }, () => {})
  }, [againOf])
  // Who gets it, where it starts a sentence
  const who = toServer ? (serverName ? t('{{server}}’s moderators', { server: serverName }) : t('This server’s moderators'))
    : named ? t('{{instance}}’s Admins', { instance: named }) : t('This instance’s Admins')
  // An encrypted message's lines (0.9.18): how many go with what opens their commitment, which the instance checks
  const revealed = target.kind === 'message' ? target.revealed : undefined
  const lines = revealed ? [revealed, ...revealed.before] : []
  const checkable = lines.filter((l) => l.opening).length
  const nBefore = revealed?.before.length ?? 0

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!reason) return
    setBusy(true)
    setError('')
    try {
      await api.post('/api/reports', {
        ...(target.kind === 'message' ? { messageId: target.messageId, ...(target.revealed && { revealed: target.revealed }) } : target.kind === 'server' ? { publicServerId: target.serverId } : { userId: target.userId, ...(userServer && { serverId: userServer }) }),
        reason, details: details.trim() || undefined, ...(clearNotes && { clearNotes: true }),
      })
      setSent(true)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t send. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  // What the moderators were sent of an encrypted message: it, and how many lines before it, and how much of it was checked
  const theyHave = () => {
    const number = numberWord(nBefore) ?? String(nBefore)
    if (checkable === lines.length) return nBefore
      ? t('They have {{name}}’s message and the {{number}} before it, checked as what was sent. Nothing else in the conversation.', { name, number, count: nBefore })
      : t('They have {{name}}’s message, checked as what was sent. Nothing else in the conversation.', { name })
    if (checkable) return nBefore
      ? t('They have {{name}}’s message and the {{number}} before it, checked as what was sent where Slandr could. Nothing else in the conversation.', { name, number, count: nBefore })
      : t('They have {{name}}’s message, checked as what was sent where Slandr could. Nothing else in the conversation.', { name })
    return nBefore
      ? t('They have {{name}}’s message and the {{number}} before it. Nothing else in the conversation.', { name, number, count: nBefore })
      : t('They have {{name}}’s message. Nothing else in the conversation.', { name })
  }
  // "the two before it": up to five lines go with a report, said in words
  const numberWord = (n: number) => [t('one', { context: 'lines' }), t('two', { context: 'lines' }), t('three', { context: 'lines' }), t('four', { context: 'lines' }), t('five', { context: 'lines' })][n - 1]

  if (sent) {
    return (
      <Modal title={t('Thanks for telling us')} onClose={onClose}>
        <p role="status" className="rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
          {t('{{who}} will look at it. You’ll hear when it’s been reviewed.', { who })}
        </p>
        {target.kind !== 'server' && (
          <p className="mt-4 text-sm leading-normal text-muted">
            {[revealed && theyHave(), t('Don’t want to see {{name}} at all? You can block them from their profile card: their messages collapse, and they can’t message you.', { name })].filter(Boolean).join(' ')}
          </p>
        )}
        <div className="mt-6 flex justify-end"><button type="button" onClick={onClose} className={primaryButton}>{t('Done')}</button></div>
      </Modal>
    )
  }

  return (
    <Modal title={target.kind === 'message' ? t('Report {{name}}’s message', { name }) : t('Report {{name}}', { name })} onClose={onClose} width={500}>
      <form onSubmit={send}>
        {target.kind === 'message' && (
          <blockquote className="mb-4 rounded-r-10 border-l-[3px] border-edge bg-sidebar px-3 py-2.5 text-sm leading-normal">
            <strong>{target.authorName}</strong> <span className="text-muted">{target.where}</span>
            <span className="mt-0.5 line-clamp-3 block">{target.excerpt}</span>
          </blockquote>
        )}
        {left && (
          <p role="note" className="mb-3 rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
            {left === 'instance'
              ? serverName ? t('{{name}} isn’t in {{server}} any more, so this goes to the Admins of {{instance}}.', { name, server: serverName, instance: instanceName })
                : t('{{name}} isn’t in that server any more, so this goes to the Admins of {{instance}}.', { name, instance: instanceName })
              : serverName ? t('{{name}} isn’t in {{server}} any more, and nothing else links you, so you can’t report them from here. To report something they said, report that message.', { name, server: serverName })
                : t('{{name}} isn’t in that server any more, and nothing else links you, so you can’t report them from here. To report something they said, report that message.', { name })}
          </p>
        )}
        {where?.reachesThem && (
          <p role="note" className="mb-3 rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
            {t('{{name}} is the only one who handles reports here, so they’ll see that a report was made, not who made it.', { name })}
          </p>
        )}
        {profileOnly && left !== 'nowhere' && (
          <>
            {profile !== 'failed' && (
              <div className="mb-3 flex items-start gap-3 rounded-r-10 border-l-[3px] border-edge bg-sidebar px-3 py-2.5 text-sm leading-normal">
                <Avatar id={target.userId} name={shown?.name ?? name} image={shown?.image ?? null} size={36} />
                <span className="min-w-0 flex-1">
                  <strong className="block">{shown?.name ?? name}</strong>
                  {shown?.bio?.trim() ? <span className="mt-0.5 line-clamp-3 block whitespace-pre-line text-ink-soft">{shown.bio.trim()}</span> : shown && <span className="block text-muted">{t('No About')}</span>}
                </span>
              </div>
            )}
            <p className="mb-4 rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
              {[profile === 'failed'
                ? t('The Admins of {{instance}} will get {{name}}’s profile as it is when you send this: their name, picture and About, kept as they are if {{name}} changes them.', { instance: instanceName, name })
                : t('The Admins of {{instance}} get {{name}}’s profile as it is now: their name, picture and About, kept as they are if {{name}} changes them.', { instance: instanceName, name }),
              t('Nothing from your conversations is sent; to report something said, report that message.')].join(' ')}
            </p>
          </>
        )}
        {earlier && (
          <div className="mb-4 rounded-12 border border-line px-4 py-3 text-sm leading-normal">
            <p>{profileOnly
              ? earlier.notes.length ? t('You reported {{name}} {{when}}, and it’s still open. Sending this updates your reason and the profile they get; what you add goes after your notes so far:', { name, when: timeAgo(earlier.at) })
                : t('You reported {{name}} {{when}}, and it’s still open. Sending this updates your reason and the profile they get.', { name, when: timeAgo(earlier.at) })
              : earlier.notes.length ? t('You reported {{name}} {{when}}, and it’s still open. Sending this updates your reason; what you add goes after your notes so far:', { name, when: timeAgo(earlier.at) })
                : t('You reported {{name}} {{when}}, and it’s still open. Sending this updates your reason.', { name, when: timeAgo(earlier.at) })}</p>
            {earlier.notes.map((n, i) => <p key={i} className={`mt-1.5 whitespace-pre-wrap break-words text-ink-soft ${clearNotes ? 'line-through' : ''}`}>“{n.text}” <span className="text-muted">· {timeAgo(n.at)}</span></p>)}
            {!!earlier.notes.length && (
              <label className="mt-2 flex cursor-pointer items-center gap-2 font-semibold">
                <input type="checkbox" checked={clearNotes} onChange={(e) => setClearNotes(e.target.checked)} className="h-[18px] w-[18px] accent-accent" />
                {t('Take back my earlier notes', { count: earlier.notes.length, defaultValue_one: 'Take back my earlier note' })}
              </label>
            )}
          </div>
        )}
        {target.kind === 'message' && revealed && (
          <p className="mb-4 flex gap-2.5 rounded-12 bg-accent-soft px-4 py-3 text-sm leading-normal text-accent-ink">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
            <span>
              {[nBefore > 0
                ? t('This conversation is encrypted, so {{instance}} holds it only as the devices sealed it. Reporting sends its Admins this message and the {{count}} before it, as this device reads them.', { instance: instanceName, count: nBefore, defaultValue_one: 'This conversation is encrypted, so {{instance}} holds it only as the devices sealed it. Reporting sends its Admins this message and the one before it, as this device reads them.' })
                : t('This conversation is encrypted, so {{instance}} holds it only as the devices sealed it. Reporting sends its Admins this message, as this device reads it.', { instance: instanceName }),
              // 0.9.18: the one sentence that changes, for what the instance can check (franking)
              checkable === lines.length
                ? lines.length > 1
                  ? t('{{instance}} can check that each is exactly what was sent, and still can’t open anything else in the conversation.', { instance: instanceSubject })
                  : t('{{instance}} can check that it is exactly what was sent, and still can’t open anything else in the conversation.', { instance: instanceSubject })
                : checkable
                  ? t('{{instance}} can check that those sent since Slandr 0.9.18 are exactly what was sent, and still can’t open anything else in the conversation.', { instance: instanceSubject })
                  : t('Nothing else in the conversation is shown to anyone.')].join(' ')}
            </span>
          </p>
        )}
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">{t('What’s wrong with it?')}</legend>
          <div className="space-y-1.5">
            {ReportReasons.map((r) => (
              <label key={r} className={`flex cursor-pointer items-start gap-3 rounded-12 border px-3 py-2.5 ${reason === r ? 'border-accent bg-surface' : 'border-line'}`}>
                <input type="radio" name="report-reason" checked={reason === r} onChange={() => setReason(r)} className="mt-1 h-[18px] w-[18px] shrink-0 accent-accent" />
                <span>
                  <span className="block text-[15px] font-semibold">{t(REPORT_REASON_LABELS[r])}</span>
                  <span className="block text-[13px] text-muted">{t(REPORT_HINTS[r])}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <label htmlFor="report-details" className={`${labelClass} mt-4`}>{t('Anything else they should know? (optional)')}</label>
        <textarea id="report-details" rows={2} maxLength={500} value={details} onChange={(e) => setDetails(e.target.value)}
          className="box-border w-full resize-none rounded-10 border border-edge bg-surface px-3 py-2.5 text-sm text-ink outline-none focus:border-accent" />
        <p className="mt-3 text-[13px] leading-normal text-muted">{[t('{{who}} see this report.', { who }), target.kind === 'server' ? t('{{name}}’s Principal won’t see who reported it.', { name }) : t('{{name}} won’t see who reported it.', { name })].join(' ')}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={!reason || busy || left === 'nowhere'} className={primaryButton}>{busy ? t('Sending…') : t('Send report')}</button>
        </div>
      </form>
    </Modal>
  )
}

const TIMEOUT_SHORT: Record<number, string> = { 1: tk('1 min'), 10: tk('10 min'), 60: tk('1 hour'), 1440: tk('1 day'), 10080: tk('1 week') }
/** A timeout's length said whole: "10 minutes", "1 week" */
const timeoutLength = (m: number) => m % 10080 === 0 ? unitWords(m / 10080, 'week') : m % 1440 === 0 ? unitWords(m / 1440, 'day') : m % 60 === 0 ? unitWords(m / 60, 'hour') : unitWords(m, 'minute')

/** Timing someone out (3.49): reading only, for a while. With Kick members. */
export function TimeoutDialog({ serverId, serverName, userId, name, onClose, onDone }: { serverId: string; serverName: string; userId: string; name: string; onClose: () => void; onDone?: () => void }) {
  const { t } = useTranslation()
  const [minutes, setMinutes] = useState(10)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const go = async (lift: boolean) => {
    setBusy(true)
    setError('')
    try {
      if (lift) {
        await api.delete(`/api/servers/${serverId}/members/${userId}/timeout`)
        setDone(t('{{name}} can post again.', { name }))
      } else {
        const { timedOutUntil } = await api.post<{ timedOutUntil: string }>(`/api/servers/${serverId}/members/${userId}/timeout`, { minutes, reason: reason.trim() || undefined })
        setDone(t('{{name}} is timed out until {{date}}.', { name, date: weekdayTime(timedOutUntil) }))
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  if (done) {
    return (
      <Modal title={t('Done')} onClose={onDone ?? onClose}>
        <p role="status" className="text-[15px] text-ink-soft">{[done, t('It’s in the audit log.')].join(' ')}</p>
        <div className="mt-6 flex justify-end"><button type="button" onClick={onDone ?? onClose} className={primaryButton}>{t('Close')}</button></div>
      </Modal>
    )
  }
  return (
    <Modal title={t('Time out {{name}}?', { name })} onClose={onClose} width={520}>
      <p className="mb-4 text-sm leading-normal text-muted">{t('They can still read {{server}}, but can’t post, react, join calls or speak until it ends. They’re told how long, not by whom.', { server: serverName })}</p>
      <div className={labelClass}>{t('For')}</div>
      {/* Side by side from 768 px; on a phone the five wrapped onto two rows, so there they are a stack of radio cards (ui/Choice) */}
      <div role="radiogroup" onKeyDown={radioKeys} aria-label={t('How long')} className={`mb-4 ${choiceGroup} md:inline-flex md:max-w-full md:flex-wrap`}>
        {TIMEOUT_MINUTES.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={minutes === m} onClick={() => setMinutes(m)}
            className={`${choiceOption(minutes === m)} md:px-3.5`}><ChoiceDot on={minutes === m} />{t(TIMEOUT_SHORT[m])}</button>
        ))}
      </div>
      <label htmlFor="timeout-reason" className={labelClass}>{t('Reason (optional, for the audit log)')}</label>
      <input id="timeout-reason" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)}
        className="box-border h-11 w-full rounded-10 border border-edge bg-surface px-3.5 text-[15px] text-ink outline-none focus:border-accent" />
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void go(true)} className={`${reachText} h-10 text-sm font-semibold text-accent`}>{t('Lift a timeout instead')}</button>
        <span className="flex-1" />
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" disabled={busy} onClick={() => void go(false)} className={primaryButton}>{busy ? t('Timing out…') : t('Time out for {{length}}', { length: timeoutLength(minutes) })}</button>
      </div>
    </Modal>
  )
}
