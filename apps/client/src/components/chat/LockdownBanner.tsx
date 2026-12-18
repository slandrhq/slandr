import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import i18n, { type TFunction } from 'i18next'
import { BoneLines, BoneRows, Bones } from '../ui/Bones'
import { Permissions, type RaidAlert, type RaidJoiner, type RaidVoicePerson } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { useBannerRoom } from '../../lib/bannerRoom'
import { timeAgo, useMinute } from '../../lib/time'
import { useCan } from '../../stores/serverStore'
import { useSafetyStore, type Lockdown } from '../../stores/safetyStore'
import { Avatar } from '../ui/Avatar'
import { Modal, dangerButton, primaryButton, reachPill, reachPillEdged, secondaryButton } from '../ui/Modal'
import { clockTime } from '../../lib/clock'
import { RAID_BAN_REASON } from '../../lib/storedWords'

type Safety = { lockedDownAt: string | null; lockedDownBy: string | null; lockedDownUntil: string | null; raidAlert: RaidAlert | null }
const toLockdown = (s: Safety): Lockdown => ({ at: s.lockedDownAt, by: s.lockedDownBy, until: s.lockedDownUntil, raid: s.raidAlert })
const clock = clockTime

/**
 * For moderators, above every channel: a lockdown (4.10) that is on, with
 * the way to lift it, and (0.9.12) a raid that was spotted: a burst of
 * joins, who they were, and locking down if the server didn't by itself.
 */
