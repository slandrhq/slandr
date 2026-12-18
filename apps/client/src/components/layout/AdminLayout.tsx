import { useEffect, type ReactNode } from 'react'
import { useSafetyStore } from '../../stores/safetyStore'
import { useCallReportsStore } from '../../stores/callReportsStore'
import { useProblemReportsStore } from '../../stores/problemReportsStore'
import { useHostingStore } from '../../stores/hostingStore'
import { HouseIcon } from '../hosting/HouseIcon'
import { inBackground } from '../../lib/api'
import { Link, NavLink } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { rankName } from '../../lib/instanceAccess'
import { InstancePermissions, canOpenInstanceAdmin, hasInstanceAccess, tk, type InstanceAccess, type InstancePermission } from '@slandr/shared'
import { useTitle } from '../../lib/title'
import { MenuGroup, MenuRow, PhoneHeader, PhoneMenu } from './PhoneSettings'
import { PoweredBy, SourceLink } from '../brand/Logo'
import { PageHeader, SaveSlotProvider, columnGutter, columnWidth, useSaveSlot, type Noun } from './SettingsPage'
import { sideNav, useNavOnPage } from './SettingsLayout'
import { BackChevron } from '../ui/BackChevron'
import { DiskStrip } from './DiskStrip'
import { TwoFactorStrip } from './TwoFactorStrip'
import { PageBoundary } from '../ui/ErrorBoundary'
import { extraAdminPages } from '../../lib/registry'
import { usePage } from '../../lib/pageMotion'
import { useHealthStore } from '../../stores/homeStore'
import { problemWords } from '../../lib/hostHealth'
import { loadNamespace } from '../../lib/i18n'

