import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { PageHeader } from '../../components/layout/SettingsPage'
import { primaryButton } from '../../components/ui/Modal'
import { BadgeListRow, BadgePage, useBadgeList } from '../../components/badges/BadgePage'
import { MakeBadgeDialog } from '../../components/badges/MakeBadgeDialog'
import { useInstanceStore } from '../../stores/instanceStore'

/**
 * Server settings → Badges (0.9.19, part nine, boards 19.44, 19.48-5, 19.50-7): the server's own badges, n of its limit
 * (the instance's number, or more where a module raised it), for whoever holds Manage roles; ?badge=<id> is one
 * badge's page. Members wear them on their card inside the server, after the instance's; leaving takes them.
 */
export function ServerBadgesPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const [params, setParams] = useSearchParams()
  const badgeId = params.get('badge')
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const { list, error } = useBadgeList(serverId)
  const [making, setMaking] = useState(false)
  const here = `/servers/${serverId}/settings/badges`
  if (badgeId) return <BadgePage serverId={serverId} place={serverName} badgeId={badgeId} back={{ to: here, label: t('Badges') }} canChange />
  const full = !!list && list.made >= list.limit
  return (
    <>
      <PageHeader title={t('Badges')} sub={t('Pictures members wear on their profile card inside {{server}}. {{instance}}’s own badges show beside them.', { server: serverName, instance: instanceName })}
        action={(
          <button type="button" onClick={() => setMaking(true)} disabled={!list || full} className={`${primaryButton} gap-2 max-md:w-full`}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {t('Make a badge')}
          </button>
        )} />
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {!list && !error && <p role="status" className="text-sm text-muted">{t('Loading badges…')}</p>}
      {list && (
        <>
          <h2 className="mb-3 inline-flex h-11 items-center gap-1.5 border-b-2 border-accent px-3.5 text-[15px] font-semibold">
            <Trans t={t}>{{ server: serverName }}’s <span className="font-medium text-muted">{{ made: list.made }} of {{ limit: list.limit }}</span></Trans>
          </h2>
          {full && <p role="status" className="mb-3 rounded-14 bg-hover px-4 py-3 text-sm">{t('{{server}} has {{count}} of {{count}} badges. Delete one to make another.', { server: serverName, count: list.limit, defaultValue_one: '{{server}} has {{count}} of {{count}} badge. Delete it to make another.' })}</p>}
          {list.badges.length ? (
            <ul className="border-t border-line">
              {list.badges.map((b) => <BadgeListRow key={b.id} badge={b} to={`${here}?badge=${b.id}`} />)}
            </ul>
          ) : <p className="border-t border-line pt-3 text-sm text-muted">{t('None made yet. Make one with an icon from the set, or a picture of your own.')}</p>}
          <div className="mt-6 flex gap-3 rounded-14 bg-accent/[.08] px-4 py-3.5 text-sm leading-normal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="mt-0.5 shrink-0 text-muted" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
            <p>{t('{{instance}}’s badges (Founder, Bug hunter, Staff, Years here and any it makes) belong to the instance: only its admins give them. Members can keep any badge off their own card, except Staff while they hold its role.', { instance: instanceName })}</p>
          </div>
          <p className="mt-3 text-[13px] leading-normal text-muted">{t('Whoever holds Manage roles here makes, gives and takes them, from a badge’s page or a member’s card. Each is written in {{instance}}’s Audit log. A member who leaves loses {{server}}’s badges.', { instance: instanceName, server: serverName })}</p>
        </>
      )}
      {making && <MakeBadgeDialog serverId={serverId} place={serverName} onClose={() => setMaking(false)} onDone={(b) => { setMaking(false); setParams({ badge: b.id }) }} />}
    </>
  )
}
