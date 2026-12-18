import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import type { BanChange, BanReview, FlaggedAccountView, KeptBanView } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { timeAgo, useMinute } from '../../lib/time'
import { useSafetyStore } from '../../stores/safetyStore'
import { Avatar } from '../ui/Avatar'
import { BoneCards, Bones } from '../ui/Bones'
import { EmptyState } from '../ui/EmptyState'
import { DeactivateDialog } from '../dialogs/DeactivateDialog'
import { reasonWords } from '../../lib/storedWords'
import { shortDateYear } from '../../lib/clock'
import { KeepBanDialog, dueNow, late, lateNote, reviewChip, reviewLine } from '../dialogs/KeepBanDialog'

// The instance's ban of an account deactivated for abuse, up for review (0.9.21, GET /api/instance/flagged's `review`)
interface InstanceReview extends BanReview, BanChange {
  user: { id: string; name: string; image: string | null; deactivatedAt: string | null }
  reason: string | null
  createdAt: string
  bannedBy: { id: string; name: string } | null
}
// One row of Up for review: a deactivated account's, or a deleted one's
interface ReviewRow { key: string; name: string; image: string | null; deleted: boolean; ban: BanReview & BanChange & { reason: string | null; createdAt: string; bannedBy: { id: string; name: string } | null; deletedAt?: string }; userId?: string; keptId?: string }

/**
 * Flagged accounts (0.9.18, part four), in Instance admin → Reports, for whoever holds Manage users: an account signed
 * in on a device of one an Admin deactivated for abuse. It isn't held: Deactivate it, or say it isn't them (Not them).
 * Nothing says which device, only whose.
 */
