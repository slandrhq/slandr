import { Trans, useTranslation } from 'react-i18next'
import { ServerThemeOnScreen } from './lib/serverThemes'
import { OwnThemeToast } from './components/layout/OwnThemeToast'
import { UndoToast } from './components/badges/UndoToast'
import { DesktopShell } from './components/layout/DesktopShell'
import { desktop } from './lib/desktop'
import { useEffect, useState, lazy, Suspense } from 'react'
import { PageBones } from './components/ui/Bones'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { ErrorBoundary, TestThrow } from './components/ui/ErrorBoundary'
import { InstancePermissions, canOpenInstanceAdmin, hasInstanceAccess } from '@slandr/shared'
import { useAuthStore } from './stores/authStore'
import { endSession } from './lib/auth-client'
import { useInstanceStore } from './stores/instanceStore'
import { useSocket } from './hooks/useSocket'
import { nextPath } from './components/ui/AuthCard'
import { signInFrom } from './lib/nextPath'
import { AdminMenu, pagesFor } from './components/layout/AdminLayout'
import { PasswordFirst } from './components/layout/PasswordFirst'
import { extraAdminPages } from './lib/registry'
import { useDesktop } from './lib/media'
import { lastChannel } from './lib/lastChannel'
import { VoiceNotices } from './components/voice/VoiceNotices'
import { CallRings } from './components/voice/CallRings'
import { CallReportHost } from './components/voice/CallReportDialog'
import { CaptureHost } from './components/voice/CaptureDialog'
import { ProblemReportHost } from './components/ProblemReportDialog'
import { SignOutHost } from './components/SignOutDialog'
import { NoticeToasts } from './components/chat/NoticeToasts'
import { ConfirmFirstHost } from './components/account/ConfirmFirst'
import { DeviceGates } from './components/e2ee/DeviceGates'
import { InstalledApp } from './components/layout/InstalledApp'
import { LeaveGuard } from './components/layout/LeaveGuard'
import { FocusOnArrive } from './components/layout/Arrive'
import { Spoken } from './lib/spoken'
import { PageTurns, usePlace } from './lib/pageMotion'
import { preloadEmoji } from './lib/emoji'
import { whenIdle } from './lib/whenIdle'
import { useTrailPages } from './lib/trailPages'
import { loadNamespace } from './lib/i18n'

// A page drawn from the `admin` namespace (Server settings, Instance admin, adding a bot: 0.9.20) waits for its words
// with its own chunk, so its first paint is already in the reader's language; words that don't come leave English, never
// a page that fails to open
const withAdmin = <T,>(page: Promise<T>) => Promise.all([page, loadNamespace('admin').catch(() => undefined)]).then(([m]) => m)

