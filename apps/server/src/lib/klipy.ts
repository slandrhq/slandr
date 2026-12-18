import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { DEFAULT_GIF_RATING, GifRatings, type GifRating } from '@slandr/shared'
import { instanceSettings } from '../db/index.js'
import { config } from '../config.js'
import { decryptSecret } from './secrets.js'

/**
 * GIF search through Klipy (0.7.7), when an Admin entered a key. Searches go
 * from this server, with no user identifier at all; picked GIFs load from
 * Klipy when shown, since Klipy's terms don't let an instance keep them.
 */
export interface KlipyGif { id: string; url: string; preview: string; width: number; height: number; title: string }

const KEY_PURPOSE = 'klipy-key'
export const klipyKeyPurpose = KEY_PURPOSE
const BASE = 'https://api.klipy.com/api/v1'
const TEST_KEY = 'slandr:test:klipy-url'

/**
 * Klipy's content filter for each GIF rating (0.9.14): its documented `content_filter` (search and trending alike),
 * high for G, medium for G and PG, low for those and PG-13, off for R too. Klipy's own `rating` was never a parameter
 * of its API, so until 0.9.14 whatever the instance's Klipy account was set to applied.
 */
export const KLIPY_FILTERS: Record<GifRating, 'high' | 'medium' | 'low' | 'off'> = { g: 'high', pg: 'medium', 'pg-13': 'low', r: 'off' }
export type KlipyFilter = (typeof KLIPY_FILTERS)[GifRating]
export const gifRatingOf = (v: string | null | undefined): GifRating => (GifRatings.includes(v as GifRating) ? (v as GifRating) : DEFAULT_GIF_RATING)

export async function klipyKey(fastify: FastifyInstance) {
  const [row] = await fastify.db.select({ key: instanceSettings.klipyKey }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
  return decryptSecret(row?.key ?? null, KEY_PURPOSE)
}

/**
 * Where Klipy is asked. Outside production the integration tests stand in for it with a server on this machine
 * (KLIPY_TEST_ENDPOINTS, as DISCORD_TEST_ENDPOINTS does for Discord): its address in Redis under
 * slandr:test:klipy-url, plain http on 127.0.0.1 only.
 */
export async function klipyBase(fastify: FastifyInstance) {
  if (config.KLIPY_TEST_ENDPOINTS === 'on') {
    const test = await fastify.redis.get(TEST_KEY)
    if (test && /^http:\/\/127\.0\.0\.1:\d{2,5}(\/[\w/-]*)?$/.test(test)) return test
  }
  return BASE
}

type Size = { url?: string; width?: number; height?: number }
type Item = { id?: number | string; slug?: string; title?: string; file?: Record<string, Record<string, Size>> }

/** One result as the picker needs it: the GIF to send, a lighter one to show, and its size. */
function shape(item: Item): KlipyGif | null {
  const file = item.file ?? {}
  const pick = (sizes: string[], formats: string[]) => {
    for (const s of sizes) for (const f of formats) { const v = file[s]?.[f]; if (v?.url) return v }
    return null
  }
  const full = pick(['md', 'hd', 'sm'], ['gif', 'webp'])
  const small = pick(['sm', 'xs', 'md'], ['webp', 'gif']) ?? full
  if (!full?.url || !small?.url || !/^https:\/\//.test(full.url)) return null
  return { id: String(item.id ?? item.slug ?? full.url), url: full.url, preview: small.url!, width: full.width ?? 220, height: full.height ?? 160, title: item.title ?? '' }
}

/** Klipy's search (or trending, with no words), one page, with its content filter. */
export async function klipySearch(base: string, key: string, q: string, filter: KlipyFilter, page = 1, signal?: AbortSignal): Promise<{ gifs: KlipyGif[]; more: boolean }> {
  const path = q.trim() ? `/gifs/search?q=${encodeURIComponent(q.trim())}&` : '/gifs/trending?'
  const res = await fetch(`${base}/${encodeURIComponent(key)}${path}page=${page}&per_page=24&content_filter=${filter}`, { signal: signal ?? AbortSignal.timeout(8000), headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`klipy ${res.status}`)
  const body = await res.json() as { result?: boolean; data?: { data?: Item[]; has_next?: boolean } }
  if (body.result === false) throw new Error('klipy refused')
  return { gifs: (body.data?.data ?? []).map(shape).filter((g): g is KlipyGif => !!g), more: !!body.data?.has_next }
}

/** Klipy's GIF addresses, which the app plays and nothing here keeps. */
export const isKlipyUrl = (url: string) => { try { return /(^|\.)klipy\.com$/.test(new URL(url).hostname) } catch { return false } }
