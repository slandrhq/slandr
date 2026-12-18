import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PageBones } from '../components/ui/Bones'
import { Navigate, useParams, useSearchParams } from 'react-router-dom'
import { tk } from '@slandr/shared'
import { inBackground } from '../lib/api'
import { serverSettingsTarget, settingsSections, type SettingsSection as Section } from '../lib/serverSettings'
import { useServerStore } from '../stores/serverStore'
import { SettingsLayout, icons, type SettingsNavItem } from '../components/layout/SettingsLayout'
import { ServerOverview } from './serverSettings/Overview'
import { ServerRolesEditor } from './serverSettings/Roles'
import { ServerMembersPage } from './serverSettings/Members'
import { ServerInvitesPage } from './serverSettings/Invites'
import { ServerBansPage } from './serverSettings/Bans'
import { ServerReportsPage } from './serverSettings/Reports'
import { ServerSafetyPage } from './serverSettings/Safety'
import { ServerOnboardingPage } from './serverSettings/Onboarding'
import { ServerEmojiPage } from './serverSettings/Emoji'
import { ServerBotsPage } from './serverSettings/Bots'
import { ServerWebhooksPage } from './serverSettings/Webhooks'
import { ServerExportPage } from './serverSettings/Export'
import { ServerThemePage } from './serverSettings/Theme'
import { ServerBadgesPage } from './serverSettings/Badges'
import { useSafetyStore } from '../stores/safetyStore'
import { useModQueueStore } from '../stores/homeStore'
import { useTitle } from '../lib/title'
import { useDesktop } from '../lib/media'
import { MenuGroup, MenuRow, PhoneMenu } from '../components/layout/PhoneSettings'
import { TransferDialog } from '../components/dialogs/TransferDialog'
import type { ServerAccess, ServerSummary } from '../lib/types'
import { extraServerSettingsSections } from '../lib/registry'
import { byTitle } from '../lib/ownerTitle'

// Each section's name (marked for the catalog, translated where it's drawn)
const SERVER_SECTION_LABELS: Record<Section, string> = { overview: tk('Overview'), theme: tk('Theme'), members: tk('Members'), roles: tk('Roles'), badges: tk('Badges'), emoji: tk('Emoji, GIFs and sounds'), invites: tk('Invites'), bots: tk('Bots'), webhooks: tk('Webhooks'), export: tk('Export'), onboarding: tk('Onboarding'), bans: tk('Bans'), reports: tk('Reports'), safety: tk('Safety') }

/** /servers/:serverId/settings/:section: running a server (4.2, 4.3, overview, members, bans). */
export default function ServerSettings() {
  const { t } = useTranslation()
  const { serverId = '', section } = useParams()
  const [search] = useSearchParams()
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  // A module's section is titled by its own label (0.9.19)
  const sectionLabel = section ? SERVER_SECTION_LABELS[section as Section] : undefined
  useTitle(section ? (sectionLabel ? t(sectionLabel) : extraServerSettingsSections.find((x) => x.id === section)?.label) : undefined, t('Server settings'), server?.name)
  const serversLoaded = useServerStore((s) => s.serversLoaded)
  const loadServers = useServerStore((s) => s.loadServers)
  const access = useServerStore((s) => s.access[serverId])
  const loadAccess = useServerStore((s) => s.loadAccess)

  useEffect(() => { if (!serversLoaded) inBackground(loadServers()) }, [serversLoaded, loadServers])
  useEffect(() => { inBackground(loadAccess(serverId)) }, [serverId, loadAccess])
  const openReports = useSafetyStore((s) => s.openReports[serverId] ?? 0)
  const loadOpenReports = useSafetyStore((s) => s.loadOpenReports)
  const seesReports = settingsSections(access).includes('reports')
  useEffect(() => { if (seesReports) void loadOpenReports(serverId) }, [seesReports, serverId, loadOpenReports])
  // Bans up for review (0.9.21): counted beside Bans, as Reports counts its open ones (the moderators' queue has them)
  const bansToReview = useModQueueStore((s) => s.servers?.find((x) => x.serverId === serverId)?.bansToReview ?? 0)
  const seesBans = settingsSections(access).includes('bans')
  useEffect(() => { if (seesBans) void useModQueueStore.getState().load(serverId).catch(() => {}) }, [seesBans, serverId])

  const back = `/channels/${serverId}`
  const desktop = useDesktop()
  if (serversLoaded && !server) return <Navigate to="/" replace />
  if (!server || !access) return <PageBones label={t('Loading server settings')} />

  const sections = settingsSections(access)
  // A module's sections (lib/registry.ts, 0.9.1), after Slandr's.
  const extras = extraServerSettingsSections.filter((x) => x.visible(access))
  const extra = extras.find((x) => x.id === section)
  // Phones open on the menu of sections (4.1); computers on the first section. A module's section opens as Slandr's
  // do (0.9.19), and someone who sees only a module's sections lands on its first.
  const target = serverSettingsTarget(section, sections, extras, { desktop })
  if (target.kind === 'back') return <Navigate to={back} replace />
  if (target.kind === 'menu') return <ServerSettingsMenu server={server} access={access} sections={sections} extras={extras} openReports={openReports} bansToReview={bansToReview} />
  if (target.kind === 'redirect') return <Navigate to={`/servers/${serverId}/settings/${target.section}`} replace />

  // Safety's own page is cards, a form's width; the pages under it with two panes (a filter, the limits)
  // take a table's. Safety.tsx reads the same ?filter= and ?page=.
  const safetyEditor = section === 'safety' && (search.has('filter') || search.get('page') === 'limits')
  const items: SettingsNavItem[] = [
    ...sections.map((s) => ({ to: `/servers/${serverId}/settings/${s}`, label: t(SERVER_SECTION_LABELS[s]), icon: icons[s], ...(s === 'reports' && { badge: openReports }), ...(s === 'bans' && { badge: bansToReview }) })),
    ...extras.map((x) => ({ to: `/servers/${serverId}/settings/${x.id}`, label: x.label, icon: x.icon })),
  ]
  return (
    <SettingsLayout
      back={{ to: back, label: t('Back to {{server}}', { server: server.name }) }}
      heading={server.name}
      subheading={t('Server settings')}
      items={items}
      wide={section === 'theme' || section === 'roles' || section === 'members' || section === 'reports' || section === 'emoji' || section === 'webhooks' || section === 'bans' || safetyEditor || !!extra?.wide}
      // A badge's page (0.9.19): back to the list of badges, as the phone's header goes
      menu={section === 'badges' && search.has('badge') ? { to: `/servers/${serverId}/settings/badges`, label: t('Back to Badges') } : { to: `/servers/${serverId}/settings`, label: t('Back to Server settings') }}
    >
      {section === 'overview' && <ServerOverview server={server} isOwner={access.isOwner} />}
      {section === 'theme' && <ServerThemePage server={server} />}
      {section === 'members' && <ServerMembersPage serverId={serverId} serverName={server.name} />}
      {section === 'roles' && <ServerRolesEditor serverId={serverId} serverName={server.name} />}
      {section === 'badges' && <ServerBadgesPage serverId={serverId} serverName={server.name} />}
      {section === 'emoji' && <ServerEmojiPage serverId={serverId} serverName={server.name} />}
      {section === 'invites' && <ServerInvitesPage serverId={serverId} serverName={server.name} />}
      {section === 'bots' && <ServerBotsPage serverId={serverId} serverName={server.name} />}
      {section === 'webhooks' && <ServerWebhooksPage serverId={serverId} serverName={server.name} />}
      {section === 'export' && <ServerExportPage serverId={serverId} serverName={server.name} />}
      {section === 'bans' && <ServerBansPage serverId={serverId} serverName={server.name} />}
      {section === 'reports' && <ServerReportsPage serverId={serverId} serverName={server.name} />}
      {section === 'onboarding' && <ServerOnboardingPage serverId={serverId} serverName={server.name} />}
      {section === 'safety' && <ServerSafetyPage serverId={serverId} serverName={server.name} access={access} />}
      {extra?.render({ serverId, serverName: server.name, access })}
    </SettingsLayout>
  )
}

