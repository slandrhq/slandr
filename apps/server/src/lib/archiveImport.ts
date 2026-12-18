import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import yauzl from 'yauzl'
import { z } from 'zod'
import { and, eq, sql } from 'drizzle-orm'
import {
  ALL_PERMISSIONS, AltTextSchema, BannerDesignSchema, CHANNEL_PERMISSIONS, FORUM_SORTS, FORUM_TAG_COLORS, GALLERY_VIEWS, upgradePermissions, EVENT_DEFAULT_HOURS, EVENT_DESCRIPTION_MAX, EVENT_NAME_MAX, EVENT_PLACE_MAX, EVENTS_PER_SERVER, SOUND_MAX_BYTES, SOUND_MAX_MS, SOUND_NAME_MAX, ARCHIVE_FORMAT, ARCHIVE_LIMITS, ARCHIVE_VERSION, PAGE_FILES_MAX, CUSTOM_EMOJI_PATTERN, EMOJI_NAME, EVERYONE_ROLE, ROLE_MENTION_PATTERN, canBePicked, OwnerTitleSchema, SERVER_THEMES_PER_SERVER, SERVER_THEME_MAX_BYTES, themeKind,
  type ArchiveChannel, type ArchiveManifest, type ArchiveMessage, type ArchiveSummary,
  tk, FILLED_IN_LATER,
  issueWords,
} from '@slandr/shared'
import {
  attachments, channelOverrides, channels, forumPostTags, forumPosts, forumTags, memberRoles, messageForwards, messages, serverEvents, serverSounds, pageVersions, pages, roles, serverArchives, serverEmoji, serverGifs, serverMembers, serverThemes, servers,
  type ArchiveReport, type ServerArchive,
} from '../db/index.js'
import { progressOf, ArchiveCancelled } from './archive.js'
import { describe, processUpload, removeAttachmentIds, storeUpload } from './attachments.js'
import { PictureUnkeepable, VideoUnavailable, VideoUnreadable, videoToolsReady } from './imageEncode.js'
import { sniffOtherVideo, sniffVideo, type OtherVideoKind, type VideoKind } from './video.js'
import { QueueFull, lookAt, queueAttachmentVideo } from './videoQueue.js'
import { textArray } from './storageRefs.js'
import { StorageFull, freeSpace, tellFull } from './storage.js'
import { auditServer } from './audit.js'
import { limits } from './entitlements.js'
import { ImageError, processImage, storeImage, uploadLimit } from './media.js'
import { judgeForInstance } from './filters.js'
import { noSlotMessage, serverAllowance } from './ownership.js'
import { SoundError, soundInfo, storeSound } from './sounds.js'
import { syncServerRoom } from '../socket/handlers/presence.js'
import { refreshPrivacy } from './overrides.js'
import { notify, noticeSubject } from './reports.js'
import { deleteServer } from './servers.js'
import { DiscordError } from './discord.js'
import { openDiscordSource } from './discordImport.js'
import { decryptSecret } from './secrets.js'
import { fontKey, checkThemeUpload } from './themes.js'
import { FontsBusy } from './fontRecode.js'
import { getInstanceSettings, instanceName } from './instance.js'
import { wornBy } from './serverThemes.js'
import { readOwnerTitle } from './ownerTitle.js'
import { nameCaught } from './safety.js'
import { Refusal } from './i18n.js'

/** The purpose a Discord import's bot token is encrypted under (lib/secrets). */
export const DISCORD_IMPORT_SECRET = 'discord-import'

/**
 * Importing a server archive (0.9.2). An import reads from a *source*: the
 * uploaded zip is the first (openZipSource), and a Discord server read by
 * the owner's bot the second (lib/discordImport, 0.9.10), feeding the same
 * importer.
 *
 * An archive is a file a stranger made, so nothing in it is trusted: every
 * number is bounded, every name cleaned, every permission masked to the
 * bits Slandr knows, every image re-encoded, and every id replaced. It
 * always makes a new server; it never touches an existing one.
 */
export interface ArchiveSource {
  manifest: ArchiveManifest
  summary: ArchiveSummary
  /** A channel's messages, oldest first; lines that aren't messages are skipped. */
  messages(channel: ArchiveChannel): AsyncIterable<ArchiveMessage>
  /** A file by its path in the archive: null when it isn't there, 'too-large' over `max` bytes. */
  file(path: string, max: number): Promise<Buffer | null | 'too-large'>
  close(): Promise<void>
  /** What this source knows couldn't come, for the report (0.9.10) */
  /** `changed`: something that came along as something else (0.9.18), listed apart from what couldn't come */
  notes?: { what: string; why: string; changed?: boolean }[]
  /** The manifest's ids are another service's own, kept on what's made (0.9.10) */
  external?: { kind: 'discord'; guildId: string }
}

/** Why an archive can't be imported (0.9.20: a Refusal, said in the importer's words where it's sent; kept in English on the job) */
export class ArchiveError extends Refusal {}

// ------------------------------------------------------------------ what an archive must look like

