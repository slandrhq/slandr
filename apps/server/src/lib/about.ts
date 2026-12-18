import { and, count, desc, eq, gte, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
import type { AboutPage, DocumentRevision, PrivacyNotice } from '@slandr/shared'
import { instanceDocumentRevisions, instanceSettings, user, type getDb, type InstanceSettings } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { tk } from '@slandr/shared'

type Db = ReturnType<typeof getDb>

// About <instance> (0.7.2): the rules, terms and news the Admins write.
// Anyone can read it. People accept a version of it: at sign-up once it's
// written, and again whenever an editor asks (the version goes up). Until
// they do, they can read but not post, anywhere.

export const ACCEPT_TO_POST = tk('Accept the instance’s rules to post.')

const written = (s: InstanceSettings) => s.about.trim() !== ''
const privacyWritten = (s: InstanceSettings) => s.privacy.trim() !== ''

/** What the public instance info says about it. */
export function aboutInfo(s: InstanceSettings) {
  // updatedAt (0.9.19): a quiet save changes the page's date on the Front page card without news. revision (1.0.0): the
  // record's row of the text now in force, which sign-up sends back so a save made while someone read is never accepted
  // unseen; null while it's empty
  return { written: written(s), version: s.aboutVersion, newsAt: s.aboutNewsAt?.toISOString() ?? null, updatedAt: s.aboutUpdatedAt?.toISOString() ?? null, revision: written(s) ? s.aboutRevision : null }
}

/** The privacy notice in the public instance info (1.0.0): whether it's written, its revision, when it was saved. */
export function privacyInfo(s: InstanceSettings) {
  return { written: privacyWritten(s), revision: privacyWritten(s) ? s.privacyRevision : null, updatedAt: s.privacyUpdatedAt?.toISOString() ?? null }
}

/** The privacy notice itself (1.0.0): anyone reads it, signed out too. */
export function privacyNotice(s: InstanceSettings): PrivacyNotice {
  return { body: s.privacy, revision: privacyWritten(s) ? s.privacyRevision : null, updatedAt: s.privacyUpdatedAt?.toISOString() ?? null }
}

/** The page itself, with the name of whoever last let everyone know. */
export async function aboutPage(db: Db, s: InstanceSettings): Promise<AboutPage> {
  const [by] = s.aboutNewsBy ? await db.select({ name: user.name }).from(user).where(eq(user.id, s.aboutNewsBy)).limit(1) : []
  return {
    body: s.about,
    version: s.aboutVersion,
    updatedAt: s.aboutUpdatedAt?.toISOString() ?? null,
    newsAt: s.aboutNewsAt?.toISOString() ?? null,
    newsBy: by?.name ?? null,
    changeNote: s.aboutChangeNote,
    revision: written(s) ? s.aboutRevision : null,
  }
}

/** Whether this account must accept the page before posting. */
export async function mustAcceptAbout(db: Db, userId: string) {
  const s = await getInstanceSettings(db)
  if (!written(s)) return false
  const [row] = await db.select({ accepted: user.aboutAcceptedVersion, isBot: user.isBot }).from(user).where(eq(user.id, userId)).limit(1)
  // A bot (0.8.0) is its owner's responsibility; it has nothing to accept.
  return !!row && !row.isBot && (row.accepted ?? -1) < s.aboutVersion
}

// ------------------------------------------------------------------
// The record of the exact text (1.0.0)
// ------------------------------------------------------------------

/** The revisions a sign-up or an accept names: the ones its page showed (the public info's), or none from an older app. */
export interface TermsSent { aboutRevision?: unknown; privacyRevision?: unknown }
const named = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null)

/**
 * Which of the two texts changed since the page that's signing up showed them: 'about' (the front page, accepted) or
 * 'privacy' (the notice, shown), or null. Only a revision the page sent is compared: a body without one (a 0.10.2 app's
 * copy of the client) is recorded against what's current, which is no weaker than before 1.0.0. A page that showed no
 * privacy notice sends 0 for it (fix round 1), so a notice first written while it was open is refused as a changed one is.
 */
export function termsChanged(s: InstanceSettings, accepted: boolean, sent: TermsSent): 'about' | 'privacy' | null {
  const about = named(sent.aboutRevision), privacy = named(sent.privacyRevision)
  if (accepted && about != null && about !== (written(s) ? s.aboutRevision : null)) return 'about'
  if (sent.privacyRevision === 0 && privacyWritten(s)) return 'privacy'
  // A page that named no front page while one is written is ABOUT_NOT_ACCEPTED's (asked before this)
  if (privacy != null && privacy !== (privacyWritten(s) ? s.privacyRevision : null)) return 'privacy'
  return null
}

