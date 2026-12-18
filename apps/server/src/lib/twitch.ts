import { createHash } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { instanceSettings } from '../db/index.js'
import { decryptSecret } from './secrets.js'
import { FetchError, fetchJson, type Reach } from './previewFetch.js'

/*
 * Twitch previews (0.9.15) need the Admin's own Twitch app (free, at
 * dev.twitch.tv): its client id and secret, the secret sealed like Klipy's
 * key. Slandr gets an app access token for it by client credentials (the
 * secret in the request's body, never its address), keeps it in memory until
 * shortly before it runs out, and asks again when Twitch says it's no longer
 * good. Previews asking at once share one token request. A pair Twitch
 * refuses (the Admin made a new secret at dev.twitch.tv) is remembered until
 * the pair changes, so Twitch isn't asked again for every link, and
 * Instance admin says it isn't working. Without them Twitch links stay plain.
 */

export const twitchSecretPurpose = 'twitch-secret'
export interface TwitchApp { clientId: string; secret: string }

export async function twitchApp(fastify: FastifyInstance): Promise<TwitchApp | null> {
  const [row] = await fastify.db.select({ id: instanceSettings.twitchClientId, secret: instanceSettings.twitchClientSecret }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
  const secret = decryptSecret(row?.secret ?? null, twitchSecretPurpose)
  return row?.id && secret ? { clientId: row.id, secret } : null
}

const ID_HOST = /^id\.twitch\.tv$/
const API_HOST = /^api\.twitch\.tv$/
// One token per app (a changed secret is another app), with when to stop using it; the request for one under way;
// the apps Twitch refused
const tokens = new Map<string, { token: string; until: number }>()
const asking = new Map<string, Promise<string>>()
const refused = new Set<string>()
const appKey = (app: TwitchApp) => createHash('sha256').update(`${app.clientId}\n${app.secret}`).digest('hex')

/** Whether Twitch refused this app's pair (since it was saved, or since this server started). */
export const twitchRefused = (app: TwitchApp) => refused.has(appKey(app))

/** A promise, given up on at the preview's deadline (the request it waits on goes on for whoever else shares it). */
function within<T>(promise: Promise<T>, deadline?: AbortSignal): Promise<T> {
  if (!deadline) return promise
  if (deadline.aborted) return Promise.reject(deadline.reason)
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(deadline.reason)
    deadline.addEventListener('abort', stop, { once: true })
    promise.then(resolve, reject).finally(() => deadline.removeEventListener('abort', stop))
  })
}

/**
 * An app access token by client credentials; `fresh` asks Twitch again whatever is kept (a token Helix stopped
 * taking). Throws when Twitch refuses, and at once for a pair it already refused, unless an Admin is `checking` a
 * pair they're saving.
 */
export async function twitchToken(app: TwitchApp, { standIn, deadline }: Reach, { fresh = false, checking = false } = {}): Promise<string> {
  const key = appKey(app)
  const kept = tokens.get(key)
  if (kept && !fresh && !checking && kept.until > Date.now()) return kept.token
  if (refused.has(key) && !checking) throw new FetchError('Twitch refused the saved app')
  let request = asking.get(key)
  if (!request) {
    // Its own time limit, not one preview's: others may be waiting on it
    request = fetchJson('https://id.twitch.tv/oauth2/token', ID_HOST, { standIn }, {
      method: 'POST', form: { client_id: app.clientId, client_secret: app.secret, grant_type: 'client_credentials' },
    }).then((j) => {
      const token = typeof j.access_token === 'string' && /^[A-Za-z0-9]{10,100}$/.test(j.access_token) ? j.access_token : null
      if (!token) throw new FetchError('no token from Twitch')
      const seconds = typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : 3600
      tokens.set(key, { token, until: Date.now() + Math.max(60, seconds - 300) * 1000 })
      refused.delete(key)
      return token
    }, (err: unknown) => {
      // Twitch's answer to a pair it doesn't take; a timeout or Twitch being down isn't a refusal
      if (err instanceof FetchError && /^(400|401|403) /.test(err.message)) { refused.add(key); tokens.delete(key) }
      throw err
    }).finally(() => asking.delete(key))
    asking.set(key, request)
  }
  return within(request, deadline)
}

/** Forget every kept token and refusal (the Admin changed or removed the app). */
export const forgetTwitchTokens = () => { tokens.clear(); refused.clear() }

/** One Helix call, its `data` list; a token Twitch no longer takes is replaced once. */
export async function helix(app: TwitchApp, reach: Reach, path: string): Promise<Record<string, unknown>[]> {
  for (let attempt = 0; ; attempt++) {
    const token = await twitchToken(app, reach, { fresh: attempt > 0 })
    try {
      const j = await fetchJson(`https://api.twitch.tv/helix/${path}`, API_HOST, reach, { headers: { 'Client-Id': app.clientId, Authorization: `Bearer ${token}` } })
      return Array.isArray(j.data) ? j.data.filter((d): d is Record<string, unknown> => !!d && typeof d === 'object') : []
    } catch (err) {
      if (attempt === 0 && err instanceof FetchError && /^401 /.test(err.message)) continue
      throw err
    }
  }
}
