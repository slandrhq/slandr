import { create } from 'zustand'
import { disablePush } from '../lib/pwa'
import { forgetDrafts } from '../lib/drafts'
import { forgetLock } from '../lib/e2eeLock'
import { useVoiceStore } from './voiceStore'
import type { BannerDesign, InstanceAccess } from '@slandr/shared'
import { api, whenUnauthorized } from '../lib/api'
import { authClient, endSession } from '../lib/auth-client'
import { dropPending, keepPending, pendingSignOut, SIGN_OUT_PENDING, stillLeaving, takeProviderStart } from '../lib/signOut'
import { connectSocket, disconnectSocket } from '../lib/socket'
import { effectiveAppearance, applyAppearance, settleInstanceTheme } from '../lib/appearance'
import { cancelPendingReads } from '../lib/readState'
import { useMessageStore } from './messageStore'
import { useServerStore } from './serverStore'
import { useTransferStore } from './transferStore'
import { useDmStore } from './dmStore'
import { useMentionsStore } from './mentionsStore'
import { resetHome } from './homeStore'
import { useFollowedThreadsStore } from './followedThreadsStore'
import { useFriendStore } from './friendStore'
import type { ThemeFile } from '@slandr/shared'
import { useNotifyStore } from './notifyStore'
import { useCallReportsStore } from './callReportsStore'
import { useProblemReportsStore } from './problemReportsStore'
import { useHostingStore } from './hostingStore'
import { clearActionTrail } from '../lib/actionTrail'
import { clearRecentErrors } from '../lib/problemDetails'
import { sendDeviceMark } from '../lib/deviceMark'

export interface AuthUser {
  id: string
  name: string
  email: string
  // When the account was made (the Guide's card greets new accounts)
  createdAt?: string | Date
  // Confirmed by a link (6.4); needed to post where verification is on
  emailVerified?: boolean
  // Your photo (whether or not it shows: avatarStyle)
  image?: string | null
  // A letter avatar (5.2): letter and color (null: the defaults); letter or photo
  avatarLetter?: string | null
  avatarColor?: string | null
  avatarStyle?: 'letter' | 'photo' | null
  // "About" on your profile
  bio?: string | null
  // Online, or invisible (others see you offline)
  presenceStatus?: 'online' | 'away' | 'invisible'
  // Set while the account is deactivated (only reactivating works then)
  deactivatedAt?: string | null
  // Notifications (5.6)
  notifyDesktop?: boolean
  notifySound?: boolean
  // Link previews for you (3.21); unset means on
  linkPreviews?: boolean
  // Pictures marked Sensitive shown without the blur (0.9.18); unset means off
  showSensitive?: boolean
  // Appearance (null = defaults)
  theme?: string | null
  accent?: string | null
  density?: string | null
  darkTheme?: string | null
  // A banner on your profile card (0.7.7): an image, or a color
  banner?: string | null
  bannerColor?: string | null
  // A banner made in the app (0.9.21), read from the profile (GET /api/users/:id) where it's drawn
  bannerDesign?: BannerDesign | null
  // A custom status (0.7.7)
  statusEmoji?: string | null
  statusText?: string | null
  statusExpiresAt?: string | null
  animatedImages?: string | null
  animatedAvatars?: string | null
  // Your own theme file (0.8.0), as JSON, when theme is 'custom'
  customTheme?: string | null
  // Your accent over a theme's (0.9.8)
  accentOverTheme?: boolean | null
  // In a call, the others beside a share or under it (0.9.13)
  callPeoplePlace?: string | null
  // How much moves (0.9.13); null follows the device
  motion?: string | null
  // The app's language (0.9.20); null follows the browser (lib/appLanguage.ts)
  language?: string | null
  // The Media view's masonry or square grid (0.9.18), the same in every server
  mediaView?: string | null
  // A server's own theme while you're in it (0.9.18, part ten); unset means on
  useServerThemes?: boolean
  // Spoken updates (0.9.13): new messages in the channel being read are given to a screen reader; unset means on
  speakMessages?: boolean
  // Instance role: creator, admin, host or user
  role?: string
  // One-time hints dismissed, comma-separated ('home', 'guide')
  tipsSeen?: string
  // About <instance> (0.7.2): the version you accepted (null: none yet), and
  // when you last read it
  aboutAcceptedVersion?: number | null
  aboutSeenAt?: string | null
}