/** What a new account records, beside its Better Auth fields (kept out of the session, written by its after-hook). */
export interface TermsRecord { accepted: boolean; aboutRevision: number | null; privacyRevision: number | null }

/**
 * A new account's acceptance: the version of the front page it accepted at sign-up, or the current one when there's
 * nothing written to accept, otherwise none yet (signing up through a provider without the box: the composer asks).
 * The version comes from the revision the page sent, which the sign-up's gate found current: if a save landed between
 * the gate and here, the account holds the text it was shown (and an accept-again's new version asks it again), never
 * a text it wasn't. The record says which revisions; the privacy notice's is the one in force (shown, not accepted).
 */
export async function termsAtSignUp(db: Db, s: InstanceSettings, accepted: boolean, sent: TermsSent) {
  const record: TermsRecord = { accepted: false, aboutRevision: null, privacyRevision: null }
  if (privacyWritten(s)) record.privacyRevision = await revisionOf(db, 'privacy', named(sent.privacyRevision), s.privacyRevision).then((r) => r?.id ?? null)
  if (!written(s)) return { fields: { aboutAcceptedVersion: s.aboutVersion, aboutSeenAt: new Date() }, record }
  if (!accepted) return { fields: { aboutAcceptedVersion: null, aboutSeenAt: null }, record }
  const rev = await revisionOf(db, 'front', named(sent.aboutRevision), s.aboutRevision)
  record.accepted = true
  record.aboutRevision = rev?.id ?? null
  return { fields: { aboutAcceptedVersion: rev?.version ?? s.aboutVersion, aboutSeenAt: new Date() }, record }
}

// The revision a page named, else the current one; as a row (its version), or null if there's none
async function revisionOf(db: Db, document: 'front' | 'privacy', sent: number | null, current: number | null) {
  const id = sent ?? current
  // (a provider's state isn't held to the sign-up schema: an id no row can have is no row, not a database error)
  if (id == null || id > 2_147_483_647) return null
  const [row] = await db.select({ id: instanceDocumentRevisions.id, version: instanceDocumentRevisions.version }).from(instanceDocumentRevisions)
    .where(and(eq(instanceDocumentRevisions.id, id), eq(instanceDocumentRevisions.document, document))).limit(1)
  return row ?? null
}

/**
 * When a new account accepted it (aboutAcceptedAt, 0.9.19), for the record: the moment of signing up, set once the
 * account is made, since it isn't one of Better Auth's fields (kept out of the session). Only for a person who ticked
 * the box on a written page; with nothing written they hold the version, but nobody accepted anything. With it (1.0.0)
 * the revision they accepted, and the privacy notice's revision in force when they signed up.
 */
export async function recordAcceptanceAtSignUp(db: Db, made: { id: string, aboutAcceptedVersion?: number | null, aboutSeenAt?: Date | string | null }, record: TermsRecord | undefined) {
  if (!record) return
  const accepted = record.accepted && made.aboutAcceptedVersion != null
  if (!accepted && record.privacyRevision == null) return
  await db.update(user).set({
    ...(accepted && { aboutAcceptedAt: made.aboutSeenAt ? new Date(made.aboutSeenAt) : new Date(), aboutAcceptedRevision: record.aboutRevision }),
    ...(record.privacyRevision != null && { privacyRevisionAtSignUp: record.privacyRevision }),
  }).where(eq(user.id, made.id))
}