// Each page, and the permission that opens it (null: anyone in instance admin; 'creator': the Creator alone, 0.9.18;
// a list: any one of them, 0.9.18). Its label in English, marked for the catalog (tk) and translated where it's drawn;
// a module's page (lib/registry.ts) brings its own words, drawn as they are when the catalog hasn't got them.
// (The frame's words are the app's namespace, Instance admin's included: only the pages' own are `admin`'s.)
export const ADMIN_PAGES: { to: string; label: string; permission: InstancePermission | InstancePermission[] | null | 'creator'; icon: ReactNode }[] = [
  {
    to: '/admin/users',
    label: tk('Users'),
    permission: null,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.6 4 6" /></svg>,
  },
  {
    to: '/admin/reports',
    label: tk('Reports'),
    permission: InstancePermissions.HANDLE_REPORTS,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4h11l-1.5 4L16 12H5" /></svg>,
  },
  {
    // Report a call problem (0.9.16): the diagnostics people send from a call, with their words
    to: '/admin/call-reports',
    label: tk('Call reports'),
    permission: InstancePermissions.MANAGE_ACCESS,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12h3l2-5 4 10 2-5h2" /><path d="M18 4v7M18 4h3l-1 1.5L21 7h-3" /></svg>,
  },
  {
    // Report a problem (0.9.19, part eleven): what people report from anywhere in the app, with their words
    to: '/admin/problem-reports',
    label: tk('Problem reports'),
    permission: InstancePermissions.MANAGE_ACCESS,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3.5L2.5 20h19z" /><path d="M12 10v4.5M12 17.5v.01" /></svg>,
  },
  {
    to: '/admin/roles',
    label: tk('Roles'),
    permission: null,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /></svg>,
  },
  {
    // Hosting (0.9.20): how people become Hosts without an Admin making each one (Manage access) and the requests to
    // host (Manage users); either opens it, the other tab read-only
    to: '/admin/hosting',
    label: tk('Hosting'),
    permission: [InstancePermissions.MANAGE_ACCESS, InstancePermissions.MANAGE_USERS],
    icon: <HouseIcon />,
  },
  {
    // Badges (0.9.19, part nine): the instance's, made and given by Manage users (no permission of their own), the
    // built-in four switched on and off, and how many each server may make
    to: '/admin/badges',
    label: tk('Badges'),
    permission: InstancePermissions.MANAGE_USERS,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 1 1 0 12a6 6 0 1 1 0-12M8.6 13.9L7 21l5-2.6 5 2.6-1.6-7.1" /></svg>,
  },
  {
    to: '/admin/servers',
    label: tk('Servers'),
    permission: InstancePermissions.VIEW_SERVERS,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.5" /><rect x="3" y="14" width="18" height="6" rx="1.5" /><path d="M7 7h.01M7 17h.01" /></svg>,
  },
  {
    // The front page (About until 0.9.18; the address keeps "about"): the welcome, rules and terms, the switch that
    // shows it to visitors, and Search and sharing. The words are Edit the front page's, the switch Manage access's.
    to: '/admin/about',
    label: tk('Front page'),
    permission: [InstancePermissions.EDIT_ABOUT, InstancePermissions.MANAGE_ACCESS],
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M7 13h6M7 16.5h10" /></svg>,
  },
  {
    to: '/admin/access',
    permission: InstancePermissions.MANAGE_ACCESS,
    label: tk('Access'),
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="4" y="11" width="16" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>,
  },
  {
    to: '/admin/sign-in',
    permission: InstancePermissions.MANAGE_ACCESS,
    label: tk('Sign-in'),
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3M15 8l2 2" /></svg>,
  },
  {
    to: '/admin/messages',
    permission: InstancePermissions.MANAGE_ACCESS,
    label: tk('Messages'),
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9h8M8 12h5" /></svg>,
  },
  {
    // Safety (0.9.12): the filters every server is read by, ready-made lists, scam sites
    to: '/admin/safety',
    permission: InstancePermissions.MANAGE_SAFETY,
    label: tk('Safety'),
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>,
  },
  {
    to: '/admin/themes',
    permission: InstancePermissions.MANAGE_ACCESS,
    label: tk('Themes'),
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-1 2-2 0-1.5-1-2 0-3s3 0 5-1 2-3 2-3a9 9 0 0 0-9-9z" /><path d="M7.5 12h.01M9.5 7.5h.01M14.5 7h.01" /></svg>,
  },
  {
    to: '/admin/voice',
    permission: InstancePermissions.MANAGE_ACCESS,
    label: tk('Voice and video'),
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="6" width="13" height="12" rx="2.5" /><path d="M15.5 10.5l6-3.5v10l-6-3.5z" /></svg>,
  },
  {
    to: '/admin/email',
    label: tk('Email'),
    permission: InstancePermissions.MANAGE_EMAIL,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3.5 7l8.5 6 8.5-6" /></svg>,
  },
  {
    // Health (0.9.18): Slandr here (the version, and the check for a newer one) for the Creator and Manage access, and
    // for the Creator, how every service is, restarting them, the certificate, voice from this browser, memory and disk,
    // and the last day's errors
    to: '/admin/health',
    label: tk('Health'),
    permission: InstancePermissions.MANAGE_ACCESS,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12h4l2.5-6 5 12 2.5-6h4" /></svg>,
  },
  {
    // Storage (0.9.18): what fills the disk, measuring it, and cleaning up old files to make room
    to: '/admin/storage',
    label: tk('Storage'),
    permission: InstancePermissions.MANAGE_STORAGE,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="1.5" /><rect x="3" y="13" width="18" height="7" rx="1.5" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>,
  },
  {
    // Backups (0.9.18): whether the instance can be recovered; the Creator's alone (a backup holds every secret)
    to: '/admin/backups',
    label: tk('Backups'),
    permission: 'creator',
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1.5" /><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M12 12v5M9.5 14.5L12 17l2.5-2.5" /></svg>,
  },
  {
    to: '/admin/audit',
    label: tk('Audit log'),
    permission: InstancePermissions.VIEW_AUDIT_LOG,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2" /><path d="M9 8h6M9 12h6M9 16h3" /></svg>,
  },
  {
    to: '/admin/reset-requests',
    label: tk('Reset requests'),
    permission: InstancePermissions.RESET_PASSWORDS,
    icon: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M17 6l3 3M14 9l2 2" /></svg>,
  },
]

