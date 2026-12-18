import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import type { getDb } from '../db/index.js'
import { IMPORTS_DIR, getStorage, type StoredFile } from './storage.js'

type Db = ReturnType<typeof getDb>

/**
 * What refers to each stored file (0.9.18, slice 4b): every key prefix Slandr writes under, with the question that
 * finds which of some keys a row still names. A file under a known prefix that no row names, a day after it was
 * written, is an orphan (left by a crash, a failed import, an upload whose row never came), and Instance admin →
 * Storage can clean it up. A file under a prefix not listed here is never touched: a prefix added later without its
 * line here is left alone, not swept (the storage-cleanup suite also fails when a write uses a prefix missing here).
 *
 * The rules that keep live files safe:
 *  - only under these prefixes, and only files older than a day (an upload writes its file before its row);
 *  - a half-written .tmp (the disk driver's) only when older than an hour;
 *  - waiting imports (.imports, outside the keys) only with no import naming them, a day old, and never a .tmp;
 *  - a file a row names is kept whatever else is true of it; an animated image's still goes with its animation;
 *  - a GIF posted in a message (or a forward of one, or one held for a moderator) is named by that message's text.
 */

/** Media served at /media/<key> and stored in a column as that address (lib/media.ts, lib/sounds.ts). */
const MEDIA_COLUMNS = sql`
  select image as url from "user" where image like '/media/%'
  union all select banner from "user" where banner like '/media/%'
  union all select avatar from server_members where avatar like '/media/%'
  union all select banner from server_members where banner like '/media/%'
  union all select icon_url from servers where icon_url like '/media/%'
  union all select banner_url from servers where banner_url like '/media/%'
  union all select search_image from servers where search_image like '/media/%'
  union all select card_url from servers where card_url like '/media/%'
  union all select search_image from instance_settings where search_image like '/media/%'
  union all select url from server_emoji where url like '/media/%'
  union all select url from server_gifs where url like '/media/%'
  union all select url from saved_gifs where url like '/media/%'
  union all select url from server_sounds where url like '/media/%'
  union all select video_url from server_tours where video_url like '/media/%'
  union all select poster_url from server_tours where poster_url like '/media/%'
  union all select picture from badges where picture like '/media/%'`