// What a sign-up's before-hook decided, for its after-hook: keyed by the request's own body (email) or sign-in state
// (a provider), both the same object through one request, so two sign-ups never read each other's
const decided = new WeakMap<object, TermsRecord>()
export function rememberTerms(key: unknown, record: TermsRecord) {
  if (key && typeof key === 'object') decided.set(key, record)
}
export function rememberedTerms(key: unknown) {
  return key && typeof key === 'object' ? decided.get(key) : undefined
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Saving the front page or the privacy notice (1.0.0): the settings row changed and locked, the record's new row
 * added and the pointer moved, in one transaction, so two saves never interleave and the pointer always names the
 * text in force. An empty save is recorded too (the page was emptied), and points at nothing.
 */
export async function saveDocument(db: Db, document: 'front' | 'privacy', input: { body: string; by: string; acceptAgain?: boolean; changeNote?: string | null; letEveryoneKnow?: boolean }, now = new Date()) {
  return db.transaction(async (tx: Tx) => {
    const isFront = document === 'front'
    const [changed] = await tx.update(instanceSettings).set(isFront
      ? {
        about: input.body,
        aboutUpdatedAt: now,
        ...(input.letEveryoneKnow && { aboutNewsAt: now, aboutNewsBy: input.by, aboutChangeNote: input.changeNote || null }),
        ...(input.acceptAgain && { aboutVersion: sql`${instanceSettings.aboutVersion} + 1` }),
        updatedAt: now,
      }
      : { privacy: input.body, privacyUpdatedAt: now, updatedAt: now })
      .where(eq(instanceSettings.id, 1))
      .returning()
    const [row] = await tx.insert(instanceDocumentRevisions).values({
      document, version: isFront ? changed.aboutVersion : 0, body: input.body, savedAt: now, savedBy: input.by,
      acceptAgain: isFront && !!input.acceptAgain, changeNote: (isFront && input.letEveryoneKnow && input.changeNote) || null,
    }).returning({ id: instanceDocumentRevisions.id })
    const pointer = input.body.trim() !== '' ? row.id : null
    const [updated] = await tx.update(instanceSettings).set(isFront ? { aboutRevision: pointer } : { privacyRevision: pointer })
      .where(eq(instanceSettings.id, 1)).returning()
    return { settings: { ...updated, name: (changed as InstanceSettings).name }, revision: row.id }
  })
}

/** A row as History lists it (its text left out), with who saved it. */
const revisionColumns = {
  id: instanceDocumentRevisions.id, document: instanceDocumentRevisions.document, version: instanceDocumentRevisions.version,
  savedAt: instanceDocumentRevisions.savedAt, savedById: instanceDocumentRevisions.savedBy, savedByName: user.name,
  acceptAgain: instanceDocumentRevisions.acceptAgain, changeNote: instanceDocumentRevisions.changeNote,
  beforeRecord: instanceDocumentRevisions.beforeRecord, length: sql<number>`length(${instanceDocumentRevisions.body})::int`,
}
const asRevision = (r: { id: number; document: 'front' | 'privacy'; version: number; savedAt: Date; savedById: string | null; savedByName: string | null; acceptAgain: boolean; changeNote: string | null; beforeRecord: boolean; length: number }): DocumentRevision => ({
  id: r.id, document: r.document, version: r.version, savedAt: r.savedAt.toISOString(),
  savedBy: r.savedById ? { id: r.savedById, name: r.savedByName ?? '' } : null,
  acceptAgain: r.acceptAgain, changeNote: r.changeNote, beforeRecord: r.beforeRecord, empty: r.length === 0,
})

export const REVISIONS_PAGE = 100

/** History (1.0.0): a document's saves, newest first, a page at a time (before: the last id of the page before). */
export async function listRevisions(db: Db, document: 'front' | 'privacy', before?: number) {
  const rows = await db.select(revisionColumns).from(instanceDocumentRevisions).leftJoin(user, eq(user.id, instanceDocumentRevisions.savedBy))
    .where(and(eq(instanceDocumentRevisions.document, document), before ? lt(instanceDocumentRevisions.id, before) : undefined))
    .orderBy(desc(instanceDocumentRevisions.id)).limit(REVISIONS_PAGE + 1)
  return { revisions: rows.slice(0, REVISIONS_PAGE).map(asRevision), more: rows.length > REVISIONS_PAGE }
}

/** One revision with its whole text, or null. */
export async function readRevision(db: Db, id: number) {
  const [row] = await db.select({ ...revisionColumns, body: instanceDocumentRevisions.body }).from(instanceDocumentRevisions)
    .leftJoin(user, eq(user.id, instanceDocumentRevisions.savedBy)).where(eq(instanceDocumentRevisions.id, id)).limit(1)
  return row ? { ...asRevision(row), body: row.body } : null
}

// 0.9.19's release, from when the time an account accepted was kept (migration 0130; the client's AcceptanceLine)
const TIMES_KEPT_FROM = new Date('2026-10-27T00:00:00Z')

/**
 * "<n> of <m> accounts have accepted the current version" (1.0.0): people's accounts that are in use (not bots,
 * webhooks, demo accounts or deactivated ones), and of those, the ones that accepted the current version or later,
 * counted as the Users page's line says it (fix round 1): with the time they accepted, or made before times were kept.
 * An account made since with the version and no time was made while the page was empty: it holds the version without
 * having accepted any text, and isn't counted.
 */
export async function acceptanceCount(db: Db, s: InstanceSettings) {
  const people = and(eq(user.isBot, false), eq(user.isWebhook, false), isNull(user.demoAt), isNull(user.deactivatedAt))
  const [all] = await db.select({ n: count() }).from(user).where(people)
  const [done] = await db.select({ n: count() }).from(user).where(and(people, gte(user.aboutAcceptedVersion, s.aboutVersion),
    or(isNotNull(user.aboutAcceptedAt), lt(user.createdAt, TIMES_KEPT_FROM))))
  return { accepted: done?.n ?? 0, of: all?.n ?? 0 }
}

/** Sign-up needs the box ticked once the page is written. */
export const aboutNeedsAccepting = written
/** The privacy notice is shown at sign-up once it's written (1.0.0). */
export const privacyShown = privacyWritten
