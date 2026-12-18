import { eq } from 'drizzle-orm'
import { servers, user, type getDb } from '../db/index.js'
import { getInstanceSettings } from './instance.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Entitlements (0.9.1): one seam every per-server limit and per-person
 * extra is read through. The instance's settings (and a server's own
 * columns, where Instance admin set them) are the baseline; a module
 * (modules/index.ts) can raise or grant one, with a valid-until date, so a
 * lapsed grant falls back to the baseline by itself from stored dates.
 *
 * Limits bind new additions only: over a cap, nothing more can be added
 * but nothing is deleted (the callers already work that way).
 */
export interface EntitlementValues {
  /** How many emoji and GIFs a server may keep (0.7.7). */
  'server.emoji': number
  'server.gifs': number
  /** How many soundboard sounds a server may keep (0.9.11). */
  'server.sounds': number
  /** How many badges a server may make (0.9.19, part nine; Instance admin → Badges). */
  'server.badges': number
  /** The largest file a message in it can carry, in MB. */
  'server.attachmentMb': number
  /** Its calls (0.9.0): people at once, cameras on, screens shared. */
  'server.callPeople': number
  'server.callCameras': number
  'server.callScreens': number
  /** The quality step ids its calls publish at (shared's CAMERA_STEPS, SCREEN_STEPS, VOICE_STEPS). */
  'server.cameraQuality': string
  'server.screenQuality': string
  'server.voiceQuality': string
  /** Whether it may have a link of its own, /i/<word> (0.9.2). */
  'server.vanityInvite': boolean
  /** Bots an account may make (0.8.0). */
  'account.bots': number
  /** Servers an account may own with Own servers (their own number, else the instance default). */
  'account.serverSlots': number
}

export type EntitlementKey = keyof EntitlementValues

export interface Scope {
  serverId?: string
  userId?: string
}

export interface Entitlement<T> {
  value: T
  /** When a granted value stops applying (null: it doesn't). Past dates are ignored. */
  until: Date | null
  /** Where the value came from: 'instance', 'server' (Instance admin set it for that server), or a module's name. */
  source: string
}

/**
 * A provider looks at the baseline and may return a different value (and
 * when it ends). Returning nothing leaves the entitlement as it was.
 * Providers run in the order they were added, each seeing the last's result.
 */
export type EntitlementProvider = <K extends EntitlementKey>(
  key: K,
  scope: Scope,
  current: Entitlement<EntitlementValues[K]>,
) => Promise<Partial<Entitlement<EntitlementValues[K]>> | null | undefined> | Partial<Entitlement<EntitlementValues[K]>> | null | undefined

const providers: EntitlementProvider[] = []

/** Add a provider (a module's). Returns a function that removes it. */
export function provideEntitlements(provider: EntitlementProvider) {
  providers.push(provider)
  return () => {
    const i = providers.indexOf(provider)
    if (i >= 0) providers.splice(i, 1)
  }
}

/** The baseline for several keys at once: the settings and the rows are read once. */
async function baselines(db: Db | Tx, keys: EntitlementKey[], scope: Scope) {
  const s = await getInstanceSettings(db as Db)
  const wantsServer = keys.some((k) => k.startsWith('server.call') || k.endsWith('Quality'))
  const [own] = wantsServer && scope.serverId
    ? await db
        .select({ people: servers.callPeopleLimit, cameras: servers.callCamerasLimit, screens: servers.callScreensLimit, camera: servers.cameraQualityLimit, screen: servers.screenQualityLimit, voice: servers.voiceQualityLimit })
        .from(servers).where(eq(servers.id, scope.serverId)).limit(1)
    : []
  const [account] = keys.includes('account.serverSlots') && scope.userId
    ? await db.select({ slots: user.serverSlots }).from(user).where(eq(user.id, scope.userId)).limit(1)
    : []
  const fromServer = <T>(value: T | null | undefined, instance: T): Entitlement<T> =>
    value !== null && value !== undefined ? { value, until: null, source: 'server' } : { value: instance, until: null, source: 'instance' }
  const instance = <T>(value: T): Entitlement<T> => ({ value, until: null, source: 'instance' })
  const base: { [K in EntitlementKey]: () => Entitlement<EntitlementValues[K]> } = {
    'server.emoji': () => instance(s.emojiLimit),
    'server.gifs': () => instance(s.gifLimit),
    'server.sounds': () => instance(s.soundLimit),
    'server.badges': () => instance(s.serverBadgeLimit),
    'server.attachmentMb': () => instance(s.attachmentLimitMb),
    'server.callPeople': () => fromServer(own?.people, s.callPeoplePerServer),
    'server.callCameras': () => fromServer(own?.cameras, s.callCamerasPerServer),
    'server.callScreens': () => fromServer(own?.screens, s.callScreensPerServer),
    'server.cameraQuality': () => fromServer(own?.camera, s.cameraQuality),
    'server.screenQuality': () => fromServer(own?.screen, s.screenQuality),
    'server.voiceQuality': () => fromServer(own?.voice, s.voiceQuality),
    'server.vanityInvite': () => instance(true),
    'account.bots': () => instance(s.botsPerAccount),
    'account.serverSlots': () => (account?.slots !== null && account?.slots !== undefined ? { value: account.slots, until: null, source: 'account' } : instance(s.defaultServerSlots)),
  }
  return base
}

async function resolve<K extends EntitlementKey>(key: K, scope: Scope, start: Entitlement<EntitlementValues[K]>) {
  let current = start
  const now = Date.now()
  for (const provider of providers) {
    const more = await provider(key, scope, current)
    if (!more) continue
    if (more.until && more.until.getTime() <= now) continue
    current = { value: more.value ?? current.value, until: more.until ?? null, source: more.source ?? 'module' }
  }
  return current
}

/** One entitlement, for a server or an account. */
export async function entitlement<K extends EntitlementKey>(db: Db | Tx, key: K, scope: Scope): Promise<Entitlement<EntitlementValues[K]>> {
  const base = await baselines(db, [key], scope)
  return resolve(key, scope, base[key]())
}

/** Several at once (one read of the settings and the server's row). */
export async function entitlements<K extends EntitlementKey>(db: Db | Tx, keys: K[], scope: Scope): Promise<{ [P in K]: Entitlement<EntitlementValues[P]> }> {
  const base = await baselines(db, keys, scope)
  const out = {} as { [P in K]: Entitlement<EntitlementValues[P]> }
  for (const key of keys) out[key] = await resolve(key, scope, base[key]())
  return out
}

/** Just the values, for callers that only need numbers. */
export async function limits<K extends EntitlementKey>(db: Db | Tx, keys: K[], scope: Scope): Promise<{ [P in K]: EntitlementValues[P] }> {
  const all = await entitlements(db, keys, scope)
  const out = {} as { [P in K]: EntitlementValues[P] }
  for (const key of keys) out[key] = all[key].value
  return out
}