interface AuthState {
  user: AuthUser | null
  isLoading: boolean
  isInitialized: boolean
  // The server hasn't answered who this is, three times over (App.tsx says so; it's still being asked)
  unreachable: boolean
  // The server refused this browser's sign-in cookie, sent twice (0.10.0: another site under the domain may have set
  // one); it cleared them with the refusal, and the app says so (App.tsx's TwoCookies) instead of "Can't reach the server"
  duplicateCookie: boolean
  // The session ended somewhere else and this page was signed out for it: the sign-in page says so
  endedElsewhere: boolean
  // This browser's sign-out couldn't reach the server (0.10.0 K8, lib/signOut.ts): the sign-in page says so, with Try again
  signOutUnreached: boolean
  // Your instance role and permissions (6.x); null while signed out
  instance: InstanceAccess | null
  // The running version (told to those who open instance admin)
  version: string | null
  // A mail server waits for the Creator's answer (0.9.13): the count beside Email in Instance admin
  mailServerWaiting: boolean
  // E5 (0.9.18): you run the instance and two-step sign-in is off: Instance admin asks you to turn it on
  twoFactorAdvised: boolean
  loadInstanceAccess: () => Promise<void>
  initialize: () => Promise<void>
  signedIn: (user: AuthUser) => void
  // Your own profile changed (e.g. a new avatar)
  updateUser: (changes: Partial<AuthUser>) => void
  // Re-read your email and whether it's confirmed (after a reconnect: the live update may have been missed)
  refresh: () => Promise<void>
  // Asks the server whether this page is still signed in; 'out' has already left for the sign-in page
  checkSession: () => Promise<SessionAnswer['state']>
  sessionEnded: () => void
  // This page is ending its own session (deactivating or deleting the account): said before it asks, taken back if it fails
  endingHere: (on: boolean) => void
  // …and has: out of the app, on the page that says what happened (/deactivated)
  leftHere: () => void
  /** This browser's Sign out; `forget: false` keeps the encryption lock (a password reset from the reset page) */
  logout: (options?: { forget?: boolean }) => Promise<void>
  /** The sign-in page's Try again, and the browser back online: the sign-out that couldn't reach the server, sent again */
  retrySignOut: () => Promise<void>
}

type SessionAnswer = { state: 'in'; user: AuthUser } | { state: 'out' } | { state: 'unknown' } | { state: 'duplicate' }

/**
 * Who the server says this is. Three answers that must stay apart: signed
 * in; signed out (it answered, and there's no session); and no answer
 * (offline, the server restarting, a limit). Until 0.9.13 the third was
 * taken for the second at the page's start, and a working session got the
 * sign-in page.
 */
async function askSession(): Promise<SessionAnswer> {
  try {
    // Skip the 5-minute session cookie cache: it would keep showing a role
    // (or a name) that changed since, like the server-side checks avoid.
    const res = await authClient.getSession({ query: { disableCookieCache: true } })
    if (res.error) {
      if ((res.error as { code?: string }).code === 'DUPLICATE_SESSION_COOKIE') return { state: 'duplicate' }
      return res.error.status === 401 ? { state: 'out' } : { state: 'unknown' }
    }
    return res.data?.user ? { state: 'in', user: res.data.user as AuthUser } : { state: 'out' }
  } catch {
    return { state: 'unknown' }
  }
}
// The page is ending its own session (endingHere): an answer of "signed out" is then its own doing, not news.
let endingHere = false
// The account this page's sign-out (or the start-up's) was leaving: Try again and the browser back online send it again
// only while this browser still keeps that sign-out (0.10.0 K8 read round 1, S1)
let leavingId: string | null = null
// At the start, how long a kept sign-out is waited for before the sign-in page shows (it goes on trying behind it)
const START_WAIT_MS = 4_000
// One question at a time, whoever asks (a 401, the socket, the clock).
let asking: Promise<SessionAnswer> | null = null
const askOnce = () => (asking ??= askSession().finally(() => { asking = null }))

