import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import type { Channel } from '../../lib/types'
import { useServerStore } from '../../stores/serverStore'
import { primaryButton, secondaryButton } from '../ui/Modal'
import { CallBanner } from '../voice/CallBanner'

// i18n-english: a mark of digits, read the same everywhere (its words are "18 and over")
const ADULT = '18+'

export function AdultMark({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  return <span role="img" title={t('18 and over')} aria-label={t('18 and over')} className={`inline-flex h-[18px] shrink-0 items-center rounded-pill border border-edge px-1.5 text-[10px] font-bold tracking-[.04em] text-ink-soft ${className}`}>{ADULT}</span>
}

/**
 * The question itself (0.9.12; on its own since 0.10.0, F4 fix round 3, for an 18+ server's page too): what's closed,
 * "Are you 18 or older?", the two answers and what the instance keeps. `onAnswered` runs after the answer is kept.
 * `saidNo` left out (a server's or an invite's page, fix round 4): the account's own answer is read first, so someone
 * who said they're under 18 gets "stays closed", and someone who has said yes since goes on at once. `server`: the small
 * print for a server, not a channel.
 */
export function AgeQuestion({ what, prompt, saidNo: given, back, onAnswered, server = false }: { what: string; prompt: string; saidNo?: boolean; back?: ReactNode; onAnswered: (adult: boolean) => Promise<void> | void; server?: boolean }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [answered, setAnswered] = useState<boolean | null | undefined>(given === undefined ? undefined : given ? false : null)
  const instance = window.location.hostname
  useEffect(() => {
    if (given !== undefined) return
    let live = true
    api.get<{ adult: boolean | null }>('/api/users/me/adult').then(({ adult }) => {
      if (!live) return
      setAnswered(adult)
      if (adult === true) void onAnswered(true)
    }, () => { if (live) setAnswered(null) })
    return () => { live = false }
  }, [given]) // eslint-disable-line react-hooks/exhaustive-deps
  const saidNo = given ?? answered === false
  if (answered === undefined || answered === true) return null
  const answer = async (adult: boolean) => {
    setBusy(true)
    setError('')
    try {
      await api.put('/api/users/me/adult', { adult })
      if (!adult && given === undefined) setAnswered(false)
      await onAnswered(adult)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-labelledby="age-gate-title" className="w-full max-w-[520px] text-center">
      <div aria-hidden="true" className="mx-auto flex h-[72px] w-[72px] items-center justify-center rounded-full bg-selected text-[22px] font-bold">{ADULT}</div>
      <h2 id="age-gate-title" className="mt-4 font-display text-[26px] font-semibold tracking-tight">
        {saidNo
          ? <Trans t={t}><span className="inline-block max-w-full break-words">{{ channel: what }}</span> stays closed</Trans>
          : <Trans t={t}><span className="inline-block max-w-full break-words">{{ channel: what }}</span> is for adults</Trans>}
      </h2>
      <p className="mt-2.5 text-[15px] leading-relaxed text-ink-soft">
        {saidNo
          ? t('You told {{instance}} you’re under 18. Channels marked 18 and over stay closed on this account. If that was a slip, {{instance}}’s Admins can clear the answer so you’re asked again.', { instance })
          : prompt}
      </p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-col-reverse justify-center gap-2.5 sm:flex-row">
        {saidNo ? back : (
          <>
            <button type="button" disabled={busy} onClick={() => void answer(false)} className={secondaryButton}>{t('I’m under 18')}</button>
            <button type="button" disabled={busy} onClick={() => void answer(true)} className={primaryButton}>{t('I’m 18 or older')}</button>
          </>
        )}
      </div>
      {!saidNo && <p className="mx-auto mt-5 max-w-[440px] text-[13px] leading-normal text-muted">{server
        ? t('{{instance}} asks this once and remembers it for every server and channel here marked 18 and over. It keeps your answer and the date with your account, and nothing else: no birth date, no ID.', { instance })
        : t('{{instance}} asks this once and remembers it for every channel marked this way. It keeps your answer and the date with your account, and nothing else: no birth date, no ID.', { instance })}</p>}
    </section>
  )
}

/**
 * An age-restricted channel (0.9.12), to someone who hasn't said they're 18
 * or older: its name and one question, asked once for the whole instance.
 * A yes opens every channel marked this way; a no keeps them closed until
 * an instance Admin clears the answer.
 */
export function AgeGate({ serverId, channel, onOpenChannels }: { serverId: string; channel: Channel; onOpenChannels: () => void }) {
  const { t } = useTranslation()
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  const channels = useServerStore((s) => s.channels[serverId])
  const loadChannels = useServerStore((s) => s.loadChannels)
  const saidNo = channel.gated === 'no'
  const elsewhere = channels?.find((c) => !c.gated && c.type !== 'category' && c.type !== 'voice' && c.type !== 'stage')
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 md:h-[88px] md:gap-3 md:pl-12 md:pr-6">
        <button onClick={onOpenChannels} aria-label={t('Channels')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink hover:bg-hover md:hidden">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
        </button>
        <span className="font-display text-2xl text-muted md:text-[32px]" aria-hidden="true">#</span>
        <h1 className="truncate font-display text-2xl font-semibold tracking-tight md:text-[34px]">{channel.name}</h1>
        <AdultMark />
      </div>
      <CallBanner />
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-6">
        <AgeQuestion what={`#${channel.name}`} saidNo={saidNo} onAnswered={async () => { await loadChannels(serverId) }}
          prompt={serverName ? t('{{server}} marked this channel 18 and over. Are you 18 or older?', { server: serverName }) : t('This server marked this channel 18 and over. Are you 18 or older?')}
          back={elsewhere && <Link to={`/channels/${serverId}/${elsewhere.id}`} className={`${primaryButton} no-underline`}>{t('Back to {{channel}}', { channel: `${elsewhere.type === 'text' ? '#' : ''}${elsewhere.name}` })}</Link>} />
      </div>
    </main>
  )
}