export function LockdownBanner({ serverId, serverName }: { serverId: string; serverName: string }) {
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const { t } = useTranslation()
  const kicks = useCan(serverId, Permissions.KICK_MEMBERS)
  const bans = useCan(serverId, Permissions.BAN_MEMBERS)
  const manages = useCan(serverId, Permissions.MANAGE_SERVER)
  const moderator = kicks || bans || manages
  // Voice in a raid's answer (0.9.18, part seven): muting everyone who joined in the last hour takes Mute members
  const mutes = useCan(serverId, Permissions.MUTE_MEMBERS)
  const [muting, setMuting] = useState(false)
  const lockdown = useSafetyStore((s) => s.lockdowns[serverId])
  const load = useSafetyStore((s) => s.loadLockdown)
  const set = useSafetyStore((s) => s.setLockdown)
  const [looking, setLooking] = useState(false)
  useEffect(() => { if (moderator && !lockdown) void load(serverId) }, [moderator, lockdown, serverId, load])
  // It takes a row above the channel and gives it back: what is being read under it stays where it is (lib/bannerRoom)
  const room = useBannerRoom<HTMLDivElement>(moderator && !!(lockdown?.at || lockdown?.raid), !!lockdown)
  if (!moderator || (!lockdown?.at && !lockdown?.raid)) return null
  const change = async (body: Record<string, unknown>) => {
    const res = await api.patch<Safety>(`/api/servers/${serverId}/safety`, body).catch(() => null)
    if (res) set(serverId, toLockdown(res))
  }
  const raid = lockdown.raid
  const button = 'inline-flex h-9 items-center rounded-pill border border-danger-line bg-surface px-3.5 text-sm font-semibold text-ink hover:bg-hover'
  return (
    <>
      <div ref={room.ref} {...room.arrives} role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-danger-line bg-danger-soft px-4 py-2.5 text-sm text-danger-ink animate-banner md:px-6">
        {raid
          ? <svg className="shrink-0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l9 16H3zM12 10v4M12 17h.01" /></svg>
          : <svg className="shrink-0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="4" y="11" width="16" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>}
        <span className="min-w-[220px] flex-1 leading-normal">
          {raid ? (
            <>
              {/* Each sentence whole (0.9.20), side by side as before */}
              <strong>{raid.seconds === 60
                ? t('{{count}} people joined {{server}} within a minute, {{time}}.', { count: raid.count, server: serverName, time: timeAgo(raid.at) })
                : t('{{people}} people joined {{server}} within {{seconds}} seconds, {{time}}.', { people: raid.count, seconds: raid.seconds, server: serverName, time: timeAgo(raid.at) })}</strong>{' '}
              {raid.voiceMute
                ? `${raid.voiceMute.by
                  ? raid.voiceMute.count === 1
                    ? t('{{name}} muted the one who joined in the last hour, in voice.', { name: raid.voiceMute.by })
                    : t('{{name}} muted the {{count}} who joined in the last hour, in voice.', { name: raid.voiceMute.by, count: raid.voiceMute.count })
                  : raid.voiceMute.count === 1
                    ? t('A moderator muted the one who joined in the last hour, in voice.')
                    : t('A moderator muted the {{count}} who joined in the last hour, in voice.', { count: raid.voiceMute.count })} `
                : ''}
              {lockdown.at
                ? lockdown.by
                  ? lockdown.until
                    ? t('{{name}} locked it down: invites and new joins are paused until {{time}}.', { name: lockdown.by, time: clock(lockdown.until) })
                    : t('{{name}} locked it down: invites and new joins are paused.', { name: lockdown.by })
                  : lockdown.until
                    ? t('It locked down by itself: invites and new joins are paused until {{time}}.', { time: clock(lockdown.until) })
                    : t('It locked down by itself: invites and new joins are paused.')
                : raid.voiceMute ? t('Invites still work.') : t('That looks like a raid. Invites still work.')}
              {!raid.voiceMute && !!raid.inVoice && ` ${t('{{count}} of them are in voice now.', { count: raid.inVoice, defaultValue_one: '{{count}} of them is in voice now.' })}`}
            </>
          ) : (
            <><strong>{t('{{server}} is locked down.', { server: serverName })}</strong> {lockdown.until ? t('Invites and new joins are paused until {{time}}.', { time: clock(lockdown.until) }) : t('Invites and new joins are paused.')}{lockdown.by ? ` ${t('{{name}} turned it on {{time}}.', { name: lockdown.by, time: timeAgo(lockdown.at!) })}` : ''}</>
          )}
        </span>
        {raid && <button type="button" onClick={() => setLooking(true)} className={button}>{t('See who joined')}</button>}
        {raid && mutes && (raid.voiceMute
          ? <button type="button" onClick={() => void api.delete(`/api/servers/${serverId}/safety/raid/voice`).catch(() => {})} className={`${button} ${reachPillEdged}`}>{t('Unmute them')}</button>
          : !!raid.inVoice && <button type="button" onClick={() => setMuting(true)} className={`${button} ${reachPillEdged} border-danger shadow-[inset_0_0_0_1px_rgb(var(--danger))]`}>{t('Mute everyone who joined in the last hour')}</button>)}
        {raid && !lockdown.at && <button type="button" onClick={() => void change({ raidAlert: false })} className={`${button} ${reachPillEdged}`}>{t('Not a raid')}</button>}
        {lockdown.at
          ? <button type="button" onClick={() => void change({ lockdown: false })} className={`${button} ${reachPillEdged}`}>{t('Lift lockdown')}</button>
          : <button type="button" onClick={() => void change({ lockdown: true })} className={`${reachPill} inline-flex h-9 items-center rounded-pill bg-danger px-3.5 text-sm font-semibold text-on-danger hover:opacity-90`}>{t('Lock down')}</button>}
      </div>
      {looking && <RaidDialog serverId={serverId} serverName={serverName} canKick={kicks} canBan={bans} onClose={() => setLooking(false)} />}
      {muting && <RaidMuteDialog serverId={serverId} serverName={serverName} onClose={() => setMuting(false)} />}
    </>
  )
}

// Where each of them is in voice, a whole phrase with the channel (0.9.20)
const raidVoice = (t: TFunction, state: string | null | undefined, channel: string) =>
  state === 'talking' ? t('talking in {{channel}}', { channel })
    : state === 'line' ? t('in line in {{channel}}', { channel })
      : state === 'listening' ? t('listening in {{channel}}', { channel })
        : state === 'muted' ? t('muted already in {{channel}}', { channel })
          : t('present in {{channel}}', { channel })

/**
 * Mute everyone who joined in the last hour (0.9.18, part seven; board 18.66-2): asked first, naming who. A server
 * mute, as a moderator's, in every voice channel; while the alert is up, more of them coming into voice are muted as
 * they join. One entry in the audit log; Unmute them on the alert undoes it.
 */
function RaidMuteDialog({ serverId, serverName, onClose }: { serverId: string; serverName: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [people, setPeople] = useState<RaidVoicePerson[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api.get<{ people: RaidVoicePerson[] }>(`/api/servers/${serverId}/safety/raid/voice`).then((r) => setPeople(r.people)).catch((err) => setError(err instanceof ApiError ? err.message : i18n.t('Couldn’t load who is in voice.')))
  }, [serverId])
  const muting = (people ?? []).filter((p) => p.state !== 'muted')
  const since = clock(new Date(Date.now() - 60 * 60 * 1000).toISOString())
  const mute = async () => {
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/servers/${serverId}/safety/raid/voice`)
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
      setBusy(false)
    }
  }
  return (
    <Modal title={t('Mute everyone who joined in the last hour?')} onClose={onClose} width={600}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!people && !error && <Bones label={t('Loading who is in voice')}><BoneRows picture={30} row="min-h-[48px] items-center gap-x-3 border-t border-line py-1.5" /></Bones>}
      {people && (
        <>
          <p className="text-[15px] leading-normal text-muted">
            {t('{{count}} people who joined {{server}} since {{time}} are in voice now. They’re muted for everyone, in every voice channel of {{server}}, as a moderator mutes, until a moderator unmutes them. While the alert is up, anyone else who joined in that hour is muted as they come into voice.', {
              count: muting.length, server: serverName, time: since,
              defaultValue_one: '{{count}} person who joined {{server}} since {{time}} is in voice now. They’re muted for everyone, in every voice channel of {{server}}, as a moderator mutes, until a moderator unmutes them. While the alert is up, anyone else who joined in that hour is muted as they come into voice.',
            })}
          </p>
          <ul className="mt-3">
            {people.map((p) => (
              <li key={p.id} className="flex min-h-[48px] items-center gap-3 border-t border-line py-1.5">
                <Avatar id={p.id} name={p.name} image={p.image} size={30} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold">{p.name}</div>
                  <div className="text-[13px] text-muted">{[t('Joined {{time}}', { time: clock(p.joinedAt) }), raidVoice(t, p.state, p.channelName)].join(' · ')}</div>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <span className="min-w-[200px] flex-1 text-[13px] text-muted">{t('Their messages and membership aren’t touched. Remove or ban from See who joined.')}</span>
            <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
            <button type="button" disabled={busy || !muting.length} onClick={() => void mute()} className={dangerButton}>{t('Mute {{count}} people', { count: muting.length, defaultValue_one: 'Mute {{count}} person' })}</button>
          </div>
        </>
      )}
    </Modal>
  )
}

interface RaidView {
  joiners: (RaidJoiner & { invite: string | null })[]
  invites: { id: string; code: string; useCount: number; maxUses: number | null; createdAt: string; createdBy: string; joined: number; vanity: boolean; publicJoin: boolean }[]
}

/** Who joined in the burst, and the invites they came in by. One person at a time from here. */
function RaidDialog({ serverId, serverName, canKick, canBan, onClose }: { serverId: string; serverName: string; canKick: boolean; canBan: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const [view, setView] = useState<RaidView | null>(null)
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [gone, setGone] = useState<Record<string, 'kicked' | 'banned'>>({})
  const [revoked, setRevoked] = useState<string[]>([])
  const canInvite = useCan(serverId, Permissions.MANAGE_SERVER)
  useEffect(() => {
    api.get<RaidView>(`/api/servers/${serverId}/safety/raid`).then(setView).catch((err) => setError(err instanceof ApiError ? err.message : i18n.t('Couldn’t load who joined.')))
  }, [serverId])

  const act = async (j: RaidJoiner, what: 'kicked' | 'banned') => {
    setBusy(j.id)
    setError('')
    try {
      if (what === 'kicked') await api.delete(`/api/servers/${serverId}/members/${j.id}`)
      else await api.put(`/api/servers/${serverId}/bans/${j.id}`, { reason: RAID_BAN_REASON })
      setGone((g) => ({ ...g, [j.id]: what }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t work.'))
    } finally {
      setBusy(null)
    }
  }
  const revoke = async (id: string) => {
    try { await api.delete(`/api/servers/${serverId}/invites/${id}`); setRevoked((r) => [...r, id]) } catch (err) { setError(err instanceof ApiError ? err.message : t('Couldn’t revoke that invite.')) }
  }
  const shown = all ? view?.joiners ?? [] : (view?.joiners ?? []).slice(0, 8)
  // Revoke, Remove and Ban act at once: each takes a tap in 44 px on a phone (0.9.13)
  const pill = `${reachPillEdged} inline-flex h-9 items-center justify-center rounded-pill border px-3.5 text-sm font-semibold disabled:opacity-50`
  return (
    <Modal title={t('Who joined')} onClose={onClose} width={680}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!view && !error && <Bones label={t('Loading who joined')}><BoneLines lines={1} className="mb-3 py-1" /><BoneRows picture={36} row="min-h-[56px] items-center gap-x-3 border-t border-line py-2" /></Bones>}
      {view && (
        <>
          <p className="text-[15px] leading-normal text-muted">
            {view.invites.length === 1 && view.invites[0].joined === view.joiners.length
              ? t('{{count}} people joined {{server}} in the burst, all through one invite.', { count: view.joiners.length, server: serverName, defaultValue_one: '{{count}} person joined {{server}} in the burst, all through one invite.' })
              : view.invites.length === 1
                ? t('{{count}} people joined {{server}} in the burst, through one invite and other ways in.', { count: view.joiners.length, server: serverName, defaultValue_one: '{{count}} person joined {{server}} in the burst, through one invite and other ways in.' })
                : view.invites.length
                  ? t('{{count}} people joined {{server}} in the burst, through {{invites}} invites and other ways in.', { count: view.joiners.length, invites: view.invites.length, server: serverName, defaultValue_one: '{{count}} person joined {{server}} in the burst, through {{invites}} invites and other ways in.' })
                  : t('{{count}} people joined {{server}} in the burst.', { count: view.joiners.length, server: serverName, defaultValue_one: '{{count}} person joined {{server}} in the burst.' })}
          </p>
          {view.invites.map((i) => (
            <div key={i.id} className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-panel px-3.5 py-3">
              <div className="min-w-[200px] flex-1">
                <div className="break-all font-mono text-sm">{window.location.host}/i/{i.code}</div>
                <div className="text-[13px] text-muted">{i.publicJoin ? t('{{server}}’s public door', { server: serverName }) : i.vanity ? t('{{server}}’s own link', { server: serverName }) : t('Made by {{name}} {{time}}', { name: i.createdBy, time: timeAgo(i.createdAt) })} · {i.maxUses ? t('{{used}} of {{max}} uses', { used: i.useCount, max: i.maxUses }) : t('used {{count}} times', { count: i.useCount })} · {t('{{count}} of these people', { count: i.joined })}</div>
              </div>
              {canInvite && !i.publicJoin && !i.vanity && (revoked.includes(i.id)
                ? <span className="text-sm font-semibold text-muted">{t('Revoked')}</span>
                : <button type="button" onClick={() => void revoke(i.id)} className={`${pill} border-edge hover:bg-hover`}>{t('Revoke this invite')}</button>)}
            </div>
          ))}
          <ul className="mt-2">
            {shown.map((j) => (
              <li key={j.id} className="flex min-h-[56px] flex-wrap items-center gap-x-3 gap-y-2 border-t border-line py-2">
                <Avatar id={j.id} name={j.name} image={j.image} size={36} />
                <div className="min-w-[160px] flex-1">
                  <div className="text-[15px] font-semibold">{j.name}</div>
                  <div className="text-[13px] text-muted">{t('Account made {{time}}', { time: timeAgo(j.accountCreatedAt) })}{j.otherServers ? ` · ${t('in {{count}} other servers here', { count: j.otherServers, defaultValue_one: 'in {{count}} other server here' })}` : ''}</div>
                </div>
                {gone[j.id]
                  ? <span className="text-sm font-semibold text-muted">{gone[j.id] === 'kicked' ? t('Removed') : t('Banned')}</span>
                  : <>
                      {canKick && <button type="button" disabled={busy === j.id} aria-label={t('Remove {{name}}', { name: j.name })} onClick={() => void act(j, 'kicked')} className={`${pill} border-edge hover:bg-hover`}>{t('Remove')}</button>}
                      {canBan && <button type="button" disabled={busy === j.id} aria-label={t('Ban {{name}}', { name: j.name })} onClick={() => void act(j, 'banned')} className={`${pill} border-danger-line text-danger-ink hover:bg-danger-soft`}>{t('Ban')}</button>}
                    </>}
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <span className="flex-1 text-[13px] text-muted">{shown.length < view.joiners.length ? t('Showing {{number}} of {{total}}', { number: shown.length, total: view.joiners.length }) : t('Each is removed or banned one at a time. A ban from here is for good; change its length in Server settings → Bans.')}</span>
            {shown.length < view.joiners.length && <button type="button" onClick={() => setAll(true)} className="inline-flex h-11 items-center rounded-pill px-3 text-sm font-semibold text-accent hover:bg-hover md:h-10">{t('Show all')}</button>}
            <button type="button" onClick={onClose} className={primaryButton}>{t('Done')}</button>
          </div>
        </>
      )}
    </Modal>
  )
}