/** Some text as a Postgres array, whatever its letters (sent as one JSON parameter). */
export const textArray = (values: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`

async function mediaReferenced(db: Db, keys: string[]) {
  // An animated image is stored twice (<name>.anim.webp and its still <name>.webp) and named once, by its animation
  const urls = keys.flatMap((k) => [`/media/${k}`, ...(k.endsWith('.webp') && !k.endsWith('.anim.webp') ? [`/media/${k.replace(/\.webp$/, '.anim.webp')}`] : [])])
  const rows = await db.execute<{ url: string }>(sql`select url from (${MEDIA_COLUMNS}) m where url = any(${textArray(urls)})`)
  const named = new Set(rows.rows.map((r) => r.url))
  return new Set(keys.filter((k) => named.has(`/media/${k}`) || named.has(`/media/${k.replace(/\.webp$/, '.anim.webp')}`)))
}

/**
 * What one sweep asks once rather than for every batch (0.9.18): GIFs posted in messages. A GIF sent in a message is
 * its address in the message's text (/media/gifs/<owner>/<random>.anim.webp, or .webp for a still one; an app may send
 * it whole, with this instance's address in front, or among other words), and a forward or a message held for a
 * moderator copies that text. Nothing else names it once its saved row or its server's is gone (an account or a server
 * deleted), and messages.content has no index: read once per sweep. Encrypted messages can't be read here, so a GIF
 * posted only in an encrypted conversation isn't seen (docs/admins/storage.md).
 */
export interface RefContext { postedGifs?: Promise<Set<string>> }
const POSTED_GIF = '%/media/gifs/%'
// Every GIF address in a text, as Postgres finds them (the same shape lib/media.ts gives a GIF's key)
const GIF_IN_TEXT = '(/media/gifs/[A-Za-z0-9_-]+/[a-f0-9]{32}(?:\\.anim)?\\.webp)'
/** A GIF's address without its ending: an animation and its still are one GIF */
const gifBase = (url: string) => url.replace(/(?:\.anim)?\.webp$/, '')
async function postedGifs(db: Db, ctx: RefContext) {
  ctx.postedGifs ??= db.execute<{ url: string }>(sql`
    select distinct m[1] as url from (
      select regexp_matches(content, ${GIF_IN_TEXT}, 'g') as m from messages where content like ${POSTED_GIF}
      union all select regexp_matches(content, ${GIF_IN_TEXT}, 'g') from message_forwards where content like ${POSTED_GIF}
      union all select regexp_matches(content, ${GIF_IN_TEXT}, 'g') from held_messages where content like ${POSTED_GIF}) found`)
    .then((r) => new Set(r.rows.map((row) => gifBase(row.url))))
  return ctx.postedGifs
}

/** GIFs (lib/media.ts): named by a server's or someone's saved GIF, or posted in a message (its animation or its still) */
async function gifsReferenced(db: Db, keys: string[], ctx: RefContext) {
  const named = await mediaReferenced(db, keys)
  const posted = await postedGifs(db, ctx)
  for (const k of keys) if (posted.has(gifBase(`/media/${k}`))) named.add(k)
  return named
}

/**
 * Whether a GIF is still shown somewhere, as its saved row or its server's goes (routes/gifs): another row names it, or
 * a message, a forward or a held message posts it. Then its file stays (the orphan sweep takes it once nothing does).
 * One look at the messages' text, which has no index: deleting a GIF is rare.
 */
export async function gifStillShown(db: Db, url: string) {
  const base = gifBase(url)
  if (!/^\/media\/gifs\/[A-Za-z0-9_-]+\/[a-f0-9]{32}$/.test(base)) return false
  const urls = [`${base}.webp`, `${base}.anim.webp`]
  const rows = await db.execute(sql`
    select 1 from server_gifs where url = any(${textArray(urls)})
    union all select 1 from saved_gifs where url = any(${textArray(urls)})
    union all (select 1 from messages where content like ${POSTED_GIF} and strpos(content, ${base}) > 0 limit 1)
    union all (select 1 from message_forwards where content like ${POSTED_GIF} and strpos(content, ${base}) > 0 limit 1)
    union all (select 1 from held_messages where content like ${POSTED_GIF} and strpos(content, ${base}) > 0 limit 1)
    limit 1`)
  return rows.rows.length > 0
}

const byColumn = (query: (keys: string[]) => ReturnType<typeof sql>) => async (db: Db, keys: string[]) => {
  const rows = await db.execute<{ key: string }>(query(keys))
  return new Set(rows.rows.map((r) => r.key))
}

/** Each prefix Slandr writes under (the first part of a key), and which of some keys under it are still named. */
export const STORAGE_REFS: Record<string, { referenced: (db: Db, keys: string[], ctx: RefContext) => Promise<Set<string>> }> = {
  // Files in messages and on pages: attachments/<channel>/<random>/file and /preview (lib/attachments.ts, lib/forwards.ts)
  attachments: { referenced: byColumn((keys) => sql`select storage_key as key from attachments where storage_key = any(${textArray(keys)}) union select preview_key from attachments where preview_key = any(${textArray(keys)})`) },
  // Pictures (lib/media.ts): <kind>/<owner>/<random>.webp
  avatars: { referenced: mediaReferenced },
  icons: { referenced: mediaReferenced },
  banners: { referenced: mediaReferenced },
  emoji: { referenced: mediaReferenced },
  gifs: { referenced: gifsReferenced },
  // Badges' pictures (0.9.19, part nine): badges/<server or 'instance'>/<random>.webp
  badges: { referenced: mediaReferenced },
  // Preview images for shared links (0.9.18, lib/media.ts storePreview): sharing/<instance or server>/<random>.jpg;
  // the card a public server draws itself (lib/serverCard.ts): cards/<server>/<random>.png
  sharing: { referenced: mediaReferenced },
  cards: { referenced: mediaReferenced },
  // The soundboard (lib/sounds.ts): sounds/<server>/<random>.<type>
  sounds: { referenced: mediaReferenced },
  // A public server's tour video and its poster (0.9.19, routes/serverTours): tours/<server>/<random>.<mp4|webm|webp>
  tours: { referenced: mediaReferenced },
  // An installed theme's fonts (lib/themes.ts fontKey): themes/<theme>/<file>
  // …and (0.9.18, part ten) a theme uploaded for one server's, kept the same way
  themes: { referenced: byColumn((keys) => sql`select 'themes/' || t.id || '/' || substr(f->>'file', length('fonts/') + 1) as key from (select id, theme from instance_themes union all select id, theme from server_themes) t, jsonb_array_elements(coalesce(t.theme->'fonts', '[]'::jsonb)) f where 'themes/' || t.id || '/' || substr(f->>'file', length('fonts/') + 1) = any(${textArray(keys)})`) },
  // Link previews' pictures (lib/linkPreviews.ts): previews/<hash>.webp
  previews: { referenced: byColumn((keys) => sql`select thumbnail_key as key from link_previews where thumbnail_key = any(${textArray(keys)})`) },
  // A reported person's picture as a report keeps it (lib/reports.ts, 0.9.18): reports/<report>/<random>.webp, named by
  // the report's snapshot or a reporter's look at the profile
  reports: { referenced: byColumn((keys) => sql`select snapshot->>'picture' as key from reports where snapshot->>'picture' = any(${textArray(keys)}) union select profile->>'picture' from report_reporters where profile->>'picture' = any(${textArray(keys)})`) },
  // Data downloads (lib/dataExport.ts): exports/<user>/<id>.zip
  exports: { referenced: byColumn((keys) => sql`select file_key as key from data_exports where file_key = any(${textArray(keys)})`) },
  // Server archives (lib/archive.ts): archives/<server>/<id>.zip
  archives: { referenced: byColumn((keys) => sql`select file_key as key from server_archives where file_key = any(${textArray(keys)})`) },
}

const DAY = 86_400_000
const HOUR = 3_600_000

/** A file the sweep would remove: its key (or a waiting import's path), size and age. */
export interface Orphan {
  key: string
  bytes: number
  modified: Date
  /** A waiting import's file on the uploads volume, not a storage key */
  imports?: true
}

/**
 * Every orphan now, in batches of `batch` for the caller to act on between them (measuring counts them; the cleanup
 * removes them). `minAge` is the age a file must reach (a day; the tests shorten it).
 */
export async function* findOrphans(db: Db, opts: { minAge?: number; batch?: number; refs?: RefContext } = {}): AsyncGenerator<Orphan[]> {
  const refs = opts.refs ?? {}
  const minAge = opts.minAge ?? DAY
  const size = opts.batch ?? 500
  const now = Date.now()
  const storage = getStorage()
  let pending: StoredFile[] = []
  let prefix = ''
  const settle = async function* () {
    if (!pending.length) return
    const named = await STORAGE_REFS[prefix]!.referenced(db, pending.map((f) => f.key), refs)
    const out = pending.filter((f) => !named.has(f.key))
    pending = []
    if (out.length) yield out
  }
  for (const known of Object.keys(STORAGE_REFS)) {
    const strays: Orphan[] = []
    for await (const f of storage.list(`${known}/`)) {
      const age = now - f.modified.getTime()
      // The disk driver's half-written file: <key>.<pid>.tmp, never named by a row; gone after an hour
      if (/\.\d+\.tmp$/.test(f.key)) {
        if (age > Math.min(HOUR, minAge)) strays.push(f)
        continue
      }
      if (age < minAge) continue
      if (prefix !== known) { yield* settle(); prefix = known }
      pending.push(f)
      if (pending.length >= size) yield* settle()
    }
    yield* settle()
    if (strays.length) yield strays
  }
  // Waiting imports with no import naming them (the request was cleared, or the server stopped mid-upload)
  const waiting = await readdir(IMPORTS_DIR).catch(() => [] as string[])
  const files: Orphan[] = []
  for (const name of waiting) {
    const full = path.join(IMPORTS_DIR, name)
    const s = await stat(full).catch(() => null)
    if (!s?.isFile()) continue
    const age = now - s.mtimeMs
    // Still being written: a .tmp is never an import's yet, and anything written in the last day may be arriving
    if (name.endsWith('.tmp') ? age < Math.max(HOUR, minAge) : age < minAge) continue
    files.push({ key: full, bytes: s.size, modified: s.mtime, imports: true })
  }
  for (let i = 0; i < files.length; i += size) {
    const part = files.slice(i, i + size)
    const named = await db.execute<{ path: string }>(sql`select upload_path as path from server_archives where upload_path = any(${textArray(part.map((f) => f.key))})`)
    const kept = new Set(named.rows.map((r) => r.path))
    const out = part.filter((f) => !kept.has(f.key))
    if (out.length) yield out
  }
}
