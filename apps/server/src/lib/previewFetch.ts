import type { FastifyInstance } from 'fastify'
import { config } from '../config.js'
import { VERSION } from './version.js'

/*
 * How link previews (3.21) ask a site anything: at an https address on that
 * site's own hosts only, every redirect checked against the same hosts
 * before it's followed (0.9.15: never followed blindly), with short time and
 * size limits. One preview has one deadline (TIMEOUT_MS) for every call and
 * every hop it makes, the picture included.
 */

export const TIMEOUT_MS = 5000
export const MAX_JSON = 512 * 1024
export const MAX_IMAGE = 5 * 1024 * 1024
const MAX_HOPS = 3

const HEADERS = { 'User-Agent': `Slandr/${VERSION} (link previews; https://slandr.dev)`, Accept: 'application/json' }

export class FetchError extends Error {}

/*
 * Outside production the integration tests stand in for every site with one server on this machine
 * (PREVIEW_TEST_ENDPOINTS, as KLIPY_TEST_ENDPOINTS does for Klipy): its address in Redis under
 * slandr:test:previews-url, plain http on 127.0.0.1 only. https://<host>/<path> is asked as
 * <stand-in>/<host>/<path>, and an answer's redirect within the stand-in is read back the same way, so the
 * host rules below are the ones a real instance keeps.
 */
const TEST_KEY = 'slandr:test:previews-url'
export async function previewStandIn(fastify: FastifyInstance): Promise<string | null> {
  if (config.PREVIEW_TEST_ENDPOINTS !== 'on') return null
  const test = await fastify.redis.get(TEST_KEY).catch(() => null)
  return test && /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(test) ? test : null
}

/** Where a site's address is really asked. */
const wire = (at: URL, standIn: string | null) => (standIn ? `${standIn}/${at.hostname}${at.pathname}${at.search}` : at.toString())

/** A redirect's target, as the site's own address again (a stand-in's path read back into a host). */
function unwire(target: URL, standIn: string | null): URL {
  if (!standIn || target.origin !== standIn) return target
  const [, host, ...rest] = target.pathname.split('/')
  return new URL(`https://${host}/${rest.join('/')}${target.search}`)
}

/** Where a site is asked from (the stand-in, outside production) and by when: the preview's one deadline. */
export interface Reach { standIn: string | null; deadline?: AbortSignal }

export interface Asking extends Reach {
  host: RegExp; max: number; accept?: string; method?: 'GET' | 'POST'; headers?: Record<string, string>
  // A form for a POST (Twitch's token request: its secret goes in the body, never in the address)
  form?: Record<string, string>
}

/** A body up to `max` bytes, from `host` only: the address and every redirect on the way, all within the deadline. */
export async function fetchLimited(address: string, { host, standIn, deadline, max, accept, method = 'GET', headers, form }: Asking): Promise<{ body: Buffer; type: string }> {
  let at = new URL(address)
  // Without a preview's deadline (an Admin's Twitch check), the same time for the whole request
  const signal = deadline ?? AbortSignal.timeout(TIMEOUT_MS)
  for (let hop = 0; ; hop++) {
    if (at.protocol !== 'https:' || at.username || at.password || at.port || !host.test(at.hostname)) throw new FetchError(`not asked: ${at.protocol}//${at.hostname}`)
    const res = await fetch(wire(at, standIn), {
      method, redirect: 'manual', signal,
      headers: { ...HEADERS, ...(accept && { Accept: accept }), ...(form && { 'Content-Type': 'application/x-www-form-urlencoded' }), ...headers },
      ...(form && { body: new URLSearchParams(form).toString() }),
    })
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (location) {
      void res.body?.cancel().catch(() => {})
      // A form isn't sent on anywhere, not even within the host
      if (form) throw new FetchError('a form redirected')
      if (hop >= MAX_HOPS) throw new FetchError('too many redirects')
      let next: URL
      try { next = unwire(new URL(location, wire(at, standIn)), standIn) } catch { throw new FetchError('a broken redirect') }
      at = next
      continue
    }
    if (!res.ok || !res.body) {
      void res.body?.cancel().catch(() => {})
      throw new FetchError(`${res.status} from ${at.hostname}`)
    }
    const length = Number(res.headers.get('content-length') ?? 0)
    if (length > max) { void res.body.cancel().catch(() => {}); throw new FetchError('too large') }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length
      if (size > max) throw new FetchError('too large')
      chunks.push(Buffer.from(chunk))
    }
    return { body: Buffer.concat(chunks), type: res.headers.get('content-type') ?? '' }
  }
}

export async function fetchJson(address: string, host: RegExp, { standIn, deadline }: Reach, extra: Pick<Asking, 'method' | 'headers' | 'form'> = {}) {
  const { body } = await fetchLimited(address, { host, standIn, deadline, max: MAX_JSON, ...extra })
  const parsed = JSON.parse(body.toString('utf8')) as unknown
  if (!parsed || typeof parsed !== 'object') throw new FetchError('not an object')
  return parsed as Record<string, unknown>
}
