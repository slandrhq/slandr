import type { FastifyInstance } from 'fastify'
import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { BUILTIN_BADGES, DATA_DOWNLOAD_FILES, builtinBadgeWords, readHomeCards, type GroupEvent } from '@slandr/shared'
import {
  account, attachments, badgeHidden, instanceDocumentRevisions, badgeHolders, badges, blocks, callReports, channels, dataExports, dmParticipants, forumPosts, friends, hostGrants, hostRequests, messageReactions, messages,
  pageVersions, pages, passkey, pollAnswers, pollVotes, polls, problemReports, reportReporters, reports, serverEmoji, serverGifs, serverMembers, serverSounds, servers, session, user,
} from '../db/index.js'
import { getStorage } from './storage.js'
import { sayFailed } from './stores.js'
import { getInstanceSettings } from './instance.js'
import { composeEmail, sendEmail } from './mailer.js'
import { config } from '../config.js'
import { keptBecauseOfBans } from './evasion.js'
import { badgesOf } from './badges.js'
import { languageOf, tFor, wordsFor } from './i18n.js'
import { activeProviders } from './auth.js'

// Download your data (5.17): a zip made in the background, kept 7 days.
// Your profile and settings; your own messages in servers; every DM and
// group DM you're in, both sides; your own uploaded files (other people's
// listed by name only); your avatar. Since 0.10.0 (F7, S49) everything else
// the account holds too, file by file as @slandr/shared's DATA_DOWNLOAD_FILES
// lists them (the README is written from it).

export const EXPORT_DAYS = 7
// Messages are read and written a page at a time (0.10.0 F7, S48): 500 messages of 4,000 characters are about 2 MB
const PAGE = 500
/** At most this many downloads are made at once by one server process (0.10.0 F7, S48); the others wait their turn. */
export const EXPORTS_AT_ONCE = 2
// The text put into the zip at a time, in characters (about 130 messages of 4,000)
const PIECE = 524_288

type Row = Record<string, unknown>
// A server's file when you're no longer in it (0.10.0 F7, S49), after its name
const NO_LONGER_A_MEMBER = "(you're no longer a member)"
// A group DM you left (fix round 1, S2): leaving deletes your place in it, and with it the conversation from your list
const LEFT_IT = "(you've left it)"
const A_GROUP_YOU_LEFT = 'a group you left'
const A_CONVERSATION_YOU_LEFT = 'a conversation you have left'
// What a report you made was about (0.10.0 F7, S49)
const REPORTED: Record<string, string> = { message: 'a message', user: 'a person', server: 'a server' }
const PROVIDER_NAMES: Record<string, string> = { google: 'Google', discord: 'Discord', github: 'GitHub' }
// A sign-in service by the name its button shows, as it's set up now (else its own id, or Google, Discord or GitHub)
const providerName = (id: string) => activeProviders.find((p) => p.id === id)?.name ?? PROVIDER_NAMES[id] ?? id
// Where addJsonList's list goes in its file's shape
const LIST = '\u0000the list\u0000'

/** Start making someone's download; it carries on after the reply. Null when one is being made already. */
export async function startExport(fastify: FastifyInstance, userId: string) {
  let row: typeof dataExports.$inferSelect
  try {
    ;[row] = await fastify.db.insert(dataExports).values({ userId }).returning()
  } catch (err) {
    // One at a time per person (0.10.0 F7, S48): the unique index on a person's download being made
    if (beingMade(err)) return null
    throw err
  }
  void makeExport(fastify, row.id, userId)
  return row
}

const beingMade = (err: unknown) => {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } }
  return [e, e.cause].some((x) => x?.code === '23505' && x.constraint === 'data_exports_one_making')
}

// The downloads this process is making or has waiting (0.10.0 F7, S48), in turn, EXPORTS_AT_ONCE at a time
let makingNow = 0
const turns: (() => void)[] = []
const ours = new Set<string>()
/**
 * Each process says it's still at its downloads (fix round 1): every BEAT_MS it writes the time on the rows it's making
 * or has waiting, and a sweep (its own or another process's) fails only a `making` row nobody has beaten for STALE_MS.
 * Before, any process's hourly sweep failed every `making` row over an hour old that wasn't its own, so with two server
 * processes one could fail the other's long download, and the person could start a second while the first was made.
 */
export const BEAT_MS = 5 * 60_000
export const STALE_MS = 60 * 60_000
let beating: ReturnType<typeof setInterval> | null = null
function beatFor(fastify: FastifyInstance) {
  beating ??= setInterval(() => {
    if (!ours.size) return
    void fastify.db.update(dataExports).set({ heartbeatAt: new Date() }).where(inArray(dataExports.id, [...ours]))
      .catch((err) => sayFailed(fastify.log, 'keeping data downloads marked as being made', err))
  }, BEAT_MS)
  beating.unref?.()
}
const takeTurn = () => makingNow < EXPORTS_AT_ONCE ? (makingNow++, Promise.resolve()) : new Promise<void>((resolve) => turns.push(resolve))
const giveTurn = () => { const next = turns.shift(); if (next) next(); else makingNow-- }

async function makeExport(fastify: FastifyInstance, exportId: string, userId: string) {
  ours.add(exportId)
  beatFor(fastify)
  await takeTurn()
  try {
    // Marked failed while it waited (the hourly sweep of another process): nothing to make
    const [still] = await fastify.db.select({ status: dataExports.status }).from(dataExports).where(eq(dataExports.id, exportId)).limit(1)
    if (still?.status !== 'making') return
    fastify.log.info({ exportId, userId, waiting: turns.length }, 'making a data download')
    await makeOne(fastify, exportId, userId)
  } catch (err) {
    fastify.log.error({ err, userId }, 'making a data download failed')
    await fastify.db.update(dataExports).set({ status: 'failed', error: String(err).slice(0, 300) }).where(eq(dataExports.id, exportId)).catch(() => undefined)
  } finally {
    giveTurn()
    ours.delete(exportId)
  }
}