/** Slandr's pages, then the ones a module's client registered (lib/registry.ts). */
export function allAdminPages() {
  return [...ADMIN_PAGES, ...extraAdminPages]
}

/** The admin pages these permissions open. */
export function pagesFor(access: InstanceAccess | null) {
  return allAdminPages().filter((p) => canOpenInstanceAdmin(access)
    && (p.permission === null || (p.permission === 'creator' ? !!access?.isCreator
      : Array.isArray(p.permission) ? p.permission.some((one) => hasInstanceAccess(access, one)) : hasInstanceAccess(access, p.permission))))
}

/**
 * The backups' state for the Creator's nav (0.9.18): a red dot beside Backups when the last one failed, the backup
 * service stopped or the last copy off the machine failed, an amber one when there's been none in 3 days, from Home's
 * Instance health rows (asked for once if Home hasn't). Backups that never leave the machine get no dot: Home says so.
 */
function useBackupDot(): 'danger' | 'warn' | null {
  const creator = useAuthStore((s) => !!s.instance?.isCreator)
  const rows = useHealthStore((s) => s.rows)
  useEffect(() => { if (creator && !useHealthStore.getState().rows) inBackground(useHealthStore.getState().load()) }, [creator])
  const row = creator ? rows?.find((r) => r.kind === 'backup' && r.state !== 'local-only') : undefined
  return row?.kind === 'backup' ? (row.state === 'stale' ? 'warn' : 'danger') : null
}

/**
 * Health's state for the Creator's nav (0.9.18): a red dot beside Health when a service is down or stopped (or anything
 * else Health calls urgent), an amber one for the rest of what it found, from Home's Instance health rows.
 */
function useHealthDot(): 'danger' | 'warn' | null {
  const creator = useAuthStore((s) => !!s.instance?.isCreator)
  const rows = useHealthStore((s) => s.rows)
  const row = creator ? rows?.find((r) => r.kind === 'host') : undefined
  if (row?.kind !== 'host' || !row.problems.length) return null
  return row.problems.some((p) => problemWords(p).tone === 'danger') ? 'danger' : 'warn'
}

/** Call problems reported that no Admin has opened (0.9.16): the count beside Call reports, for Manage access. */
function useCallReportsUnread() {
  const access = useAuthStore((s) => s.instance)
  const reads = hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS)
  const unread = useCallReportsStore((s) => s.unread)
  useEffect(() => { if (reads) inBackground(useCallReportsStore.getState().loadUnread()) }, [reads])
  return reads ? unread ?? 0 : 0
}

/** Requests to host no one has answered (0.9.20): the count beside Hosting, for Manage users or Manage access. */
function useHostRequestsOpen() {
  const access = useAuthStore((s) => s.instance)
  const sees = hasInstanceAccess(access, InstancePermissions.MANAGE_USERS) || hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS)
  const open = useHostingStore((s) => s.open)
  useEffect(() => { if (sees) inBackground(useHostingStore.getState().loadAdmin()) }, [sees])
  return sees ? open ?? 0 : 0
}

/** Problems reported that no Admin has opened (0.9.19, part eleven): the count beside Problem reports, for Manage access. */
function useProblemReportsUnread() {
  const access = useAuthStore((s) => s.instance)
  const reads = hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS)
  const unread = useProblemReportsStore((s) => s.unread)
  useEffect(() => { if (reads) inBackground(useProblemReportsStore.getState().loadUnread()) }, [reads])
  return reads ? unread ?? 0 : 0
}

