import { useCallback, useEffect, useState } from 'react'
import { BoneCards, Bones } from '../ui/Bones'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { Permissions, TIMEOUT_MINUTES, type BanMatchView, type HeldView } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { timeAgo, useMinute } from '../../lib/time'
import { useCan } from '../../stores/serverStore'
import { useSafetyStore } from '../../stores/safetyStore'
import { Avatar } from '../ui/Avatar'
import { CheckboxInput } from '../ui/Checkbox'
import { Modal, dangerButton, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { Textarea } from '../ui/Textarea'
import { EmptyState } from '../ui/EmptyState'
import { clockTime, labelList, shortDateTime, unitWords } from '../../lib/clock'
import { BanDialog } from '../dialogs/ModerationDialogs'
import { reasonWords } from '../../lib/storedWords'

const spanText = (minutes: number) => (minutes % 1440 === 0 ? unitWords(minutes / 1440, 'day') : minutes % 60 === 0 ? unitWords(minutes / 60, 'hour') : unitWords(minutes, 'minute'))
const when = (iso: string) => {
  const d = new Date(iso), today = new Date().toDateString() === d.toDateString()
  return today ? clockTime(d) : shortDateTime(d)
}

/** A held message's text, with what caught it marked where it was written plainly. */
function Marked({ text, hit }: { text: string; hit: string | null }) {
  const at = hit ? text.toLowerCase().indexOf(hit.toLowerCase()) : -1
  if (!hit || at < 0) return <>{text}</>
  return <>{text.slice(0, at)}<mark className="rounded bg-warn/20 px-0.5 font-semibold text-ink">{text.slice(at, at + hit.length)}</mark>{text.slice(at + hit.length)}</>
}

/**
 * Held messages (0.9.12), in Server settings → Reports: what a filter or a
 * link rule is holding in the channels where you hold Manage messages.
 * Post it or don't; whoever answers first settles it.
 */
export function HeldQueue({ serverId, serverName, onCount }: { serverId: string; serverName: string; onCount?: (n: number) => void }) {
  const { t } = useTranslation()
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const [held, setHeld] = useState<HeldView[] | null>(null)
  // Members who may belong to someone banned here (0.9.18, part four), for whoever holds Ban members
  const canBan = useCan(serverId, Permissions.BAN_MEMBERS)
  const [matches, setMatches] = useState<BanMatchView[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [refusing, setRefusing] = useState<HeldView | null>(null)
  // Reports changing is also how a new held message, or someone else's answer, is heard of.
  const changes = useSafetyStore((s) => s.openReports[serverId])

  const load = useCallback(async () => {
    try {
      const [res, members] = await Promise.all([
        api.get<{ held: HeldView[] }>(`/api/servers/${serverId}/held`),
        canBan ? api.get<{ matches: BanMatchView[] }>(`/api/servers/${serverId}/ban-matches`).then((r) => r.matches) : Promise.resolve([]),
      ])
      setHeld(res.held)
      setMatches(members)
      onCount?.(res.held.length + members.length)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Couldn’t load what’s held.'))
    }
  }, [serverId, canBan]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [load, changes])

  const post = async (h: HeldView) => {
    setBusy(h.id)
    setError('')
    try { await api.post(`/api/servers/${serverId}/held/${h.id}/post`) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work.')) } finally { setBusy(null); await load() }
  }

  if (!held) return error ? <p className="text-sm text-muted">{error}</p> : <Bones label={t('Loading held messages')}><div className="max-w-[720px] space-y-3.5"><BoneCards rows={2} card="h-[218px] rounded-14 border border-line bg-surface px-5 py-4 max-md:h-[273px]" /></div></Bones>
  return (
    <>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!!matches?.length && <HeldMembers serverId={serverId} serverName={serverName} matches={matches} onAnswered={load} />}
      {!held.length && !matches?.length && (
        <EmptyState title={t('Nothing is waiting')}
          action={<Link to={`/servers/${serverId}/settings/safety`} className={`${primaryButton} no-underline`}>{t('Open Safety')}</Link>}>
          {[t('When a filter or a link rule is set to hold, the message waits here, and only its sender sees it in the channel.'), canBan && t('So does a new member whose account may belong to someone banned here.')].filter(Boolean).join(' ')}
        </EmptyState>
      )}
      {/* No settle here: the queue is drawn behind its tab, so what it shows when the tab opens was never waited for in sight */}
      {held.length > 0 && !!matches?.length && <h2 className="mb-3 mt-7 max-w-[720px] text-[15px] font-semibold">{t('Messages')}</h2>}
      <ul className="max-w-[720px] space-y-3.5">
        {held.map((h) => (
          <li key={h.id}>
            <section aria-label={h.channelName ? t('{{name}} in {{channel}}', { name: h.author.name, channel: `#${h.channelName}` }) : t('{{name}} in a channel', { name: h.author.name })} className="rounded-14 border border-line bg-surface px-5 py-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Avatar id={h.author.id} name={h.author.name} image={h.author.image} size={36} />
                <div className="min-w-[180px] flex-1">
                  <div className="text-[15px] font-semibold">{h.author.name} <span className="font-normal text-muted">{h.channelName ? t('in {{channel}}', { channel: `#${h.channelName}` }) : t('in a channel')} · {when(h.createdAt)}</span></div>
                  <div className="text-[13px] text-muted">
                    {[
                      h.author.joinedAt ? t('Joined {{when}}', { when: timeAgo(h.author.joinedAt) }) : t('No longer a member'),
                      h.author.roles.length ? labelList(h.author.roles) : t('no roles'),
                      h.parentId && !h.title && t('a reply in a thread'),
                      h.title && t('a new post, “{{title}}”', { title: h.title }),
                      !!h.files && t('{{count}} files', { count: h.files, context: 'held', defaultValue_one: '{{count}} file' }),
                    ].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <span className="inline-flex min-h-6 items-center rounded-pill bg-warn/10 px-2.5 py-0.5 text-xs font-bold text-warn">{t('Held by {{what}}', { what: h.heldBy })}</span>
              </div>
              {h.title && <div className="mt-3 text-[15px] font-semibold"><Marked text={h.title} hit={h.hit} /></div>}
              <div className="mt-3 whitespace-pre-wrap break-words rounded-xl border border-line bg-panel px-3.5 py-2.5 text-[15px] leading-relaxed"><Marked text={h.content || t('(no text)')} hit={h.hit} /></div>
              {/* Its pictures' alt text (0.9.18): read by the filters, and posted with it */}
              {h.alts?.map((alt, i) => <div key={i} className="mt-2 flex items-start gap-2 text-[14px] leading-relaxed"><span className="mt-0.5 inline-flex h-5 shrink-0 items-center rounded-[5px] bg-ink px-1.5 text-[11px] font-extrabold tracking-[.06em] text-paper">{t('ALT')}</span><span className="min-w-0 break-words"><Marked text={alt} hit={h.hit} /></span></div>)}
              {!h.hit && h.word && <p className="mt-1.5 text-[13px] text-muted"><Trans t={t}>Caught as <code className="font-mono">{{ word: h.word }}</code>, through a dressed-up spelling.</Trans></p>}
              <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
                <button type="button" disabled={busy === h.id} onClick={() => void post(h)} className="inline-flex h-11 flex-1 items-center justify-center rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:bg-accent-dark disabled:opacity-50 md:h-10 md:flex-none">{t('Post it')}</button>
                <button type="button" disabled={busy === h.id} onClick={() => setRefusing(h)} className="inline-flex h-11 flex-1 items-center justify-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:opacity-50 md:h-10 md:flex-none">{t('Don’t post it…')}</button>
                <Link to={`/channels/${serverId}/${h.channelId}`} className="hidden h-10 items-center rounded-pill px-3 text-sm font-semibold text-accent no-underline hover:bg-hover md:inline-flex">{t('Open {{channel}}', { channel: `#${h.channelName}` })}</Link>
                <span className="w-full text-[13px] text-muted md:ml-auto md:w-auto">{t('Waiting since {{since}} · dropped {{drops}} if nobody answers', { since: timeAgo(h.createdAt), drops: timeAgo(h.dropsAt) })}</span>
              </div>
            </section>
          </li>
        ))}
      </ul>
      {held.length > 0 && <p className="mt-4 max-w-[720px] text-[13px] leading-normal text-muted">{t('Anyone with Manage messages in a channel answers what is held there, and whoever answers first settles it. A message nobody answers in three days is dropped, and its sender is told.')}</p>}
      {refusing && <RefuseDialog serverId={serverId} serverName={serverName} held={refusing} onClose={() => { setRefusing(null); void load() }} />}
    </>
  )
}

function RefuseDialog({ serverId, held, onClose }: { serverId: string; serverName: string; held: HeldView; onClose: () => void }) {
  const { t } = useTranslation()
  const canTimeOut = useCan(serverId, Permissions.TIMEOUT_MEMBERS)
  const [note, setNote] = useState('')
  const [timeout, setTimeoutOn] = useState(false)
  const [minutes, setMinutes] = useState(10)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const name = held.author.name
  const refuse = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/servers/${serverId}/held/${held.id}/refuse`, { ...(note.trim() && { note: note.trim() }), ...(timeout && { timeoutMinutes: minutes }) })
      onClose()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    }
  }
  return (
    <Modal title={t('Don’t post {{name}}’s message', { name })} onClose={onClose} width={540}>
      <form onSubmit={refuse}>
        <p className="text-[15px] leading-normal text-muted">{t('It’s removed, and {{name}} is told it wasn’t posted, with the text so it isn’t lost. {{name}} doesn’t see who decided.', { name })}</p>
        <label htmlFor="refuse-note" className={`${labelClass} mt-4`}>{t('A note for {{name}} (optional)', { name })}</label>
        <Textarea id="refuse-note" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        {canTimeOut && (
          <div className="mt-4 flex flex-wrap items-center gap-2.5 text-[15px]">
            <CheckboxInput id="refuse-timeout" checked={timeout} onChange={(e) => setTimeoutOn(e.target.checked)} />
            <label htmlFor="refuse-timeout" className="flex-1 cursor-pointer">{t('Also time {{name}} out', { name })}</label>
            <Select<number> label={t('How long the timeout is')} value={minutes} disabled={!timeout} onChange={(m) => setMinutes(m)} options={TIMEOUT_MINUTES.map((m) => ({ value: m, label: spanText(m) }))} />
          </div>
        )}
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" disabled={busy} className={dangerButton}>{busy ? t('Working…') : t('Don’t post it')}</button>
        </div>
      </form>
    </Modal>
  )
}

const chip = 'inline-flex min-h-6 items-center rounded-pill px-2.5 py-0.5 text-xs font-bold'

/**
 * Members who may belong to someone banned here (0.9.18, part four), at the top of the Held tab, for whoever holds Ban
 * members. A strong match is held (no posting, listening only in calls) until Ban or Let in; a weak one (a network
 * address alone, which a household or a phone carrier shares) only flags, with Ban or Dismiss. Nothing says which
 * signal matched, only how strong the match is.
 */
function HeldMembers({ serverId, serverName, matches, onAnswered }: { serverId: string; serverName: string; matches: BanMatchView[]; onAnswered: () => Promise<void> }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [banning, setBanning] = useState<BanMatchView | null>(null)
  const letIn = async (m: BanMatchView) => {
    setBusy(m.id)
    setError('')
    try { await api.post(`/api/servers/${serverId}/ban-matches/${m.id}/let-in`) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work.')) } finally { setBusy(null); await onAnswered() }
  }
  return (
    <div className="mb-2">
      <h2 className="mb-3 max-w-[720px] text-[15px] font-semibold">{t('Members')}</h2>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <ul className="max-w-[720px] space-y-3.5">
        {matches.map((m) => {
          const strong = m.strength === 'strong'
          const ban = m.ban
          // Let in lifts the ban for them (0.10.0 F9): disabled, the reason its title and the card's last line, when the ban
          // was made by someone at or above your rank
          const blocked = m.canChange === false
          const why = blocked ? m.cantChange ?? t('Only for bans made by someone whose highest role is below yours.') : undefined
          const whyId = `match-why-${m.id}`
          return (
            <li key={m.id}>
              <section aria-label={t('{{name}}: may belong to someone banned here', { name: m.member.name })} className="rounded-14 border border-line bg-surface px-5 py-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Avatar id={m.member.id} name={m.member.name} image={m.member.image} size={36} />
                  <div className="min-w-[180px] flex-1">
                    <div className="text-[15px] font-semibold">{m.member.name}</div>
                    <div className="text-[13px] text-muted">{t('Joined {{joined}} · account made {{made}}', { joined: timeAgo(m.member.joinedAt), made: timeAgo(m.member.accountCreatedAt) })}</div>
                  </div>
                  <span className={`${chip} ${strong ? 'bg-warn/10 text-warn' : 'bg-hover text-ink-soft'}`}>{strong ? t('Held · strong match') : t('Flagged · weak match')}</span>
                </div>
                <p className="mt-3 text-[15px] font-semibold">{t('This account may belong to someone banned here')}</p>
                <div className="mt-2 flex items-start gap-3 rounded-xl border border-line bg-panel px-3.5 py-2.5">
                  <Avatar id={ban.user.id ?? m.id} name={ban.user.name} image={ban.user.image} size={28} />
                  <div className="min-w-0 flex-1 text-[14px] leading-normal">
                    <BannedLine ban={ban} />
                    <span className="block break-words text-muted">{ban.reason ? `“${reasonWords(ban.reason)}”` : t('No reason given')}</span>
                  </div>
                </div>
                <p className="mt-2.5 text-[13px] leading-normal text-muted">
                  {strong
                    ? t('Until you answer, {{name}} can read but not post, and only listens in calls. They’re told a moderator looks at their account first, not why. A shared or family computer can match too.', { name: m.member.name })
                    : t('Only a network address matched, which a household, a phone carrier or a VPN can share, so {{name}} isn’t held.', { name: m.member.name })}
                </p>
                <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
                  <button type="button" disabled={busy === m.id} onClick={() => setBanning(m)} className="inline-flex h-11 flex-1 items-center justify-center rounded-pill border border-danger-line px-4 text-sm font-semibold text-danger-ink hover:bg-danger-soft disabled:opacity-50 md:h-10 md:flex-none">{t('Ban…')}</button>
                  <button type="button" disabled={busy === m.id || blocked} title={why} aria-describedby={blocked ? whyId : undefined} onClick={() => void letIn(m)}
                    className={`inline-flex h-11 flex-1 items-center justify-center rounded-pill px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 md:h-10 md:flex-none ${strong ? 'bg-accent text-on-accent hover:bg-accent-dark disabled:hover:bg-accent' : 'border border-edge hover:bg-hover disabled:hover:bg-transparent'}`}>{strong ? t('Let in') : t('Dismiss')}</button>
                  <span className="w-full text-[13px] text-muted md:ml-auto md:w-auto">{strong ? t('Held {{when}}', { when: timeAgo(m.createdAt) }) : t('Flagged {{when}}', { when: timeAgo(m.createdAt) })}</span>
                </div>
                {blocked && <p id={whyId} className="mt-2 text-[13px] leading-normal text-muted">{why}</p>}
              </section>
            </li>
          )
        })}
      </ul>
      <p className="mt-4 max-w-[720px] text-[13px] leading-normal text-muted">{t('Anyone with Ban members answers these, and whoever answers first settles it. Let in is for this ban only: they aren’t held for it again. Lifting the ban lets them in too.')}</p>
      {banning && <BanDialog serverId={serverId} serverName={serverName} member={{ id: banning.member.id, name: banning.member.name }} onClose={() => { setBanning(null); void onAnswered() }} />}
    </div>
  )
}

/** "Kit (a deleted account), banned 2 days ago by Mara, until Mar 4": whom a held member may be, one sentence for each of what's known */
function BannedLine({ ban }: { ban: BanMatchView['ban'] }) {
  const { t } = useTranslation()
  const deleted = ban.deleted ? ` ${t('(a deleted account)')}` : ''
  const ago = timeAgo(ban.createdAt)
  if (ban.bannedBy && ban.expiresAt) return <Trans t={t}><span className="font-semibold">{{ name: ban.user.name }}</span><span className="text-muted">{{ deleted }}</span>, banned {{ when: ago }} by {{ by: ban.bannedBy.name }}, until {{ until: when(ban.expiresAt) }}</Trans>
  if (ban.bannedBy) return <Trans t={t}><span className="font-semibold">{{ name: ban.user.name }}</span><span className="text-muted">{{ deleted }}</span>, banned {{ when: ago }} by {{ by: ban.bannedBy.name }}</Trans>
  if (ban.expiresAt) return <Trans t={t}><span className="font-semibold">{{ name: ban.user.name }}</span><span className="text-muted">{{ deleted }}</span>, banned {{ when: ago }}, until {{ until: when(ban.expiresAt) }}</Trans>
  return <Trans t={t}><span className="font-semibold">{{ name: ban.user.name }}</span><span className="text-muted">{{ deleted }}</span>, banned {{ when: ago }}</Trans>
}