const Login = lazy(() => import('./pages/Login'))
const Register = lazy(() => import('./pages/Register'))
const ProviderSignIn = lazy(() => import('./pages/ProviderSignIn'))
const AdminSignIn = lazy(() => withAdmin(import('./pages/admin/SignIn')))
const AdminReports = lazy(() => withAdmin(import('./pages/admin/Reports')))
const AdminCallReports = lazy(() => withAdmin(import('./pages/admin/CallReports')))
const AdminProblemReports = lazy(() => withAdmin(import('./pages/admin/ProblemReports')))
const Home = lazy(() => import('./pages/Home'))
const HomePage = lazy(() => import('./pages/Home').then((m) => ({ default: m.HomePage })))
const DirectMessage = lazy(() => import('./pages/DirectMessage'))
const DmCall = lazy(() => import('./pages/DmCall'))
const Conversations = lazy(() => import('./pages/Conversations'))
const Friends = lazy(() => import('./pages/Friends'))
const Mentions = lazy(() => import('./pages/Mentions'))
const FollowedThreads = lazy(() => import('./pages/FollowedThreads'))
const FriendLink = lazy(() => import('./pages/FriendLink'))
const AddBot = lazy(() => withAdmin(import('./pages/AddBot')))
const ServerMedia = lazy(() => import('./pages/Media').then((m) => ({ default: m.ServerMedia })))
const ServerSearch = lazy(() => import('./pages/Search').then((m) => ({ default: m.ServerSearch })))
const DmSearch = lazy(() => import('./pages/Search').then((m) => ({ default: m.DmSearch })))
const Channel = lazy(() => import('./pages/Channel'))
const ServerRedirect = lazy(() => import('./pages/Channel').then((m) => ({ default: m.ServerRedirect })))
const AcceptInvite = lazy(() => import('./pages/AcceptInvite'))
const Setup = lazy(() => import('./pages/Setup'))
const ChannelSettings = lazy(() => import('./pages/ChannelSettings'))
const ServerEvents = lazy(() => import('./pages/ServerEvents'))
const ServerSettings = lazy(() => withAdmin(import('./pages/ServerSettings')))
const AccountSettings = lazy(() => import('./pages/account/AccountSettings'))
const Reactivate = lazy(() => import('./pages/Reactivate'))
const Deactivated = lazy(() => import('./pages/Reactivate').then((m) => ({ default: m.Deactivated })))
const AdminAccess = lazy(() => withAdmin(import('./pages/admin/Access')))
const AdminMessages = lazy(() => withAdmin(import('./pages/admin/Messages')))
const AdminSafety = lazy(() => withAdmin(import('./pages/admin/Safety')))
const AdminThemes = lazy(() => withAdmin(import('./pages/admin/Themes')))
const AdminVoice = lazy(() => withAdmin(import('./pages/admin/Voice')))
const AdminStorage = lazy(() => withAdmin(import('./pages/admin/Storage')))
const AdminBackups = lazy(() => withAdmin(import('./pages/admin/Backups')))
const AdminHealth = lazy(() => withAdmin(import('./pages/admin/Health')))
const AdminHealthErrors = lazy(() => withAdmin(import('./pages/admin/HealthErrors')))
const AdminHealthReport = lazy(() => withAdmin(import('./pages/admin/HealthReport')))
const AdminEmail = lazy(() => withAdmin(import('./pages/admin/Email')))
const AdminUsers = lazy(() => withAdmin(import('./pages/admin/Users')))
const AdminRoles = lazy(() => withAdmin(import('./pages/admin/Roles')))
const AdminAuditLog = lazy(() => withAdmin(import('./pages/admin/AuditLog')))
const AdminServers = lazy(() => withAdmin(import('./pages/admin/Servers')))
const AdminAbout = lazy(() => withAdmin(import('./pages/admin/About')))
const About = lazy(() => import('./pages/About'))
const Privacy = lazy(() => import('./pages/Privacy'))
const Source = lazy(() => import('./pages/Source'))
const Guide = lazy(() => import('./pages/Guide'))
const ServerWelcome = lazy(() => import('./pages/ServerWelcome'))
const Verified = lazy(() => import('./pages/Verified'))
const Removed = lazy(() => import('./pages/Removed'))
const NotFoundPage = lazy(() => import('./pages/NotFound'))
const ServerImport = lazy(() => import('./pages/ServerImport'))
const FindServer = lazy(() => import('./pages/FindServer'))
const PublicServerPage = lazy(() => import('./pages/PublicServerPage'))
const AdminResetRequests = lazy(() => withAdmin(import('./pages/admin/ResetRequests')))
const AdminHosting = lazy(() => withAdmin(import('./pages/admin/Hosting')))
const AdminBadges = lazy(() => withAdmin(import('./pages/admin/Badges')))
const ForgotPassword = lazy(() => import('./pages/PasswordReset'))
const ResetPassword = lazy(() => import('./pages/PasswordReset').then((m) => ({ default: m.ResetPassword })))

// The page this address opens starts arriving with the app (0.9.13), not after the session has answered: two round
// trips sooner on a slow connection. A channel or a conversation by its link; and the app's own address for someone
// who has had a channel open here, whom it sends back there. Anyone else is on their way to sign in, and waits for nothing.
const opening = location.pathname
if (opening.startsWith('/channels/') || (opening === '/' && lastChannel())) void import('./pages/Channel').catch(() => {})
else if (opening.startsWith('/dms/')) void import('./pages/DirectMessage').catch(() => {})
if (opening === '/' && lastChannel()) void import('./pages/Home').catch(() => {})