/** Instance admin frame (6.x): nav on the left, the page on the right. */
export function AdminLayout({ title, subtitle, children, wide, bare, flow, count, noun, subCounted, action, back }: {
  // A page that is one list: its number for the headline (see PageHeader)
  count?: number | null; noun?: Noun; subCounted?: string
  title: string; subtitle: ReactNode; children: ReactNode
  // The header's one action, at the column's right edge (Storage's Measure again)
  action?: ReactNode
  // A table, or an editor with two panes: the wider column
  wide?: boolean
  // The page draws its own header (a filter's editor)
  bare?: boolean
  // Sections that sit in two columns when the column is wide enough (.flow-2 in index.css, 0.9.16)
  flow?: boolean
  // A page under a page (a badge's, 0.9.19): where the phone's back arrow goes, Instance admin's menu otherwise
  back?: { to: string; label: string }
}) {
  const { t } = useTranslation()
  useTitle(title, t('Control panel'))
  // Instance admin's own words (0.9.20, the `admin` namespace), loaded with its pages in a language other than English
  useEffect(() => { void loadNamespace('admin') }, [])
  const access = useAuthStore((s) => s.instance)
  const instance = useInstanceStore((s) => s.info)
  const resetRequests = useInstanceStore((s) => s.resetRequests)
  const openReports = useSafetyStore((s) => s.openReports.instance ?? 0)
  const loadOpenReports = useSafetyStore((s) => s.loadOpenReports)
  const handlesReports = hasInstanceAccess(access, InstancePermissions.HANDLE_REPORTS)
  useEffect(() => { if (handlesReports) void loadOpenReports('instance') }, [handlesReports, loadOpenReports])
  const callReports = useCallReportsUnread()
  const problemReports = useProblemReportsUnread()
  const hostRequests = useHostRequestsOpen()
  const backupDot = useBackupDot()
  const healthDot = useHealthDot()
  const version = useAuthStore((s) => s.version)
  const mailServerWaiting = useAuthStore((s) => s.mailServerWaiting)
  const { slot, slotRef } = useSaveSlot(wide)
  const page = usePage()
  const nav = useNavOnPage('admin')
  return (
    <div ref={page.ref} className={`flex h-screen overflow-hidden bg-paper ${page.className}`} style={page.style}>
      <nav ref={nav} aria-label={t('Control panel')} className={sideNav}>
        <Link to="/" className="flex h-11 items-center gap-1.5 rounded-10 px-2.5 text-sm font-medium text-ink no-underline row-bar hover:bg-hover">
          <BackChevron />
          {t('Back to chat')}
        </Link>
        <div className="px-2.5 pb-5 pt-6">
          <div className="font-display text-[28px] font-semibold tracking-tight">{t('Control panel')}</div>
          <div className="mt-0.5 text-[13px] text-muted">{instance?.name}</div>
        </div>
        {pagesFor(access).map((item) => (
          <NavLink key={item.to} to={item.to}
            className={({ isActive }) => `mb-0.5 flex h-11 items-center gap-3 rounded-10 px-2.5 text-[15px] text-ink no-underline ${isActive ? 'bg-selected font-semibold' : 'font-medium row-bar hover:bg-hover'}`}>
            <span className="flex w-5 justify-center">{item.icon}</span>
            <span className="flex-1">{t(item.label)}</span>
            {item.to === '/admin/reports' && openReports > 0 && (
              <span role="img" aria-label={t('{{count}} open', { count: openReports })} className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">{openReports}</span>
            )}
            {item.to === '/admin/call-reports' && callReports > 0 && (
              <span role="img" aria-label={t('{{count}} new', { count: callReports })} className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">{callReports}</span>
            )}
            {item.to === '/admin/problem-reports' && problemReports > 0 && (
              <span role="img" aria-label={t('{{count}} new', { count: problemReports })} className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">{problemReports}</span>
            )}
            {item.to === '/admin/hosting' && hostRequests > 0 && (
              <span role="img" aria-label={t('{{count}} waiting', { count: hostRequests })} className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">{hostRequests}</span>
            )}
            {item.to === '/admin/reset-requests' && resetRequests > 0 && (
              <span role="img" aria-label={t('{{count}} open', { count: resetRequests })} className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">{resetRequests}</span>
            )}
            {/* A mail server someone proposed, waiting for the Creator's answer (0.9.13) */}
            {item.to === '/admin/email' && mailServerWaiting && (
              <span role="img" aria-label={t('1 waiting for you')} className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">1</span>
            )}
            {/* Something Health found wrong (0.9.18) */}
            {item.to === '/admin/health' && healthDot && (
              <span role="img" aria-label={healthDot === 'danger' ? t('Something needs you now') : t('Something needs a look')} className={`h-2.5 w-2.5 rounded-full ${healthDot === 'danger' ? 'bg-danger' : 'bg-warn'}`} />
            )}
            {/* The last backup failed, or none in 3 days (0.9.18) */}
            {item.to === '/admin/backups' && backupDot && (
              <span role="img" aria-label={backupDot === 'danger' ? t('Backups need you now') : t('No backup in 3 days')} className={`h-2.5 w-2.5 rounded-full ${backupDot === 'danger' ? 'bg-danger' : 'bg-warn'}`} />
            )}
          </NavLink>
        ))}
        <div className="flex-1" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2.5 pt-3">
          <PoweredBy />
          {version && <span className="text-xs text-muted">{version}</span>}
          <SourceLink />
        </div>
      </nav>
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Phones: the instance under the title, never cut; the sentence opens the page, as on account pages. */}
        <PhoneHeader back={back ?? { to: '/admin', label: t('Back to the Control panel') }} title={title} sub={instance?.name} />
        {/* The disk running low (0.9.18), across every page, for whoever holds Manage storage */}
        <DiskStrip long />
        {/* Two-factor authentication off for whoever runs the instance (E5, 0.9.18): asked on every page */}
        <TwoFactorStrip />
        <div className={`relative min-h-0 flex-1 overflow-y-auto pb-20 pt-4 md:pt-12 ${columnGutter}`}>
          <SaveSlotProvider value={slot}>
            <div className={`settings-col ${columnWidth(wide)}`}>
              {/* The same header as account and server settings (0.9.13): in the column, scrolling with the page. */}
              {!bare && <PageHeader title={title} sub={subtitle} count={count} noun={noun} subCounted={subCounted} action={action} />}
              <PageBoundary>{flow ? <div className="flow-2">{children}</div> : children}</PageBoundary>
            </div>
          </SaveSlotProvider>
        </div>
        <div ref={slotRef} className="shrink-0" />
      </main>
    </div>
  )
}


