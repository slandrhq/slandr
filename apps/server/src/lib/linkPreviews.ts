import { createHash } from 'node:crypto'
import sharp from 'sharp'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { PREVIEW_SITES, playerFor, playerSizeFor, previewListOf, type LinkPreview, type PreviewMatch } from '@slandr/shared'
import { linkPreviews } from '../db/index.js'
import { config } from '../config.js'
import { getStorage } from './storage.js'
import { MAX_IMAGE, TIMEOUT_MS, fetchLimited, previewStandIn, type Reach } from './previewFetch.js'
import { IMAGE_HOSTS, fetchFromSite, type Fetched, type SiteContext } from './previewSites.js'
import { twitchApp } from './twitch.js'
import { pictureFormat } from './pictureBytes.js'
import { cleanLine } from './logClean.js'

/*
 * Link previews (3.21; two lists, 0.9.15): fetched by the server from each
 * site's own API at a fixed address (only ids from matchPreviewLink() go in;
 * lib/previewSites.ts), with short time and size limits and every redirect
 * kept to the site's hosts (lib/previewFetch.ts). A thumbnail is taken only
 * from that site's image hosts, re-encoded and served by Slandr, so readers
 * contact no one until they press play. Cached a week; a failure (a site
 * that refuses servers included), an hour, as a plain link. A picture's
 * address carries a short hash of the picture (?v=), so one that changes (a
 * live channel's) is a new address while each stays cached for a week; the
 * looser list's are named loose-…, so they're not served while it's off.
 */

const OK_FOR = 7 * 24 * 3600 * 1000
const FAILED_FOR = 3600 * 1000
const THUMB_SIDE = 640

// The instance's own host, which Twitch's player must be told it plays inside
const PARENT = (() => { try { return new URL(config.CLIENT_URL).hostname } catch { return undefined } })()