// The two pages a signed-in person goes to next, a channel and the Dashboard (0103-first-hour-2), fetched once the page
// on screen has drawn (no whole page on its way: PageBones' `.loading`) and the app is idle: a page whose code hasn't
// come keeps the one being left on screen, at the new address, until it does (a new server's #chat after Create server,
// the Dashboard after Setup). Also while Setup's last step shows (its account step signs in). Signed out, nothing.
function usePagesAhead(signedIn: boolean) {
  useEffect(() => {
    if (!signedIn) return
    let stopped = false
    let cancel = () => {}
    const fetchBoth = () => { void import('./pages/Channel').catch(() => {}); void import('./pages/Home').catch(() => {}) }
    const drawn = () => {
      if (stopped) return
      if (document.querySelector('.loading[aria-busy="true"]')) window.setTimeout(drawn, 250)
      else cancel = whenIdle(fetchBoth, 3000)
    }
    // (fix 2) Only after a real paint: the first frame's callback runs before that frame is painted, and with no
    // skeleton yet on the page the idle fetch could start before anything was drawn. The browser's first-contentful-paint
    // where it reports one (in a tab not shown, that waits until it is), else two frames.
    cancel = afterFirstPaint(drawn)
    return () => { stopped = true; cancel() }
  }, [signedIn])
}

function afterFirstPaint(go: () => void): () => void {
  if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('paint')) {
    let done = false
    const observer = new PerformanceObserver((list) => {
      if (done || !list.getEntriesByName('first-contentful-paint').length) return
      done = true
      observer.disconnect()
      go()
    })
    observer.observe({ type: 'paint', buffered: true })
    return () => { done = true; observer.disconnect() }
  }
  let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(go) })
  return () => cancelAnimationFrame(frame)
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, isInitialized } = useAuthStore()
  if (!isInitialized) return <PageBones />
  // (from the address the browser shows, not the router's, which may still be the page being left: lib/nextPath.ts)
  if (!user) return <Navigate to={signInFrom()} replace />
  // A deactivated account can only come back first (1.5).
  if (user.deactivatedAt) return <Navigate to="/reactivate" replace />
  return <>{children}</>
}

// Signed-in users have no business on the sign-in pages. This also fires the
// moment sign-in or sign-up succeeds, so it must honor ?next= the same way the
// pages do; otherwise it wins the race and drops invitees on the home screen.
function GuestOnly({ children }: { children: React.ReactNode }) {
  const { user, isInitialized } = useAuthStore()
  const location = useLocation()
  if (!isInitialized) return <PageBones />
  if (user) return <Navigate to={nextPath(location.search)} replace />
  return <>{children}</>
}