const id = z.string().min(1).max(64)
const bits = z.string().regex(/^\d{1,20}$/)
const when = z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)))
const ManifestSchema = z.object({
  format: z.literal(ARCHIVE_FORMAT),
  version: z.number().int().min(1),
  exportedAt: when,
  instance: z.string().max(300),
  slandr: z.string().max(40).optional().default(''),
  includesFiles: z.boolean(),
  server: z.object({
    name: z.string().trim().min(1).max(100),
    description: z.string().max(500).nullable().optional().default(null),
    icon: z.object({ file: z.string().max(40).nullable(), color: z.string().max(20).nullable(), label: z.string().max(8).nullable(), style: z.string().max(20).nullable() }),
    welcome: z.string().max(20_000).default(''), rules: z.string().max(20_000).default(''), rulesRequired: z.boolean().default(false),
    onboardingEnabled: z.boolean().default(false), pickQuestion: z.string().max(300).default(''), startChannels: z.array(id).max(50).default([]),
    // Its own theme (0.9.18, part ten): built in, or one of `themes` (own:<id>)
    theme: z.object({ wears: z.string().max(80).nullable(), partner: z.string().max(80).nullable() }).optional(),
    requireVerifiedEmail: z.boolean().default(false), newMemberWaitMinutes: z.number().int().min(0).max(10_080).default(0),
    newMemberNeedsEmail: z.boolean().default(false), spamLimits: z.boolean().default(true),
    talkLimitDefault: z.number().int().min(2).max(10).nullable().default(null),
    // What it called its owner (0.9.20): kept only when it passes here what the Principal's own choice would
    ownerTitle: z.string().max(200).nullable().optional().default(null),
    // Its banner (version 4, 0.9.21): the uploaded picture's file, the one made in the app (a design this Slandr can't
    // read is left out, not the archive), and whether it's shown at the top of the channel list
    banner: z.object({ file: z.string().max(40).nullable(), design: BannerDesignSchema.nullable().catch(null), inApp: z.boolean().default(false) }).optional(),
  }),
  people: z.array(z.object({ id, name: z.string().max(200), bot: z.boolean().optional() })).max(ARCHIVE_LIMITS.people),
  roles: z.array(z.object({
    id, name: z.string().trim().min(1).max(100), everyone: z.boolean(), permissions: bits, color: z.string().max(20).nullable(), position: z.number().int().min(0).max(10_000),
    pickable: z.boolean().default(false), mentionable: z.boolean().default(false), members: z.array(id).max(ARCHIVE_LIMITS.people).default([]),
    // A mark this Slandr doesn't know (a later one's) is dropped, as an older Slandr ignores the field
    seeded: z.enum(['provost', 'proctor']).optional().catch(undefined),
  })).min(1).max(ARCHIVE_LIMITS.roles),
  channels: z.array(z.object({
    id, name: z.string().trim().min(1).max(100), type: z.enum(['text', 'voice', 'video', 'pages', 'category', 'forum', 'stage']), topic: z.string().max(1024).nullable().default(null),
    position: z.number().int().min(-1_000_000).max(1_000_000), parentId: id.nullable().default(null), permissionsSynced: z.boolean().default(true), isPrivate: z.boolean().default(false),
    memberLimit: z.number().int().min(1).max(99).nullable().default(null), slowModeSeconds: z.number().int().min(0).max(21_600).default(0),
    talkLimit: z.number().int().min(2).max(10).nullable().default(null),
    overrides: z.array(z.object({ kind: z.enum(['role', 'user']), subject: id, allow: bits, deny: bits })).max(500).default([]),
    moderators: z.array(id).max(500).default([]),
    messages: z.string().max(80).nullable(),
    // A forum (0.9.11): what it asks of a post, how its list starts out, and its tags
    forum: z.object({ requireTag: z.boolean().default(false), sort: z.enum(FORUM_SORTS).default('activity'),
      tags: z.array(z.object({ id, name: z.string().trim().min(1).max(24), color: z.string().max(20).nullable().default(null), moderated: z.boolean().default(false) })).max(20).default([]),
      // Its layout and where a gallery's view starts (0.9.18)
      layout: z.enum(['list', 'gallery']).default('list'), galleryView: z.enum(GALLERY_VIEWS).default('masonry') }).optional(),
    pages: z.array(z.object({
      title: z.string().trim().min(1).max(200), content: z.string().max(200_000), position: z.number().int().min(0).max(10_000), createdAt: when, updatedAt: when,
      // Its pictures and files (0.9.6), each under the id its text names it by
      files: z.array(z.object({ id, name: z.string().max(300), type: z.string().max(130), bytes: z.number().min(0), width: z.number().nullable().default(null), height: z.number().nullable().default(null), file: z.string().max(300).nullable() })).max(PAGE_FILES_MAX).default([]),
    })).max(500).optional(),
  })).max(ARCHIVE_LIMITS.channels),
  emoji: z.array(z.object({ id, name: z.string().max(40), animated: z.boolean().default(false), file: z.string().max(80) })).max(ARCHIVE_LIMITS.emoji).default([]),
  gifs: z.array(z.object({ file: z.string().max(80), width: z.number().int().min(1).max(10_000), height: z.number().int().min(1).max(10_000), alt: z.string().max(300).default('') })).max(ARCHIVE_LIMITS.gifs).default([]),
  // The soundboard's sounds and the events to come (0.9.11)
  sounds: z.array(z.object({ id, name: z.string().max(100), file: z.string().max(80) })).max(ARCHIVE_LIMITS.sounds).default([]),
  // Themes it uploaded for itself (0.9.18, part ten)
  themes: z.array(z.object({ id, name: z.string().max(64), file: z.string().max(80) })).max(SERVER_THEMES_PER_SERVER).default([]),
  events: z.array(z.object({
    name: z.string().trim().min(1).max(200), description: z.string().max(4000).default(''), startsAt: when, endsAt: when.nullable().default(null),
    kind: z.enum(['stage', 'voice', 'place']), channel: id.nullable().default(null), place: z.string().max(400).nullable().default(null),
  })).max(ARCHIVE_LIMITS.events).default([]),
})

type ArchivedRole = z.infer<typeof ManifestSchema>['roles'][number]
const SEEDED = [
  { seeded: 'provost', was: 'Ministrator', now: 'Provost', color: '#5b47b0' },
  { seeded: 'proctor', was: 'Moderator', now: 'Proctor', color: '#2f7d70' },
] as const

/** Whether a Slandr version (the archive's `slandr`) is before 0.9.21, when roles had no marks; none said: older */
export function beforeMarks(version: string) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  if (!m) return true
  const [major, minor, patch] = m.slice(1).map(Number)
  return major === 0 && (minor < 9 || (minor === 9 && patch < 21))
}

/**
 * Which of an archive's roles are the server's seeded ones (0.9.21): the marks it carries, one of each kind. Migration
 * 0140's rule only for an archive Slandr made before 0.9.21 (`older`: its `slandr` before 0.9.21, no role marked at
 * all, and not a Discord import): the highest role named exactly "Ministrator" (or "Moderator"), the one in the seeded
 * colour first, is marked, and renamed Provost (or Proctor) if its colour is still the seeded one. A 0.9.21 archive
 * whose owner deleted a seeded role and made one of that name is left as it is. `rename` is the new name, when there is
 * one.
 */
export function seededMarks(archived: ArchivedRole[], older: boolean): Map<ArchivedRole, { seeded: 'provost' | 'proctor'; rename?: string }> {
  const out = new Map<ArchivedRole, { seeded: 'provost' | 'proctor'; rename?: string }>()
  const anyMarked = archived.some((r) => r.seeded)
  for (const kind of SEEDED) {
    const marked = archived.find((r) => r.seeded === kind.seeded)
    if (marked) { out.set(marked, { seeded: kind.seeded }); continue }
    if (!older || anyMarked) continue
    const seededColour = (r: ArchivedRole) => (r.color ?? '').toLowerCase() === kind.color
    const named = archived.filter((r) => r.name === kind.was && !out.has(r))
      .sort((a, b) => Number(seededColour(b)) - Number(seededColour(a)) || b.position - a.position)[0]
    if (named) out.set(named, { seeded: kind.seeded, ...(seededColour(named) && { rename: kind.now }) })
  }
  return out
}
const SummarySchema = z.object({ channels: z.number().int().min(0), roles: z.number().int().min(0), emoji: z.number().int().min(0), messages: z.number().int().min(0), files: z.number().int().min(0), bytes: z.number().min(0) })
const MessageSchema = z.object({
  id, author: id.nullable().default(null), at: when, editedAt: when.nullable().default(null), parentId: id.nullable().default(null),
  content: z.string().max(20_000).default(''), pinnedAt: when.nullable().default(null), repliesLocked: z.boolean().optional(),
  threadLocked: z.boolean().optional(),
  sensitive: z.boolean().optional(),
  forward: z.object({ author: z.string().max(200), content: z.string().max(20_000), at: when }).optional(),
  // A gallery's post may have no title (0.9.18)
  post: z.object({ title: z.string().trim().max(100), tags: z.array(id).max(5).default([]), closedAt: when.nullable().default(null), pinnedAt: when.nullable().default(null) }).optional(),
  reactions: z.array(z.object({ emoji: z.string().max(80), count: z.number().int().min(0) })).max(100).default([]),
  files: z.array(z.object({ name: z.string().max(300), type: z.string().max(130), bytes: z.number().min(0), width: z.number().nullable().default(null), height: z.number().nullable().default(null), file: z.string().max(300).nullable(), alt: AltTextSchema.optional() })).max(10).default([]),
  poll: z.object({ question: z.string().max(500), answers: z.array(z.object({ text: z.string().max(300), votes: z.number().int().min(0).default(0) }).passthrough()).max(20) }).passthrough().optional(),
})

