import { and, eq, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  InstancePermissions, SocketEvents, hasInstanceAccess, inEnglish, tk,
  type EmailProposalInfo, type InstanceAccess, type SmtpEncryption, type Translate,
} from '@slandr/shared'
import { mailServerProposals, user } from '../db/index.js'
import { instanceName, type getInstanceSettings } from './instance.js'
import { SMTP_SECRET, addressIn, composeEmail, envelopeFor, logoFor, senderOf, transportFor, type SmtpConfig } from './mailer.js'
import { decryptSecret } from './secrets.js'
import { audit } from './audit.js'
import { notify, noticeSubject } from './reports.js'
import { getInstanceAccess } from './instanceAccess.js'
import { userRoom } from '../socket/handlers/presence.js'
import { config } from '../config.js'
import { instanceLanguageNow, emailDateLocale, tFor } from './i18n.js'

// ------------------------------------------------------------------
// The mail path (0.9.13). Whoever chooses the mail server can read every
// password reset link, so: a new server, port, encryption, username or
// password chosen by anyone but the Creator is kept as a proposal (one row,
// apart from instance_settings, which is all the mailer reads) until the
// Creator approves it; and before the mail path changes, the Creator and
// the old Send as address are told through the server in use until then.
// ------------------------------------------------------------------

type Settings = Awaited<ReturnType<typeof getInstanceSettings>>
type Db = FastifyInstance['db']
type Proposal = typeof mailServerProposals.$inferSelect

export const PROPOSAL_DAYS = 30
const DAY = 86_400_000

/** What the Email page's form sends, as the server reads it. */
export interface MailForm { host: string; port: number; encryption: SmtpEncryption; username: string; password: string; from: string }

/**
 * Where the saved password belongs: the server (any case, trimmed), port, encryption and username all as saved.
 * The one comparison for "the same login" (the saved password is used only then) and "the same destination".
 */
export function sameLogin(s: Settings, input: Pick<MailForm, 'host' | 'port' | 'encryption' | 'username'>) {
  return (s.smtpHost ?? '').trim().toLowerCase() === input.host.trim().toLowerCase() && s.smtpPort === input.port
    && (s.smtpEncryption ?? 'starttls') === input.encryption && (s.smtpUsername ?? '') === input.username
}

/** The kept settings, whether email is on or off, or null when there is no server to send through. */
export function savedSmtp(s: Settings): SmtpConfig | null {
  if (!s.smtpHost || !s.smtpPort || !s.smtpFrom) return null
  const password = decryptSecret(s.smtpPassword, SMTP_SECRET)
  if (s.smtpUsername && password === null) return null
  return { host: s.smtpHost, port: s.smtpPort, encryption: (s.smtpEncryption as SmtpEncryption) ?? 'starttls', username: s.smtpUsername ?? '', password: password ?? '', from: s.smtpFrom }
}

/**
 * What a save changes. A destination is where mail goes and whose it is: the server, port, encryption and username,
 * and the ADDRESS in Send as, which is each mail's From and its envelope sender, so bounces and replies quoting a reset
 * link go there (0.9.13, the review). No kept server at all counts as a new destination. Only Send as's NAME is `from`
 * alone.
 */
export function whatChanged(s: Settings, input: MailForm) {
  return {
    destination: !s.smtpHost || !sameLogin(s, input) || addressIn(s.smtpFrom ?? '') !== addressIn(input.from),
    password: !!input.username && !!input.password,
    from: (s.smtpFrom ?? '') !== input.from,
    turningOn: !s.emailEnabled,
  }
}
export type MailChange = ReturnType<typeof whatChanged>

/** The Creator's change is at once; anyone else's new server, port, encryption, username or password waits. */
export const waitsForTheCreator = (access: InstanceAccess, changed: MailChange) => !access.isCreator && (changed.destination || changed.password)

/** Every account that is the Creator (one, on a healthy instance), not deactivated. */
export async function creators(db: Db) {
  return db.select({ id: user.id, name: user.name, email: user.email, language: user.language }).from(user).where(and(eq(user.role, 'creator'), isNull(user.deactivatedAt)))
}

// ------------------------------------------------------------------ the notice mail

const ENCRYPTION_WORDS: Record<SmtpEncryption, string> = { starttls: 'STARTTLS', tls: 'TLS', none: tk('no encryption') }
type Server = { host: string; port: number; encryption: SmtpEncryption | string | null; username: string | null; from: string }
/** "smtp.example.com, port 587, STARTTLS, signing in as mailer, sending as Slandr <no-reply@example.com>" (no control
 * character can be in any of them: the settings' schema refuses them), in the reader's words (0.9.20) */
