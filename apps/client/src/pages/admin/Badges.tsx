import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Trans, useTranslation } from 'react-i18next'
import { InstancePermissions, SERVER_BADGE_LIMIT_MAX, hasInstanceAccess } from '@slandr/shared'
import { api } from '../../lib/api'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { sectionHeading, sectionLead } from '../../components/layout/SettingsPage'
import { primaryButton } from '../../components/ui/Modal'
import { BadgeListRow, BadgePage, switchBadge, useBadgeList } from '../../components/badges/BadgePage'
import { MakeBadgeDialog } from '../../components/badges/MakeBadgeDialog'
import { refused } from '../../components/badges/giving'

/**
 * Instance admin → Badges (0.9.19, part nine, boards 19.42, 19.48-1, 19.50-2): the built-in four with their switches,
 * the badges made here (n of 50), and how many each server may make; /admin/badges/:id is one badge's page. Any
 * instance admin may look; Manage users makes, changes and gives them.
 */
export default function AdminBadges() {
  const { t } = useTranslation('admin')
  const { badgeId } = useParams()
  const access = useAuthStore((s) => s.instance)
  const canChange = hasInstanceAccess(access, InstancePermissions.MANAGE_USERS)
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  if (badgeId) {
    return (
      <AdminLayout title={t('Badges')} subtitle="" bare back={{ to: '/admin/badges', label: t('Back to Badges') }}>
        <BadgePage serverId={null} place={instanceName} badgeId={badgeId} back={{ to: '/admin/badges', label: t('Badges') }} canChange={canChange} emails />
      </AdminLayout>
    )
  }
  return <BadgeListPage canChange={canChange} instanceName={instanceName} />
}

function BadgeListPage({ canChange, instanceName }: { canChange: boolean; instanceName: string }) {
  const { t } = useTranslation('admin')
  const navigate = useNavigate()
  const { list, error, load, setList } = useBadgeList(null)
  const [making, setMaking] = useState(false)
  const builtIn = list?.badges.filter((b) => b.builtin) ?? []
  const made = list?.badges.filter((b) => !b.builtin) ?? []
  const full = !!list && list.made >= list.limit
  // The stepper shows each press at once and saves once the presses stop (a list loaded meanwhile doesn't undo them)
  const [pending, setPending] = useState<number | null>(null)
  const saving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(saving.current), [])
  const serverLimit = pending ?? list?.serverLimit ?? 10
  const setServerLimit = (n: number) => {
    setPending(n)
    clearTimeout(saving.current)
    saving.current = setTimeout(() => {
      api.put('/api/instance/badges/settings', { serverLimit: n })
        .then(() => setList((l) => l && { ...l, serverLimit: n }))
        .catch((err) => { refused(err); load() })
        .finally(() => setPending((p) => (p === n ? null : p)))
    }, 500)
  }
  const switched = (on: boolean, id: string) => {
    const badge = list?.badges.find((b) => b.id === id)
    if (badge) void switchBadge(null, badge, on, (b) => setList((l) => l && { ...l, badges: l.badges.map((x) => (x.id === b.id ? b : x)) }))
  }
  const stepper = 'flex h-[42px] w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover disabled:opacity-40'
  return (
    <AdminLayout title={t('Badges')} subtitle={t('Pictures people wear on their profile card. {{instance}}’s badges show wherever someone’s card opens; a server’s own show only inside that server.', { instance: instanceName })}
      action={canChange ? (
        <button type="button" onClick={() => setMaking(true)} disabled={full} className={`${primaryButton} gap-2 max-md:w-full`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          {t('Make a badge')}
        </button>
      ) : undefined}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!list && !error && <p role="status" className="text-sm text-muted">{t('Loading badges…')}</p>}
      {list && (
        <>
          <section aria-labelledby="built-in-heading" className="mb-9">
            <h2 id="built-in-heading" className={sectionHeading}>{t('Built in')}</h2>
            <p className={`mb-2 ${sectionLead}`}>{t('Every Slandr has these four. Turn one off and it leaves every card; nobody loses it.')}</p>
            <ul className="border-t border-line">
              {builtIn.map((b) => <BadgeListRow key={b.id} badge={b} to={`/admin/badges/${b.id}`} onSwitch={canChange ? (on) => switched(on, b.id) : undefined} />)}
            </ul>
          </section>
          <section aria-labelledby="made-heading" className="mb-9">
            <h2 id="made-heading" className={`mb-2 ${sectionHeading}`}><Trans t={t}>Made here <span className="ml-1.5 font-sans text-sm font-medium text-muted">{{ made: list.made }} of {{ limit: list.limit }}</span></Trans></h2>
            {full && <p className="mb-3 rounded-14 bg-hover px-4 py-3 text-sm">{t('{{instance}} has {{count}} of {{count}} badges. Delete one to make another.', { instance: instanceName, count: list.limit })}</p>}
            {made.length ? (
              <ul className="border-t border-line">
                {made.map((b) => <BadgeListRow key={b.id} badge={b} to={`/admin/badges/${b.id}`} />)}
              </ul>
            ) : <p className="border-t border-line pt-3 text-sm text-muted">{canChange ? t('None made yet. Make a badge with one of 48 icons, or a picture of your own.') : t('None made yet.')}</p>}
          </section>
          <section aria-labelledby="servers-heading">
            <h2 id="servers-heading" className={`mb-3 ${sectionHeading}`}>{t('Servers’ own badges')}</h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[15px]">
              <span id="server-limit-label">{t('Each server may make up to')}</span>
              {canChange ? (
                <div role="group" aria-labelledby="server-limit-label" className="flex h-11 w-[128px] items-center rounded-pill border border-edge">
                  <button type="button" aria-label={t('One fewer')} disabled={serverLimit <= 0} onClick={() => setServerLimit(serverLimit - 1)} className={stepper}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12" /></svg>
                  </button>
                  <span aria-live="polite" className="flex-1 text-center font-semibold tabular-nums">{serverLimit}</span>
                  <button type="button" aria-label={t('One more')} disabled={serverLimit >= SERVER_BADGE_LIMIT_MAX} onClick={() => setServerLimit(serverLimit + 1)} className={stepper}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 12h12M12 6v12" /></svg>
                  </button>
                </div>
              ) : <strong className="font-semibold">{serverLimit}</strong>}
              <span>{t('badges.', { count: serverLimit, defaultValue_one: 'badge.' })}</span>
            </div>
            <p className="mt-3 text-[13px] leading-normal text-muted">{t('Made and given by whoever holds Manage roles in that server, and seen only inside it. Lowering it takes nothing away: it only stops new ones.')}</p>
          </section>
        </>
      )}
      {making && <MakeBadgeDialog serverId={null} place={instanceName} onClose={() => setMaking(false)} onDone={(b) => { setMaking(false); navigate(`/admin/badges/${b.id}`) }} />}
    </AdminLayout>
  )
}