/** The site's thumbnail, as ours: re-encoded, 640 px at most. */
async function storeThumbnail(match: PreviewMatch, src: string, { standIn, deadline }: Reach) {
  const host = IMAGE_HOSTS[match.provider]
  // An address without its scheme (//cdn…) is https; anything relative fails the host check
  const url = new URL(src, 'https://invalid.invalid/')
  if (!host || url.protocol !== 'https:' || !host.test(url.hostname)) return null
  const { body } = await fetchLimited(url.toString(), { host, standIn, deadline, max: MAX_IMAGE, accept: 'image/*' })
  // Only a picture's own first bytes reach sharp (0.9.21, lib/pictureBytes.ts): anything else, no thumbnail
  if (!pictureFormat(body)) return null
  const { data, info } = await sharp(body, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize({ width: THUMB_SIDE, height: THUMB_SIDE, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer({ resolveWithObject: true })
  // The looser list's pictures are named apart, so the picture route can refuse them while that list is off
  const loose = previewListOf(match.provider) === 'looser' ? 'loose-' : ''
  const key = `previews/${loose}${createHash('sha256').update(match.canonical).digest('hex').slice(0, 40)}.webp`
  await getStorage().put(key, data, 'image/webp')
  return { key, width: info.width, height: info.height, version: createHash('sha256').update(data).digest('hex').slice(0, 12) }
}

// The picture's address, with its version: a picture fetched before versions were kept goes by when it was fetched
const thumbPath = (key: string, version: string) => `/api/link-previews/${key.slice('previews/'.length)}?v=${version}`

type Kept = Fetched & { thumbWidth?: number | null; thumbHeight?: number | null; thumbVersion?: string | null }

/** What the client gets, from the cached row. */
function toPreview(match: PreviewMatch, data: Kept, thumbnailKey: string | null, fetchedAt: Date): LinkPreview {
  const ctx = { parent: PARENT, mediaType: data.mediaType ?? null }
  const player = playerFor(match, ctx)
  return {
    provider: match.provider, list: previewListOf(match.provider), url: match.canonical, site: PREVIEW_SITES.find((s) => s.provider === match.provider)!.name,
    title: data.title, description: data.description, author: data.author, text: data.text ?? null,
    thumbnailUrl: thumbnailKey ? thumbPath(thumbnailKey, data.thumbVersion ?? fetchedAt.getTime().toString(36)) : null, thumbnailWidth: data.thumbWidth ?? null, thumbnailHeight: data.thumbHeight ?? null,
    player, playerSize: player ? playerSizeFor(match, ctx) : null, duration: data.duration, state: data.state, detail: data.detail,
    // Its words as codes, for the app to say in its reader's language (0.9.20; a preview kept before has none)
    ...(data.facts?.length && { facts: data.facts }), ...(data.titleFact && { titleFact: data.titleFact }),
  }
}

// One fetch per link at a time, however many ask.
const inFlight = new Map<string, Promise<LinkPreview | null>>()

/**
 * A link's preview (cached, else fetched now), or null when the site has none for it. `mayFetch` (0.10.0, S26) is asked
 * only when the site would be asked (no row, or one past its time): refused, a preview past its time is served as kept,
 * and a link never fetched is null (asked again on a later load).
 */
export function previewFor(fastify: FastifyInstance, match: PreviewMatch, mayFetch: () => Promise<boolean> = async () => true): Promise<LinkPreview | null> {
  const { db, log } = fastify
  const running = inFlight.get(match.canonical)
  if (running) return running
  const work = (async () => {
    const [cached] = await db.select().from(linkPreviews).where(eq(linkPreviews.url, match.canonical)).limit(1)
    const age = cached ? Date.now() - cached.fetchedAt.getTime() : Infinity
    const keepFor = cached?.ok ? (cached.data as Fetched | null)?.keepFor ?? OK_FOR : FAILED_FOR
    const kept = cached?.ok && cached.data ? toPreview(match, cached.data as Kept, cached.thumbnailKey, cached.fetchedAt) : null
    if (cached && age < keepFor) return kept
    // Fetching is counted, reading isn't: past the counts, what's kept (a failure's hour over, nothing)
    if (!(await mayFetch())) return kept
    try {
      // One deadline for the whole preview: every call to the site, every redirect and the picture
      const deadline = AbortSignal.timeout(TIMEOUT_MS)
      const ctx: SiteContext = { standIn: await previewStandIn(fastify), deadline, twitch: match.provider === 'twitch' ? await twitchApp(fastify) : null }
      const fetched = await fetchFromSite(match, ctx)
      let thumb: Awaited<ReturnType<typeof storeThumbnail>> = null
      if (fetched.thumbnail) thumb = await storeThumbnail(match, fetched.thumbnail, ctx).catch((err) => { log.info({ err: cleanLine(String(err)), url: cleanLine(match.canonical) }, 'no thumbnail for a link preview'); return null })
      const data: Kept = { ...fetched, thumbnail: null, thumbWidth: thumb?.width ?? null, thumbHeight: thumb?.height ?? null, thumbVersion: thumb?.version ?? null }
      const fetchedAt = new Date()
      await db.insert(linkPreviews).values({ url: match.canonical, ok: true, data, thumbnailKey: thumb?.key ?? null, fetchedAt })
        .onConflictDoUpdate({ target: linkPreviews.url, set: { ok: true, data, thumbnailKey: thumb?.key ?? null, fetchedAt } })
      return toPreview(match, data, thumb?.key ?? null, fetchedAt)
    } catch (err) {
      log.info({ err: cleanLine(String(err)), url: cleanLine(match.canonical) }, 'link preview failed')
      await db.insert(linkPreviews).values({ url: match.canonical, ok: false, data: null, thumbnailKey: cached?.thumbnailKey ?? null, fetchedAt: new Date() })
        .onConflictDoUpdate({ target: linkPreviews.url, set: { ok: false, fetchedAt: new Date() } })
      return null
    }
  })().finally(() => inFlight.delete(match.canonical))
  inFlight.set(match.canonical, work)
  return work
}

export const isThumbnailName = (name: string) => /^(loose-)?[a-f0-9]{40}\.webp$/.test(name)
/** A picture of the looser list's (0.9.15), not served while that list is off. */
export const isLooseThumbnail = (name: string) => name.startsWith('loose-')
