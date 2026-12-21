import type { FastifyInstance } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { isNewerVersion, versionNumbers, type VersionCheckView } from '@slandr/shared'
import { instanceSettings } from '../db/index.js'
import { config } from '../config.js'
import { getInstanceSettings } from './instance.js'
import { VERSION } from './version.js'
import { askHelper, availability, canUpdate, updateView } from './hostHelper.js'

/**
 * Check for a newer Slandr (0.9.14, decision 1): asking GitHub for the
 * newest release is the instance talking to a service, so it's an Admin's
 * switch (the Creator or Manage access), off by default. While it's on, the
 * hourly sweep asks once a day, and turning it on asks at once: a GET of
 * RELEASES_URL with `User-Agent: Slandr/<version>`, nothing else sent. Only
 * over https, every redirect too (at most three), the answer read up to
 * 1 MB, the whole of it within 10 seconds. The answer's newest version is
 * kept, with the address that said it; a failed or odd answer keeps nothing
 * and shows nothing, and a kept answer goes when the address changes or is
 * no longer named. Slandr works the same either way.
 *
 * Where no address is named (an empty SLANDR_RELEASES_URL, or a build of one's own), the host helper asks instead
 * (0.9.18): `git ls-remote --tags` against the repository this copy came from, the way it fetches updates
 * (deploy/helper.sh, check-release), under the same switch; its answer is kept as the address `git`.
 */

/**
 * Where it asks: GitHub's `releases/latest` (its JSON: `tag_name`) for Slandr's
 * public repository, from SLANDR_RELEASES_URL. No default here: Slandr's
 * released image and deploy/.env.example name it (the public export sets both).
 */
export const RELEASES_URL = config.SLANDR_RELEASES_URL ?? null

const TEST_KEY = 'slandr:test:releases-url'
const DAY = 24 * 60 * 60 * 1000
const TIMEOUT_MS = 10_000
// GitHub's releases/latest is tens of KB; past this the answer isn't read (counted as it arrives, unpacked if compressed)
const MAX_BYTES = 1024 * 1024
const MAX_REDIRECTS = 3
// The last time it asked, answered or not: a GitHub that doesn't answer is asked again tomorrow, not every hour
let lastAsked = 0

/**
 * The deployers' server (0.9.18, part five): where people who run Slandr meet (the themes first, release announcements,
 * install help). Its invite comes in the same answer as the newest release, so it can appear, change or go without a
 * release: the newest release's notes name it on a line of their own that GitHub shows as nothing,
 *   <!-- slandr-deployers-server: https://slandr.app/i/<code> -->
 * which the release workflow adds from the repository's DEPLOYERS_INVITE variable (.github/workflows/release.yml), or
 * say it's gone with `<!-- slandr-deployers-server: none -->` (deploy/setup.sh reads the same line; docs/admins/
 * health.md). Kept against the address that said it, and shown only while the check is on: notes without the line
 * keep the last one known, `none` takes it away, and so does another address. Through the helper (release tags, no
 * notes) there is none. Hidden everywhere until a release's notes name it.
 */
