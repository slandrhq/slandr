import { useEffect, useState } from 'react'
import { v4 as uuidv4 } from 'uuid'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { POLL_ANSWER_MAX, POLL_MINUTES, POLL_MINUTES_DEFAULT, POLL_QUESTION_MAX, SocketEvents, type Poll } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { getSocket } from '../../lib/socket'
import { useE2eeStore } from '../../stores/e2eeStore'
import { gate } from '../../lib/e2ee/sendGate'
import { useMessageStore } from '../../stores/messageStore'
import { Avatar } from '../ui/Avatar'
import { Modal, inputClass, labelClass, primaryButton, reachText, secondaryButton } from '../ui/Modal'
import { Switch } from '../ui/Switch'
import { EMOJI_PICKER, EmojiPicker } from './EmojiPicker'
import { placeBeside } from '../../lib/keepInside'
import { clockTime, labelList, shortDate, unitWords, weekdayLong } from '../../lib/clock'

// (0.9.20: each case a message; English said "min", "hours" and "days" for any number)
const left = (t: TFunction, iso: string) => {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return t('ending now')
  const h = ms / 3_600_000
  return h < 1 ? t('ends in {{count}} min', { count: Math.max(1, Math.round(ms / 60_000)) })
    : h < 48 ? t('ends in {{count}} hours', { count: Math.round(h), defaultValue_one: 'ends in {{count}} hour' }) : t('ends in {{count}} days', { count: Math.round(h / 24) })
}
// A poll's length, "15 minutes", "1 week": shared's pollLength in the app's language (0.9.20; the same English)
function lengthOf(minutes: number) {
  return minutes < 60 ? unitWords(minutes, 'minute') : minutes < 1440 ? unitWords(minutes / 60, 'hour')
    : minutes < 10080 ? unitWords(minutes / 1440, 'day') : unitWords(minutes / 10080, 'week')
}
const PollIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>
)

/**
 * How a sealed poll votes and ends (0.9.18, components/e2ee/SealedPoll.tsx): through the conversation's devices, not
 * the server, and how its count was made ("counted on this device", or its maker's result once it ended).
 */
export interface SealedPollActions { vote: (answerIds: string[]) => Promise<void>; end?: () => Promise<void>; counted: (total: number) => string }

/**
 * A poll in a message (3.71, 0.7.5): choose and vote, then the results
 * (with who voted, unless it's anonymous); change your vote until it ends.
 * Results show only once you've voted or it's ended. A sealed one (0.9.18) looks the same, with "sealed" beside its kind.
 */
