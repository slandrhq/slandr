import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ReportsQueue } from '../../components/reports/ReportsQueue'
import { HeldQueue } from '../../components/reports/HeldQueue'
import { PageHeader } from '../../components/layout/SettingsPage'

/** Reports (4.7): what people in the server reported, what the filters caught, and (0.9.12) the messages held for a yes or a no. */
export function ServerReportsPage({ serverId, serverName }: { serverId: string; serverName: string }) {
  const { t } = useTranslation('admin')
  const [held, setHeld] = useState(0)
  return (
    <>
      <PageHeader title={t('Reports')} sub={t('What people in {{server}} reported, what the filters reported, and the messages waiting for a yes or a no. Its moderators see this.', { server: serverName })} />
      <ReportsQueue scope="server" serverId={serverId} serverName={serverName}
        held={{ count: held, content: <HeldQueue serverId={serverId} serverName={serverName} onCount={setHeld} /> }} />
    </>
  )
}
