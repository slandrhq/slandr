import { useCallback, useEffect, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { api, ApiError } from '../../lib/api'
import { timeAgo, useMinute } from '../../lib/time'
import { Avatar } from '../../components/ui/Avatar'
import { BanLengthDialog } from '../../components/dialogs/ModerationDialogs'
import { KeepBanDialog, dueNow, keptLine, late, lateNote, reviewChip, reviewLine } from '../../components/dialogs/KeepBanDialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { BoneRows, Bones, useSettle } from '../../components/ui/Bones'
import { PageHeader } from '../../components/layout/SettingsPage'
import { longDateTime, shortDateYear } from '../../lib/clock'
import type { BanChange, BanReview, KeptBanView } from '@slandr/shared'
import { reasonWords } from '../../lib/storedWords'
import { useModQueueStore } from '../../stores/homeStore'
import { showUndo } from '../../components/badges/UndoToast'

interface Ban extends BanReview, BanChange {
  user: { id: string; name: string; image: string | null }
  reason: string | null
  createdAt: string
  // A ban with a length (0.9.12): when it ends by itself
  expiresAt: string | null
  bannedBy: { id: string; name: string } | null
}

// One row of the list, a living account's ban or a deleted one's, as the page draws them
interface Row {
  key: string
  name: string
  avatar: ReactNode
  deleted: boolean
  ban: BanReview & BanChange & { reason: string | null; createdAt: string; expiresAt: string | null; bannedBy: { id: string; name: string } | null; deletedAt?: string }
  live?: Ban
  kept?: KeptBanView & BanChange
}

const pill = 'h-11 flex-1 rounded-pill border border-edge px-3.5 text-[13px] font-medium hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent md:h-9 md:flex-none'

/**
 * Who's banned from this server, why and by whom; lifting a ban lets them rejoin with an invite. A ban for good comes
 * up for review a year after it was made or last kept (0.9.21, board 21.2): those lead the page, with Keep… and Lift.
 */
export function ServerBansPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  // "3 minutes ago" stays true while this is open (0.9.18, lib/time)
  useMinute()
  const [bans, setBans] = useState<Ban[] | null>(null)
  // Bans whose account was deleted while they held (0.9.18, part four): kept, by the name it had, until they end
  const [deleted, setDeleted] = useState<(KeptBanView & BanChange)[]>([])
  const [error, setError] = useState('')
  const [changing, setChanging] = useState<Ban | null>(null)
  const [keeping, setKeeping] = useState<Row | null>(null)
  const settling = useSettle(!!bans)

  const load = useCallback(() => {
    api.get<{ bans: Ban[]; deleted?: (KeptBanView & BanChange)[] }>(`/api/servers/${serverId}/bans`)
      .then(({ bans, deleted }) => { setBans(bans); setDeleted(deleted ?? []) })
      .catch(() => setError(t('Could not load bans.')))
    // The count beside Bans in the navigation, and the moderators' card, follow (bans to review)
    void useModQueueStore.getState().load(serverId).catch(() => {})
  }, [serverId, t])
  useEffect(load, [load])

  const lift = async (row: Row) => {
    setError('')
    try {
      if (row.live) {
        await api.delete(`/api/servers/${serverId}/bans/${row.live.user.id}`)
        setBans((list) => list?.filter((b) => b.user.id !== row.live!.user.id) ?? null)
      } else if (row.kept) {
        await api.delete(`/api/servers/${serverId}/kept-bans/${row.kept.id}`)
        setDeleted((list) => list.filter((b) => b.id !== row.kept!.id))
      }
      void useModQueueStore.getState().load(serverId).catch(() => {})
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not lift that ban.'))
      load()
    }
  }
  const total = bans ? bans.length + deleted.length : null

  const rows: Row[] = [
    ...(bans ?? []).map((b) => ({ key: b.user.id, name: b.user.name, avatar: <Avatar id={b.user.id} name={b.user.name} image={b.user.image} size={40} />, deleted: false, ban: b, live: b })),
    ...deleted.map((b) => ({ key: b.id, name: b.name, avatar: <Avatar id={b.id} name={b.name} image={null} size={40} />, deleted: true, ban: b, kept: b })),
  ]
  const due = rows.filter((r) => !r.ban.expiresAt && dueNow(r.ban)).sort((a, b) => Date.parse(a.ban.reviewDueAt!) - Date.parse(b.ban.reviewDueAt!))
  const rest = rows.filter((r) => !due.includes(r))

  const item = (r: Row) => {
    const b = r.ban
    const up = !b.expiresAt && dueNow(b)
    const chip = up ? reviewChip(b) : null
    const kept = keptLine(b)
    // Above you (0.10.0 F9): Change length and Lift stay, disabled, the reason their title and the row's last line
    const blocked = b.canChange === false
    const why = blocked ? b.cantChange ?? t('Only for bans made by someone whose highest role is below yours.') : undefined
    const whyId = `ban-why-${r.key}`
    return (
      <li key={r.key} className="flex min-h-[72px] flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line py-3">
        {r.avatar}
        <div className="min-w-[200px] flex-1">
          <div className="truncate text-[15px] font-semibold">{r.name}{r.deleted && <span className="font-normal text-muted"> · {t('a deleted account')}</span>}</div>
          <div className="text-[13px] text-muted">
            {b.reason ? <span className="text-ink">{t('“{{reason}}”', { reason: reasonWords(b.reason) })}</span> : t('No reason given')}
            {' · '}{b.bannedBy ? t('banned {{when}} by {{name}}', { when: timeAgo(b.createdAt), name: b.bannedBy.name }) : t('banned {{when}}', { when: timeAgo(b.createdAt) })}
            {b.deletedAt && <>{' · '}{t('deleted {{when}}', { when: timeAgo(b.deletedAt) })}</>}
          </div>
          {kept && !up && <div className="mt-0.5 text-[13px] text-muted">{kept}</div>}
        </div>
        <div className="w-full shrink-0 pl-[54px] md:w-[230px] md:pl-0">
          {chip
            ? <span className={`inline-flex min-h-6 items-center rounded-pill px-2.5 py-0.5 text-xs font-bold ${chip.late ? 'bg-danger-soft text-danger-ink' : 'bg-warn/10 text-warn'}`}>{chip.words}</span>
            : <span className={`inline-flex min-h-6 items-center rounded-pill px-2.5 py-0.5 text-xs font-bold ${b.expiresAt ? 'bg-warn/10 text-warn' : 'bg-danger-soft text-danger-ink'}`}>{b.expiresAt ? left(b.expiresAt) : t('For good')}</span>}
          <div className="mt-0.5 text-[13px] text-muted">{b.expiresAt ? t('Ends {{date}}', { date: longDateTime(b.expiresAt) }) : reviewLine(b)}</div>
        </div>
        <div className="flex w-full shrink-0 gap-2 pl-[54px] md:w-[212px] md:justify-end md:pl-0">
          {up && <button onClick={() => setKeeping(r)} aria-label={t('Keep the ban of {{name}}…', { name: r.name })} className={`${pill} border-accent font-semibold text-accent`}>{t('Keep…')}</button>}
          {r.live && !up && <button onClick={() => setChanging(r.live!)} disabled={blocked} title={why} aria-describedby={blocked ? whyId : undefined} aria-label={t("Change the length of {{name}}'s ban", { name: r.name })} className={pill}>{t('Change length')}</button>}
          <button onClick={() => void lift(r)} disabled={blocked} title={why} aria-describedby={blocked ? whyId : undefined} aria-label={r.deleted ? t('Lift the ban of {{name}}, a deleted account', { name: r.name }) : t("Lift {{name}}'s ban", { name: r.name })} className={pill}>{t('Lift ban')}</button>
        </div>
        {up && late(b) && <p className="basis-full pl-[54px] text-[13px] leading-normal text-warn">{lateNote(b, r.name, r.deleted)}</p>}
        {blocked && <p id={whyId} className="basis-full pl-[54px] text-[13px] leading-normal text-muted">{why}</p>}
      </li>
    )
  }

  return (
    <>
      <PageHeader title={t('Bans')} count={total ?? (error ? null : undefined)} noun={(count) => t('{{count, number}} bans', { count, defaultValue_one: '{{count, number}} ban' })} sub={t('People who can’t rejoin {{server}}. Ban someone from their card or the members list. A ban with a length ends by itself and leaves this list.', { server: serverName })} />
      {total !== 0 && <p className="-mt-2 mb-5 max-w-[760px] text-[13px] leading-normal text-muted">{t('A ban for good comes up for review a year after it was made or last kept: keep it, with a reason, for another year, or lift it. If nobody does within 30 days, the ban stays, but what it keeps to spot a new account of theirs (their email, sign-in accounts and devices) is deleted. A deleted account’s ban goes entirely, name and all.')}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {total === 0 && <EmptyState title={t('Nobody is banned')}>{t('When someone is, they’re listed here with the reason and who banned them.')}</EmptyState>}
      {!bans && !error && <Bones label={t('Loading bans')}><BoneRows rows={3} picture={40} row="min-h-[72px] items-center gap-3.5 border-b border-line py-3 max-md:min-h-[174px] max-md:items-start" end="h-9 w-[210px] rounded-pill max-md:hidden" /></Bones>}
      {due.length > 0 && (
        <section aria-labelledby="bans-review">
          <h2 id="bans-review" className="mt-2 flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wide text-muted">{t('Up for review')} <span className="rounded-pill bg-warn/10 px-2 text-xs text-warn">{due.length}</span></h2>
          <ul className={settling ? 'settle-rows' : undefined}>{due.map(item)}</ul>
        </section>
      )}
      {due.length > 0 && rest.length > 0 && <h2 className="mt-6 flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wide text-muted">{t('Banned')} <span className="rounded-pill bg-hover px-2 text-xs">{rest.length}</span></h2>}
      <ul className={settling ? 'settle-rows' : undefined}>{rest.map(item)}</ul>
      {deleted.length > 0 && <p className="mt-4 max-w-[640px] text-[13px] leading-normal text-muted">{t('A ban whose account was deleted stays until it’s lifted, its length runs out, or nobody reviews it in time, so a new account of theirs is still noticed when it joins.')}</p>}
      {changing && <BanLengthDialog serverId={serverId} user={changing.user} expiresAt={changing.expiresAt} onClose={(changed) => { setChanging(null); if (changed) load() }} />}
      {keeping && (
        <KeepBanDialog name={keeping.name}
          lead={keeping.ban.bannedBy
            ? t('Banned for good on {{date}} by {{by}}: “{{reason}}”.', { date: shortDateYear(keeping.ban.createdAt), by: keeping.ban.bannedBy.name, reason: keeping.ban.reason ? reasonWords(keeping.ban.reason) : t('No reason given') })
            : t('Banned for good on {{date}}: “{{reason}}”.', { date: shortDateYear(keeping.ban.createdAt), reason: keeping.ban.reason ? reasonWords(keeping.ban.reason) : t('No reason given') })}
          url={keeping.live ? `/api/servers/${serverId}/bans/${keeping.live.user.id}/keep` : `/api/servers/${serverId}/kept-bans/${keeping.kept!.id}/keep`}
          onClose={(kept) => {
            const who = keeping.name
            setKeeping(null)
            if (!kept) return
            load()
            // The Kept toast (board 21.2-3), with Undo for a few seconds
            showUndo(t('{{name}}’s ban is kept until its next review, {{date}}.', { name: who, date: shortDateYear(kept.reviewDueAt) }),
              kept.undo ? () => api.post(`/api/servers/${serverId}/ban-keeps/undo`, { undo: kept.undo }).then(load) : null)
          }} />
      )}
    </>
  )
}

/** How long a ban has left, in round words. */
function left(iso: string) {
  const t = i18n.getFixedT(null, 'admin')
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return t('Ending now')
  const hours = Math.ceil(ms / 3_600_000)
  // (two hours at least, two days at least: English has one form)
  if (hours < 48) return hours <= 1 ? t('Under an hour left') : t('{{count}} hours left', { count: hours })
  return t('{{count}} days left', { count: Math.ceil(hours / 24) })
}