async function makeOne(fastify: FastifyInstance, exportId: string, userId: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'slandr-export-'))
  const file = path.join(dir, 'export.zip')
  const out = createWriteStream(file)
  const started = Date.now()
  try {
    const name = await writeZip(fastify, userId, out)
    const key = `exports/${userId}/${exportId}.zip`
    await getStorage().putFile(key, file, 'application/zip')
    const { size } = await stat(file)
    const now = new Date()
    await fastify.db.update(dataExports).set({
      status: 'ready', fileKey: key, size, readyAt: now, expiresAt: new Date(now.getTime() + EXPORT_DAYS * 86_400_000),
    }).where(eq(dataExports.id, exportId))
    fastify.log.info({ exportId, userId, bytes: size, ms: now.getTime() - started }, 'a data download is ready')
    await tellReady(fastify, userId, name)
  } catch (err) {
    // The zip's file closed before it goes (0.10.0 F7, S48)
    out.destroy()
    fastify.log.error({ err, userId }, 'making a data download failed')
    await fastify.db.update(dataExports).set({ status: 'failed', error: String(err).slice(0, 300) }).where(eq(dataExports.id, exportId))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Writes the zip; returns the person's name (for the email). */
async function writeZip(fastify: FastifyInstance, userId: string, out: WriteStream) {
  const db = fastify.db
  const done = new Promise<void>((resolve, reject) => { out.once('finish', resolve); out.once('error', reject) })
  let failed: Error | null = null
  const zip = new Zip((err, chunk, final) => {
    if (err) { failed = err; out.destroy(err); return }
    out.write(chunk)
    if (final) out.end()
  })
  const addText = (name: string, text: string) => {
    const f = new ZipDeflate(name, { level: 6 })
    zip.add(f)
    f.push(new TextEncoder().encode(text), true)
  }
  const addJson = (name: string, data: unknown) => addText(name, JSON.stringify(data, null, 2) + '\n')
  // Waits while the zip's file has more waiting to be written than its stream holds (or fails with it)
  const drained = () => {
    if (failed) throw failed
    if (!out.writableNeedDrain) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const ok = () => { out.off('error', bad); resolve() }
      const bad = (err: Error) => { out.off('drain', ok); reject(err) }
      out.once('drain', ok)
      out.once('error', bad)
    })
  }
  const encoder = new TextEncoder()
  // Room for PIECE characters and one message's (at most 3 bytes each in UTF-8)
  const buffer = new Uint8Array(4 * PIECE)
  // A JSON file with one long list in it (0.10.0 F7, S48), written as it's read: the same bytes as addJson's
  // JSON.stringify(shape, null, 2) with the list in the place of LIST, its elements pushed a page at a time and each
  // page written out before the next is read
  const addJsonList = (name: string, shape: Row) => {
    const whole = JSON.stringify(shape, null, 2)
    const mark = JSON.stringify(LIST)
    const at = whole.indexOf(mark)
    const pad = /^ */.exec(whole.slice(whole.lastIndexOf('\n', at) + 1))![0]
    const inner = `${pad}  `
    const f = new ZipDeflate(name, { level: 6 })
    zip.add(f)
    let count = 0
    let text = whole.slice(0, at)
    // Each piece through one buffer (the zip copies what it's given)
    const put = (piece: string, final = false) => {
      for (let rest = piece; ;) {
        const { read, written } = encoder.encodeInto(rest, buffer)
        f.push(buffer.subarray(0, written), final && read === rest.length)
        if (read === rest.length) return
        rest = rest.slice(read)
      }
    }
    return {
      async push(items: unknown[]) {
        for (const item of items) {
          text += `${count++ ? ',\n' : '[\n'}${inner}${JSON.stringify(item, null, 2).replaceAll('\n', `\n${inner}`)}`
          // Into the zip a piece at a time, so what a file holds in memory is a piece, however long its list
          if (text.length >= PIECE) { put(text); text = '' }
        }
        await drained()
      },
      async end() {
        put(`${text}${count ? `\n${pad}]` : '[]'}${whole.slice(at + mark.length)}\n`, true)
        await drained()
      },
    }
  }
  // A stored file, copied in as it streams (already compressed: images, zips…).
  const addStream = async (name: string, stream: Readable) => {
    const f = new ZipPassThrough(name)
    zip.add(f)
    for await (const chunk of stream) {
      f.push(chunk as Uint8Array, false)
      await drained()
    }
    f.push(new Uint8Array(0), true)
  }
  // Oldest first, a page at a time, by time and then id (0.10.0 F7, S48: many messages can share one time, as an
  // import writes them); the time is carried as Postgres wrote it, to the microsecond
  const cursorAt = sql<string>`${messages.createdAt}::text`
  const after = (last: { at: string; id: string } | null) =>
    last ? sql`(${messages.createdAt}, ${messages.id}) > (${last.at}::timestamptz, ${last.id}::uuid)` : undefined
  const cursorOf = (page: { at: string; id: string }[]) => page.length < PAGE ? null : page[page.length - 1]

  const [me] = await db.select().from(user).where(eq(user.id, userId)).limit(1)
  const instance = await getInstanceSettings(db)
  const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 60) || 'unnamed'

  addText('README.txt', [
    `Your data from ${instance.name} (${config.CLIENT_URL}), made ${new Date().toISOString()}.`,
    '',
    ...DATA_DOWNLOAD_FILES.map((f) => `${f.name.padEnd(Math.max(19, f.name.length + 2))}${f.about}`),
    '',
    'Times are in UTC (ISO 8601). Messages are in Markdown, as they were written.',
    '',
    'Encrypted messages: a conversation you encrypted in an earlier version of Slandr is stored as your devices sealed',
    'it, so its words aren\'t here. Those messages are listed with who sent them and when, marked "encrypted": true,',
    'and their files are the sealed copies, named "encrypted". This version of Slandr doesn\'t open them: encrypted',
    'messages come back in a later version, which opens them on a device that holds your keys or with your recovery key.',
    '',
  ].join('\n'))

  // ---------------------------------------------------------------- profile
  const nameOf = async (ids: string[]) => ids.length
    ? new Map((await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))).map((u) => [u.id, u.name]))
    : new Map<string, string>()
  const myFriends = await db.select({ id: friends.friendId, since: friends.createdAt }).from(friends).where(eq(friends.userId, userId))
  const myBlocks = await db.select({ id: blocks.blockedId, since: blocks.createdAt }).from(blocks).where(eq(blocks.blockerId, userId))
  // With their profile in each (0.10.0 F7, S49)
  const memberships = await db.select({
    id: servers.id, name: servers.name, joinedAt: serverMembers.joinedAt, ownThemeAt: serverMembers.ownThemeAt,
    nickname: serverMembers.nickname, bio: serverMembers.bio, avatar: serverMembers.avatar, banner: serverMembers.banner, bannerColor: serverMembers.bannerColor, bannerDesign: serverMembers.bannerDesign,
  }).from(serverMembers).innerJoin(servers, eq(servers.id, serverMembers.serverId)).where(eq(serverMembers.userId, userId))
  // A picture of ours in storage (/media/…), and where it goes in the zip
  const stored = (url: string | null | undefined) => (url?.startsWith('/media/') ? url.slice('/media/'.length) : null)
  const profileFile = (m: { id: string; name: string }, what: 'picture' | 'banner') => `server-profiles/${safe(m.name)}-${m.id.slice(0, 8)}-${what}.webp`
  const people = await nameOf([...myFriends, ...myBlocks].map((p) => p.id))
  // Your badges (0.9.19, part nine): the instance's (Staff and Years here as they stand today) and each server's you're in;
  // one switched off is listed too, either kind, marked switchedOff
  const giver = alias(user, 'giver')
  const serverBadges = await db.select({ id: badges.id, name: badges.name, description: badges.description, server: servers.name, givenAt: badgeHolders.givenAt, givenBy: giver.name, enabled: badges.enabled })
    .from(badgeHolders).innerJoin(badges, eq(badges.id, badgeHolders.badgeId)).innerJoin(servers, eq(servers.id, badges.serverId)).leftJoin(giver, eq(giver.id, badgeHolders.givenBy))
    .where(eq(badgeHolders.userId, userId)).orderBy(asc(servers.name), asc(badges.createdAt))
  const offBadges = await db.select({ id: badges.id, name: badges.name, builtin: badges.builtin, description: badges.description, givenAt: badgeHolders.givenAt, givenBy: giver.name })
    .from(badgeHolders).innerJoin(badges, eq(badges.id, badgeHolders.badgeId)).leftJoin(giver, eq(giver.id, badgeHolders.givenBy))
    .where(and(eq(badgeHolders.userId, userId), isNull(badges.serverId), eq(badges.enabled, false))).orderBy(asc(badges.createdAt))
  const hiddenBadges = new Set((await db.select({ id: badgeHidden.badgeId }).from(badgeHidden).where(eq(badgeHidden.userId, userId))).map((h) => h.id))
  // A built-in badge's name and words in their language (0.9.20), as their card shows them
  const [own] = await db.select({ language: user.language }).from(user).where(eq(user.id, userId)).limit(1)
  const t = wordsFor(own)
  const myBadges = [
    ...(await badgesOf(db, userId, { withHidden: true, t })).map((b) => ({
      name: b.name, from: instance.name, description: b.description,
      ...(b.automatic ? { automatic: true, ...(b.years && { years: b.years }), ...(b.role && { role: b.role }) } : { givenAt: b.givenAt, givenBy: b.givenBy?.name ?? null }),
      ...(b.hidden && { hiddenFromYourCard: true }),
    })),
    ...offBadges.map((b) => ({
      name: b.builtin ? t(BUILTIN_BADGES[b.builtin].name) : b.name, from: instance.name, description: b.description ?? (b.builtin ? builtinBadgeWords(b.builtin, instance.name, undefined, t) : ''), givenAt: b.givenAt, givenBy: b.givenBy ?? null,
      ...(hiddenBadges.has(b.id) && { hiddenFromYourCard: true }), switchedOff: true,
    })),
    ...serverBadges.map((b) => ({
      name: b.name, from: b.server, description: b.description ?? '', givenAt: b.givenAt, givenBy: b.givenBy ?? null,
      ...(hiddenBadges.has(b.id) && { hiddenFromYourCard: true }), ...(!b.enabled && { switchedOff: true }),
    })),
  ]
  // The exact texts of the record (1.0.0): the front page's revision you accepted, and the privacy notice in force when
  // you signed up
  const textOf = async (id: number | null) => id == null ? null
    : (await db.select({ body: instanceDocumentRevisions.body }).from(instanceDocumentRevisions).where(eq(instanceDocumentRevisions.id, id)).limit(1))[0]?.body ?? null
  const [acceptedText, privacyText] = await Promise.all([textOf(me.aboutAcceptedRevision), textOf(me.privacyRevisionAtSignUp)])
  addJson('profile.json', {
    name: me.name, email: me.email, emailConfirmed: me.emailVerified, about: me.bio, createdAt: me.createdAt,
    avatar: { letter: me.avatarLetter, color: me.avatarColor, style: me.avatarStyle, photo: !!me.image },
    // The banner (0.10.0 F7, S49): its picture is banner.webp
    banner: { picture: !!stored(me.banner), color: me.bannerColor ?? null, design: me.bannerDesign ?? null },
    status: me.presenceStatus, lastActiveAt: me.lastActiveAt,
    // The version of the instance's rules and terms you accepted, and when (0.9.19; null if before then)
    aboutAcceptedVersion: me.aboutAcceptedVersion, aboutAcceptedAt: me.aboutAcceptedAt,
    // …which of its saved texts that was, and the text itself (1.0.0; null if before then); the privacy notice in force
    // when you signed up, its revision and text (1.0.0; null if there was none, or before then)
    aboutAcceptedRevision: me.aboutAcceptedRevision, aboutAcceptedText: acceptedText,
    privacyNoticeAtSignUp: me.privacyRevisionAtSignUp == null ? null : { revision: me.privacyRevisionAtSignUp, text: privacyText },
    // "Are you 18 or older?" (0.9.12), your answer and when (0.10.0 F7, S49); null if you weren't asked
    areYou18OrOlder: me.adult === null ? null : { answer: me.adult ? 'yes' : 'no', answeredAt: me.adultAnsweredAt },
    settings: {
      theme: me.theme, accent: me.accent, density: me.density, desktopNotifications: me.notifyDesktop, sounds: me.notifySound,
      linkPreviews: me.linkPreviews, showSensitive: me.showSensitive, friendRequests: me.friendRequests, ringFrom: me.ringFrom, twoFactor: me.twoFactorEnabled,
      // Media's masonry or square grid (0.9.18)
      mediaView: me.mediaView,
      // A server's own theme while you're in it (0.9.18, part ten)
      useServerThemes: me.useServerThemes,
      // How much moves (0.9.13) and the app's language (0.9.20): null follows the device and the browser
      motion: me.motion ?? null, language: me.language ?? null,
      // Home's cards (0.9.14): your order of them and the ones you pushed away; null for Slandr's order
      homeCards: readHomeCards(me.homeCards),
    },
    friends: myFriends.map((f) => ({ name: people.get(f.id) ?? 'Deleted account', since: f.since })),
    blocked: myBlocks.map((b) => ({ name: people.get(b.id) ?? 'Deleted account', since: b.since })),
    // Use my theme here (0.9.18, part ten): when you chose your own theme in that server
    // Your profile in each (0.10.0 F7, S49), where you set one: its picture and banner are files in server-profiles/
    servers: memberships.map((m) => {
      const here = {
        ...(m.nickname && { nickname: m.nickname }), ...(m.bio && { about: m.bio }),
        ...(stored(m.avatar) && { picture: profileFile(m, 'picture') }), ...(stored(m.banner) && { banner: profileFile(m, 'banner') }),
        ...(m.bannerColor && { bannerColor: m.bannerColor }), ...(m.bannerDesign && { bannerDesign: m.bannerDesign }),
      }
      return { name: m.name, joinedAt: m.joinedAt, ...(m.ownThemeAt && { ownThemeSince: m.ownThemeAt }), ...(Object.keys(here).length > 0 && { yourProfileHere: here }) }
    }),
    badges: myBadges,
  })

  // ---------------------------------------------------------------- call problems you reported (0.9.16)
  const myCallReports = await db.select().from(callReports).where(eq(callReports.userId, userId)).orderBy(asc(callReports.createdAt))
  if (myCallReports.length) {
    addJson('call-reports.json', {
      callReports: myCallReports.map((r) => ({
        sentAt: r.createdAt, where: r.serverName && r.channelName ? `${r.channelName} in ${r.serverName}` : null,
        yourWords: r.words, whatYourDeviceSent: r.diagnostic,
      })),
    })
  }

  // ---------------------------------------------------------------- problems you reported (0.9.19, part eleven)
  const myProblemReports = await db.select().from(problemReports).where(eq(problemReports.userId, userId)).orderBy(asc(problemReports.createdAt))
  if (myProblemReports.length) {
    addJson('problem-reports.json', {
      problemReports: myProblemReports.map((r) => ({ sentAt: r.createdAt, yourWords: r.words, whatYourDeviceSent: r.details, whatYouDidBefore: r.trail })),
    })
  }

  // ---------------------------------------------------------------- hosting (0.9.20)
  // How you became a Host (not who else), and your requests to host with the answers (signed by the instance's Admins)
  const [myGrant] = await db.select().from(hostGrants).where(eq(hostGrants.userId, userId)).limit(1)
  const myHostRequests = await db.select().from(hostRequests).where(eq(hostRequests.userId, userId)).orderBy(asc(hostRequests.createdAt))
  if (myGrant || myHostRequests.length) {
    addJson('hosting.json', {
      ...(myGrant && { becameAHost: { how: myGrant.how, at: myGrant.at, ...(myGrant.endedAt && { hostTakenAwayAt: myGrant.endedAt }) } }),
      requestsToHost: myHostRequests.map((r) => ({ askedAt: r.createdAt, yourNote: r.note, status: r.status, answeredAt: r.answeredAt, reply: r.reply, ...(r.closedReason && { closedBecause: r.closedReason }) })),
    })
  }

  // ---------------------------------------------------------------- kept because of a ban (0.9.18, part four)
  // What a ban keeps about this account so that another account of theirs is noticed: which kinds and how many, never
  // the values (each is an HMAC, which says nothing), never who it matched
  const kept = await keptBecauseOfBans(db, userId)
  if (kept.length) {
    const names = new Map((await db.select({ id: servers.id, name: servers.name }).from(servers)
      .where(inArray(servers.id, kept.flatMap((k) => (k.serverId ? [k.serverId] : []))))).map((x) => [x.id, x.name]))
    const words: Record<string, string> = { email: 'your email address, in a normalized form', provider: 'sign-in accounts (Discord, Google, GitHub or another provider)', device: 'device marks', address: 'network addresses' }
    addJson('kept-because-of-a-ban.json', {
      about: 'Kept because of a ban, as keyed hashes that can only be compared, not read back without the instance’s secret key, so that another account of yours can be noticed. Nobody sees them, moderators included.',
      bans: kept.map((k) => ({
        where: k.serverId ? names.get(k.serverId) ?? 'a server' : `${instance.name} (your account was deactivated for abuse)`,
        since: k.since,
        kept: Object.entries(k.kinds).map(([kind, n]) => ({ what: words[kind] ?? kind, count: n })),
        until: k.serverId ? 'the ban is lifted or ends; network addresses go 90 days after you last used them' : 'an Admin restores your account',
      })),
    })
  }

  // ---------------------------------------------------------------- files: yours in, everyone's listed
  const fileNamesOf = async (messageIds: string[]) => {
    if (!messageIds.length) return new Map<string, { name: string; yours: boolean; alt?: string }[]>()
    const rows = await db.select({ messageId: attachments.messageId, id: attachments.id, filename: attachments.filename, uploaderId: attachments.uploaderId, altText: attachments.altText })
      .from(attachments).where(inArray(attachments.messageId, messageIds))
    const map = new Map<string, { name: string; yours: boolean; alt?: string }[]>()
    for (const r of rows) {
      const list = map.get(r.messageId!) ?? []
      // A picture's alt text (0.9.18) goes with it
      list.push({ name: r.uploaderId === userId ? `files/${r.id}-${safe(r.filename)}` : r.filename, yours: r.uploaderId === userId, ...(r.altText && { alt: r.altText }) })
      map.set(r.messageId!, list)
    }
    return map
  }

  // ---------------------------------------------------------------- your messages in servers
  // Every server you wrote in that's still here (0.10.0 F7, S49), from your messages (messages_author_idx), not only
  // the ones you're in now: one you've left or were banned from is marked so in its file
  const memberOf = new Set(memberships.map((m) => m.id))
  const wroteIn = await db.selectDistinct({ id: servers.id, name: servers.name })
    .from(messages).innerJoin(channels, eq(channels.id, messages.channelId)).innerJoin(servers, eq(servers.id, channels.serverId))
    .where(and(eq(messages.authorId, userId), isNull(messages.deletedAt)))
  wroteIn.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  for (const m of wroteIn) {
    let list: ReturnType<typeof addJsonList> | null = null
    let last: { at: string; id: string } | null = null
    do {
      const page = await db
        .select({ id: messages.id, at: cursorAt, channel: channels.name, content: messages.content, createdAt: messages.createdAt, editedAt: messages.editedAt, parentId: messages.parentId, title: forumPosts.title })
        .from(messages).innerJoin(channels, eq(channels.id, messages.channelId)).leftJoin(forumPosts, eq(forumPosts.messageId, messages.id))
        .where(and(eq(channels.serverId, m.id), eq(messages.authorId, userId), isNull(messages.deletedAt), after(last)))
        .orderBy(asc(messages.createdAt), asc(messages.id)).limit(PAGE)
      // A server's file only when there's a message of yours in it
      if (!page.length) break
      list ??= addJsonList(`servers/${safe(m.name)}-${m.id.slice(0, 8)}.json`, { server: memberOf.has(m.id) ? m.name : `${m.name} ${NO_LONGER_A_MEMBER}`, yourMessages: LIST })
      const files = await fileNamesOf(page.map((p) => p.id))
      await list.push(page.map((p) => ({
        channel: `#${p.channel}`, at: p.createdAt, edited: p.editedAt, inThread: !!p.parentId,
        // A forum or gallery post's title (0.10.0 F7, S49)
        ...(p.title !== null && { title: p.title }),
        content: p.content, files: files.get(p.id)?.map((f) => f.name) ?? [],
      })))
      last = cursorOf(page)
    } while (last)
    if (list) await list.end()
  }

  // ---------------------------------------------------------------- DMs and group DMs, both sides
  const convos = await db.select({ id: channels.id, name: channels.name, isGroup: channels.isGroup })
    .from(dmParticipants).innerJoin(channels, eq(channels.id, dmParticipants.channelId)).where(eq(dmParticipants.userId, userId))
  // Each conversation's name, for where your reactions and votes are (0.10.0 F7, S49)
  const conversationOf = new Map<string, string>()
  for (const c of convos) {
    const who = await db.select({ id: user.id, name: user.name }).from(dmParticipants).innerJoin(user, eq(user.id, dmParticipants.userId)).where(eq(dmParticipants.channelId, c.id))
    const names = new Map<string, string | undefined>(who.map((w) => [w.id, w.name]))
    const title = c.isGroup ? (c.name || who.filter((w) => w.id !== userId).map((w) => w.name).join(', ')) : who.find((w) => w.id !== userId)?.name ?? 'Deleted account'
    conversationOf.set(c.id, title)
    // Written as it's read (0.10.0 F7, S48), even with no messages in it
    const list = addJsonList(`dms/${safe(title)}-${c.id.slice(0, 8)}.json`, {
      with: who.filter((w) => w.id !== userId).map((w) => w.name), group: c.isGroup, messages: LIST,
    })
    let last: { at: string; id: string } | null = null
    do {
      const rows = await db.select({ id: messages.id, at: cursorAt, authorId: messages.authorId, content: messages.content, createdAt: messages.createdAt, editedAt: messages.editedAt, event: messages.event, e2eeEpoch: messages.e2eeEpoch })
        .from(messages).where(and(eq(messages.channelId, c.id), isNull(messages.deletedAt), after(last))).orderBy(asc(messages.createdAt), asc(messages.id)).limit(PAGE)
      const files = await fileNamesOf(rows.map((r) => r.id))
      // Someone who has left the conversation, by name (looked up once each)
      for (const [id, name] of await nameOf([...new Set(rows.map((r) => r.authorId).filter((a): a is string => !!a && !names.has(a)))])) names.set(id, name)
      await list.push(rows.map((r) => ({
        from: r.authorId === userId ? 'you' : r.authorId ? names.get(r.authorId) ?? 'Deleted account' : 'Deleted account',
        at: r.createdAt, edited: r.editedAt, ...(r.event ? { event: r.event } : r.e2eeEpoch ? { encrypted: true } : { content: r.content }), files: files.get(r.id)?.map((f) => f.name) ?? [],
      })))
      last = cursorOf(rows)
    } while (last)
    await list.end()
  }

  // A group DM you wrote in and left (fix round 1, S2): only your own messages, as for a server you've left, and its own
  // name marked as left. Never who's in it now (fix round 2: they named people added after you left), so an unnamed
  // one is "a group you left", told apart by its id in the file's name
  const inNow = new Set(convos.map((c) => c.id))
  const leftConvos = (await db.selectDistinct({ id: channels.id, name: channels.name, isGroup: channels.isGroup })
    .from(messages).innerJoin(channels, eq(channels.id, messages.channelId))
    .where(and(eq(messages.authorId, userId), isNull(channels.serverId), isNull(messages.deletedAt)))).filter((c) => !inNow.has(c.id))
  for (const c of leftConvos) {
    // Its name as it was when you left (fix round 3): from its own lines, the last time you left or were taken out and the
    // last rename before it, never a name given after. With no line saying you left, none: it's "a group you left"
    const lines = await db.select({ event: messages.event, authorId: messages.authorId }).from(messages)
      .where(and(eq(messages.channelId, c.id), isNotNull(messages.event))).orderBy(asc(messages.createdAt), asc(messages.id))
    const events = lines.map((l) => ({ ...(l.event as GroupEvent), authorId: l.authorId }))
    let leftAt = -1
    events.forEach((e, i) => { if ((e.kind === 'left' && e.authorId === userId) || (e.kind === 'removed' && !!e.userIds?.includes(userId))) leftAt = i })
    let nameThen: string | null = null
    for (const e of events.slice(0, Math.max(0, leftAt))) if (e.kind === 'renamed') nameThen = e.name || null
    const title = nameThen ? `${nameThen} ${LEFT_IT}` : c.isGroup ? A_GROUP_YOU_LEFT : A_CONVERSATION_YOU_LEFT
    conversationOf.set(c.id, title)
    const list = addJsonList(`dms/${safe(nameThen || title)}-${c.id.slice(0, 8)}.json`, {
      conversation: title, group: c.isGroup, yourMessages: LIST,
    })
    let last: { at: string; id: string } | null = null
    do {
      const rows = await db.select({ id: messages.id, at: cursorAt, content: messages.content, createdAt: messages.createdAt, editedAt: messages.editedAt, event: messages.event, e2eeEpoch: messages.e2eeEpoch })
        .from(messages).where(and(eq(messages.channelId, c.id), eq(messages.authorId, userId), isNull(messages.deletedAt), after(last))).orderBy(asc(messages.createdAt), asc(messages.id)).limit(PAGE)
      const files = await fileNamesOf(rows.map((r) => r.id))
      await list.push(rows.map((r) => ({
        at: r.createdAt, edited: r.editedAt, ...(r.event ? { event: r.event } : r.e2eeEpoch ? { encrypted: true } : { content: r.content }), files: files.get(r.id)?.map((f) => f.name) ?? [],
      })))
      last = cursorOf(rows)
    } while (last)
    await list.end()
  }

  // ---------------------------------------------------------------- your reactions and votes (0.10.0 F7, S49)
  // Only your own: where (a server's channel, or a conversation by its name) and when, never the message itself
  const whereOf = (r: { serverName: string | null; channelName: string; channelId: string }) => r.serverName !== null
    ? { server: r.serverName, channel: `#${r.channelName}` }
    : { conversation: conversationOf.get(r.channelId) ?? 'a conversation you have left' }
  {
    let list: ReturnType<typeof addJsonList> | null = null
    let last: { at: string; messageId: string; emoji: string } | null = null
    do {
      const rows = await db.select({
        at: sql<string>`${messageReactions.createdAt}::text`, messageId: messageReactions.messageId, emoji: messageReactions.emoji, createdAt: messageReactions.createdAt,
        channelId: channels.id, channelName: channels.name, serverName: servers.name,
      }).from(messageReactions).innerJoin(messages, eq(messages.id, messageReactions.messageId)).innerJoin(channels, eq(channels.id, messages.channelId)).leftJoin(servers, eq(servers.id, channels.serverId))
        .where(and(eq(messageReactions.userId, userId), last ? sql`(${messageReactions.createdAt}, ${messageReactions.messageId}, ${messageReactions.emoji}) > (${last.at}::timestamptz, ${last.messageId}::uuid, ${last.emoji})` : undefined))
        .orderBy(asc(messageReactions.createdAt), asc(messageReactions.messageId), asc(messageReactions.emoji)).limit(PAGE)
      if (!rows.length) break
      list ??= addJsonList('reactions.json', { reactions: LIST })
      await list.push(rows.map((r) => ({ emoji: r.emoji, ...whereOf(r), at: r.createdAt })))
      last = rows.length < PAGE ? null : rows[rows.length - 1]
    } while (last)
    if (list) await list.end()
  }
  {
    let list: ReturnType<typeof addJsonList> | null = null
    let last: { at: string; pollId: string; answerId: string } | null = null
    do {
      const rows = await db.select({
        at: sql<string>`${pollVotes.createdAt}::text`, pollId: pollVotes.pollId, answerId: pollVotes.answerId, createdAt: pollVotes.createdAt,
        question: polls.question, answer: pollAnswers.text, answerEmoji: pollAnswers.emoji, channelId: channels.id, channelName: channels.name, serverName: servers.name,
      }).from(pollVotes).innerJoin(polls, eq(polls.id, pollVotes.pollId)).innerJoin(pollAnswers, eq(pollAnswers.id, pollVotes.answerId))
        .innerJoin(messages, eq(messages.id, polls.messageId)).innerJoin(channels, eq(channels.id, messages.channelId)).leftJoin(servers, eq(servers.id, channels.serverId))
        .where(and(eq(pollVotes.userId, userId), last ? sql`(${pollVotes.createdAt}, ${pollVotes.pollId}, ${pollVotes.answerId}) > (${last.at}::timestamptz, ${last.pollId}::uuid, ${last.answerId}::uuid)` : undefined))
        .orderBy(asc(pollVotes.createdAt), asc(pollVotes.pollId), asc(pollVotes.answerId)).limit(PAGE)
      if (!rows.length) break
      list ??= addJsonList('votes.json', { votes: LIST })
      await list.push(rows.map((r) => ({ question: r.question, yourAnswer: r.answerEmoji ? `${r.answerEmoji} ${r.answer}` : r.answer, ...whereOf(r), at: r.createdAt })))
      last = rows.length < PAGE ? null : rows[rows.length - 1]
    } while (last)
    if (list) await list.end()
  }

  // ---------------------------------------------------------------- how you sign in, and where you're signed in (0.10.0 F7, S49)
  // The methods and since when, never a password, token or key; each live sign-in's browser and network address as
  // kept, never its token or its device's mark
  const methods = await db.select({ providerId: account.providerId, password: sql<boolean>`(${account.password} is not null and ${account.password} <> '')`, since: account.createdAt })
    .from(account).where(eq(account.userId, userId)).orderBy(asc(account.createdAt))
  const myPasskeys = await db.select({ name: passkey.name, since: passkey.createdAt }).from(passkey).where(eq(passkey.userId, userId)).orderBy(asc(passkey.createdAt))
  addJson('sign-in.json', {
    methods: methods.filter((a) => a.providerId !== 'credential' || a.password).map((a) => ({ how: a.providerId === 'credential' ? 'email and password' : providerName(a.providerId), since: a.since })),
    passkeys: myPasskeys.map((k) => ({ name: k.name ?? null, since: k.since })),
    twoFactor: me.twoFactorEnabled ?? false,
  })
  const signedIn = await db.select({ createdAt: session.createdAt, updatedAt: session.updatedAt, expiresAt: session.expiresAt, userAgent: session.userAgent, ipAddress: session.ipAddress })
    .from(session).where(and(eq(session.userId, userId), gt(session.expiresAt, new Date()))).orderBy(asc(session.createdAt))
  addJson('sessions.json', {
    signedIn: signedIn.map((x) => ({ since: x.createdAt, lastUsed: x.updatedAt, endsAt: x.expiresAt, browser: x.userAgent ?? null, networkAddress: x.ipAddress ?? null })),
  })

  // ---------------------------------------------------------------- reports you made (0.10.0 F7, S49)
  // Your side of each: what, where, when, your words and what happened; never who handled it, nor what was reported
  const myReports = await db.select({
    kind: reports.kind, scope: reports.scope, serverName: servers.name, status: reports.status, outcome: reports.outcome, handledAt: reports.handledAt,
    reason: reportReporters.reason, details: reportReporters.details, notes: reportReporters.notes, at: reportReporters.createdAt, updatedAt: reportReporters.updatedAt,
  }).from(reportReporters).innerJoin(reports, eq(reports.id, reportReporters.reportId)).leftJoin(servers, eq(servers.id, reports.serverId))
    .where(eq(reportReporters.reporterId, userId)).orderBy(asc(reportReporters.createdAt))
  if (myReports.length) {
    addJson('reports.json', {
      reports: myReports.map((r) => ({
        about: REPORTED[r.kind] ?? r.kind, where: r.scope === 'server' ? r.serverName ?? 'a server' : instance.name,
        at: r.at, ...(r.updatedAt && { lastAddedTo: r.updatedAt }), reason: r.reason, yourWords: r.details ?? null, yourNotes: r.notes,
        state: r.status, ...(r.outcome && { outcome: r.outcome }), ...(r.handledAt && { closedAt: r.handledAt }),
      })),
    })
  }

  // ---------------------------------------------------------------- your versions of shared pages (0.10.0 F7, S49)
  {
    let list: ReturnType<typeof addJsonList> | null = null
    let last: { at: string; id: string } | null = null
    do {
      const rows = await db.select({
        at: sql<string>`${pageVersions.createdAt}::text`, id: pageVersions.id, createdAt: pageVersions.createdAt, version: pageVersions.version, title: pageVersions.title, content: pageVersions.content,
        note: pageVersions.note, restoredFrom: pageVersions.restoredFrom, pageNow: pages.title, channelName: channels.name, serverName: servers.name,
      }).from(pageVersions).innerJoin(pages, eq(pages.id, pageVersions.pageId)).innerJoin(channels, eq(channels.id, pages.channelId)).leftJoin(servers, eq(servers.id, channels.serverId))
        .where(and(eq(pageVersions.authorId, userId), last ? sql`(${pageVersions.createdAt}, ${pageVersions.id}) > (${last.at}::timestamptz, ${last.id}::uuid)` : undefined))
        .orderBy(asc(pageVersions.createdAt), asc(pageVersions.id)).limit(PAGE)
      if (!rows.length) break
      list ??= addJsonList('pages.json', { yourVersions: LIST })
      await list.push(rows.map((r) => ({
        page: r.pageNow, ...(r.serverName !== null && { server: r.serverName }), channel: `#${r.channelName}`, version: r.version, at: r.createdAt,
        title: r.title, ...(r.note && { note: r.note }), ...(r.restoredFrom !== null && { restoredFrom: r.restoredFrom }), text: r.content,
      })))
      last = cursorOf(rows)
    } while (last)
    if (list) await list.end()
  }

  // ---------------------------------------------------------------- your files, and your avatar
  const mine = await db.select({ id: attachments.id, filename: attachments.filename, storageKey: attachments.storageKey })
    .from(attachments).where(and(eq(attachments.uploaderId, userId), isNotNull(attachments.messageId)))
  const storage = getStorage()
  for (const f of mine) {
    // Removed to make room (0.9.18): nothing to put in
    if (!f.storageKey) continue
    try {
      await addStream(`files/${f.id}-${safe(f.filename)}`, await storage.get(f.storageKey))
    } catch (err) {
      fastify.log.warn({ err, key: f.storageKey }, 'a file for a data download is missing')
    }
  }
  if (me.image?.startsWith('/media/')) {
    await addStream('avatar.webp', await storage.get(me.image.slice('/media/'.length))).catch(() => undefined)
  }
  // Your banner, and your profile's picture and banner in each server (0.10.0 F7, S49)
  const picture = async (name: string, key: string | null) => {
    if (!key) return
    try {
      await addStream(name, await storage.get(key))
    } catch (err) {
      fastify.log.warn({ err, key }, 'a file for a data download is missing')
    }
  }
  await picture('banner.webp', stored(me.banner))
  for (const m of memberships) {
    await picture(profileFile(m, 'picture'), stored(m.avatar))
    await picture(profileFile(m, 'banner'), stored(m.banner))
  }

  // ---------------------------------------------------------------- emoji, sounds and GIFs you uploaded to servers (0.10.0 F7, S49)
  // In a folder for each server; not ones an import brought in
  const myEmoji = await db.select({ serverId: serverEmoji.serverId, server: servers.name, name: serverEmoji.name, url: serverEmoji.url })
    .from(serverEmoji).innerJoin(servers, eq(servers.id, serverEmoji.serverId)).where(and(eq(serverEmoji.createdBy, userId), isNull(serverEmoji.importedFrom))).orderBy(asc(serverEmoji.createdAt))
  const mySounds = await db.select({ serverId: serverSounds.serverId, server: servers.name, name: serverSounds.name, url: serverSounds.url })
    .from(serverSounds).innerJoin(servers, eq(servers.id, serverSounds.serverId)).where(eq(serverSounds.createdBy, userId)).orderBy(asc(serverSounds.createdAt))
  const myGifs = await db.select({ serverId: serverGifs.serverId, server: servers.name, name: serverGifs.alt, url: serverGifs.url })
    .from(serverGifs).innerJoin(servers, eq(servers.id, serverGifs.serverId)).where(eq(serverGifs.createdBy, userId)).orderBy(asc(serverGifs.createdAt))
  const used = new Set<string>()
  for (const [kind, rows, fallback] of [['emoji', myEmoji, 'emoji'], ['sounds', mySounds, 'sound'], ['gifs', myGifs, 'gif']] as const) {
    for (const r of rows) {
      const key = stored(r.url)
      if (!key) continue
      const base = `uploaded-to-servers/${safe(r.server)}-${r.serverId.slice(0, 8)}/${kind}/${r.name ? safe(r.name) : fallback}`
      const ext = path.extname(key).slice(1) || 'webp'
      let name = `${base}.${ext}`
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i}).${ext}`
      used.add(name.toLowerCase())
      await picture(name, key)
    }
  }

  zip.end()
  await done
  if (failed) throw failed
  return me.name
}

async function tellReady(fastify: FastifyInstance, userId: string, name: string) {
  const settings = await getInstanceSettings(fastify.db)
  if (!settings.emailEnabled) return
  const [me] = await fastify.db.select({ email: user.email, language: user.language }).from(user).where(eq(user.id, userId)).limit(1)
  // In their language (0.9.20)
  const language = languageOf(me)
  const t = tFor(language)
  await sendEmail(fastify.db, {
    to: me.email,
    subject: t('Your data from {{instance}} is ready', { instance: settings.name }),
    ...composeEmail({
      instanceName: settings.name,
      language,
      heading: t('Your download is ready'),
      paragraphs: [t('Hi {{name}}, the zip of your data you asked for is ready. Download it from Privacy in your account settings.', { name })],
      action: { label: t('Open Privacy'), url: `${config.CLIENT_URL}/settings/privacy` },
      footnote: t("It's kept for {{count}} days, and only you can download it, signed in. If you didn't ask for this, change your password.", { count: EXPORT_DAYS }),
    }),
  }).catch((err) => fastify.log.warn({ err }, 'the data download email could not be sent'))
}

/**
 * Hourly: downloads past their 7 days go (file and row), and ones cut off
 * by a restart are marked failed so they can be asked for again.
 */
export async function sweepExports(fastify: FastifyInstance) {
  const now = new Date()
  const old = await fastify.db.select({ id: dataExports.id, key: dataExports.fileKey }).from(dataExports)
    .where(or(lt(dataExports.expiresAt, now), and(eq(dataExports.status, 'failed'), lt(dataExports.createdAt, new Date(now.getTime() - 7 * 86_400_000)))))
  for (const e of old) {
    if (e.key) await getStorage().remove(e.key).catch(() => undefined)
    await fastify.db.delete(dataExports).where(eq(dataExports.id, e.id))
  }
  // Not one this process is making or has waiting its turn (0.10.0 F7, S48), nor one another process beat in the last
  // hour (fix round 1): judged by its heartbeat (its creation for a row from before it had one)
  await fastify.db.update(dataExports).set({ status: 'failed', error: 'The server restarted while making it.' })
    .where(and(eq(dataExports.status, 'making'), sql`coalesce(${dataExports.heartbeatAt}, ${dataExports.createdAt}) < ${new Date(now.getTime() - STALE_MS)}`,
      ours.size ? notInArray(dataExports.id, [...ours]) : undefined))
}