/** A manifest built here (not read from a zip), checked like one. */
export function checkManifest(raw: unknown): ArchiveManifest {
  const parsed = ManifestSchema.safeParse(raw)
  if (!parsed.success) throw new ArchiveError(tk('That server can’t be read as an archive: {{where}} {{why}}', FILLED_IN_LATER), { where: parsed.error.issues[0]?.path.join('.'), why: parsed.error.issues[0] && issueWords(parsed.error.issues[0]) }) // (the schema's words for the why, their values filled in, in English: kept with the job)
  return parsed.data as ArchiveManifest
}

// ------------------------------------------------------------------ the zip as a source

// The only names an archive has; anything else in the zip is ignored.
const ENTRY = /^(archive\.json|summary\.json|icon\.webp|banner\.webp|channels\/[A-Za-z0-9_-]{1,64}\.jsonl|files\/[^/\\]{1,220}|emoji\/[A-Za-z0-9_-]{1,64}|gifs\/[A-Za-z0-9_-]{1,64}|sounds\/[A-Za-z0-9_-]{1,64}|themes\/[A-Za-z0-9_-]{1,64}\.zip)$/

const openZip = (file: string) => new Promise<yauzl.ZipFile>((resolve, reject) =>
  // yauzl refuses absolute paths and ".." in names, and checks each entry's real size against what it declared.
  yauzl.open(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }, (err, zip) => (err || !zip ? reject(new ArchiveError(tk('That file isn’t a zip archive.'))) : resolve(zip))))

const streamOf = (zip: yauzl.ZipFile, entry: yauzl.Entry) => new Promise<Readable>((resolve, reject) =>
  zip.openReadStream(entry, (err, stream) => (err || !stream ? reject(err ?? new Error('unreadable')) : resolve(stream))))