// The phone menu's groups (6.1), in this order.
const MENU_GROUPS: { label: string; pages: string[] }[] = [
  { label: tk('People'), pages: ['/admin/users', '/admin/reports', '/admin/call-reports', '/admin/problem-reports', '/admin/roles', '/admin/hosting', '/admin/badges', '/admin/reset-requests'] },
  { label: tk('Servers and chat'), pages: ['/admin/servers', '/admin/messages', '/admin/safety', '/admin/voice'] },
  { label: tk('The instance'), pages: ['/admin/about', '/admin/themes', '/admin/access', '/admin/sign-in', '/admin/email', '/admin/health', '/admin/storage', '/admin/backups', '/admin/audit'] },
]

/** The groups with a module's pages (lib/registry.ts) in theirs, new groups after, the ungrouped under "More". */
function menuGroups() {
  const groups = MENU_GROUPS.map((g) => ({ ...g, pages: [...g.pages] }))
  // A page of ours no group names still shows, under "More" (Themes was missing from phones through 0.9.13)
  const named = new Set(MENU_GROUPS.flatMap((g) => g.pages))
  const ungrouped: { to: string; group?: string }[] = ADMIN_PAGES.filter((p) => !named.has(p.to))
  for (const page of [...ungrouped, ...extraAdminPages]) {
    const label = page.group ?? tk('More')
    const group = groups.find((g) => g.label === label) ?? (groups.push({ label, pages: [] }), groups[groups.length - 1])
    group.pages.push(page.to)
  }
  return groups
}

