import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { InstancePermissions } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { ReportsQueue } from '../../components/reports/ReportsQueue'
import { FlaggedAccounts } from '../../components/reports/FlaggedAccounts'
import { useInstanceStore } from '../../stores/instanceStore'
import { useInstancePermission } from '../../lib/instanceAccess'

/**
 * /admin/reports (6.12): DMs, group DMs and profiles, and what servers passed on. For whoever holds Manage users
 * (0.9.18, part four), a Flagged tab too: accounts signed in on a device of one deactivated for abuse (?tab=flagged opens it).
 */
export default function AdminReports() {
  const { t } = useTranslation('admin')
  const name = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const managesUsers = useInstancePermission(InstancePermissions.MANAGE_USERS)
  const [flagged, setFlagged] = useState(0)
  const [params] = useSearchParams()
  return (
    <AdminLayout title={t('Reports')} subtitle={t('DMs, group DMs and profiles on {{instance}}, and what servers passed on.', { instance: name })} wide>
      <ReportsQueue scope="instance" startHeld={params.get('tab') === 'flagged'}
        held={managesUsers ? { count: flagged, label: t('Flagged'), content: <FlaggedAccounts onCount={setFlagged} /> } : undefined} />
      <p className="mt-6 max-w-[640px] text-[13px] leading-normal text-muted">
        {t('You see a DM message because someone in that conversation reported it; the rest of it stays private.')}
      </p>
    </AdminLayout>
  )
}