async function bufferOf(zip: yauzl.ZipFile, entry: yauzl.Entry, max: number) {
  if (entry.uncompressedSize > max) return 'too-large' as const
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of await streamOf(zip, entry)) {
    size += (chunk as Buffer).length
    if (size > max) return 'too-large' as const
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

/** Open an uploaded zip: its entries listed and named as an archive's are, its manifest and summary read and checked. */
export async function openZipSource(file: string): Promise<ArchiveSource> {
  const zip = await openZip(file)
  const entries = new Map<string, yauzl.Entry>()
  try {
    await new Promise<void>((resolve, reject) => {
      let seen = 0, total = 0
      zip.on('entry', (entry: yauzl.Entry) => {
        if (++seen > ARCHIVE_LIMITS.entries) return reject(new ArchiveError(tk('That archive has more files in it than an import takes.')))
        total += entry.uncompressedSize
        // Four times the largest archive: more than any real one unpacks to.
        if (total > 16 * 1024 ** 3) return reject(new ArchiveError(tk('That archive unpacks to more than an import takes.')))
        if (ENTRY.test(entry.fileName) && !entries.has(entry.fileName)) entries.set(entry.fileName, entry)
        zip.readEntry()
      })
      zip.once('end', () => resolve())
      zip.once('error', () => reject(new ArchiveError(tk('That zip can’t be read. It may be damaged.'))))
      zip.readEntry()
    })
    const json = async (name: string, what: string) => {
      const entry = entries.get(name)
      if (!entry) throw new ArchiveError(what)
      const data = await bufferOf(zip, entry, ARCHIVE_LIMITS.manifestBytes).catch(() => null)
      if (!data || data === 'too-large') throw new ArchiveError(tk('That archive’s description can’t be read.'))
      try { return JSON.parse(data.toString('utf8')) as unknown } catch { throw new ArchiveError(tk('That archive’s description can’t be read.')) }
    }
    const raw = await json('archive.json', tk('That zip isn’t a Slandr server archive.'))
    if ((raw as { format?: unknown })?.format !== ARCHIVE_FORMAT) throw new ArchiveError(tk('That zip isn’t a Slandr server archive.'))
    if (Number((raw as { version?: unknown }).version) > ARCHIVE_VERSION) throw new ArchiveError(tk('That archive was made by a newer Slandr than this one. Update this instance first.'))
    const manifest = ManifestSchema.safeParse(raw)
    if (!manifest.success) throw new ArchiveError(manifest.error.issues[0]?.path.length ? tk('That archive isn’t one this instance can import ({{where}}).', FILLED_IN_LATER) : tk('That archive isn’t one this instance can import (its shape).'), { where: manifest.error.issues[0]?.path.join('.') })
    const summary = SummarySchema.safeParse(await json('summary.json', tk('That archive is incomplete: it was cut off before it finished.')))
    if (!summary.success) throw new ArchiveError(tk('That archive is incomplete: it was cut off before it finished.'))

    return {
      manifest: manifest.data as ArchiveManifest,
      summary: summary.data,
      async *messages(channel) {
        const entry = channel.messages ? entries.get(channel.messages) : undefined
        if (!entry) return
        let rest = ''
        const parse = (line: string) => {
          if (!line.trim()) return null
          try {
            const m = MessageSchema.safeParse(JSON.parse(line))
            return m.success ? (m.data as unknown as ArchiveMessage) : null
          } catch { return null }
        }
        for await (const chunk of (await streamOf(zip, entry)).setEncoding('utf8')) {
          rest += chunk as string
          let cut: number
          while ((cut = rest.indexOf('\n')) >= 0) {
            const m = parse(rest.slice(0, cut))
            rest = rest.slice(cut + 1)
            if (m) yield m
          }
          // A line longer than any message could be is not a message.
          if (rest.length > ARCHIVE_LIMITS.lineBytes) rest = ''
        }
        const last = parse(rest)
        if (last) yield last
      },
      async file(name, max) {
        const entry = entries.get(name)
        if (!entry) return null
        return bufferOf(zip, entry, max).catch(() => null)
      },
      close: async () => { zip.close() },
    }
  } catch (err) {
    zip.close()
    throw err
  }
}

// ------------------------------------------------------------------ the import

/** A new id for anything in an archive: the same old id always gives the same new one within a job, so a reply finds its parent without a table of ids. */
const newId = (jobId: string, old: string) => {
  const h = createHash('sha256').update(`${jobId}:${old}`).digest()
  h[6] = (h[6] & 0x0f) | 0x80
  h[8] = (h[8] & 0x3f) | 0x80
  const x = h.subarray(0, 16).toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`
}
const date = (s: string | null) => {
  if (!s) return null
  const d = new Date(s)
  // Nothing is from the future.
  return d.getTime() > Date.now() ? new Date() : d
}
const HEX = /^#[0-9a-fA-F]{6}$/
const BATCH = 500
/** An import stopped by a full disk (0.9.18): what was made so far goes, as with any failed import. */
export const OUT_OF_ROOM = tk('This instance ran out of room during the import, so nothing was kept. Its admins have been told.')
// How often an import looks at the room left while it writes files: every 25 files or 50 MB, and before the first
const ROOM_EVERY_FILES = 25
const ROOM_EVERY_BYTES = 50 * 1024 ** 2

/** Start importing an uploaded archive into a new server; it carries on after the reply. */
export function startImport(fastify: FastifyInstance, job: ServerArchive) {
  void (async () => {
    let source: ArchiveSource | null = null
    let serverId: string | null = null
    try {
      if (job.source === 'discord') {
        const token = decryptSecret(job.sourceSecret, DISCORD_IMPORT_SECRET)
        if (!token || !job.sourceRef) throw new ArchiveError(tk('The bot token couldn’t be read. Paste it again.'))
        source = await openDiscordSource(token, job.sourceRef)
      } else source = await openZipSource(job.uploadPath!)
      const made = await runImport(fastify, job, source, (id) => { serverId = id })
      await fastify.db.update(serverArchives).set({ status: 'ready', progress: null, report: made.report, serverId: made.serverId, readyAt: new Date(), uploadPath: null, sourceSecret: null }).where(eq(serverArchives.id, job.id))
      await auditServer(fastify.db, { actorId: job.userId, serverId: made.serverId, category: 'servers', action: 'server.import', details: { from: source.manifest.instance, messages: made.report.messages, ...(source.external ?? {}) } })
      // In their language (0.9.20)
      const imported = source.manifest.server.name
      await notify(fastify, job.userId, (t) => (job.source === 'discord'
        ? t('{{server}} has been imported from Discord: {{channels}} channels and {{roles}} roles. It’s in your servers now.', { server: imported, channels: made.report.channels, roles: made.report.roles })
        : t('{{server}} has been imported: {{messages, number}} messages in {{channels}} channels. It’s in your servers now.', { server: imported, messages: made.report.messages, channels: made.report.channels })),
        // Titled for what it was (0.9.19): a Discord import isn't an archive
        job.source === 'discord' ? 'discord-import' : 'archive-ready', noticeSubject.server(made.serverId))
    } catch (err) {
      const stopped = err instanceof ArchiveCancelled
      if (!stopped && !(err instanceof ArchiveError)) fastify.log.error({ err }, 'importing a server failed')
      // What was made so far goes: an import is whole or it isn't there.
      if (serverId) await deleteServer(fastify, serverId, job.userId).catch((e) => fastify.log.error({ err: e }, 'removing a half-imported server failed'))
      await fastify.db.update(serverArchives).set({
        status: stopped ? 'cancelled' : 'failed', progress: null, serverId: null, uploadPath: null, sourceSecret: null,
        error: stopped ? null : err instanceof ArchiveError ? err.message : err instanceof DiscordError ? err.message
        : err instanceof StorageFull ? OUT_OF_ROOM : 'Something went wrong while importing. Nothing was kept.',
      }).where(eq(serverArchives.id, job.id))
    } finally {
      await source?.close().catch(() => undefined)
      if (job.uploadPath) await rm(job.uploadPath, { force: true })
    }
  })()
}

/** Fill a new server from a source. Throws ArchiveError for what the person can be told; anything else is ours. */
export async function runImport(fastify: FastifyInstance, job: ServerArchive, source: ArchiveSource, made: (serverId: string) => void) {
  const db = fastify.db, { manifest, summary } = source, userId = job.userId
  const progress = progressOf(fastify, job.id)
  const report: ArchiveReport = { channels: 0, roles: 0, emoji: 0, messages: 0, files: 0, skipped: [] }
  const skip = (what: string, why: string) => { if (report.skipped.length < 200) report.skipped.push({ what, why }) }
  // An archive from before 0.9.11 (version 1): each of that release's permissions goes where the one it stood under was
  const old = manifest.version < 2
  const perm = (s: string, channel?: keyof typeof CHANNEL_PERMISSIONS) => { const bits = BigInt(s) & ALL_PERMISSIONS; return old ? upgradePermissions(bits, channel) : bits }
  const people = new Map(manifest.people.map((p) => [p.id, p.name.trim().slice(0, 64) || 'Someone']))
  // The first step counted as it goes (0.9.19): what it makes, done of known, so the bar moves while roles, channels,
  // the icon, emoji, GIFs, sounds, themes and events are made (a Discord import is only this step; its emoji take a while)
  const known = manifest.roles.length + manifest.channels.length + (manifest.server.icon.file ? 1 : 0) + (manifest.server.banner?.file ? 1 : 0) + manifest.emoji.length + manifest.gifs.length
    + (manifest.sounds?.length ?? 0) + (manifest.themes?.length ?? 0) + (manifest.events?.length ?? 0)
  let built = 0
  const builtOne = () => progress({ step: 'structure', done: Math.min(++built, known), total: known })
  await progress({ step: 'structure', done: 0, total: known }, true)
  // The import's pause at the floor (0.9.18, the same floor uploads stop at): looked at as it writes files, and under it
  // the import stops with the plain message, nothing kept, and those who hold Manage storage told
  let filesSince = ROOM_EVERY_FILES, bytesSince = 0
  const roomFor = async (bytes: number) => {
    filesSince++
    bytesSince += bytes
    if (filesSince < ROOM_EVERY_FILES && bytesSince < ROOM_EVERY_BYTES) return
    filesSince = 0
    bytesSince = 0
    if ((await freeSpace(fastify, 'import')).full) {
      tellFull()
      throw new ArchiveError(OUT_OF_ROOM)
    }
  }

  // ---------------------------------------------------------------- the server, its roles and its owner
  const everyoneIn = manifest.roles.find((r) => r.everyone)
  const designOut = manifest.server.banner?.design ?? null
  const textCaught = designOut?.text ? await judgeForInstance(db, [designOut.text]) : null
  if (textCaught && textCaught.action !== 'report') skip('The banner’s line of text', 'A word in it isn’t allowed on this instance. The banner came without it.')
  const designIn = designOut && textCaught && textCaught.action !== 'report' ? { ...designOut, text: undefined } : designOut
  const created = await db.transaction(async (tx) => {
    const allowance = await serverAllowance(tx, userId, { lock: true })
    if (!allowance.free) return { denied: noSlotMessage(allowance.limit, allowance.owned) }
    const s = manifest.server
    const [server] = await tx.insert(servers).values({
      name: s.name, description: s.description, ownerId: userId, iconColor: s.icon.color && HEX.test(s.icon.color) ? s.icon.color : null, iconLabel: s.icon.label,
      welcome: s.welcome, rules: s.rules, rulesRequired: s.rulesRequired && !!s.rules.trim(), pickQuestion: s.pickQuestion,
      requireVerifiedEmail: s.requireVerifiedEmail, newMemberWaitMinutes: s.newMemberWaitMinutes, newMemberNeedsEmail: s.newMemberNeedsEmail, spamLimits: s.spamLimits,
      talkLimitDefault: s.talkLimitDefault,
      // Its banner made in the app (0.9.21), its line of text read by the instance's filters as it arrives
      bannerDesign: designIn, bannerInApp: !!s.banner?.inApp,
      // Its channels and categories come from the archive, not the defaults.
      categoriesSetUp: true,
      discordGuildId: source.external?.kind === 'discord' ? source.external.guildId : null,
    }).returning()
    const [everyone] = await tx.insert(roles).values({ serverId: server.id, name: EVERYONE_ROLE, position: 0, permissions: everyoneIn ? perm(everyoneIn.permissions) : 0n }).returning()
    await tx.insert(serverMembers).values({ serverId: server.id, userId })
    await tx.insert(memberRoles).values({ userId, serverId: server.id, roleId: everyone.id })
    return { server, everyoneId: everyone.id }
  })
  if ('denied' in created) throw new ArchiveError(created.denied!)
  const serverId = created.server.id
  made(serverId)
  // The importer's open connections hear the new server at once (0.9.12), as they would one made by hand: without
  // this, nothing told to the whole server reached them until the page reconnected (who is in a voice channel,
  // unread marks, people joining), and they had to reload.
  syncServerRoom(fastify.io, userId, serverId, true)
  if (everyoneIn) await builtOne()
  // What it called its owner (0.9.20), when it passes what the Principal's own choice would here: the title's rules, no
  // rank of this instance, and its word filter (the new server's are the instance's); otherwise the default, "Principal"
  const titled = OwnerTitleSchema.safeParse({ title: manifest.server.ownerTitle ?? null })
  if (titled.success && titled.data.title) {
    const read = await readOwnerTitle(db, titled.data.title)
    if (read.title && !read.imitates && !(await nameCaught(fastify, { serverId, userId, texts: [read.title] }))) {
      await db.update(servers).set({ ownerTitle: read.title }).where(eq(servers.id, serverId))
    }
  }

  const roleIds = new Map<string, string>()
  if (everyoneIn) roleIds.set(everyoneIn.id, created.everyoneId)
  const others = manifest.roles.filter((r) => !r.everyone).sort((a, b) => a.position - b.position)
  const marks = seededMarks(others, source.external?.kind !== 'discord' && beforeMarks(manifest.slandr))
  for (const [i, r] of others.entries()) {
    const permissions = perm(r.permissions)
    const mark = marks.get(r)
    const name = mark?.rename ?? (r.name.toLowerCase() === EVERYONE_ROLE ? 'everyone' : r.name)
    const [row] = await db.insert(roles).values({
      serverId, name, permissions, color: r.color && HEX.test(r.color) ? r.color : null, position: i + 1,
      pickable: r.pickable && canBePicked(permissions), mentionable: r.mentionable,
      discordRoleId: source.external?.kind === 'discord' ? r.id : null,
      seeded: mark?.seeded ?? null,
    }).returning({ id: roles.id })
    roleIds.set(r.id, row.id)
    await builtOne()
  }
  report.roles = roleIds.size
  if (source.external?.kind === 'discord') await db.update(roles).set({ discordRoleId: everyoneIn?.id ?? source.external.guildId }).where(eq(roles.id, created.everyoneId))
  if (manifest.roles.some((r) => !r.everyone && r.members.length)) skip('Who held each role', 'People aren’t moved with an archive. Give roles again as members join.')

  // ---------------------------------------------------------------- channels: categories first, then what's in them
  const channelIds = new Map<string, string>()
  // A forum's tags (0.9.11), by the ids the archive's posts name them with
  const tagIds = new Map<string, string>()
  const ordered = [...manifest.channels].sort((a, b) => Number(b.type === 'category') - Number(a.type === 'category') || a.position - b.position)
  let personalRules = 0
  for (const c of ordered) {
    const parent = c.type !== 'category' && c.parentId ? channelIds.get(c.parentId) ?? null : null
    // A channel's name is lowercase; a category's is any text.
    const name = c.type === 'category' ? c.name : c.name.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'channel'
    const [row] = await db.insert(channels).values({
      serverId, name, type: c.type, topic: c.topic, position: c.position, parentId: parent, permissionsSynced: parent ? c.permissionsSynced : true,
      memberLimit: c.type === 'voice' ? c.memberLimit : null, talkLimit: c.type === 'voice' ? c.talkLimit : null, slowModeSeconds: c.slowModeSeconds,
      ...(c.type === 'forum' && c.forum && { forumRequireTag: c.forum.requireTag, forumSort: c.forum.sort, forumLayout: c.forum.layout, forumGalleryView: c.forum.galleryView }),
      discordChannelId: source.external?.kind === 'discord' ? c.id : null,
    }).returning({ id: channels.id })
    channelIds.set(c.id, row.id)
    if (c.type === 'forum') {
      const colors: readonly string[] = FORUM_TAG_COLORS
      for (const [i, t] of (c.forum?.tags ?? []).entries()) {
        const [made] = await db.insert(forumTags).values({ channelId: row.id, name: t.name, color: t.color && colors.includes(t.color) ? t.color : null, moderated: t.moderated, position: i,
          discordTagId: source.external?.kind === 'discord' ? t.id : null }).returning({ id: forumTags.id })
        tagIds.set(`${c.id}:${t.id}`, made.id)
      }
    }
    const seen = new Set<string>()
    for (const o of c.overrides) {
      const subject = o.kind === 'role' ? roleIds.get(o.subject) : undefined
      if (o.kind === 'user') { personalRules++; continue }
      if (!subject || seen.has(subject)) continue
      seen.add(subject)
      await db.insert(channelOverrides).values({ channelId: row.id, kind: 'role', subjectId: subject, allow: perm(o.allow, c.type), deny: perm(o.deny, c.type) & ~perm(o.allow, c.type) })
    }
    if (c.moderators.length) personalRules++
    await builtOne()
  }
  // The lock beside a name follows the permissions that were imported, not what the archive claims.
  for (const cid of channelIds.values()) await refreshPrivacy(db, cid)
  report.channels = channelIds.size
  if (personalRules && !source.notes) skip('Permissions and moderators set for particular people', 'People aren’t moved with an archive. A channel that was private only through them is private to its managers until you add people.')
  const start = manifest.server.startChannels.flatMap((c) => channelIds.get(c) ?? [])
  await db.update(servers).set({ startChannelIds: start, onboardingEnabled: manifest.server.onboardingEnabled }).where(eq(servers.id, serverId))

  // ---------------------------------------------------------------- the icon, emoji and GIFs: every image re-encoded here
  const image = async (file: string | null, kind: 'icon' | 'serverBanner' | 'emoji' | 'gif') => {
    const data = file ? await source.file(file, uploadLimit(kind)) : null
    if (!data || data === 'too-large') return null
    try { return await processImage(data, kind) } catch (err) { if (err instanceof ImageError) return null; throw err }
  }
  const icon = await image(manifest.server.icon.file, 'icon')
  if (icon) await db.update(servers).set({ iconUrl: await storeImage(fastify, 'icons', serverId, icon), iconStyle: manifest.server.icon.style === 'image' ? 'image' : null }).where(eq(servers.id, serverId))
  else if (manifest.server.icon.file) skip('The server’s icon', 'Its picture is missing from the archive, too large, or not a picture this instance can read.')
  if (manifest.server.icon.file) await builtOne()
  // Its uploaded banner (version 4, 0.9.21), re-encoded as an upload is
  const banner = await image(manifest.server.banner?.file ?? null, 'serverBanner')
  if (banner) await db.update(servers).set({ bannerUrl: await storeImage(fastify, 'banners', serverId, banner) }).where(eq(servers.id, serverId))
  else if (manifest.server.banner?.file) skip('The server’s banner picture', 'It’s missing from the archive, too large, or not a picture this instance can read.')
  if (manifest.server.banner?.file) await builtOne()
  const allowed = await limits(db, ['server.emoji', 'server.gifs', 'server.sounds', 'server.attachmentMb'], { serverId })
  const emojiIds = new Map<string, { id: string; name: string }>()
  const names = new Set<string>()
  let emojiLeft = 0
  for (const e of manifest.emoji) {
    await builtOne()
    const name = e.name.toLowerCase()
    if (emojiIds.size >= allowed['server.emoji'] || !EMOJI_NAME.test(name) || names.has(name)) { emojiLeft++; continue }
    const img = await image(e.file, 'emoji')
    if (!img) { emojiLeft++; continue }
    const [row] = await db.insert(serverEmoji).values({ serverId, name, url: await storeImage(fastify, 'emoji', serverId, img), animated: img.animated, importedFrom: source.external?.kind === 'discord' ? 'discord' : 'archive' }).returning({ id: serverEmoji.id })
    names.add(name)
    emojiIds.set(e.id, { id: row.id, name })
  }
  report.emoji = emojiIds.size
  if (emojiLeft) skip(`${emojiLeft} emoji`, `Over this instance’s limit of ${allowed['server.emoji']} for a server, not an image, or a name already used.`)
  let gifs = 0, gifsLeft = 0
  for (const g of manifest.gifs) {
    await builtOne()
    const img = gifs < allowed['server.gifs'] ? await image(g.file, 'gif') : null
    if (!img) { gifsLeft++; continue }
    await db.insert(serverGifs).values({ serverId, url: await storeImage(fastify, 'gifs', serverId, img), width: img.width || g.width, height: img.height || g.height, alt: g.alt })
    gifs++
  }
  if (gifsLeft) skip(`${gifsLeft} GIFs`, `Over this instance’s limit of ${allowed['server.gifs']} for a server, or not an image.`)

  // ---------------------------------------------------------------- the soundboard (0.9.11): every file read here, as an upload would be
  let sounds = 0, soundsLeft = 0
  for (const s of manifest.sounds ?? []) {
    await builtOne()
    const data = sounds < allowed['server.sounds'] ? await source.file(s.file, SOUND_MAX_BYTES) : null
    const name = s.name.trim().slice(0, SOUND_NAME_MAX)
    if (!data || data === 'too-large' || !name) { soundsLeft++; continue }
    let info
    try { info = soundInfo(data) } catch (err) { if (err instanceof SoundError) { soundsLeft++; continue } throw err }
    await db.insert(serverSounds).values({ serverId, name, url: await storeSound(fastify, serverId, info), durationMs: info.durationMs, bytes: info.bytes.length, createdBy: null })
    sounds++
  }
  if (sounds) report.sounds = sounds
  if (soundsLeft) skip(`${soundsLeft} ${soundsLeft === 1 ? 'sound' : 'sounds'}`, `Over this instance’s limit of ${allowed['server.sounds']} for a server, over 1 MB or ${SOUND_MAX_MS / 1000} seconds, or not audio Slandr keeps.`)

  // ---------------------------------------------------------------- its own themes (0.9.18, part ten): each checked again, as an upload here is
  const themeIds = new Map<string, string>()
  const ownThemes = manifest.themes ?? []
  if (ownThemes.length) {
    if (!(await getInstanceSettings(db)).serverThemeUploads) skip(`${ownThemes.length === 1 ? 'Its own theme' : `Its ${ownThemes.length} own themes`}`, `${instanceName()}’s Admins have turned off themes uploaded by servers. Pick one of the instance’s in Server settings → Theme.`)
    else {
      let refused = 0
      for (const t of ownThemes) {
        await builtOne()
        const data = await source.file(t.file, SERVER_THEME_MAX_BYTES + 1)
        // A busy font check (uploads waiting) is waited out here: an import is a job, not someone at a page
        let read: Awaited<ReturnType<typeof checkThemeUpload>> | null = null
        for (let tries = 0; data && data !== 'too-large' && !read; tries++) {
          try { read = await checkThemeUpload(data, { server: { instance: instanceName() } }) } catch (err) {
            if (!(err instanceof FontsBusy) || tries >= 20) throw err
            await new Promise((r) => setTimeout(r, 3000))
          }
        }
        if (!read?.theme) { refused++; continue }
        const [row] = await db.insert(serverThemes).values({ serverId, name: read.theme.name, theme: read.theme, fileName: `${t.name}.zip`.slice(0, 120), bytes: read.bytes, uploadedBy: null }).returning({ id: serverThemes.id })
        // Its fonts; one that can't be written (a full disk) takes the theme and the fonts written before it back out
        const written: string[] = []
        try {
          for (const [name, bytes] of read.fonts) { const key = fontKey(row.id, name); await fastify.storage.put(key, bytes, 'font/woff2'); written.push(key) }
        } catch (err) {
          for (const key of written) await fastify.storage.remove(key).catch(() => {})
          await db.delete(serverThemes).where(eq(serverThemes.id, row.id))
          throw err
        }
        themeIds.set(t.id, row.id)
      }
      if (refused) skip(`${refused === 1 ? 'A theme of its own' : `${refused} themes of its own`}`, 'Didn’t pass this instance’s checks for a server’s theme (1 MB, three fonts, the contrast checks, fonts that survive being re-encoded).')
    }
  }
  const themeRef = (ref: string | null | undefined) => (ref === 'light' || ref === 'dark' || ref === 'midnight' ? ref : ref?.startsWith('own:') && themeIds.has(ref.slice(4)) ? `server:${themeIds.get(ref.slice(4))}` : null)
  // Worn only as Server settings → Theme would let it be: passing the contrast checks here, a partner of the other kind
  const wears = themeRef(manifest.server.theme?.wears)
  if (wears) {
    let partner = themeRef(manifest.server.theme?.partner)
    const { worn, partnerWorn } = await wornBy(db, serverId, wears, partner)
    if (!partnerWorn || partnerWorn.fails.length || !worn || themeKind(partnerWorn.base) === themeKind(worn.base)) partner = null
    if (worn && !worn.fails.length) await db.update(servers).set({ theme: wears, themePartner: partner }).where(eq(servers.id, serverId))
  }

  // ---------------------------------------------------------------- the events to come (0.9.11), in the channels just made
  let events = 0, eventsLeft = 0
  for (const e of manifest.events ?? []) {
    await builtOne()
    // (not date(): that keeps a message's date out of the future, where an event's belongs)
    const startsAt = new Date(e.startsAt), endsAt = e.endsAt ? new Date(e.endsAt) : null
    // One that's over stays behind; one that's on now, or to come, is made.
    if ((endsAt ?? new Date(startsAt.getTime() + EVENT_DEFAULT_HOURS * 3_600_000)) <= new Date()) continue
    const was = e.channel ? manifest.channels.find((c) => c.id === e.channel) : undefined
    const where = e.kind === 'place' ? e.place?.trim().slice(0, EVENT_PLACE_MAX) : was?.type === e.kind ? channelIds.get(was.id) : null
    if (!where || events >= EVENTS_PER_SERVER) { eventsLeft++; continue }
    await db.insert(serverEvents).values({
      serverId, createdBy: userId, name: e.name.slice(0, EVENT_NAME_MAX), description: e.description.trim().slice(0, EVENT_DESCRIPTION_MAX), startsAt, endsAt: endsAt && endsAt > startsAt ? endsAt : null,
      kind: e.kind, channelId: e.kind === 'place' ? null : where, place: e.kind === 'place' ? where : null,
    })
    events++
  }
  if (events) report.events = events
  if (eventsLeft) skip(`${eventsLeft} ${eventsLeft === 1 ? 'event' : 'events'}`, 'Its stage or voice channel didn’t come over, or it had no place.')

  // ---------------------------------------------------------------- pages
  const maxFile = allowed['server.attachmentMb'] * 1024 * 1024
  // A page's videos (0.9.18) wait their turn in the import as long as it takes: a busy lane mustn't fail a whole import
  // (a message's go through the queue since 0.9.19, part twelve)
  const IMPORTED = { waitMs: Infinity, budgetMs: Infinity, maxBytes: maxFile }
  let reactions = 0, polls = 0, tooBig = 0, missing = 0, videosLeft = 0, picturesLeft = 0
  // A video that can't be copied without its metadata here (0.9.19): left out and counted, never kept as it came
  const noVideo = (err: unknown) => {
    // …and a picture whose metadata can't be taken out (0.9.19, part eleven: a raw, a HEIC or DNG that doesn't parse)
    if (err instanceof PictureUnkeepable) { picturesLeft++; return null }
    if (!(err instanceof VideoUnavailable) && !(err instanceof VideoUnreadable)) throw err
    videosLeft++
    return null
  }
  // A message's video, into the queue (0.9.19, part twelve): nobody's, so only the room counts, and the import waits for
  // room rather than leaving it out. ffmpeg missing, or a file ffprobe can't read: left out and counted, never kept as it came
  const videoIds: string[] = []
  const queueImported = async (data: Buffer, v: { kind: VideoKind | null; other: OtherVideoKind | null; filename: string; channelId: string; messageId: string; createdAt: Date; sentAt: Date }) => {
    if (!(await videoToolsReady())) { videosLeft++; return null }
    // Read once, outside the wait for room (0.9.19, part twelve's second read)
    let seen
    try { seen = await lookAt(data, v.kind) } catch (err) { if (err instanceof VideoUnreadable) { videosLeft++; return null } throw err }
    for (;;) {
      try {
        return (await queueAttachmentVideo(fastify, { data, ...v, uploaderId: null, maxBytes: maxFile, source: 'import', seen })).attachment.id
      } catch (err) {
        if (!(err instanceof QueueFull)) throw err
        // Too large for the queue's room even with nothing else waiting: waiting won't help, so it's left out and counted
        if (err.alone) { videosLeft++; return null }
        // The queue's room used up: wait for it (a cancel still stops the import)
        await progress({ step: 'messages', label: 'Waiting for videos to be prepared', done: report.messages, total: summary.messages })
        await new Promise((r) => setTimeout(r, 5000))
      }
    }
  }
  for (const c of manifest.channels) {
    const channelId = channelIds.get(c.id)
    if (c.type !== 'pages' || !channelId) continue
    for (const p of c.pages ?? []) {
      const page = await db.transaction(async (tx) => {
        const [root] = await tx.insert(messages).values({ channelId, authorId: null, content: p.title, createdAt: date(p.createdAt)! }).returning({ id: messages.id })
        const [page] = await tx.insert(pages).values({ channelId, title: p.title, content: p.content, position: p.position, threadRootId: root.id, createdAt: date(p.createdAt)!, updatedAt: date(p.updatedAt)! }).returning()
        await tx.insert(pageVersions).values({ pageId: page.id, version: 1, title: page.title, content: page.content, note: 'Imported' })
        return page
      })
      // Its pictures and files (0.9.6) are stored here, and the text that named the old ones names these.
      let content = p.content
      for (const f of p.files ?? []) {
        const data = f.file ? await source.file(f.file, maxFile) : null
        if (data === 'too-large') { tooBig++; continue }
        if (!data) { if (manifest.includesFiles) missing++; continue }
        await roomFor(data.length)
        const processed = await processUpload(data, f.name, f.type, IMPORTED).catch(noVideo)
        if (!processed) continue
        const stored = await storeUpload(db, channelId, null, processed, false, page.id)
        const url = describe(stored).url.replace(/\(/g, '%28').replace(/\)/g, '%29')
        content = content.replace(new RegExp(`/api/attachments/${f.id.replace(/[^A-Za-z0-9-]/g, '')}/[^\\s()?#]+`, 'g'), url)
        report.files++
      }
      if (content !== p.content) {
        // updated_at is the page's own date, not the import's.
        await db.update(pages).set({ content }).where(eq(pages.id, page.id))
        await db.update(pageVersions).set({ content }).where(and(eq(pageVersions.pageId, page.id), eq(pageVersions.version, 1)))
      }
    }
  }

  // ---------------------------------------------------------------- messages, a channel at a time
  // What points at the old server is repointed: people become names, roles and emoji their new ids.
  const rewrite = (content: string) => content
    .replace(/<@(p\d{1,9})>/g, (_, p: string) => `@${people.get(p) ?? 'someone'}`)
    .replace(ROLE_MENTION_PATTERN, (whole, old: string) => (roleIds.has(old) ? `<@&${roleIds.get(old)}>` : whole))
    .replace(new RegExp(CUSTOM_EMOJI_PATTERN.source, 'g'), (_, name: string, old: string) => (emojiIds.has(old) ? `<:${emojiIds.get(old)!.name}:${emojiIds.get(old)!.id}>` : `:${name}:`))
  for (const c of manifest.channels) {
    const channelId = channelIds.get(c.id)
    if (!channelId || !c.messages) continue
    let batch: ArchiveMessage[] = []
    const flush = async () => {
      if (!batch.length) return
      const rows = batch.map((m) => {
        if (m.poll) polls++
        reactions += m.reactions.length
        const poll = m.poll ? `\n📊 ${m.poll.question}\n${m.poll.answers.map((a) => `• ${a.text} (${a.votes})`).join('\n')}` : ''
        const createdAt = date(m.at)!
        return {
          id: newId(job.id, m.id), channelId, authorId: null, importedAuthor: m.author ? people.get(m.author) ?? null : null,
          content: (rewrite(m.content) + poll).slice(0, 4000), createdAt, editedAt: date(m.editedAt), pinnedAt: m.parentId ? null : date(m.pinnedAt),
          repliesLocked: !!m.repliesLocked, threadLockedAt: m.threadLocked && !m.parentId ? createdAt : null, sensitive: !!m.sensitive && m.files.length > 0, old: m,
        }
      })
      const values = (r: (typeof rows)[number]) => ({ id: r.id, channelId, authorId: null, importedAuthor: r.importedAuthor, content: r.content, createdAt: r.createdAt, editedAt: r.editedAt, pinnedAt: r.pinnedAt, repliesLocked: r.repliesLocked, threadLockedAt: r.threadLockedAt, sensitive: r.sensitive })
      // Top-level first, so a reply in the same batch finds its parent. A parent that isn't there leaves the reply out.
      const tops = rows.filter((r) => !r.old.parentId)
      const inserted = new Set<string>()
      if (tops.length) for (const r of await db.insert(messages).values(tops.map(values)).onConflictDoNothing().returning({ id: messages.id })) inserted.add(r.id)
      // A forum's top-level messages are its posts (0.9.11): titled as they were, or by their first line.
      if (c.type === 'forum') {
        for (const r of tops.filter((t) => inserted.has(t.id))) {
          const post = r.old.post
          // A gallery's post keeps having no title (0.9.18); anywhere else it takes its first line
          const title = post?.title === '' && c.forum?.layout === 'gallery' ? '' : (post?.title || r.content.split('\n')[0].replace(/[*_~`#>[\]()]/g, '').trim()).slice(0, 100) || 'Untitled'
          await db.insert(forumPosts).values({ messageId: r.id, channelId, title, closedAt: date(post?.closedAt ?? null), pinnedAt: date(post?.pinnedAt ?? null) }).onConflictDoNothing()
          const tags = [...new Set((post?.tags ?? []).flatMap((t) => tagIds.get(`${c.id}:${t}`) ?? []))]
          if (tags.length) await db.insert(forumPostTags).values(tags.map((tagId) => ({ messageId: r.id, tagId }))).onConflictDoNothing()
        }
      }
      for (const r of rows.filter((x) => x.old.parentId)) {
        const parent = newId(job.id, r.old.parentId!)
        const res = await db.execute(sql`
          insert into messages (id, channel_id, imported_author, parent_id, content, replies_locked, edited_at, created_at, sensitive)
          select ${r.id}::uuid, ${channelId}::uuid, ${r.importedAuthor}, p.id, ${r.content}, ${r.repliesLocked}, ${r.editedAt?.toISOString() ?? null}::timestamptz, ${r.createdAt.toISOString()}::timestamptz, ${r.sensitive}
          from messages p where p.id = ${parent}::uuid and p.channel_id = ${channelId}::uuid and p.parent_id is null
          on conflict do nothing returning id`).catch(() => ({ rows: [] }))
        const row = (res.rows as { id: string }[])[0]
        if (row) inserted.add(row.id)
      }
      report.messages += inserted.size
      // A forwarded message (0.9.11) keeps what it forwarded; where that came from stayed behind.
      const forwards = rows.filter((r) => inserted.has(r.id) && r.old.forward)
      if (forwards.length) {
        await db.insert(messageForwards).values(forwards.map((r) => ({ messageId: r.id, authorName: r.old.forward!.author || 'Someone', content: r.old.forward!.content.slice(0, 4000), sentAt: date(r.old.forward!.at) ?? r.createdAt }))).onConflictDoNothing()
      }
      for (const r of rows) {
        if (!inserted.has(r.id)) continue
        for (const [i, f] of r.old.files.entries()) {
          const data = f.file ? await source.file(f.file, maxFile) : null
          if (data === 'too-large') { tooBig++; continue }
          if (!data) { if (manifest.includesFiles) missing++; continue }
          await roomFor(data.length)
          // A video (0.9.19, part twelve) goes through the queue rather than waiting in the import: its message has it
          // as preparing, and it fills in once its turn comes
          const kind = sniffVideo(data), other = kind ? null : sniffOtherVideo(data)
          if (kind || other) {
            const queued = await queueImported(data, { kind, other, filename: f.name, channelId, messageId: r.id, createdAt: new Date(r.createdAt.getTime() + i), sentAt: r.createdAt })
            if (queued) { videoIds.push(queued); report.files++ }
            continue
          }
          const processed = await processUpload(data, f.name, f.type, IMPORTED).catch(noVideo)
          if (!processed) continue
          const stored = await storeUpload(db, channelId, null, processed)
          // A millisecond apart, in the archive's order, which is the order they were attached in
          await db.update(attachments).set({ messageId: r.id, createdAt: new Date(r.createdAt.getTime() + i), sentAt: r.createdAt, ...(f.alt && stored.contentType === 'image/webp' && stored.width !== null && { altText: f.alt }) }).where(eq(attachments.id, stored.id))
          report.files++
        }
      }
      batch = []
      await progress({ step: 'messages', label: `#${c.name}`, done: report.messages, total: summary.messages })
    }
    for await (const m of source.messages(c)) {
      batch.push(m)
      if (batch.length >= BATCH) await flush()
    }
    await flush()
  }
  if (!manifest.includesFiles && summary.messages) skip('Uploaded files', 'The archive was made without them. Messages that had files say so by their names only, and pages show where a picture was.')
  if (tooBig) skip(`${tooBig} files`, `Larger than this instance’s limit of ${allowed['server.attachmentMb']} MB.`)
  if (missing) skip(`${missing} files`, 'Listed in the archive but not in it.')
  if (picturesLeft) skip(`${picturesLeft} ${picturesLeft === 1 ? 'picture' : 'pictures'}`, 'Raw camera files (other than DNG) and pictures this server couldn’t read can’t be kept without their location and camera details, so they were left out.')
  if (videosLeft) skip(`${videosLeft} ${videosLeft === 1 ? 'video' : 'videos'}`, 'This server couldn’t copy them without their metadata (ffmpeg isn’t where Slandr runs, or it couldn’t read them), and never keeps a video as it came.')
  // Its videos waiting their turn as it finishes, and any that failed already (0.9.19, part twelve)
  if (videoIds.length) {
    const [v] = (await db.execute<{ preparing: number; failed: number }>(sql`select count(*) filter (where state = 'preparing')::int as preparing, count(*) filter (where state = 'failed')::int as failed
      from attachments where id = any(${textArray(videoIds)}::uuid[])`)).rows
    report.videos = { preparing: Number(v?.preparing ?? 0), failed: Number(v?.failed ?? 0) }
  }
  if (reactions) skip('Reactions', 'They belong to accounts, which aren’t moved.')
  if (polls) skip(`${polls} polls`, 'Kept as text with their totals; they can’t be voted in.')
  if (source.notes) {
    for (const n of source.notes) {
      if (n.changed) (report.changed ??= []).push({ what: n.what, why: n.why })
      else skip(n.what, n.why)
    }
  } else skip('Webhooks, bots and invites', 'Their secrets are never exported. Make them again.')
  await progress({ step: 'finishing', done: 1, total: 1 }, true)
  // Anything left unattached by a failure above would be swept as unsent; nothing should be.
  // (through the same removal as any other, 0.9.19 part twelve: a video's original in the queue goes too)
  const leftover = await db.select({ id: attachments.id }).from(attachments).where(and(sql`${attachments.messageId} is null`, sql`${attachments.pageId} is null`, sql`${attachments.channelId} in (select id from channels where server_id = ${serverId})`))
  await removeAttachmentIds(db, leftover.map((r) => r.id), fastify.log)
  return { serverId, report }
}