// The Creator and Admins only. Everyone else gets the home screen.
function RequireAdmin({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  const instance = useAuthStore((s) => s.instance)
  // Their role runs the instance but the account has no password (0.9.13): one page that says what to do
  if (user && instance?.passwordFirst) return <RequireAuth><PasswordFirst /></RequireAuth>
  if (user && instance && !canOpenInstanceAdmin(instance)) return <Navigate to="/" replace />
  return <RequireAuth>{children}</RequireAuth>
}

// /admin: on phones the menu of pages (6.1); on computers the first page your role opens. Users and Roles open for
// everyone in Instance admin, so a role that acts on nobody's account (Manage storage alone, 0.9.18) lands on the
// first page its own permissions open instead.
function AdminHome() {
  const access = useAuthStore((s) => s.instance)
  const desktop = useDesktop()
  if (!desktop) return <AdminMenu />
  const pages = pagesFor(access)
  const people = access?.isCreator || hasInstanceAccess(access, InstancePermissions.MANAGE_USERS) || hasInstanceAccess(access, InstancePermissions.MANAGE_ROLES)
    || hasInstanceAccess(access, InstancePermissions.RESET_PASSWORDS) || hasInstanceAccess(access, InstancePermissions.REMOVE_AVATARS)
  const first = (people ? null : pages.find((p) => p.permission !== null)) ?? pages[0]
  return <Navigate to={first?.to ?? '/'} replace />
}

// Until first-run setup is done there's nothing else to do: every page goes
// to /setup. (The Setup page sends people away once it's done.)
function InstanceGate({ children }: { children: React.ReactNode }) {
  // The desktop app's own pages standing in while the instance's own can't be reached (0.10.0 P1): its strip on top of
  // whatever shows, Unreachable included, which has no header of its own
  const body = <InstanceGateBody>{children}</InstanceGateBody>
  if (!desktop?.instance.standIn) return body
  return (
    <div className="flex h-screen flex-col">
      <StandInStrip />
      <div className="min-h-0 flex-1 [&>*]:!h-full">{body}</div>
    </div>
  )
}

/** The desktop app (0.10.0 P1, board P1Offline): the app's own pages stand in while the instance can't be reached. */
function StandInStrip() {
  const { t } = useTranslation()
  const host = window.location.host
  return (
    <div role="status" className="flex min-h-12 shrink-0 items-center gap-3.5 border-b border-warn/40 bg-warn/15 px-6 py-2 text-[14px] leading-normal text-ink">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-warn"><path d="M12 20h.01" /><path d="M8.5 16.4a5 5 0 0 1 7 0" /><path d="M5 12.9a10 10 0 0 1 5.2-2.7" /><path d="M19 12.9a10 10 0 0 0-2.4-1.9" /><path d="M2 8.8a15 15 0 0 1 4.2-2.6" /><path d="M22 8.8a15 15 0 0 0-11.3-3.7" /><path d="m2 2 20 20" /></svg>
      <span className="min-w-0 flex-1"><Trans t={t}><strong>Showing the app’s own pages while {{ host }} can’t be reached.</strong> Its own pages come back when it answers.</Trans></span>
    </div>
  )
}

function InstanceGateBody({ children }: { children: React.ReactNode }) {
  const { info, failed: noInstance } = useInstanceStore()
  // Or the server won't say who this is (authStore's initialize goes on asking, and the app opens when it's answered)
  const failed = useAuthStore((s) => s.unreachable) || noInstance
  const twoCookies = useAuthStore((s) => s.duplicateCookie)
  const location = useLocation()
  if (twoCookies) return <TwoCookies />
  if (failed) return <Unreachable />
  if (!info) return <PageBones />
  if (!info.setupComplete && location.pathname !== '/setup') return <Navigate to="/setup" replace />
  return <>{children}</>
}

// The browser sent this site's sign-in cookie twice (0.10.0): another site under the same domain may have set one. The
// server refused it and cleared every copy it could; signing out clears what's left, then the sign-in page.
function TwoCookies() {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const again = async () => {
    setBusy(true)
    // (the sign-in page loads only once the sign-out has its answer, so that answer can't land after a new sign-in's)
    await endSession()
    location.assign('/login')
  }
  return (
    <div className="loading flex-col gap-3 px-4 text-center">
      <strong className="font-display text-2xl font-semibold text-ink">{t('Sign in again')}</strong>
      <span className="max-w-[440px]">{t('Your browser sent this site’s sign-in cookie twice, so neither was used. Another site under the same domain may have set one. This site has cleared them: sign in again.')}</span>
      <button type="button" disabled={busy} onClick={() => void again()} className="h-9 rounded-pill border border-edge px-4 text-sm font-semibold text-ink hover:bg-hover">{t('Sign in again')}</button>
    </div>
  )
}

// The app opened (from its cache) but the server can't be reached: offline,
// or the server is down. Tries again when the device is back online.
function Unreachable() {
  const { t } = useTranslation()
  useEffect(() => {
    const retry = () => location.reload()
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [])
  if (!navigator.onLine) {
    return (
      <div className="loading flex-col gap-1 px-4 text-center">
        <strong className="font-display text-2xl font-semibold text-ink">{t("You're offline")}</strong>
        <span>{t("Slandr will connect when you're back online.")}</span>
      </div>
    )
  }
  return (
    <div className="loading flex-col gap-3 px-4 text-center">
      <span>{t("Can't reach the server.")}</span>
      <button type="button" onClick={() => location.reload()} className="h-9 rounded-pill border border-edge px-4 text-sm font-semibold text-ink hover:bg-hover">{t('Try again')}</button>
    </div>
  )
}

function AppRoutes() {
  useSocket()
  // Pages opened, by kind, for Report a problem's trail (0.9.19, part eleven)
  useTrailPages()
  // The emoji pickers' list, loaded once the signed-in app is idle (0.9.16), so the first picker opens with it
  const signedIn = useAuthStore((s) => !!s.user)
  useEffect(() => (signedIn ? preloadEmoji() : undefined), [signedIn])
  usePagesAhead(signedIn)
  // Another place is another page, also where the same page would draw both (0.9.13)
  const place = usePlace()
  return (
    <Suspense fallback={<PageBones />}>
      {/* The app's one live region (0.9.13), and where the keyboard lands on a new page */}
      <Spoken />
      <FocusOnArrive />
      <VoiceNotices />
      {/* Calls in DMs and groups ringing you (0.9.18): a card at the top right on any page, the whole screen on a phone */}
      <CallRings />
      {/* Report a call problem (0.9.16): asked for from the call's menu, or the channel's page after a call */}
      <CallReportHost />
      {/* Share a capture device (0.10.2): from Share's menu, or a device chosen in the desktop app's picker */}
      <CaptureHost />
      {/* Report a problem (0.9.19, part eleven): from the account menu, the phone's sheet, the desktop app's Help menu */}
      <ProblemReportHost />
      {/* Sign out (0.10.0 E2-5): a small dialog first where this browser is one of the account's encryption devices */}
      <SignOutHost />
      {desktop && <DesktopShell />}
      <NoticeToasts />
      {/* A server's own theme while you're inside it (0.9.18, part ten) */}
      <ServerThemeOnScreen />
      <OwnThemeToast />
      {/* A badge given or taken (0.9.19), with Undo */}
      <UndoToast />
      {/* Confirm it's you, wherever the server asks for it (0.9.18): over the dialog that asked */}
      <ConfirmFirstHost />
      <DeviceGates />
      <InstalledApp />
      {/* Going from one place to another, the new page arrives and the one you leave fades under it (0.9.13) */}
      <PageTurns />
      <InstanceGate>
      <Routes key={place}>
        <Route path="/setup" element={<Setup />} />
        <Route path="/admin" element={<RequireAdmin><AdminHome /></RequireAdmin>} />
        <Route path="/admin/users" element={<RequireAdmin><AdminUsers /></RequireAdmin>} />
        <Route path="/admin/roles" element={<RequireAdmin><AdminRoles /></RequireAdmin>} />
        <Route path="/admin/hosting" element={<RequireAdmin><AdminHosting /></RequireAdmin>} />
        {/* Badges (0.9.19, part nine): the instance's, and one badge's page */}
        <Route path="/admin/badges" element={<RequireAdmin><AdminBadges /></RequireAdmin>} />
        <Route path="/admin/badges/:badgeId" element={<RequireAdmin><AdminBadges /></RequireAdmin>} />
        <Route path="/admin/audit" element={<RequireAdmin><AdminAuditLog /></RequireAdmin>} />
        <Route path="/admin/servers" element={<RequireAdmin><AdminServers /></RequireAdmin>} />
        <Route path="/admin/about" element={<RequireAdmin><AdminAbout /></RequireAdmin>} />
        <Route path="/admin/access" element={<RequireAdmin><AdminAccess /></RequireAdmin>} />
        <Route path="/admin/sign-in" element={<RequireAdmin><AdminSignIn /></RequireAdmin>} />
        <Route path="/admin/reports" element={<RequireAdmin><AdminReports /></RequireAdmin>} />
        <Route path="/admin/call-reports" element={<RequireAdmin><AdminCallReports /></RequireAdmin>} />
        <Route path="/admin/problem-reports" element={<RequireAdmin><AdminProblemReports /></RequireAdmin>} />
        <Route path="/admin/messages" element={<RequireAdmin><AdminMessages /></RequireAdmin>} />
        <Route path="/admin/safety" element={<RequireAdmin><AdminSafety /></RequireAdmin>} />
        <Route path="/admin/themes" element={<RequireAdmin><AdminThemes /></RequireAdmin>} />
        <Route path="/admin/voice" element={<RequireAdmin><AdminVoice /></RequireAdmin>} />
        <Route path="/admin/email" element={<RequireAdmin><AdminEmail /></RequireAdmin>} />
        <Route path="/admin/health" element={<RequireAdmin><AdminHealth /></RequireAdmin>} />
        <Route path="/admin/health/errors" element={<RequireAdmin><AdminHealthErrors /></RequireAdmin>} />
        <Route path="/admin/health/report" element={<RequireAdmin><AdminHealthReport /></RequireAdmin>} />
        <Route path="/admin/storage" element={<RequireAdmin><AdminStorage /></RequireAdmin>} />
        <Route path="/admin/backups" element={<RequireAdmin><AdminBackups /></RequireAdmin>} />
        <Route path="/admin/reset-requests" element={<RequireAdmin><AdminResetRequests /></RequireAdmin>} />
        {/* A module's admin pages (lib/registry.ts, 0.9.1) */}
        {extraAdminPages.map((p) => <Route key={p.to} path={p.to} element={<RequireAdmin>{p.element}</RequireAdmin>} />)}
        <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
        <Route path="/register" element={<GuestOnly><Register /></GuestOnly>} />
        <Route path="/sign-in/provider" element={<ProviderSignIn />} />
        <Route path="/forgot-password" element={<GuestOnly><ForgotPassword /></GuestOnly>} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/verified" element={<Verified />} />
        <Route path="/removed/:serverId" element={<RequireAuth><Removed /></RequireAuth>} />
        <Route path="/i/:code" element={<AcceptInvite />} />
        <Route path="/s/:slug" element={<PublicServerPage />} />
        <Route path="/reactivate" element={<Reactivate />} />
        <Route path="/deactivated" element={<Deactivated />} />
        <Route path="/" element={<RequireAuth><Home /></RequireAuth>} />
        <Route path="/home" element={<RequireAuth><HomePage /></RequireAuth>} />
        {/* About <instance> (0.7.2): anyone can read it, signed in or not. */}
        <Route path="/about" element={<About />} />
        {/* The privacy notice (1.0.0): anyone can read it, signed in or not. */}
        <Route path="/privacy" element={<Privacy />} />
        {/* What runs here and where its source is (1.0.0): anyone can read it, signed in or not; Source code links here. */}
        <Route path="/source" element={<Source />} />
        <Route path="/guide" element={<RequireAuth><Guide /></RequireAuth>} />
        <Route path="/import" element={<RequireAuth><ServerImport /></RequireAuth>} />
        <Route path="/servers/find" element={<RequireAuth><FindServer /></RequireAuth>} />
        <Route path="/friend/:code" element={<RequireAuth><FriendLink /></RequireAuth>} />
        <Route path="/bots/:botId" element={<RequireAuth><AddBot /></RequireAuth>} />
        {/* Home's lists as pages (0.9.13): each card's "All …" */}
        <Route path="/friends" element={<RequireAuth><Friends /></RequireAuth>} />
        <Route path="/dms" element={<RequireAuth><Conversations /></RequireAuth>} />
        <Route path="/mentions" element={<RequireAuth><Mentions /></RequireAuth>} />
        <Route path="/threads" element={<RequireAuth><FollowedThreads /></RequireAuth>} />
        <Route path="/dms/:channelId" element={<RequireAuth><DirectMessage /></RequireAuth>} />
        <Route path="/dms/:channelId/search" element={<RequireAuth><DmSearch /></RequireAuth>} />
        <Route path="/dms/:channelId/call" element={<RequireAuth><DmCall /></RequireAuth>} />
        <Route path="/servers/:serverId/search" element={<RequireAuth><ServerSearch /></RequireAuth>} />
        <Route path="/servers/:serverId/media" element={<RequireAuth><ServerMedia /></RequireAuth>} />
        <Route path="/servers/:serverId/events" element={<RequireAuth><ServerEvents /></RequireAuth>} />
        <Route path="/channels/:serverId" element={<RequireAuth><ServerRedirect /></RequireAuth>} />
        <Route path="/channels/:serverId/:channelId" element={<RequireAuth><Channel /></RequireAuth>} />
        <Route path="/channels/:serverId/:channelId/settings" element={<RequireAuth><ChannelSettings /></RequireAuth>} />
        <Route path="/channels/:serverId/:channelId/settings/:section" element={<RequireAuth><ChannelSettings /></RequireAuth>} />
        <Route path="/settings" element={<RequireAuth><AccountSettings /></RequireAuth>} />
        <Route path="/settings/:section" element={<RequireAuth><AccountSettings /></RequireAuth>} />
        <Route path="/servers/:serverId/welcome" element={<RequireAuth><ServerWelcome /></RequireAuth>} />
        <Route path="/servers/:serverId/settings" element={<RequireAuth><ServerSettings /></RequireAuth>} />
        <Route path="/servers/:serverId/settings/:section" element={<RequireAuth><ServerSettings /></RequireAuth>} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      </InstanceGate>
    </Suspense>
  )
}

export default function App() {
  const initialize = useAuthStore((s) => s.initialize)
  const loadInstance = useInstanceStore((s) => s.load)
  useEffect(() => {
    initialize()
    void loadInstance()
  }, [initialize, loadInstance])
  return (
    // A page that fails to draw shows a panel with Reload and Go back, not a grey screen (0.9.16, ui/ErrorBoundary)
    <ErrorBoundary whole>
      <BrowserRouter>
        <TestThrow where="app" />
        <LeaveGuard>
          <AppRoutes />
        </LeaveGuard>
      </BrowserRouter>
    </ErrorBoundary>
  )
}