const INVITE_KEY = 'slandr:deployers-invite'
const INVITE_LINE = /slandr-deployers-server:[ \t]*(none\b|https:\/\/[a-z0-9.-]+\/i\/[A-Za-z0-9-]{3,64}(?![A-Za-z0-9/?#-]))/

/**
 * What a release's notes say of the deployers' server: its invite (an https address of an invite, `/i/<code>`, nothing
 * more), `none` (it's gone), or null (they don't say: the last one known stands).
 */
export function inviteIn(notes: unknown): string | 'none' | null {
  return typeof notes === 'string' ? notes.match(INVITE_LINE)?.[1] ?? null : null
}

/** The deployers' server's invite, while the check is on and the answer that named it came from the address asked now. */
async function keptInvite(fastify: FastifyInstance, on: boolean, url: string | null): Promise<string | null> {
  if (!on || !url) return null
  try {
    const kept = JSON.parse((await fastify.redis.get(INVITE_KEY)) ?? 'null') as { url?: unknown; invite?: unknown } | null
    const invite = kept?.url === url ? inviteIn(`slandr-deployers-server: ${kept.invite}`) : null
    return invite === 'none' ? null : invite
  } catch {
    return null
  }
}

/** For Instance admin's pointers (Themes' empty state, Health's newer release): the invite, or null. */
export async function deployersInvite(fastify: FastifyInstance): Promise<string | null> {
  const s = await getInstanceSettings(fastify.db)
  return keptInvite(fastify, s.versionCheck, await releasesUrl(fastify))
}

/** The address asked, or null while none is named (the integration tests may name their own: config.ts). */
export async function releasesUrl(fastify: FastifyInstance): Promise<string | null> {
  if (config.RELEASES_TEST_ENDPOINTS === 'on') {
    const test = await fastify.redis.get(TEST_KEY)
    if (test) return test === 'none' ? null : test
  }
  return RELEASES_URL
}

/** Where the check asks: the address named, or (0.9.18) the host helper, which can ask the repository; null when nowhere. */
export type ReleaseSource = { kind: 'url'; url: string } | { kind: 'git' } | null

export async function releaseSource(fastify: FastifyInstance): Promise<ReleaseSource> {
  const url = await releasesUrl(fastify)
  if (url) return { kind: 'url', url }
  const { state, status } = await availability()
  return state === 'installed' && canUpdate(status) ? { kind: 'git' } : null
}

/** What a kept answer is kept against (versionCheckedUrl): the address, or `git` for the helper's. */
export const sourceKey = (source: ReleaseSource) => (source?.kind === 'url' ? source.url : source?.kind === 'git' ? 'git' : null)

/**
 * Whether an address may be asked: https only. Outside production the integration tests' stand-in for GitHub
 * answers over plain http on 127.0.0.1 (and only there: any other http address is refused as in production).
 */
function askable(url: URL) {
  if (url.protocol === 'https:') return true
  return config.RELEASES_TEST_ENDPOINTS === 'on' && url.protocol === 'http:' && url.hostname === '127.0.0.1'
}

/** The answer's body as text, or null: a refused address or redirect, too many redirects, not 200, over 1 MB, or slow. */
async function readAnswer(start: string): Promise<string | null> {
  // One clock for the redirects and the reading
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let url = new URL(start)
  for (let redirects = 0; ; redirects++) {
    if (!askable(url)) return null
    const res = await fetch(url, { redirect: 'manual', signal, headers: { 'User-Agent': `Slandr/${VERSION}` } })
    const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (next) {
      await res.body?.cancel()
      if (redirects >= MAX_REDIRECTS) return null
      url = new URL(next, url)
      continue
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel()
      return null
    }
    const chunks: Buffer[] = []
    let size = 0
    // Leaving the loop early cancels the rest of the body
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length
      if (size > MAX_BYTES) return null
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString('utf8')
  }
}

/**
 * What Instance admin → Health's Slandr here shows: the version this instance runs, the check, and (0.9.18, the
 * Creator's) updating from here.
 */
export async function versionCheckView(fastify: FastifyInstance, creator = false): Promise<VersionCheckView> {
  const s = await getInstanceSettings(fastify.db)
  const source = await releaseSource(fastify)
  const key = sourceKey(source)
  const kept = s.versionCheck && !!key && s.versionCheckedUrl === key
  const newer = newerRelease(s, key)
  const update = creator ? await updateView(fastify, newer) : null
  return {
    version: VERSION,
    deployersInvite: await keptInvite(fastify, s.versionCheck, source?.kind === 'url' ? source.url : null),
    check: { on: s.versionCheck, available: !!source, source: source?.kind ?? null, latest: kept ? s.latestVersion : null, checkedAt: kept ? s.versionCheckedAt?.toISOString() ?? null : null },
    update: update ?? { available: false, helper: (await availability()).state, pingedAt: null, backupSeconds: null, job: null },
  }
}

type Kept = { versionCheck: boolean; latestVersion: string | null; versionCheckedUrl: string | null }

/**
 * The newer Slandr the last answer named, while the check is on and the address that said it is still the one
 * named (the sweep forgets it otherwise, at start); null when there isn't one.
 */
export function newerRelease(s: Kept, url: string | null) {
  return s.versionCheck && url && s.versionCheckedUrl === url && s.latestVersion && isNewerVersion(s.latestVersion, VERSION) ? s.latestVersion : null
}

/**
 * Ask now. Keeps the newest version the answer names; anything else (no answer, an error, an odd answer) keeps nothing.
 * Through the helper (no address named), the question is a job in the host lane and its answer comes later
 * (lib/hostHelper.ts keeps it): null here, and nothing asked while another host job holds the lane.
 */
export async function checkForNewerVersion(fastify: FastifyInstance, requestedBy: string | null = null): Promise<string | null> {
  const source = await releaseSource(fastify)
  if (!source) return null
  if (source.kind === 'git') {
    try {
      await askHelper(fastify, 'check-release', {}, requestedBy)
      // Only once the helper has the question: one that met another host job (LaneBusy) is asked again at the next hourly
      // sweep, not a day later
      lastAsked = Date.now()
    } catch (err) {
      fastify.log.info({ err: (err as Error).message }, 'The helper couldn’t be asked for the newest release now; the next sweep asks again.')
    }
    return null
  }
  lastAsked = Date.now()
  const url = source.url
  let latest: string | null = null
  let invite: string | 'none' | null = null
  try {
    const text = await readAnswer(url)
    const body = text === null ? null : JSON.parse(text) as { tag_name?: unknown; body?: unknown } | null
    const tag = typeof body?.tag_name === 'string' ? body.tag_name.trim() : ''
    if (versionNumbers(tag)) latest = tag.replace(/^v/, '')
    invite = inviteIn(body?.body)
  } catch {
    latest = null
  }
  if (!latest) {
    fastify.log.info('The check for a newer Slandr had no answer it could read; nothing was kept.')
    return null
  }
  // The deployers' server, from the same answer: named, or said to be gone; notes that don't say keep the last one.
  // First, so it's there with the version (it shows only while the switch is on, whenever it was kept)
  if (invite === 'none') await fastify.redis.del(INVITE_KEY)
  else if (invite) await fastify.redis.set(INVITE_KEY, JSON.stringify({ url, invite }))
  // Only while the switch is still on: one turned off as it asked keeps nothing
  await fastify.db.update(instanceSettings).set({ latestVersion: latest, versionCheckedAt: new Date(), versionCheckedUrl: url })
    .where(and(eq(instanceSettings.id, 1), eq(instanceSettings.versionCheck, true)))
  return latest
}

/**
 * The hourly sweep, and at start: a kept answer from an address that is no longer the one named (changed, or none
 * now) is forgotten, so no newer version outlives it; then, while the switch is on, it asks when the last answer
 * (or the last try) is a day old.
 */
export async function sweepVersionCheck(fastify: FastifyInstance) {
  let s = await getInstanceSettings(fastify.db)
  const key = sourceKey(await releaseSource(fastify))
  if ((s.latestVersion || s.versionCheckedAt) && s.versionCheckedUrl !== key) {
    await fastify.db.update(instanceSettings).set({ latestVersion: null, versionCheckedAt: null, versionCheckedUrl: null }).where(eq(instanceSettings.id, 1))
    await fastify.redis.del(INVITE_KEY)
    s = await getInstanceSettings(fastify.db)
  }
  if (!s.versionCheck || !key) return
  const last = Math.max(lastAsked, s.versionCheckedAt?.getTime() ?? 0)
  if (Date.now() - last < DAY) return
  await checkForNewerVersion(fastify)
}