const CROWN = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 17l4-9 4 5 4-7 4 11z" /><path d="M4 20h16" /></svg>
const TRASH = <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>

/** Server settings on a phone (4.1): every section you can open, with what's in it. */
function ServerSettingsMenu({ server, access, sections, extras, openReports, bansToReview }: { server: ServerSummary; access: ServerAccess; sections: Section[]; extras: typeof extraServerSettingsSections; openReports: number; bansToReview: number }) {
  const { t } = useTranslation()
  const lockdown = useSafetyStore((s) => s.lockdowns[server.id])
  const loadLockdown = useSafetyStore((s) => s.loadLockdown)
  const [transferring, setTransferring] = useState(false)
  useEffect(() => { if (sections.includes('safety')) void loadLockdown(server.id) }, [sections, server.id, loadLockdown])
  const base = `/servers/${server.id}/settings`
  const value: Partial<Record<Section, string>> = {
    members: server.memberCount !== undefined ? String(server.memberCount) : undefined,
    safety: lockdown ? (lockdown.at ? t('Locked down') : t('Lockdown off')) : undefined,
  }
  return (
    <PhoneMenu back={{ to: `/channels/${server.id}`, label: t('Back to {{server}}', { server: server.name }) }} title={t('Server settings')}
      sub={!access.isOwner ? server.name : byTitle(server.ownerTitle, () => t('{{server}} · you own it, as its Principal', { server: server.name }), (title) => t('{{server}} · you own it, as its {{title}}', { server: server.name, title }))}
      footer={t('Channel settings, slow mode and who can see a channel are in each channel’s own settings.')}>
      <MenuGroup label={server.name}>
        {sections.map((s) => (
          <MenuRow key={s} to={`${base}/${s}`} icon={icons[s]} label={t(SERVER_SECTION_LABELS[s])} value={value[s]} badge={s === 'reports' ? openReports : s === 'bans' ? bansToReview : undefined} />
        ))}
        {extras.map((x) => <MenuRow key={x.id} to={`${base}/${x.id}`} icon={x.icon} label={x.label} />)}
      </MenuGroup>
      {access.isOwner && (
        <>
          <MenuGroup label={t('Ownership')}>
            <MenuRow onClick={() => setTransferring(true)} icon={CROWN} label={t('Transfer ownership')} />
          </MenuGroup>
          <MenuGroup>
            <MenuRow to={`${base}/overview#delete`} icon={TRASH} label={t('Delete {{server}}', { server: server.name })} danger />
          </MenuGroup>
        </>
      )}
      {transferring && <TransferDialog serverId={server.id} serverName={server.name} onSent={() => setTransferring(false)} onClose={() => setTransferring(false)} />}
    </PhoneMenu>
  )
}