export const serverInWords = (s: Server, t: Translate = inEnglish) => {
  const v = { host: s.host, port: s.port, encryption: t(ENCRYPTION_WORDS[(s.encryption ?? 'starttls') as SmtpEncryption] ?? String(s.encryption)), username: s.username, from: s.from }
  return s.username ? t('{{host}}, port {{port}}, {{encryption}}, signing in as {{username}}, sending as {{from}}', { host: v.host, port: v.port, encryption: v.encryption, username: v.username, from: v.from }) : t('{{host}}, port {{port}}, {{encryption}}, with no username, sending as {{from}}', { host: v.host, port: v.port, encryption: v.encryption, from: v.from })
}
const serverOf = (smtp: SmtpConfig): Server => ({ host: smtp.host, port: smtp.port, encryption: smtp.encryption, username: smtp.username || null, from: smtp.from })
/** Written in UTC: the server doesn't know the reader's clock. "13 October 2026 at 19:52 UTC" (as the language writes it) */
const utc = (when: Date, t: Translate, language: string) => t('{{time}} UTC', { time: new Intl.DateTimeFormat(emailDateLocale(language), { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(when) })
const isAddress = (s: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s.trim())
const NOT_EXPECTED_CREATOR = tk('If you are the Creator and did not do this, someone else is using your account. Sign in, change your password, and look at Control panel → Email and the Audit log. If you cannot sign in, whoever runs the server can make you a reset link with the reset-link command.')

export type NoticeKind =
  | { kind: 'proposed'; who: string; before: SmtpConfig; after: Server; emailWasOn: boolean }
  | { kind: 'changed'; who: string; before: SmtpConfig; after: Server }
  | { kind: 'approved'; who: string; proposer: string; before: SmtpConfig; after: Server }
  | { kind: 'send-as'; who: string; before: SmtpConfig; after: string }
  | { kind: 'off'; who: string; before: SmtpConfig }
  | { kind: 'on-again'; who: string; before: SmtpConfig }

/** The notice's subject, heading and paragraphs (never a password, sealed or not), in a language (0.9.20; English without) */
export function noticeMail(n: NoticeKind, at: Date, t: Translate = inEnglish, language = 'en') {
  const instance = instanceName(), time = utc(at, t, language)
  const v = { who: n.who, instance, time }
  switch (n.kind) {
    case 'proposed': return {
      subject: t('A new mail server was proposed for {{instance}}', { instance: v.instance }),
      heading: t('A new mail server is waiting for the Creator'),
      paragraphs: [
        t('{{who}} proposed a new mail server for {{instance}} on {{time}}.', { who: v.who, instance: v.instance, time: v.time }),
        n.emailWasOn ? t('In use now: {{server}}', { server: serverInWords(serverOf(n.before), t) }) : t('Kept, and turned off: {{server}}', { server: serverInWords(serverOf(n.before), t) }),
        t('Proposed: {{server}}', { server: serverInWords(n.after, t) }),
        n.emailWasOn
          ? t('Nothing has changed. {{instance}} keeps sending through the server in use now until the Creator approves the new one in Control panel → Email. Once it is approved, password reset links and confirmation links travel through the new server.', { instance: v.instance })
          : t('Nothing has changed. Email stays off until the Creator approves the new server in Control panel → Email. Once it is approved, password reset links and confirmation links travel through it.'),
        t('If this was not expected, the Creator can refuse it on that page, and take Manage email away from {{who}} in Control panel → Users.', { who: v.who }),
      ],
    }
    case 'changed':
    case 'approved': return {
      subject: t('The mail server of {{instance}} was changed', { instance: v.instance }),
      heading: t('The mail server was changed'),
      paragraphs: [
        n.kind === 'changed'
          ? t('{{who}}, the Creator, changed the mail server of {{instance}} on {{time}}.', { who: v.who, instance: v.instance, time: v.time })
          : t('{{who}}, the Creator, approved the mail server {{proposer}} proposed for {{instance}} on {{time}}.', { who: v.who, proposer: n.proposer, instance: v.instance, time: v.time }),
        t('Until now: {{server}}', { server: serverInWords(serverOf(n.before), t) }),
        t('From now on: {{server}}', { server: serverInWords(n.after, t) }),
        t('Password reset links and confirmation links travel through the new server from now on. This is the last message sent through the old one.'),
        t(NOT_EXPECTED_CREATOR),
      ],
    }
    case 'send-as': return {
      subject: t('The name {{instance}} sends email as was changed', { instance: v.instance }),
      heading: t('Send as was changed'),
      paragraphs: [
        t('{{who}} changed the name {{instance}} sends email as on {{time}}.', { who: v.who, instance: v.instance, time: v.time }),
        t('Until now: {{sender}}', { sender: n.before.from }),
        t('From now on: {{sender}}', { sender: n.after }),
        t('The mail server and the address are the ones they were.'),
        t('If this was not expected, the Creator can change it back in Control panel → Email.'),
      ],
    }
    case 'off': return {
      subject: t('Email was turned off on {{instance}}', { instance: v.instance }),
      heading: t('Email was turned off'),
      paragraphs: [
        t('{{who}} turned off outgoing email on {{instance}} on {{time}}.', { who: v.who, instance: v.instance, time: v.time }),
        t('From now on nobody gets a password reset link by email: people who forget their password ask an Admin. Asking people to confirm their email went back to Off with it.'),
        t('The settings are kept ({{host}}). Saving them again in Control panel → Email turns email back on.', { host: n.before.host }),
        t('This is the last message sent before it was turned off.'),
      ],
    }
    case 'on-again': return {
      subject: t('Email was turned back on for {{instance}}', { instance: v.instance }),
      heading: t('Email is back on'),
      paragraphs: [
        t('{{who}} turned outgoing email back on for {{instance}} on {{time}}, through the server it used before ({{host}}).', { who: v.who, instance: v.instance, time: v.time, host: n.before.host }),
        t('Asking people to confirm their email stays Off until it is set again on the Access page.'),
      ],
    }
  }
}

const NOTICE_TIMEOUTS = { connection: 5_000, greeting: 5_000, socket: 10_000 }
const NOTICE_BUDGET = 12_000

/**
 * Tell the Creator, the old Send as address and the old username (when it is an address), each once and each in
 * a message of its own, through the settings as they stood: `before`, whether email was on or off. Waited for,
 * with short timeouts; a server that is broken or slow never blocks the change. True when at least one Creator's
 * copy was accepted. Never throws.
 */
export async function tellOldServer(db: Db, notice: NoticeKind): Promise<boolean> {
  const old = notice.before
  try {
    const bosses = (await creators(db)).map((c) => c.email.toLowerCase())
    const to = [...new Set([...bosses, addressIn(old.from), ...(isAddress(old.username) ? [old.username.trim().toLowerCase()] : [])])].filter(isAddress)
    // One message for several addresses, not all of them accounts: in the instance's language (0.9.20)
    const language = instanceLanguageNow()
    const t = tFor(language)
    const mail = noticeMail(notice, new Date(), t, language)
    const { text, html } = composeEmail({
      instanceName: instanceName(), language, heading: mail.heading, paragraphs: mail.paragraphs,
      action: { label: t('Open the Email page'), url: `${config.CLIENT_URL.replace(/\/$/, '')}/admin/email` },
      footnote: t('Sent through the mail server in use before the change, to the Creator and to that server’s Send as address. It carries no password.'),
    })
    const attachments = logoFor(html)
    const transport = transportFor(old, NOTICE_TIMEOUTS)
    const sent = Promise.allSettled(to.map((address) => transport.sendMail({ from: senderOf(old.from), to: address, envelope: envelopeFor(old.from, address), subject: mail.subject, text, html, ...(attachments && { attachments }) })))
    const results = await Promise.race([sent, new Promise<null>((r) => setTimeout(() => r(null), NOTICE_BUDGET))])
    transport.close()
    if (!results) return false
    return to.some((address, i) => bosses.includes(address) && results[i].status === 'fulfilled')
  } catch {
    return false
  }
}

// ------------------------------------------------------------------ in the app

/** The Creator's tabs read GET /api/instance/me again (the count beside Email). */
export function creatorsChanged(fastify: FastifyInstance) {
  creators(fastify.db)
    .then((list) => { for (const c of list) fastify.io.to(userRoom(c.id)).emit(SocketEvents.INSTANCE_ACCESS_CHANGED, {}) })
    .catch((err) => fastify.log.error({ err }, 'telling the Creator about the mail server failed'))
}

/** A notice to every Creator but whoever did it, and their count read again. */
export async function tellCreatorInApp(fastify: FastifyInstance, text: string | ((t: Translate) => string), actorId: string) {
  for (const c of await creators(fastify.db)) if (c.id !== actorId) await notify(fastify, c.id, text, 'mail-server', noticeSubject.instance)
  creatorsChanged(fastify)
}

/** The proposal, or null. One past its 30 days is dropped first: audited by itself, its maker told. */
export async function readProposal(fastify: FastifyInstance) {
  const [row] = await fastify.db.select().from(mailServerProposals).limit(1)
  if (!row) return null
  if (Date.now() - row.proposedAt.getTime() < PROPOSAL_DAYS * DAY) return row
  const [dropped] = await fastify.db.delete(mailServerProposals).where(eq(mailServerProposals.id, row.id)).returning()
  if (dropped) {
    const [proposer] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, row.proposedById)).limit(1)
    await audit(fastify.db, {
      actorId: null, category: 'access', action: 'email.proposal-expired', targetUserId: row.proposedById,
      details: { name: proposer?.name ?? null, host: row.smtpHost, from: row.smtpFrom, days: PROPOSAL_DAYS, auto: true },
    })
    await notify(fastify, row.proposedById, (t) => t('The mail server you proposed ({{host}}) waited {{count}} days without an answer and was dropped. Propose it again if it is still wanted.', { host: row.smtpHost, count: PROPOSAL_DAYS }), 'mail-server', noticeSubject.instance)
    creatorsChanged(fastify)
  }
  return null
}

