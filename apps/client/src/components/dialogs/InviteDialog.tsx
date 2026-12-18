import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { InstancePermissions, Permissions, hasPermission, serverGroupInvitesOn, tk } from '@slandr/shared'
import { useInstancePermission } from '../../lib/instanceAccess'

import { type LockValues, type SettingLock } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import type { ServerInvite } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useServerStore } from '../../stores/serverStore'
import { CheckboxInput } from '../ui/Checkbox'
import { Modal, inputClass, labelClass, primaryButton, reachSmallEdged, secondaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { shortDateTime } from '../../lib/clock'
import { monthStartWord } from '../../lib/hosting'
import { inBackground } from '../../lib/api'
import { useHostingStore } from '../../stores/hostingStore'
import { useInstanceStore } from '../../stores/instanceStore'
import type { MyHosting } from '@slandr/shared'

const EXPIRY = [
  { label: tk('Never'), hours: null },
  { label: tk('1 hour'), hours: 1 },
  { label: tk('6 hours'), hours: 6 },
  { label: tk('1 day'), hours: 24 },
  { label: tk('7 days'), hours: 168 },
] as const
const USES = [null, 1, 5, 10, 25, 100] as const
// A group invite's sizes (0.10.0 k4c5, K4C-D2, board B6): always a number of uses, up to the schema's 1,000
const GROUP_SIZES = [25, 50, 100, 250, 500, 1000] as const
// The refusals whose own words the dialog shows (fix round 2, N5): a group invite's and a host invite's. Any other 403
// (Create invites taken away meanwhile, say) has no words of its own and shows the dialog's
const HOST_REFUSALS = ['NO_HOST_INVITES_LEFT', 'ONE_GENERATION', 'HOST_INVITES_OFF', 'HOST_INVITES_ROLE']
const refusalSays = (body: Record<string, unknown>) => {
  const code = typeof body.code === 'string' ? body.code : ''
  return typeof body.message === 'string' && (code.startsWith('GROUP_') || HOST_REFUSALS.includes(code)) ? body.message : null
}

export function InviteDialog({ serverId, serverName, onCreated, onClose }: { serverId: string; serverName: string; onCreated?: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const channels = useServerStore((s) => s.channels[serverId])
  const me = useAuthStore((s) => s.user)
  const allowHost = useInstancePermission(InstancePermissions.HOST_INVITES)
  // Hosts invite Hosts (0.9.20): a Host's own host invites, up to the month's number; asked for as the dialog opens
  const hosting = useHostingStore((s) => s.mine)
  useEffect(() => { inBackground(useHostingStore.getState().loadMine()) }, [])
  const quota = !allowHost && hosting && hosting.invites.why !== 'off' ? hosting.invites : null
  // Group invites (0.10.0 k4c5, K4C-D1, board B11): only someone holding Manage server here, and only while Instance
  // admin → Access lets servers make them (and server invites can create accounts: Access hides the switch otherwise).
  // The server asks it all again, and refuses a bot or a demo account (neither signs in to this page)
  const access = useServerStore((s) => s.access[serverId])
  const groupsAllowed = useInstanceStore((s) => serverGroupInvitesOn(s.info))
  const allowGroup = groupsAllowed && !!access && (access.isOwner || hasPermission(access.permissions, Permissions.MANAGE_SERVER))
  // Whether a newcomer can make an account with the link (Control panel → Access, the public instance info): always
  // while registration is open; while it's invite-only, only if server invites create accounts, and then up to Access's
  // number for each link. Said before the link is made, so nobody sends one that can't do what they meant. (A lockdown
  // or a raid's age gate stops sign-ups for a while; that's the moment's, not the link's.) A host invite makes an
  // account either way (lib/invites.ts's signUpRefused), and its own note says what it does
  const info = useInstanceStore((s) => s.info)
  const instanceName = info?.name ?? t('this instance')
  const keepsAccess = useInstancePermission(InstancePermissions.MANAGE_ACCESS)
  const makesAccounts = !info || info.openRegistration || info.serverInvitesCreateAccounts
  const signUps = info && !info.openRegistration ? info.serverInviteSignUps : null
  const note = !makesAccounts
    ? t('Anyone with this link and an account on {{instance}} can join {{server}}. It can’t make new accounts here: an Admin’s invite can.', { server: serverName, instance: instanceName })
    : signUps !== null
      ? t('Anyone with this link can join {{server}}. Someone new can make an account with it, up to {{count, number}} new accounts with each link.', { server: serverName, count: signUps, defaultValue_one: 'Anyone with this link can join {{server}}. Someone new can make an account with it, up to {{count, number}} new account with each link.' })
      : t('Anyone with this link can join {{server}}. Someone new can make an account with it.', { server: serverName })
  const [mine, setMine] = useState<ServerInvite[] | null>(null)

  // Your own invites to this server, so you can see and revoke them here.
  const loadMine = useCallback(() => {
    api.get<{ invites: ServerInvite[] }>(`/api/servers/${serverId}/invites`)
      .then(({ invites }) => setMine(invites.filter((i) => i.creator.id === me?.id && !i.expired && !i.usedUp)))
      .catch(() => setMine([]))
  }, [serverId, me?.id])
  useEffect(loadMine, [loadMine])

  const revoke = (id: string) =>
    api.delete(`/api/servers/${serverId}/invites/${id}`).then(loadMine).catch(() => {})

  return (
    <InviteLinkDialog
      channels={channels?.map((c) => ({ id: c.id, name: c.name }))}
      allowHost={allowHost}
      hostQuota={quota}
      onCreated={() => { loadMine(); onCreated?.() }}
      title={t('Invite people to {{server}}', { server: serverName })}
      endpoint={`/api/servers/${serverId}/invites`}
      note={note}
      noteBefore
      // (Access is Manage access's: whoever holds it is shown the way there)
      noteMore={!makesAccounts && keepsAccess ? <Link to="/admin/access" onClick={onClose} className="font-semibold text-accent">{t('Control panel → Access')}</Link> : undefined}
      allowGroup={allowGroup}
      // A group link makes no more accounts than any server invite (lib/invites.ts's signUpLimit holds it to Access's
      // number): where that's fewer than the group, the hint and the note say the link's real reach
      groupHint={(count) => signUps !== null && count > signUps
        ? t('Lets people sign up and join {{server}} from one network (a lecture, an office) within the hour, up to {{count, number}} new accounts with each link, the most {{instance}} allows. Without it, one network makes 10 accounts an hour.', { server: serverName, instance: instanceName, count: signUps, defaultValue_one: 'Lets people sign up and join {{server}} from one network (a lecture, an office) within the hour, up to {{count, number}} new account with each link, the most {{instance}} allows. Without it, one network makes 10 accounts an hour.' })
        : t('Lets this many people sign up and join {{server}} from one network (a lecture, an office) within the hour. Without it, one network makes 10 accounts an hour.', { server: serverName })}
      groupNote={(count) => signUps !== null && count > signUps
        ? t('Anyone with this link can join {{server}}. Up to {{count, number}} people can make an account with it, the most {{instance}} allows each link.', { server: serverName, instance: instanceName, count: signUps, defaultValue_one: 'Anyone with this link can join {{server}}. Up to {{count, number}} person can make an account with it, the most {{instance}} allows each link.' })
        : t('Anyone with this link can join {{server}}, and up to {{count, number}} people can sign up with it from one network in an hour.', { server: serverName, count, defaultValue_one: 'Anyone with this link can join {{server}}, and up to {{count, number}} person can sign up with it from one network in an hour.' })}
      hostNote={t('Anyone with this link can join {{server}} and becomes a Host: they can make servers of their own on {{instance}}.', { server: serverName, instance: instanceName })}
      forbidden={t("You don't have permission to invite people here.")}
      onClose={onClose}
    >
      {mine && mine.length > 0 && (
        <section className="mt-6 border-t border-line pt-4" aria-labelledby="your-invites">
          <h3 id="your-invites" className="mb-1 text-xs font-semibold uppercase tracking-[.08em] text-muted">{t('Your invites')}</h3>
          <ul className="max-h-48 overflow-y-auto">
            {mine.map((i) => (
              <li key={i.id} className="flex items-center gap-3 border-b border-line py-2 last:border-0">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{window.location.host}/i/{i.code}</div>
                  <div className="text-xs text-muted">
                    {[
                      i.maxUses === null ? t('{{count}} used', { count: i.useCount }) : t('{{used}} of {{total}} used', { used: i.useCount, total: i.maxUses }),
                      i.expiresAt ? t('expires {{date}}', { date: shortDateTime(i.expiresAt) }) : t('never expires'),
                      i.grantsHost && t('makes a Host'),
                      i.forGroup && t('for a group'),
                    ].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <button onClick={() => void revoke(i.id)} aria-label={t('Revoke invite {{code}}', { code: i.code })}
                  className={`${reachSmallEdged} h-8 shrink-0 rounded-pill border border-edge px-3 text-xs font-medium hover:bg-hover`}>{t('Revoke')}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </InviteLinkDialog>
  )
}

interface LinkDialogProps {
  title: string
  // POST here with { expiresInHours, maxUses } → { invite: { code } }
  endpoint: string
  note: string
  // Say the note under the fields before the link is made too (a server's invite: whether it makes accounts), with
  // noteMore after it there (a link to where that's decided)
  noteBefore?: boolean
  noteMore?: React.ReactNode
  // What the note says once the link made is a host invite (the note's own sentence, whole); without it, the note
  // with a sentence after it
  hostNote?: string
  forbidden: string
  // Server invites: where new members land ("Drop into #channel")
  channels?: { id: string; name: string }[]
  // Make host invites (Admins and the Creator): offer "Let them host servers", with no limit
  allowHost?: boolean
  // A Host while Hosts invite Hosts is on (0.9.20): the box with the month's count, uses locked to one person; used up,
  // the box stays, not tickable; one generation only, a line saying why there's none
  hostQuota?: MyHosting['invites'] | null
  onCreated?: () => void
  children?: React.ReactNode
  onClose: () => void
  // A server's invites lock (0.9.0)
  lock?: SettingLock & { value: LockValues['invites'] }
  // "For a group signing up together" (0.10.0 k4c5): offered, its hint, and the made link's note for that many people
  // (the hint, given as a function, for the group's size as it stands or would be once ticked)
  allowGroup?: boolean
  groupHint?: string | ((count: number) => string)
  groupNote?: (count: number) => string
}

/** Pick expiry and uses, create the invite, show and copy its link. */
export function InviteLinkDialog({ title, endpoint, note, noteBefore, noteMore, hostNote, forbidden, channels, allowHost, hostQuota, onCreated, onClose, children, lock, allowGroup, groupHint, groupNote }: LinkDialogProps) {
  const { t } = useTranslation()
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  // Settings locked by an instance Admin (0.9.0): at most so long, maybe nobody
  const rule = lock?.value
  const choices = EXPIRY.filter((e) => !rule?.maxHours || (e.hours !== null && e.hours <= rule.maxHours))
  const [expiry, setExpiry] = useState(0)
  const [landing, setLanding] = useState('')
  const [host, setHost] = useState(false)
  // Number of uses as the number itself (null: no limit); a group invite's from GROUP_SIZES
  const [uses, setUses] = useState<number | null>(null)
  const [group, setGroup] = useState(false)
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The link made was a host invite (its note says so); a group invite's size, when it was one
  const [made, setMade] = useState(false)
  const [madeGroup, setMadeGroup] = useState<number | null>(null)
  // A Host's host invite is for one person: Number of uses shows it, locked (0.9.20)
  const oneOnly = host && !allowHost
  // (a host invite for one person can't also be for a group: the box goes while that one is ticked)
  const groupShown = !!allowGroup && !oneOnly
  const grouped = group && groupShown
  const sizes: readonly (number | null)[] = grouped ? GROUP_SIZES : USES
  // Ticking picks 100 unless the size chosen is one of the group's; unticking keeps it where it's an ordinary size, and
  // a group-only size (250, 500, 1,000) moves to 100, the largest ordinary one, never to No limit (fix round 2, N4)
  const tickGroup = (on: boolean) => {
    setGroup(on)
    setUses((n) => (on ? ((GROUP_SIZES as readonly (number | null)[]).includes(n) ? n : 100) : ((USES as readonly (number | null)[]).includes(n) ? n : 100)))
    setLink('')
  }
  const quotaLine = hostQuota && (hostQuota.perMonth - hostQuota.used > 0
    ? t('{{used}} of {{total}} host invites used this month · {{left}} left until {{date}}', { used: hostQuota.used, total: hostQuota.perMonth, left: hostQuota.perMonth - hostQuota.used, date: monthStartWord(hostQuota.resetsAt) })
    : t('{{used}} of {{total}} host invites used this month · none left until {{date}}', { used: hostQuota.used, total: hostQuota.perMonth, date: monthStartWord(hostQuota.resetsAt) }))
  // The note once a host invite is made: two sentences side by side
  const madeNote = [hostNote ?? `${note} ${t('Whoever opens it becomes a Host.')}`, !allowHost && t('Revoke it before it’s used and you get the invite back.')].filter(Boolean).join(' ')
  // What the link about to be made will do, with the choices as they stand
  const notePlanned = host ? madeNote : grouped && groupNote && uses !== null ? groupNote(uses) : note
  // The group's size the hint speaks of: the one chosen, or the one ticking would pick (tickGroup's rule)
  const groupSize = uses !== null && (GROUP_SIZES as readonly (number | null)[]).includes(uses) ? uses : 100

  const create = async () => {
    setBusy(true)
    setError('')
    try {
      const { invite } = await api.post<{ invite: { code: string } }>(endpoint, {
        expiresInHours: choices[expiry].hours,
        // A host invite is for one person (0.9.20)
        maxUses: host && !allowHost ? 1 : uses,
        ...(landing && { channelId: landing }),
        ...(host && { grantsHost: true }),
        ...(grouped && { forGroup: true }),
      })
      setLink(`${window.location.origin}/i/${invite.code}`)
      setCopied(false)
      onCreated?.()
      // The month's count, now with this one
      if (host && !allowHost) await useHostingStore.getState().loadMine().catch(() => {})
      setMade(host)
      setMadeGroup(grouped ? uses : null)
    } catch (err) {
      // (a group or host invite refused says why: Access stopped allowing them meanwhile, or the role went; any other 403
      // shows the dialog's own words, never a bare "Forbidden")
      setError(err instanceof ApiError && err.status === 403 ? (refusalSays(err.body) ?? forbidden) : t('Could not create an invite.'))
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      setError(t('Copy failed. Select the link and copy it yourself.'))
    }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="invite-expiry" className={labelClass}>{t('Expires after')}</label>
          <Select id="invite-expiry" variant="field" label={t('Expires after')} value={expiry} onChange={(i) => { setExpiry(i); setLink('') }}
            options={choices.map((o, i) => ({ value: i, label: t(o.label) }))} />
        </div>
        <div>
          <label htmlFor="invite-uses" className={labelClass}>{t('Number of uses')}</label>
          {oneOnly ? (
            <div id="invite-uses" aria-disabled="true" className="flex h-12 items-center justify-between gap-2 rounded-10 border border-edge bg-sidebar px-4 text-[15px] text-muted">
              {t('{{count}} people', { count: 1, defaultValue_one: '{{count}} person' })}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label={t('Locked: a host invite is for one person')}><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
            </div>
          ) : (
            <Select id="invite-uses" variant="field" label={t('Number of uses')} value={sizes.indexOf(uses) < 0 ? 0 : sizes.indexOf(uses)} onChange={(i) => { setUses(sizes[i] ?? null); setLink('') }}
              options={sizes.map((n, i) => ({ value: i, label: n === null ? t('No limit') : t('{{count, number}} people', { count: n, defaultValue_one: '{{count, number}} person' }) }))} />
          )}
        </div>
      </div>
      {channels && channels.length > 0 && (
        <div className="mt-3">
          <label htmlFor="invite-landing" className={labelClass}>{t('Drop into')}</label>
          <Select id="invite-landing" variant="field" label={t('Drop into')} value={landing} onChange={(channel) => { setLanding(channel); setLink('') }}
            options={[{ value: '', label: t('The first channel') }, ...channels.map((c) => ({ value: c.id, label: `#${c.name}` }))]} />
        </div>
      )}

      {groupShown && (
        <label className={`mt-4 flex cursor-pointer items-start gap-3 rounded-10 border bg-surface p-3 ${grouped ? 'border-accent' : 'border-line'}`}>
          <CheckboxInput className="mt-0.5" checked={grouped} aria-describedby="for-group-hint" onChange={(e) => tickGroup(e.target.checked)} />
          <span>
            <span className="block text-[15px] font-semibold">{t('For a group signing up together')}</span>
            <span id="for-group-hint" className="block text-[13px] leading-snug text-muted">{typeof groupHint === 'function' ? groupHint(groupSize) : groupHint}</span>
          </span>
        </label>
      )}
      {(allowHost || (hostQuota && hostQuota.why !== 'generation')) && (
        <label className={`${groupShown ? 'mt-3' : 'mt-4'} flex items-start gap-3 rounded-10 border bg-surface p-3 ${host ? 'border-accent' : 'border-line'} ${hostQuota && !hostQuota.allowed && !host ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
          <CheckboxInput className="mt-0.5" checked={host} disabled={!!hostQuota && !hostQuota.allowed && !host} onChange={(e) => { setHost(e.target.checked); setLink(''); setMade(false) }} />
          <span>
            <span className="block text-[15px] font-semibold">{t('Let them host servers')}</span>
            {hostQuota && !hostQuota.allowed && !host
              ? <span className="block text-[13px] text-muted">{t('You’ve made your {{count}} host invites this month. More from {{date}}.', { count: hostQuota.perMonth, date: monthStartWord(hostQuota.resetsAt), defaultValue_one: 'You’ve made your {{count}} host invite this month. More from {{date}}.' })}</span>
              : <span className="block text-[13px] leading-snug text-muted">{[t('Whoever opens this link becomes a Host and can make servers of their own on {{instance}}, whether they make a new account or already have one.', { instance: instanceName }), !allowHost && t('It’s for one person.')].filter(Boolean).join(' ')}</span>}
            {quotaLine && (hostQuota!.allowed || host) && <span className="mt-1.5 block text-[13px] font-semibold text-ink-soft">{quotaLine}</span>}
          </span>
        </label>
      )}
      {hostQuota?.why === 'generation' && (
        <p className="mt-4 flex gap-2 text-[13px] leading-snug text-muted">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="mt-px shrink-0"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8v.01" /></svg>
          <span>{t('On {{instance}}, a Host made by another Host’s invite can’t make host invites. Ask an Admin if you need one.', { instance: instanceName })}</span>
        </p>
      )}

      {link ? (
        <div className="mt-5">
          <label htmlFor="invite-link-out" className={labelClass}>{t('Invite link')}</label>
          <div className="flex gap-2">
            <input id="invite-link-out" className={inputClass} value={link} readOnly onFocus={(e) => e.currentTarget.select()} />
            <button className={primaryButton} onClick={copy}>{copied ? t('Copied') : t('Copy')}</button>
          </div>
          <p role="status" className="mt-2 text-sm text-muted">{made ? madeNote : madeGroup !== null && groupNote ? groupNote(madeGroup) : note}</p>
        </div>
      ) : (
        <>
          {noteBefore && <p id="invite-note" className="mt-4 text-sm leading-snug text-muted">{notePlanned}{noteMore && notePlanned === note && <> {noteMore}</>}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
            <button className={primaryButton} onClick={create} disabled={busy} aria-describedby={noteBefore ? 'invite-note' : undefined}>{t('Create link')}</button>
          </div>
        </>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {children}
    </Modal>
  )
}
