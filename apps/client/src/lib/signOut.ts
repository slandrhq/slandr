/**
 * Ending this browser's session on the server (0.10.0 K8, T2): one sign-out at a time, tried until it has an answer,
 * and every request that starts a session waits for it (lib/auth-client.ts's onRequest).
 *
 * The race it ends: Sign out leaves the app at once and shows the sign-in page while its request is still on its way.
 * A sign-in sent then got its new session cookie first, and the sign-out's late answer, which clears the session cookie
 * (and rewrites the pass from the old cookies, lib/knownDevice.ts on the server), landed after it: the person who had
 * just signed in was signed out again on their next request. Now a sign-in is sent only after the sign-out's answer,
 * and a try that has no answer in 8 seconds is aborted, so its answer, if one comes later, is never applied.
 *
 * A sign-out that couldn't reach the server (T2 part 2): which account this browser was asked to leave is kept in its
 * storage (SIGN_OUT_PENDING) from the moment Sign out is pressed until a sign-out has its answer or someone signs in
 * here. While it's kept, the app doesn't open that account's session again (stores/authStore.ts's initialize ends it
 * first), other tabs leave it, and a sign-in ends it before it's sent.
 *
 * Kept free of the app's imports, so the unit test (test/unit/sign-out.test.mjs) runs it as it is.
 */

/** 'done': the server answered that the session is over. 'unreached': it couldn't be told (no answer, or refused). */
export type SignOutEnd = 'done' | 'unreached'

/** One try: the answer's status, or a rejection for no answer at all (offline, aborted, the connection dropped) */
export type SignOutSend = (signal: AbortSignal) => Promise<{ status: number }>

/** How long one try may take, and the pauses before the second and third */
export const SIGN_OUT_TRY_MS = 8_000
export const SIGN_OUT_PAUSES_MS = [1_000, 3_000] as const

/**
 * Better Auth's paths whose answer sets a session cookie, as the app calls them (the nine places that start a session:
 * Login, its passkey button and the browser's passkey autofill, a provider, the code step, Register, AcceptInvite,
 * ProviderSignIn, Setup). A provider's way back (/callback/…) is a page load, not a request of the app's, and the
 * provider's sign-in only leaves for it once /sign-in/social has answered.
 */
export const STARTS_SESSION: readonly string[] = [
  '/sign-in/email', '/sign-in/social', '/sign-up/email',
  '/two-factor/verify-totp', '/two-factor/verify-backup-code',
  '/passkey/verify-authentication',
]