export function PollCard({ poll, canVote, sealed }: { poll: Poll; canVote: boolean; sealed?: SealedPollActions }) {
  const { t } = useTranslation()
  const setPoll = useMessageStore((s) => s.setPoll)
  const [choosing, setChoosing] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // It ends by itself: look again when it would.
  useEffect(() => {
    if (poll.ended || sealed) return
    const ms = new Date(poll.endsAt).getTime() - Date.now()
    if (ms > 2_147_000_000) return
    const wait = setTimeout(() => void useMessageStore.getState().refreshPoll(poll.id).catch(() => {}), Math.max(0, ms) + 1000)
    return () => clearTimeout(wait)
  }, [poll.id, poll.endsAt, poll.ended, sealed])
  // "ends in 4 min" counts down while there's under two hours left.
  const [, tick] = useState(0)
  useEffect(() => {
    if (poll.ended || new Date(poll.endsAt).getTime() - Date.now() > 7_200_000) return
    const timer = setInterval(() => tick((n) => n + 1), 20_000)
    return () => clearInterval(timer)
  }, [poll.endsAt, poll.ended])

  const showResults = !!poll.results && choosing === null
  const picked = choosing ?? poll.myVotes
  const act = async (fn: () => Promise<{ poll: Poll }>) => {
    setBusy(true)
    setError('')
    try {
      const { poll: next } = await fn()
      // (a sealed poll is drawn again from what the devices count)
      if (!sealed) setPoll(next)
      setChoosing(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    } finally {
      setBusy(false)
    }
  }
  const vote = async () => {
    if (sealed) return act(async () => { await sealed.vote(picked); return { poll } })
    // A plain poll from before a conversation stopped being encrypted (0.10.0): asked like a message; the choice stays on the card
    // (0.10.0 E3-4 fix round 5: the send gate, lib/e2ee/sendGate.ts: held until this tab has checked the conversation)
    const e2ee = useE2eeStore.getState()
    const answer = await gate(poll.channelId, 'vote')
    if (answer.go === 'hold') return setError(answer.words)
    if (answer.go === 'ask' && !(await e2ee.askUnsealed(poll.channelId))) return
    return act(() => api.put(`/api/polls/${poll.id}/votes`, { answerIds: picked }))
  }
  // (0.10.0 E3-4 fix round 5: a plain poll's end through the send gate too)
  const endPlain = async () => {
    const answer = await gate(poll.channelId, 'vote')
    if (answer.go === 'hold') throw new ApiError(409, answer.words, { code: 'GATE_HELD' })
    return api.post<{ poll: Poll }>(`/api/polls/${poll.id}/end`)
  }
  const toggle = (id: string) => {
    const now = choosing ?? poll.myVotes
    setChoosing(poll.multiple ? (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]) : [id])
  }

  return (
    <div className="mt-2 w-full max-w-[560px] rounded-2xl border border-line bg-surface px-4 pb-3 pt-4" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">
        <PollIcon />{t('Poll')}{poll.anonymous && ` · ${t('anonymous')}`}
        {sealed && <> · <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg><span>{t('sealed')}</span></>}
        {poll.ended && ` · ${t('ended', { context: 'poll' })}`}
      </div>
      <div className="mb-3 mt-1.5 text-[17px] font-semibold leading-snug">{poll.question}</div>
      {!showResults && !poll.ended && <div className="-mt-2 mb-2.5 text-[13px] text-muted">{poll.multiple ? t('Pick any') : t('Pick one')}</div>}
      <div role={showResults ? 'list' : poll.multiple ? 'group' : 'radiogroup'} aria-label={poll.question}>
        {poll.answers.map((a) => {
          const result = poll.results?.find((r) => r.answerId === a.id)
          const total = poll.results?.reduce((n, r) => n + r.votes, 0) ?? 0
          const pct = result && total ? Math.round((result.votes * 100) / total) : 0
          const mine = picked.includes(a.id)
          if (showResults) {
            return (
              <div key={a.id} role="listitem" className={`relative mb-2 overflow-hidden rounded-xl bg-paper ${poll.myVotes.includes(a.id) ? 'border-2 border-accent' : 'border border-line'}`}>
                <div className={`absolute inset-y-0 left-0 ${poll.myVotes.includes(a.id) ? 'bg-accent-soft' : 'bg-selected/70'}`} style={{ width: `${pct}%` }} aria-hidden="true" />
                <div className="relative flex min-h-[46px] items-center gap-3 px-3.5 text-[15px]">
                  {a.emoji && <span className="text-[17px]">{a.emoji}</span>}
                  <span className={`min-w-0 flex-1 ${poll.myVotes.includes(a.id) ? 'font-semibold' : 'font-medium'}`}>
                    {a.text}{poll.myVotes.includes(a.id) && <span className="sr-only"> {t('(your vote)')}</span>}
                  </span>
                  {result?.voters && result.voters.length > 0 && (
                    <span className="flex pl-1.5" title={labelList(result.voters.map((v) => v.name))}>
                      {result.voters.slice(0, 3).map((v) => <span key={v.id} className="-ml-1.5 rounded-avatar ring-2 ring-surface"><Avatar id={v.id} name={v.name} image={v.image} size={20} /></span>)}
                    </span>
                  )}
                  <span className="w-[84px] text-right font-semibold">{pct}% <span className="font-normal text-muted">({result?.votes ?? 0})</span></span>
                </div>
              </div>
            )
          }
          return (
            <button key={a.id} role={poll.multiple ? 'checkbox' : 'radio'} aria-checked={mine} disabled={!canVote || poll.ended || busy} onClick={() => toggle(a.id)}
              className={`mb-2 flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3.5 text-left text-[15px] disabled:cursor-not-allowed ${mine ? 'border-2 border-accent bg-accent-soft/60' : 'border border-edge bg-paper hover:bg-hover'}`}>
              <span className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center ${poll.multiple ? 'rounded-5' : 'rounded-full'} ${mine ? 'bg-accent text-on-accent' : 'border-2 border-edge'}`}>
                {mine && poll.multiple && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
                {mine && !poll.multiple && <span className="h-2 w-2 rounded-full bg-on-accent" />}
              </span>
              {a.emoji && <span className="text-[17px]">{a.emoji}</span>}
              <span className="min-w-0 flex-1 font-medium">{a.text}</span>
            </button>
          )
        })}
      </div>
      {error && <p role="alert" className="mb-1 text-sm text-danger">{error}</p>}
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted">
        <span className="flex-1">
          {sealed ? sealed.counted(poll.total) : t('{{count}} votes', { count: poll.total, defaultValue_one: '{{count}} vote' })}
          {poll.ended ? ` · ${t('final results')}` : ` · ${showResults ? '' : `${t('results show once you vote')} · `}${left(t, poll.endsAt)}`}
          {poll.anonymous && poll.ended && ` · ${t('nobody can see who voted for what')}`}
        </span>
        {showResults && !poll.ended && canVote && <button onClick={() => setChoosing(poll.myVotes)} className="font-semibold text-accent hover:underline">{t('Change vote')}</button>}
        {!showResults && !poll.ended && canVote && choosing !== null && poll.myVotes.length > 0 && (
          <button onClick={() => setChoosing(null)} className="font-semibold text-muted hover:underline">{t('Cancel')}</button>
        )}
        {poll.canEnd && canVote && <button disabled={busy} onClick={() => void act(sealed?.end ? async () => { await sealed.end!(); return { poll } } : endPlain)} className={`${reachText} font-semibold text-muted hover:text-ink hover:underline`}>{t('End poll')}</button>}
        {!showResults && !poll.ended && canVote && (
          <button disabled={busy || (picked.length === 0 && poll.myVotes.length === 0)} onClick={() => void vote()}
            className={`${primaryButton} h-9 px-4 text-sm`}>{picked.length === 0 && poll.myVotes.length > 0 ? t('Take back my vote') : t('Vote')}</button>
        )}
      </div>
    </div>
  )
}

/** Making a poll (3.70, 3.75): a question, 2 to 10 answers, how long, one answer or more, anonymous. */
export function PollDialog({ channelId, parentId, where, onClose, sealed }: {
  // Where it goes, as the line under the title says it (0.9.20: whole, "in #general", "in this thread")
  channelId: string; parentId?: string; where: string; onClose: () => void
  // In an encrypted conversation (0.9.18): the poll is sealed on this device and sent as a message, and there's no
  // Anonymous switch (the devices read every vote to count it, so the people in it could always tell)
  sealed?: (poll: { question: string; answers: { text: string; emoji: string | null }[]; multiple: boolean; endsAt: string }) => void
}) {
  const { t } = useTranslation()
  const [question, setQuestion] = useState('')
  const [answers, setAnswers] = useState<{ text: string; emoji: string | null }[]>([{ text: '', emoji: null }, { text: '', emoji: null }])
  // Where the slider is, along POLL_MINUTES
  const [step, setStep] = useState<number>(POLL_MINUTES.indexOf(POLL_MINUTES_DEFAULT))
  const minutes = POLL_MINUTES[step]
  const [multiple, setMultiple] = useState(false)
  const [anonymous, setAnonymous] = useState(false)
  const [picking, setPicking] = useState<number | null>(null)
  // Where an answer's emoji picker goes: by its button, inside the window.
  const [place, setPlace] = useState({ left: 0, top: 0, width: 0 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const filled = answers.filter((a) => a.text.trim())
  const ready = question.trim() && filled.length >= 2
  const setAnswer = (i: number, patch: Partial<{ text: string; emoji: string | null }>) => setAnswers(answers.map((a, j) => (j === i ? { ...a, ...patch } : a)))

  const post = async () => {
    if (!ready) return
    if (sealed) {
      sealed({ question: question.trim(), answers: filled.map((a) => ({ text: a.text.trim(), emoji: a.emoji })), multiple, endsAt: new Date(Date.now() + minutes * 60_000).toISOString() })
      onClose()
      return
    }
    // Not sealed, in a conversation that was encrypted when this opened, or stopped being (0.10.0): nothing goes plain unasked
    if (useE2eeStore.getState().lockHeld(channelId)) return setError(t('Not sent: this conversation isn’t encrypted any more.'))
    // (0.10.0 E3-4 fix round 5: the send gate, lib/e2ee/sendGate.ts: in a direct conversation, a plain poll goes only where
    // this tab has checked that it isn't encrypted; held, or encrypted now, it says why and nothing is sent)
    const answer = await gate(channelId, 'poll')
    if (answer.go === 'hold') return setError(answer.words)
    if (answer.go !== 'plain') return setError(t('Not sent: this conversation isn’t encrypted any more.'))
    setBusy(true)
    setError('')
    getSocket().emit(SocketEvents.MESSAGE_SEND, {
      // uuid's v4, as the other composers use: crypto.randomUUID exists only on https (and localhost), and an instance
      // reached over plain http (a home app store's LAN address) couldn't post a poll
      nonce: uuidv4(), channelId, content: '', ...(parentId && { parentId }),
      poll: { question: question.trim(), answers: filled.map((a) => ({ text: a.text.trim(), emoji: a.emoji })), minutes, multiple, anonymous },
    }, (ack: { success: boolean; error?: string }) => {
      setBusy(false)
      if (ack.success) onClose()
      else setError(ack.error ?? t('The poll didn’t send.'))
    })
  }
  // When it would end if posted now: "today at 4:35 PM", "Thursday at 4:30 PM", "Oct 11 at 4:30 PM"
  const ends = new Date(Date.now() + minutes * 60_000)
  const time = clockTime(ends)
  const endsLine = ends.toDateString() === new Date().toDateString() ? t('Ends today at {{time}}', { time })
    : t('Ends {{day}} at {{time}}', { day: minutes < 7 * 1440 ? weekdayLong(ends) : shortDate(ends), time })

  return (
    <Modal title={t('Create a poll')} onClose={onClose} width={560} typeFirst>
      <p className="-mt-3 mb-4 text-sm text-muted">{where}</p>
      <label htmlFor="poll-question" className={labelClass}>{t('Question')}</label>
      <input id="poll-question" className={`${inputClass} mb-4`} maxLength={POLL_QUESTION_MAX} value={question} placeholder={t('What should we…?')} onChange={(e) => setQuestion(e.target.value)} />
      <div className={labelClass}>{t('Answers', { context: 'poll' })} <span className="font-normal">{t('(2 to 10)')}</span></div>
      {answers.map((a, i) => (
        <div key={i} className="relative mb-2 flex items-center gap-2">
          <button type="button" aria-label={a.emoji ? t('Emoji for answer {{number}}: {{emoji}}', { number: i + 1, emoji: a.emoji }) : t('Add an emoji to answer {{number}}', { number: i + 1 })} onClick={(e) => { setPlace(placeBeside(e.currentTarget.getBoundingClientRect(), EMOJI_PICKER)); setPicking(picking === i ? null : i) }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-10 border border-edge bg-surface text-lg hover:bg-hover">
            {a.emoji ?? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-muted" aria-hidden="true"><circle cx="12" cy="12" r="8.5" /><path d="M8.5 14s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8M9 9.5h.01M15 9.5h.01" /></svg>}
          </button>
          <label htmlFor={`poll-answer-${i}`} className="sr-only">{t('Answer {{number}}', { number: i + 1 })}</label>
          <input id={`poll-answer-${i}`} className={`${inputClass} h-11`} maxLength={POLL_ANSWER_MAX} value={a.text} placeholder={t('Answer {{number}}', { number: i + 1 })} onChange={(e) => setAnswer(i, { text: e.target.value })} />
          {answers.length > 2 && (
            <button type="button" aria-label={t('Remove answer {{number}}', { number: i + 1 })} onClick={() => setAnswers(answers.filter((_, j) => j !== i))}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-pill text-muted hover:bg-hover">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          )}
          {picking === i && (
            <div className="fixed z-[60]" style={place}>
              <EmojiPicker label={t('Emoji for answer {{number}}', { number: i + 1 })} className="!w-full !max-w-none" onPick={(e) => { setAnswer(i, { emoji: e }); setPicking(null) }} />
            </div>
          )}
        </div>
      ))}
      {answers.length < 10 && (
        <button type="button" onClick={() => setAnswers([...answers, { text: '', emoji: null }])}
          className="mb-4 flex h-10 items-center gap-2 rounded-10 border border-dashed border-faint px-3 text-sm font-semibold hover:bg-hover">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('Add an answer')}
        </button>
      )}
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor="poll-length" className={labelClass}>{t('How long it runs')}</label>
        <span className="text-sm font-semibold">{lengthOf(minutes)}</span>
      </div>
      <input id="poll-length" type="range" min={0} max={POLL_MINUTES.length - 1} step={1} value={step} list="poll-length-steps"
        aria-valuetext={lengthOf(minutes)} onChange={(e) => setStep(Number(e.target.value))}
        className="w-full accent-[rgb(var(--accent))]" />
      <datalist id="poll-length-steps">{POLL_MINUTES.map((m, i) => <option key={m} value={i} />)}</datalist>
      <div className="mb-3 mt-0.5 flex items-baseline justify-between gap-3 text-[13px] text-muted">
        <span>{lengthOf(POLL_MINUTES[0])}</span>
        <span aria-live="polite">{endsLine}</span>
        <span>{lengthOf(POLL_MINUTES[POLL_MINUTES.length - 1])}</span>
      </div>
      <div className="flex items-center gap-5 border-t border-line py-3.5">
        <div className="min-w-0 flex-1"><div id="poll-multiple" className="text-[15px] font-semibold">{t('People can pick more than one')}</div><div className="text-[13px] text-muted">{t('Off: one answer each.')}</div></div>
        <Switch labelledBy="poll-multiple" on={multiple} onChange={setMultiple} />
      </div>
      {!sealed && (
        <div className="flex items-center gap-5 border-t border-line py-3.5">
          <div className="min-w-0 flex-1"><div id="poll-anonymous" className="text-[15px] font-semibold">{t('Anonymous')}</div><div className="text-[13px] text-muted">{t('Counts only. Nobody sees who voted for what, you and moderators included.')}</div></div>
          <Switch labelledBy="poll-anonymous" on={anonymous} onChange={setAnonymous} />
        </div>
      )}
      {sealed && <p className="border-t border-line pt-3.5 text-[13px] leading-normal text-muted">{t('Sealed like a message: the question, the answers and the votes are encrypted with this conversation’s keys, and each device here counts them. Everyone here can see who voted for what.')}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-3">
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button className={primaryButton} disabled={busy || !ready} onClick={post}>{busy ? t('Posting…') : t('Post poll')}</button>
      </div>
    </Modal>
  )
}

export { PollIcon }