// What this instance offers now, for the desktop app's check of the theme it keeps for it (lib/appearance.ts).
const offeredThemes = () => api.get<{ themes: { id: string; theme: ThemeFile }[] }>('/api/themes').then((r) => r.themes)

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isLoading: false,
  isInitialized: false,
  unreachable: false,
  duplicateCookie: false,
  endedElsewhere: false,
  signOutUnreached: false,
  instance: null,
  version: null,
  mailServerWaiting: false,
  twoFactorAdvised: false,

  loadInstanceAccess: async () => {
    const res = await api.get<{ access: InstanceAccess; version?: string; mailServerWaiting?: boolean; twoFactorAdvised?: boolean }>('/api/instance/me').catch(() => null)
    if (res && get().user) set({ instance: res.access, version: res.version ?? null, mailServerWaiting: !!res.mailServerWaiting, twoFactorAdvised: !!res.twoFactorAdvised })
  },

  initialize: async () => {
    // No answer isn't "signed out": it's asked again, after 1, 2, 4… seconds
    // (15 at most), and from the third miss the app says it can't reach the
    // server while the asking goes on.
    let answer = await askOnce()
    if (answer.state === 'duplicate') return set({ duplicateCookie: true, isInitialized: true, unreachable: false })
    for (let miss = 1; answer.state === 'unknown'; miss++) {
      if (miss === 3) set({ unreachable: true })
      await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** (miss - 1), 15_000)))
      answer = await askOnce()
    }
    if (answer.state === 'duplicate') return set({ duplicateCookie: true, isInitialized: true, unreachable: false })
    // No session (it ended while no page was open: it ran out, or was signed out everywhere): what was typed under it
    // goes from this device as at a sign-out (0.9.18, 5d), not kept until the next sign-in here. Which conversations
    // were encrypted stays (lib/e2eeLock.ts): a session that ended isn't its person signing out here.
    // A sign-out here that never had its answer (0.10.0 K8, lib/signOut.ts): the session it was meant to end is ended now,
    // before anything of it opens (no live connection, no device mark), so a shared computer doesn't reopen the account
    // it was asked to leave. Someone else's session (a new sign-in replaced the cookie), or none, and it's no longer needed.
    // A provider sign-in this tab started with a sign-out kept, come back signed in (not to its error page): that's the
    // new session, and the kept sign-out goes.
    const pending = pendingSignOut()
    const viaProvider = takeProviderStart()
    const providerBack = !!pending && viaProvider === pending && !window.location.pathname.startsWith('/sign-in/provider')
    if (pending && answer.state === 'in' && answer.user.id === pending && !providerBack) {
      forgetDrafts()
      leavingId = pending
      // (waited for a few seconds at most: then the sign-in page, with the line, while it goes on trying)
      const ending = endSession(pending)
      const end = await Promise.race([ending, new Promise<'slow'>((r) => setTimeout(() => r('slow'), START_WAIT_MS))])
      if (end === 'slow') void ending.then((later) => { if (!get().user) set({ signOutUnreached: later === 'unreached' && stillLeaving(leavingId) }) })
      return set({ user: null, isInitialized: true, unreachable: false, signOutUnreached: end !== 'done' })
    }
    if (pending) dropPending()
    if (answer.state === 'out') { forgetDrafts(); return set({ user: null, isInitialized: true, unreachable: false }) }
    const user = answer.user
    set({ user, unreachable: false })
    // Pages like instance admin decide what to show from it.
    await get().loadInstanceAccess()
    set({ isInitialized: true })
    applyAppearance(effectiveAppearance(user))
    void settleInstanceTheme(offeredThemes)
    // A deactivated account gets no live connection until it's back.
    if (!user.deactivatedAt) connectSocket()
    // This device, for this session (0.9.18, part four: lib/deviceMark)
    if (!user.deactivatedAt) sendDeviceMark()
  },

  updateUser: (changes) =>
    set((s) => {
      if (!s.user) return s
      const user = { ...s.user, ...changes }
      // Reactivated: now the live connection can start.
      if (s.user.deactivatedAt && 'deactivatedAt' in changes && !changes.deactivatedAt) connectSocket()
      if (['theme', 'darkTheme', 'accent', 'density', 'animatedImages', 'animatedAvatars', 'accentOverTheme', 'callPeoplePlace', 'motion'].some((k) => k in changes)) applyAppearance(effectiveAppearance(user))
      return { user }
    }),

  signedIn: (user) => {
    // (a sign-in here replaced the cookie a sign-out couldn't end: nothing is kept for it now)
    dropPending()
    leavingId = null
    set({ user, endedElsewhere: false, signOutUnreached: false })
    void get().loadInstanceAccess()
    applyAppearance(effectiveAppearance(user))
    void settleInstanceTheme(offeredThemes)
    if (!user.deactivatedAt) connectSocket()
    if (!user.deactivatedAt) sendDeviceMark()
  },

  // Only what arrives by live event (a confirmed or changed email): the rest
  // is yours to change here, and a reply that set off before your latest
  // edit would undo it.
  refresh: async () => {
    if ((await get().checkSession()) === 'out') return
    await get().loadInstanceAccess()
  },

  checkSession: async () => {
    const was = get().user
    const answer = await askOnce()
    const { user } = get()
    // Signed out or in again while the question was on its way: the answer is about someone else's page.
    if (!user || user.id !== was?.id) return answer.state
    // (not while the page is ending the session itself: the page it goes to says what happened, and leaves the app)
    if (answer.state === 'duplicate') set({ duplicateCookie: true })
    else if (answer.state === 'out') { if (!endingHere) get().sessionEnded() }
    else if (answer.state === 'in' && answer.user.id === user.id) set({ user: { ...user, email: answer.user.email, emailVerified: answer.user.emailVerified } })
    return answer.state
  },

  // The session ended somewhere else (signed out everywhere, a new password,
  // a session that ran out) and the server no longer knows this page. It
  // leaves the signed-in app as signing out does, without the calls to a
  // server that would refuse them, and the sign-in page says what happened.
  // Staying in the app instead showed everything and refused everything.
  sessionEnded: () => {
    if (!get().user) return
    cancelPendingReads()
    void useVoiceStore.getState().leave()
    leaveApp()
    set({ endedElsewhere: true })
  },

  // Deactivating or deleting the account ends every session, this page's too, and the server drops the live
  // connection as it does. The question that drop sets off is answered "signed out" a moment before the page that
  // says what happened is showing: taken for a session ended somewhere else, it put the sign-in page there instead.
  // So the page that does it says so first (Your account → Profile), and takes it back if the server refuses.
  endingHere: (on) => { endingHere = on },

  // Out of the app by the account's own act, once the page that says so is showing (/deactivated): as signing out
  // does, with no session left to end on the server.
  leftHere: () => {
    endingHere = false
    if (!get().user) return
    cancelPendingReads()
    void useVoiceStore.getState().leave()
    leaveApp()
    set({ endedElsewhere: false })
  },

  // Leave the signed-in app first (pages unmount, the live connection
  // closes, nothing new gets fetched), then end the session on the server.
  // The other way round, a request already on its way (a channel's history,
  // say) arrives after the session is gone and fails.
  logout: async ({ forget = true } = {}) => {
    // Kept in this browser until the server has answered (0.10.0 K8, lib/signOut.ts): a reload, or closing the tab, before
    // it has doesn't open this account again, and the other tabs leave it now (the storage event, below)
    const leaving = get().user?.id
    if (leaving) keepPending(leaving)
    leavingId = leaving ?? null
    // Push stops on this device (signing out ends its subscription on the
    // server too); a slow browser doesn't hold up signing out.
    await Promise.race([disablePush(), new Promise((r) => setTimeout(r, 1500))])
    cancelPendingReads()
    await useVoiceStore.getState().leave()
    // This browser's own sign-out, the one way out that forgets which conversations were encrypted here (0.10.0 E1):
    // a session that ends any other way keeps it, so a server that ends it can't make the next sign-in send in the clear;
    // a password reset from the reset page (PasswordReset.tsx) signs out with forget: false and keeps it too
    if (forget) forgetLock(get().user?.id)
    leaveApp()
    set({ endedElsewhere: false, signOutUnreached: false })
    // …and only then the session ended on the server (0.10.0 K8, lib/signOut.ts): tried until it has an answer, and a
    // sign-in typed meanwhile waits for it. Sign out's dialog (components/SignOutDialog.tsx) does its steps (this
    // device removed) before calling this, while the session still lasts. No answer: the sign-in page says so.
    const end = await endSession(leaving)
    if (!get().user) set({ signOutUnreached: end === 'unreached' })
  },

  // Only while this browser still keeps the sign-out this page was leaving: once another tab has had it answered, or
  // someone has signed in there, the cookie is theirs, and sending it would end their session
  retrySignOut: async () => {
    if (!stillLeaving(leavingId)) return set({ signOutUnreached: false })
    const end = await endSession(leavingId)
    if (!get().user) set({ signOutUnreached: end === 'unreached' && stillLeaving(leavingId) })
  },
}))