/** Which of those paths a request to this address is, or null (Better Auth's base path is /api/auth) */
function sessionPathOf(url: string | URL): string | null {
  const path = String(url).replace(/[?#].*$/, '')
  return STARTS_SESSION.find((p) => path.endsWith(`/api/auth${p}`)) ?? null
}

/** Whether a request to this address would start a session */
export const startsSession = (url: string | URL): boolean => sessionPathOf(url) !== null

let onItsWay: Promise<SignOutEnd> | null = null

/** The storage key that keeps a sign-out that hasn't had its answer: the account's id */
export const SIGN_OUT_PENDING = 'slandr.signOutPending'

/** The account a sign-out here hasn't been answered for: null for none, undefined where storage can't be read (a private window) */
export function readPending(): string | null | undefined {
  try { return globalThis.localStorage ? globalThis.localStorage.getItem(SIGN_OUT_PENDING) || null : undefined } catch { return undefined }
}

/** The account a sign-out here hasn't been answered for, or null (none, or storage that can't be read) */
export function pendingSignOut(): string | null {
  return readPending() ?? null
}

/** Whether a sign-out this page started for `userId` is still this browser's to send: its key not dropped, or another
 * account's, by another tab meanwhile (a sign-in there, or that tab's sign-out answered). Unreadable storage can't say. */
export function stillLeaving(userId: string | null | undefined): boolean {
  if (!userId) return false
  const kept = readPending()
  return kept === undefined || kept === userId
}

/** The provider's way back (0.10.0 K8 read round 1, N2): a provider's start answered while a sign-out was kept */
export const PROVIDER_START = 'slandr.signOutProvider'

/** Kept until a sign-out answers or someone signs in here (storage that throws: the page's own state still says it) */
export function keepPending(userId: string): void {
  try { globalThis.localStorage?.setItem(SIGN_OUT_PENDING, userId) } catch { /* full, or a private window */ }
}

export function dropPending(): void {
  try { globalThis.localStorage?.removeItem(SIGN_OUT_PENDING) } catch { /* nothing was kept */ }
}

/**
 * After a request's answer (auth-client.ts's onResponse): a provider's start that was answered leaves for the provider,
 * whose way back is a page load. The kept sign-out stays until then: this tab's session storage (which the trip there
 * and back keeps) says which account it was kept for, and the store's initialize drops it only if the provider brought
 * the page back signed in (not to its error page). Every other way in calls the store's signedIn, which drops it.
 */
export function afterAuthAnswer(url: string | URL, ok: boolean): void {
  const kept = pendingSignOut()
  if (!ok || !kept || sessionPathOf(url) !== '/sign-in/social') return
  try { globalThis.sessionStorage?.setItem(PROVIDER_START, kept) } catch { /* a private window: the key stays, and the provider's session is ended at its way back, to sign in again */ }
}

/** Taken once at the page's start: the account a provider sign-in left with a sign-out kept, if this tab did */
export function takeProviderStart(): string | null {
  try {
    const kept = globalThis.sessionStorage?.getItem(PROVIDER_START) ?? null
    globalThis.sessionStorage?.removeItem(PROVIDER_START)
    return kept
  } catch { return null }
}

/**
 * One sign-out at a time across this browser's tabs (0.10.0 K8 read round 1, S2): Web Locks, where the browser has them
 * (every browser the app supports, and Electron). A tab's sign-out holds SIGN_OUT_LOCK while it tries; a request that
 * starts a session in another tab waits for it (a shared hold), so that sign-out's late answer can't clear the new
 * session's cookie there either. Without Web Locks, each tab waits only for its own.
 */
export const SIGN_OUT_LOCK = 'slandr.sign-out'
const lockManager = () => (globalThis.navigator as { locks?: LockManager } | undefined)?.locks

/** Another tab's sign-out on its way, as something to wait for, or null when none holds the lock (asked without waiting) */
async function anotherTabsSignOut(): Promise<Promise<void> | null> {
  const locks = lockManager()
  if (!locks || onItsWay) return null
  try {
    const free = await locks.request(SIGN_OUT_LOCK, { mode: 'shared', ifAvailable: true }, (lock) => lock !== null)
    return free ? null : locks.request(SIGN_OUT_LOCK, { mode: 'shared' }, () => undefined).then(() => undefined, () => undefined)
  } catch { return null }
}

/** The sign-out on its way, if any: what a sign-in waits for. Never rejects. */
export function signOutOnItsWay(): Promise<SignOutEnd | null> {
  return onItsWay ?? Promise.resolve(null)
}

/** A request that started a session's way while an attempt of the same kind waited too: only the newer one is sent */
export class ReplacedWhileWaiting extends Error {
  constructor(path: string) { super(`A newer ${path} replaced this one while the sign-out was on its way`); this.name = 'ReplacedWhileWaiting' }
}

// The newest request of each kind waiting for the sign-out
const newest = new Map<string, number>()
let tickets = 0

/**
 * What auth-client.ts's onRequest does with every request: one that starts a session waits for the sign-out first.
 * When two of the same kind waited, only the newer goes, and the older one fails before it's sent. The case: a passkey
 * picked from the browser's autofill waits here (the page shows nothing while it does), so the button is pressed and
 * a second passkey prompt answered. Its options replaced the challenge the first one signed, and the server takes a
 * challenge once, so sent together, the stale one used it up and both failed. The passkey client reports the failed
 * one as cancelled, which the sign-in page says nothing about.
 */
export async function holdForSignOut(url: string | URL, endPending?: () => Promise<SignOutEnd>): Promise<void> {
  const path = sessionPathOf(url)
  if (!path) return
  // Another tab's sign-out on its way (S2): waited for, then the key looked at again (that tab drops it once answered)
  const other = await anotherTabsSignOut()
  // A sign-out kept from before that never had its answer (a reload, or a network that dropped it): told first, so the
  // old session ends instead of living on beside the new one
  if (!other && !onItsWay && endPending && pendingSignOut()) void endPending()
  const waitFor = onItsWay ?? other
  if (!waitFor) return
  const mine = ++tickets
  newest.set(path, mine)
  await waitFor
  // (the other tab's couldn't reach the server: this tab sends it, as for one kept from before)
  if (other && !onItsWay && endPending && pendingSignOut()) void endPending()
  if (onItsWay) await onItsWay
  if (newest.get(path) !== mine) throw new ReplacedWhileWaiting(path)
}

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * End the session with `send`, at once, after 1 s and after 3 s while a try has no answer, a 5xx or a 429 (a busy
 * server or a store outage's 503). A 2xx is done; that includes Better Auth's answer to a sign-out whose session is
 * already gone (200, `{ success: true }` in 1.7.7, pinned by the session-cookies suite), which is what a try that ended
 * the session and lost its answer meets next. Any other answer (a 4xx: the server refused it) isn't tried again.
 * A second call while one is on its way gets the same promise. Never throws. Done, the kept sign-out goes (its cookie is
 * cleared, the session over); unreached, it stays.
 */
export function endSessionWith(send: SignOutSend, { tryMs = SIGN_OUT_TRY_MS, pauses = SIGN_OUT_PAUSES_MS as readonly number[], leaving }: { tryMs?: number; pauses?: readonly number[]; leaving?: string | null } = {}): Promise<SignOutEnd> {
  if (onItsWay) return onItsWay
  const run = async (): Promise<SignOutEnd> => {
    for (let n = 0; ; n++) {
      let status: number | null = null
      try {
        status = (await send(AbortSignal.timeout(tryMs))).status
      } catch { /* no answer: aborted at its time, offline, or dropped */ }
      if (status !== null && status >= 200 && status < 300) return 'done'
      if (status !== null && status < 500 && status !== 429) return 'unreached'
      if (n >= pauses.length) return 'unreached'
      await pause(pauses[n])
    }
  }
  // For an account (`leaving`): sent only while this browser still keeps it, looked at once this tab holds the lock, so a
  // sign-out another tab finished, or a sign-in there since, isn't followed by this one with the new session's cookie
  let sent = false
  const guarded = async (): Promise<SignOutEnd> => {
    if (leaving !== undefined && !stillLeaving(leaving)) return 'done'
    sent = true
    return run()
  }
  const locks = lockManager()
  const held = locks ? locks.request(SIGN_OUT_LOCK, guarded).catch(() => (sent ? 'unreached' as const : guarded())) : guarded()
  const p = held.then((end) => { if (end === 'done' && sent) dropPending(); return end }).finally(() => { if (onItsWay === p) onItsWay = null })
  onItsWay = p
  return p
}