/** The proposal's settings as the mailer takes them (its sealed password opened), or null when it can't be read. */
export function proposalSmtp(row: Proposal): SmtpConfig | null {
  const password = decryptSecret(row.smtpPassword, SMTP_SECRET)
  if (row.smtpUsername && password === null) return null
  return { host: row.smtpHost, port: row.smtpPort, encryption: row.smtpEncryption as SmtpEncryption, username: row.smtpUsername ?? '', password: password ?? '', from: row.smtpFrom }
}
export const proposalServer = (row: Proposal): Server => ({ host: row.smtpHost, port: row.smtpPort, encryption: row.smtpEncryption, username: row.smtpUsername, from: row.smtpFrom })

/** What the Email page shows of it (never the password). `settings`: the ones in use, to say whether it keeps their password. */
export async function proposalInfo(db: Db, row: Proposal | null, viewer: { id: string; instance: InstanceAccess }, settings?: Settings): Promise<EmailProposalInfo | null> {
  if (!row) return null
  const kept = !!row.smtpPassword && !!settings?.smtpPassword && !!row.smtpUsername
    && (settings.smtpHost ?? '').toLowerCase() === row.smtpHost.toLowerCase() && settings.smtpPort === row.smtpPort
    && (settings.smtpEncryption ?? 'starttls') === row.smtpEncryption && settings.smtpUsername === row.smtpUsername
    && decryptSecret(row.smtpPassword, SMTP_SECRET) === decryptSecret(settings.smtpPassword, SMTP_SECRET)
  const [proposer] = await db.select({ name: user.name, deactivatedAt: user.deactivatedAt }).from(user).where(eq(user.id, row.proposedById)).limit(1)
  const access = await getInstanceAccess(db, row.proposedById)
  return {
    id: row.id, host: row.smtpHost, port: row.smtpPort, encryption: row.smtpEncryption as SmtpEncryption, username: row.smtpUsername, from: row.smtpFrom,
    passwordSet: !!row.smtpPassword,
    passwordKept: kept,
    proposedBy: { id: row.proposedById, name: proposer?.name ?? 'Someone' },
    proposedAt: row.proposedAt.toISOString(),
    expiresAt: new Date(row.proposedAt.getTime() + PROPOSAL_DAYS * DAY).toISOString(),
    mine: row.proposedById === viewer.id,
    canAnswer: viewer.instance.isCreator,
    toldOldServer: row.toldOldServer,
    proposerStillHolds: !!proposer && !proposer.deactivatedAt && hasInstanceAccess(access, InstancePermissions.MANAGE_EMAIL),
  }
}

/** Whether a proposal waits (for the Creator's count): cheap, and drops none. */
export async function proposalWaiting(db: Db) {
  const [row] = await db.select({ at: mailServerProposals.proposedAt }).from(mailServerProposals).where(sql`${mailServerProposals.proposedAt} > now() - make_interval(days => ${PROPOSAL_DAYS})`).limit(1)
  return !!row
}