/**
 * Out of the signed-in app: nobody's page, no live connection, nothing of theirs kept but which of their conversations
 * this browser had as encrypted (lib/e2eeLock.ts), which only Sign out (logout(), not after a password reset) and deleting
 * the account forget.
 */
function leaveApp() {
  useAuthStore.setState({ user: null, instance: null, version: null, mailServerWaiting: false, twoFactorAdvised: false })
  disconnectSocket()
  // What was typed and not sent goes with the session, from this page and from the device (lib/drafts.ts)
  forgetDrafts()
  useServerStore.getState().reset()
  useMessageStore.getState().reset()
  useTransferStore.getState().reset()
  useDmStore.getState().reset()
  useMentionsStore.getState().reset()
  useFollowedThreadsStore.getState().reset()
  useFriendStore.getState().reset()
  useNotifyStore.getState().reset()
  useCallReportsStore.getState().reset()
  useProblemReportsStore.getState().reset()
  useHostingStore.getState().reset()
  // Report a problem's trail and errors (0.9.19, part eleven): the next person here doesn't send the last one's
  clearActionTrail()
  clearRecentErrors()
  resetHome()
}

// A request refused as "not signed in" while this page thinks it is: ask.
whenUnauthorized(() => { if (useAuthStore.getState().user) void useAuthStore.getState().checkSession() })

// Sign out in another tab of this browser (0.10.0 K8): this tab leaves the account too, at once, without a sign-out of its
// own (the other tab's is the one on its way), and whether or not that one reaches the server.
// The key gone, or another account's, and the sign-out this tab was leaving is settled elsewhere: its line goes.
window.addEventListener('storage', (e) => {
  if (e.key !== SIGN_OUT_PENDING) return
  if (e.newValue !== leavingId && useAuthStore.getState().signOutUnreached) useAuthStore.setState({ signOutUnreached: false })
  if (e.newValue && useAuthStore.getState().user?.id === e.newValue) useAuthStore.getState().sessionEnded()
})

// A sign-out that couldn't reach the server goes again when the device is back online.
window.addEventListener('online', () => {
  const { user, signOutUnreached } = useAuthStore.getState()
  if (!user && signOutUnreached) void useAuthStore.getState().retrySignOut()
})