export function FlaggedAccounts({ onCount }: { onCount?: (n: number) => void }) {
  const { t } = useTranslation()
  // Whether you may end its ban (0.10.0 F9: Not them, Lift the ban, Remove): the rank rule on the ban's maker. Disabled
  // when not, the reason its title and the row's last line
  const blockedBy = (b: BanChange, id: string) => {
    if (b.canChange !== false) return { blocked: false as const }
    return { blocked: true as const, why: b.cantChange ?? t('Only for bans made by someone whose role is below yours.'), whyId: `ban-why-${id}` }
  }
  useMinute()
  const [flagged, setFlagged] = useState<FlaggedAccountView[] | null>(null)
  // Accounts deactivated for abuse and since deleted: their ban is kept until an Admin removes it
  const [kept, setKept] = useState<KeptBanView[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [deactivating, setDeactivating] = useState<FlaggedAccountView | null>(null)
  // Up for review (0.9.21): the instance's bans for abuse a year old, or a year since last kept
  const [review, setReview] = useState<InstanceReview[]>([])
  const [keeping, setKeeping] = useState<ReviewRow | null>(null)
  // The instance's reports changing is also how a new flag, or another Admin's answer, is heard of
  const changes = useSafetyStore((s) => s.openReports.instance)
  const load = useCallback(async () => {
    try {
      const res = await api.get<{ flagged: FlaggedAccountView[]; kept?: KeptBanView[]; review?: InstanceReview[] }>('/api/instance/flagged')
      setFlagged(res.flagged)
      setKept(res.kept ?? [])
      setReview(res.review ?? [])
      onCount?.(res.flagged.length + (res.review ?? []).length + (res.kept ?? []).filter(dueNow).length)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Couldn’t load the flagged accounts.'))
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [load, changes])

  const dismiss = async (f: FlaggedAccountView) => {
    setBusy(f.id)
    setError('')
    try { await api.post(`/api/instance/flagged/${f.id}/dismiss`) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work.')) } finally { setBusy(null); await load() }
  }

  const removeKept = async (k: KeptBanView) => {
    setBusy(k.id)
    setError('')
    try { await api.delete(`/api/instance/kept-bans/${k.id}`) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work.')) } finally { setBusy(null); await load() }
  }

  // Lift the ban (0.9.21): what it keeps and its flags go; the account stays deactivated (Users' Restore brings it back)
  const liftBan = async (r: ReviewRow) => {
    setBusy(r.key)
    setError('')
    try { await api.delete(r.userId ? `/api/instance/bans/${r.userId}` : `/api/instance/kept-bans/${r.keptId}`) } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work.')) } finally { setBusy(null); await load() }
  }
  const dueRows: ReviewRow[] = [
    ...review.map((b) => ({ key: b.user.id, name: b.user.name, image: b.user.image, deleted: false, ban: b, userId: b.user.id })),
    ...kept.filter(dueNow).map((k) => ({ key: k.id, name: k.name, image: null, deleted: true, ban: k, keptId: k.id })),
  ]
  const keptRest = kept.filter((k) => !dueNow(k))

  if (!flagged) return error ? <p className="text-sm text-muted">{error}</p> : <Bones label={t('Loading flagged accounts')}><div className="max-w-[720px] space-y-3.5"><BoneCards rows={1} card="h-[230px] rounded-14 border border-line bg-surface px-5 py-4" /></div></Bones>
  return (
    <>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {dueRows.length > 0 && (
        <section aria-labelledby="bans-review" className="mb-8 max-w-[760px]">
          <h2 id="bans-review" className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wide text-muted">{t('Up for review')} <span className="rounded-pill bg-warn/10 px-2 text-xs text-warn">{dueRows.length}</span></h2>
          <p className="mt-1 text-[13px] leading-normal text-muted">{t('Accounts deactivated for abuse a year ago or more, or last kept a year ago. Keep, with a reason, for another year, or lift the ban: the account stays deactivated (restore it from Users), and what it keeps is deleted. Not reviewed within 30 days, what it keeps is deleted all the same; a deleted account’s goes entirely.')}</p>
          <ul className="mt-2">
            {dueRows.map((r) => {
              const chip = reviewChip(r.ban)
              const b = blockedBy(r.ban, r.key)
              return (
                <li key={r.key} className="flex min-h-[64px] flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line py-3">
                  <Avatar id={r.key} name={r.name} image={r.image} size={36} />
                  <div className="min-w-[200px] flex-1">
                    <div className="truncate text-[15px] font-semibold">{r.name}{r.deleted && <span className="font-normal text-muted"> · {t('a deleted account')}</span>}</div>
                    <div className="text-[13px] text-muted">{r.ban.reason ? <span className="text-ink">“{reasonWords(r.ban.reason)}”</span> : t('No reason given')}{` · ${[r.ban.bannedBy ? t('deactivated for abuse {{when}} by {{name}}', { when: timeAgo(r.ban.createdAt), name: r.ban.bannedBy.name }) : t('deactivated for abuse {{when}}', { when: timeAgo(r.ban.createdAt) }), r.ban.deletedAt && t('deleted {{when}}', { when: timeAgo(r.ban.deletedAt) })].filter(Boolean).join(' · ')}`}</div>
                  </div>
                  <div className="w-full shrink-0 pl-[50px] md:w-[220px] md:pl-0">
                    <span className={`inline-flex min-h-6 items-center rounded-pill px-2.5 py-0.5 text-xs font-bold ${chip.late ? 'bg-danger-soft text-danger-ink' : 'bg-warn/10 text-warn'}`}>{chip.words}</span>
                    <div className="mt-0.5 text-[13px] text-muted">{reviewLine(r.ban)}</div>
                  </div>
                  <div className="flex w-full shrink-0 gap-2 pl-[50px] md:w-auto md:pl-0">
                    <button type="button" disabled={busy === r.key} onClick={() => setKeeping(r)} aria-label={t('Keep the instance’s ban of {{name}}…', { name: r.name })}
                      className="inline-flex h-11 flex-1 items-center justify-center rounded-pill border border-accent px-4 text-sm font-semibold text-accent hover:bg-hover disabled:opacity-50 md:h-9 md:flex-none">{t('Keep…')}</button>
                    <button type="button" disabled={busy === r.key || b.blocked} title={b.why} aria-describedby={b.whyId} onClick={() => void liftBan(r)} aria-label={t('Lift the instance’s ban of {{name}}', { name: r.name })}
                      className="inline-flex h-11 flex-1 items-center justify-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent md:h-9 md:flex-none">{t('Lift the ban')}</button>
                  </div>
                  {late(r.ban) && <p className="basis-full pl-[50px] text-[13px] leading-normal text-warn">{lateNote(r.ban, r.name, r.deleted)}</p>}
                  {b.blocked && <p id={b.whyId} className="basis-full pl-[50px] text-[13px] leading-normal text-muted">{b.why}</p>}
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {!flagged.length && (
        <EmptyState title={t('Nothing is flagged')}>
          {t('When an Admin deactivates an account for abuse, a new account that signs in on one of its devices is flagged here.')}
        </EmptyState>
      )}
      <ul className="max-w-[720px] space-y-3.5">
        {flagged.map((f) => { const b = blockedBy(f, f.id); return (
          <li key={f.id}>
            <section aria-label={t('{{name}}: may belong to someone deactivated for abuse', { name: f.account.name })} className="rounded-14 border border-line bg-surface px-5 py-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Avatar id={f.account.id} name={f.account.name} image={f.account.image} size={36} />
                <div className="min-w-[180px] flex-1">
                  <div className="text-[15px] font-semibold">{f.account.name}</div>
                  <div className="text-[13px] text-muted">{[t('Account made {{when}}', { when: timeAgo(f.account.accountCreatedAt) }), f.account.deactivatedAt && t('deactivated {{when}}', { when: timeAgo(f.account.deactivatedAt) })].filter(Boolean).join(' · ')}</div>
                </div>
                <span className="inline-flex min-h-6 items-center rounded-pill bg-warn/10 px-2.5 py-0.5 text-xs font-bold text-warn">{t('Flagged')}</span>
              </div>
              <p className="mt-3 text-[15px] font-semibold">{t('This account may belong to someone deactivated for abuse')}</p>
              <div className="mt-2 flex items-start gap-3 rounded-xl border border-line bg-panel px-3.5 py-2.5">
                <Avatar id={f.ban.user.id ?? f.id} name={f.ban.user.name} image={f.ban.user.image} size={28} />
                <div className="min-w-0 flex-1 text-[14px] leading-normal">
                  {f.ban.bannedBy
                    ? <Trans t={t}><span className="font-semibold">{{ name: f.ban.user.name }}</span><span className="text-muted">{{ deleted: f.ban.deleted ? ` ${t('(a deleted account)')}` : '' }}</span>, deactivated for abuse {{ when: timeAgo(f.ban.createdAt) }} by {{ by: f.ban.bannedBy.name }}</Trans>
                    : <Trans t={t}><span className="font-semibold">{{ name: f.ban.user.name }}</span><span className="text-muted">{{ deleted: f.ban.deleted ? ` ${t('(a deleted account)')}` : '' }}</span>, deactivated for abuse {{ when: timeAgo(f.ban.createdAt) }}</Trans>}
                  <span className="block break-words text-muted">{f.ban.reason ? `“${reasonWords(f.ban.reason)}”` : t('No reason given')}</span>
                </div>
              </div>
              <p className="mt-2.5 text-[13px] leading-normal text-muted">{t('It signed in on a device {{name}} used. A shared or family computer looks the same, so it isn’t held: it can use {{account}}’s servers as usual until you answer.', { name: f.ban.user.name, account: f.account.name })}</p>
              <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
                {!f.account.deactivatedAt && <button type="button" disabled={busy === f.id} onClick={() => setDeactivating(f)} className="inline-flex h-11 flex-1 items-center justify-center rounded-pill border border-danger-line px-4 text-sm font-semibold text-danger-ink hover:bg-danger-soft disabled:opacity-50 md:h-10 md:flex-none">{t('Deactivate…')}</button>}
                <button type="button" disabled={busy === f.id || b.blocked} title={b.why} aria-describedby={b.whyId} onClick={() => void dismiss(f)} className="inline-flex h-11 flex-1 items-center justify-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent md:h-10 md:flex-none">{t('Not them')}</button>
                <Link to="/admin/users" className="hidden h-10 items-center rounded-pill px-3 text-sm font-semibold text-accent no-underline hover:bg-hover md:inline-flex">{t('Open Users')}</Link>
                <span className="w-full text-[13px] text-muted md:ml-auto md:w-auto">{t('Flagged {{when}}', { when: timeAgo(f.createdAt) })}</span>
              </div>
              {b.blocked && <p id={b.whyId} className="mt-2 text-[13px] leading-normal text-muted">{b.why}</p>}
            </section>
          </li>
        ) })}
      </ul>
      {flagged.length > 0 && <p className="mt-4 max-w-[720px] text-[13px] leading-normal text-muted">{t('Anyone with Manage users answers these. After Not them, that account isn’t flagged again for the same one; restoring the account deactivated for abuse takes its flags away.')}</p>}
      {keptRest.length > 0 && (
        <section aria-labelledby="kept-for-abuse" className="mt-8 max-w-[720px]">
          <h2 id="kept-for-abuse" className="text-[15px] font-semibold">{t('Deleted accounts kept for abuse')}</h2>
          <p className="mt-1 text-[13px] leading-normal text-muted">{t('Deactivated for abuse, then deleted. Their email and sign-in accounts still can’t make an account here, and their devices still flag one, until you remove them.')}</p>
          <ul className="mt-3">
            {keptRest.map((k) => { const b = blockedBy(k, k.id); return (
              <li key={k.id} className="flex min-h-[64px] flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line py-3">
                <Avatar id={k.id} name={k.name} image={null} size={36} />
                <div className="min-w-[200px] flex-1">
                  <div className="truncate text-[15px] font-semibold">{k.name} <span className="font-normal text-muted">· {t('a deleted account')}</span></div>
                  <div className="text-[13px] text-muted">{k.reason ? <span className="text-ink">“{k.reason}”</span> : t('No reason given')}{` · ${[k.bannedBy ? t('deactivated {{when}} by {{name}}', { when: timeAgo(k.createdAt), name: k.bannedBy.name }) : t('deactivated {{when}}', { when: timeAgo(k.createdAt) }), t('deleted {{when}}', { when: timeAgo(k.deletedAt) })].join(' · ')}`}</div>
                </div>
                <button type="button" disabled={busy === k.id || b.blocked} title={b.why} aria-describedby={b.whyId} onClick={() => void removeKept(k)} aria-label={t('Remove what is kept of {{name}}', { name: k.name })}
                  className="inline-flex h-11 w-full items-center justify-center rounded-pill border border-edge px-4 text-sm font-semibold hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent md:h-9 md:w-auto">{t('Remove')}</button>
                {b.blocked && <p id={b.whyId} className="basis-full pl-[50px] text-[13px] leading-normal text-muted">{b.why}</p>}
              </li>
            ) })}
          </ul>
        </section>
      )}
      {keeping && (
        <KeepBanDialog name={keeping.name}
          lead={keeping.ban.bannedBy
            ? t('Deactivated for abuse on {{date}} by {{by}}: “{{reason}}”.', { date: shortDateYear(keeping.ban.createdAt), by: keeping.ban.bannedBy.name, reason: keeping.ban.reason ? reasonWords(keeping.ban.reason) : t('No reason given') })
            : t('Deactivated for abuse on {{date}}: “{{reason}}”.', { date: shortDateYear(keeping.ban.createdAt), reason: keeping.ban.reason ? reasonWords(keeping.ban.reason) : t('No reason given') })}
          url={keeping.userId ? `/api/instance/bans/${keeping.userId}/keep` : `/api/instance/kept-bans/${keeping.keptId}/keep`}
          onClose={(done) => { setKeeping(null); if (done) void load() }} />
      )}
      {deactivating && <DeactivateDialog account={deactivating.account} abuseFirst onDone={() => { setDeactivating(null); void load() }} onClose={() => setDeactivating(null)} />}
    </>
  )
}