/** Instance admin on a phone (6.1): every page you can open, with how it's set. */
export function AdminMenu() {
  const { t } = useTranslation()
  useTitle(t('Control panel'))
  const access = useAuthStore((s) => s.instance)
  const info = useInstanceStore((s) => s.info)
  const resetRequests = useInstanceStore((s) => s.resetRequests)
  const openReports = useSafetyStore((s) => s.openReports.instance ?? 0)
  const loadOpenReports = useSafetyStore((s) => s.loadOpenReports)
  const version = useAuthStore((s) => s.version)
  const mailServerWaiting = useAuthStore((s) => s.mailServerWaiting)
  const handlesReports = hasInstanceAccess(access, InstancePermissions.HANDLE_REPORTS)
  useEffect(() => { if (handlesReports) void loadOpenReports('instance') }, [handlesReports, loadOpenReports])
  const callReports = useCallReportsUnread()
  const problemReports = useProblemReportsUnread()
  const hostRequests = useHostRequestsOpen()
  const backupDot = useBackupDot()
  const healthDot = useHealthDot()
  const pages = pagesFor(access)
  const providers = info?.signInProviders.length ?? 0
  const value: Record<string, string | undefined> = {
    // Whether visitors see the front page (0.9.18; it said whether About was written)
    '/admin/about': info ? (info.landingPage !== false && info.publicServers !== false && info.hasPublicServers ? t('On') : t('Off')) : undefined,
    '/admin/messages': info ? (info.linkPreviews ? t('Previews on') : t('Previews off')) : undefined,
    '/admin/voice': info ? (info.voiceEnabled ? t('On') : t('Off')) : undefined,
    // ("Open" a state, not a door: its own context, so a language can say it differently from the verb)
    '/admin/access': info ? (info.openRegistration ? t('Open', { context: 'state' }) : t('Invite only')) : undefined,
    '/admin/sign-in': info ? (providers ? t('{{count}} providers', { count: providers, defaultValue_one: '{{count}} provider' }) : t('Email only')) : undefined,
    '/admin/email': mailServerWaiting ? t('Waiting for you') : info ? (info.emailEnabled ? t('Set up') : t('Not set up')) : undefined,
    '/admin/backups': backupDot === 'danger' ? t('Needs you') : backupDot === 'warn' ? t('None in 3 days') : undefined,
    '/admin/health': healthDot === 'danger' ? t('Needs you') : healthDot === 'warn' ? t('A look') : undefined,
  }
  const badge: Record<string, number> = { '/admin/reports': openReports, '/admin/call-reports': callReports, '/admin/problem-reports': problemReports, '/admin/hosting': hostRequests, '/admin/reset-requests': resetRequests, '/admin/email': mailServerWaiting ? 1 : 0 }
  const badgeLabel: Record<string, string> = { '/admin/email': t('1 waiting for you'), '/admin/call-reports': t('{{count}} new', { count: callReports }), '/admin/problem-reports': t('{{count}} new', { count: problemReports }), '/admin/hosting': t('{{count}} waiting', { count: hostRequests }) }
  // "you are a Host", "you are an Admin": English's article chosen by the rank's first letter, each a whole phrase
  const rank = access ? rankName(access) : ''
  const youAre = access ? (/^[aeiou]/i.test(rank) ? t('you are an {{rank}}', { rank }) : t('you are a {{rank}}', { rank })) : ''
  return (
    <PhoneMenu back={{ to: '/settings', label: t('Back to Your account') }} title={t('Control panel')} sub={`${info?.name ?? ''}${youAre ? ` · ${youAre}` : ''}`}
      footer={version}>
      <TwoFactorStrip inset />
      {menuGroups().map((g) => {
        const here = g.pages.map((to) => pages.find((p) => p.to === to)).filter((p) => !!p)
        return here.length > 0 && (
          <MenuGroup key={g.label} label={t(g.label)}>
            {here.map((p) => <MenuRow key={p.to} to={p.to} icon={p.icon} label={t(p.label)} value={value[p.to]} badge={badge[p.to]} badgeLabel={badgeLabel[p.to]} />)}
          </MenuGroup>
        )
      })}
    </PhoneMenu>
  )
}
