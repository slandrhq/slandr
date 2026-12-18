import nodemailer, { type Transporter } from 'nodemailer'
import type { FastifyBaseLogger } from 'fastify'
import { inEnglish, reasonInSentence, tk, type SmtpEncryption, type Translate } from '@slandr/shared'
import type { getDb } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { decryptSecret } from './secrets.js'
import { EMAIL_LOGO } from './emailLogo.js'
import { errForLog, mailFailure } from './errorLog.js'
import { tFor, wordsLanguage } from './i18n.js'

type Db = ReturnType<typeof getDb>

export const SMTP_SECRET = 'smtp-password'

export interface SmtpConfig {
  host: string
  port: number
  encryption: SmtpEncryption
  username: string
  password: string
  from: string
}

/**
 * A nodemailer transport for these settings. STARTTLS must upgrade (no
 * silent fallback to plain text); TLS connects encrypted from the start;
 * "none" is for a relay on your own network.
 */
export function transportFor(smtp: SmtpConfig, timeouts?: { connection: number; greeting: number; socket: number }): Transporter {
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.encryption === 'tls',
    requireTLS: smtp.encryption === 'starttls',
    ignoreTLS: smtp.encryption === 'none',
    auth: smtp.username ? { user: smtp.username, pass: smtp.password } : undefined,
    // Shorter for a notice through a server that may be the reason it is being replaced (0.9.13)
    connectionTimeout: timeouts?.connection ?? 10_000,
    greetingTimeout: timeouts?.greeting ?? 10_000,
    socketTimeout: timeouts?.socket ?? 20_000,
  })
}

/** What a failed check left as it was (0.9.20: a whole sentence of its own, in the asker's language) */
export const NOTHING_SAVED = tk('Nothing was saved.')
/**
 * Why a connection check failed, in words for the Email page (6.5), in the asker's language (`t`, 0.9.20): its sentences
 * side by side, with what was left as it was (`after`: Nothing was saved, by default) after the first.
 */
export function describeSmtpError(err: unknown, host: string, port: number, t: Translate = inEnglish, after: string | null = NOTHING_SAVED) {
  const e = err as { code?: string; responseCode?: number; message?: string }
  const said = (why: string, tip?: string) => [why, after && t(after), tip].filter(Boolean).join(' ')
  if (e.code === 'EAUTH' || e.responseCode === 535 || e.responseCode === 534) {
    return said(t('{{host}} rejected the username or password.', { host }), t('Some providers need an app password instead of your usual one.'))
  }
  if (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET') {
    return said(t('Couldn\'t reach {{host}} on port {{port}}. Check the server, the port and the encryption.', { host, port }))
  }
  // (the mail server's own words, as it said them)
  return said(t('The mail server said no: {{reason}}.', { reason: reasonInSentence(e.message) || t('unknown error') }))
}

/** The saved settings, if email is turned on and they can be read. */
export async function currentSmtp(db: Db): Promise<SmtpConfig | null> {
  const s = await getInstanceSettings(db)
  if (!s.emailEnabled || !s.smtpHost || !s.smtpPort || !s.smtpFrom) return null
  const password = decryptSecret(s.smtpPassword, SMTP_SECRET)
  if (s.smtpUsername && password === null) return null
  return {
    host: s.smtpHost,
    port: s.smtpPort,
    encryption: (s.smtpEncryption as SmtpEncryption) ?? 'starttls',
    username: s.smtpUsername ?? '',
    password: password ?? '',
    from: s.smtpFrom,
  }
}

export class EmailOffError extends Error {
  constructor() {
    super('Outgoing email is not set up') // i18n-english: a log's words or an internal error's
  }
}

export interface Email {
  to: string
  subject: string
  text: string
  html: string
}

/** The address inside "Name <address>", or the address itself, lower-cased. */
export const addressIn = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase()

/**
 * The envelope of a mail sent as `from` (0.9.13): its sender is the Send as address and nothing else, set here rather
 * than left to the transport, so where bounces and replies go never follows any other field. Handed over as an address,
 * not as text: the transport would read text again as a list (where `a(b)@x.y` is a comment and the address `@x.y`).
 */
export const envelopeFor = (from: string, to: string) => ({ from: { name: '', address: addressIn(from) }, to })

/**
 * The sender as the transport takes it (0.9.13): a name and an address made here, so nothing in the name is ever read as
 * part of the address, a comment or a group (the settings' schema refuses those characters too).
 */
export const senderOf = (from: string) => {
  const name = from.includes('<') ? from.slice(0, from.indexOf('<')).trim() : ''
  return { name, address: addressIn(from) }
}

/** Send one email with the instance's settings; throws EmailOffError if email is off. */
export async function sendEmail(db: Db, email: Email) {
  const smtp = await currentSmtp(db)
  if (!smtp) throw new EmailOffError()
  const attachments = logoFor(email.html)
  await transportFor(smtp).sendMail({ ...email, from: senderOf(smtp.from), envelope: envelopeFor(smtp.from, email.to), ...(attachments && { attachments }) })
}

// The app's log, for the link mails Better Auth's hooks send with none at hand: set at start (app.ts)
let log: FastifyBaseLogger | null = null
export function bindMailer(fastify: { log: FastifyBaseLogger }) { log = fastify.log }

/**
 * Whether a send that failed may work a moment later: no connection, no greeting in time (a slow name lookup was
 * enough, 2026-10-13), a line dropped, or the mail server saying "try again" (a 4xx). Not a refused login, a refused
 * address, or email off.
 */
export function worthRetrying(err: unknown) {
  if (err instanceof EmailOffError) return false
  const e = err as { code?: string; responseCode?: number }
  if (e.responseCode && e.responseCode >= 400 && e.responseCode < 500) return true
  return ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET'].includes(e.code ?? '')
}

// How long a link mail waits before each try again: a couple of tries, well inside the hour its link works
const RETRY_AFTER_MS = [2_000, 8_000]

/**
 * A mail with a link (confirm an address, reset a password, a change of address; 0.9.18): its caller sends it in the
 * background, so this tries again (2 s, then 8 s later) when the failure may pass, and says what happened in the app's
 * log: a warning for each try that failed, an error when it gave up (Instance admin → Recent errors), never the
 * address. True when it went.
 */
export async function sendLinkEmail(db: Db, email: Email, what: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await sendEmail(db, email)
      if (attempt) log?.info({ what, attempts: attempt + 1 }, 'A link mail went on a later try') // i18n-english: a log's words or an internal error's
      return true
    } catch (err) {
      if (err instanceof EmailOffError) {
        log?.info({ what }, 'A link mail wasn’t sent: outgoing email is off') // i18n-english: a log's words or an internal error's
        return false
      }
      const wait = worthRetrying(err) ? RETRY_AFTER_MS[attempt] : undefined
      // Only what kind of failure it was: the transport's error carries the mail server's answer, the rejected
      // recipients and the command it was on, any of which can hold the address
      const why = { what, ...mailFailure(err) }
      if (wait === undefined) {
        if (log) log.error({ ...why, attempts: attempt + 1 }, 'Could not send a link mail')
        else console.error('Could not send a link mail:', why)
        return false
      }
      log?.warn({ ...why, attempt: attempt + 1, againInMs: wait }, 'A link mail failed; trying it again') // i18n-english: a log's words or an internal error's
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

/**
 * A mail that couldn't be sent, in the server's log (0.10.0, F7, S99): only its kind (mailFailure: the transport's
 * error holds the mail server's answer, the refused recipients and the command, any of which can hold the address); an
 * error that isn't the transport's (composing it, the database) cleaned as every logged error is.
 */
export function logMailFailure(message: string, err: unknown) {
  const kind = mailFailure(err)
  const said = Object.keys(kind).length ? kind : { err: errForLog(err) }
  if (log) log.error(said, message)
  else console.error(`${message}:`, said)
}

/** The logo goes with the email (0.7.0), when the email shows it. */
export function logoFor(html: string) {
  return html.includes(`cid:${EMAIL_LOGO.cid}`)
    ? [{ filename: 'slandr.png', content: Buffer.from(EMAIL_LOGO.base64, 'base64'), contentType: 'image/png', cid: EMAIL_LOGO.cid }]
    : undefined
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/**
 * A plain email in the app's look, as text and HTML: a heading, a few
 * paragraphs, maybe one button, and a quiet footnote.
 */
export function composeEmail({ instanceName, language, heading, paragraphs, action, footnote }: {
  instanceName: string
  /** The recipient's language (0.9.20): its words are given in it, and the HTML says the language they're in (lang); English when left out */
  language?: string
  heading: string
  paragraphs: string[]
  action?: { label: string; url: string }
  footnote?: string
}): Pick<Email, 'text' | 'html'> {
  const t = tFor(language)
  const text = [
    heading,
    '',
    ...paragraphs.flatMap((p) => [p, '']),
    // (the button as a line: its label and address, as the language writes the colon)
    ...(action ? [t('{{label}}: {{url}}', { label: action.label, url: action.url }), ''] : []),
    ...(footnote ? [footnote, ''] : []),
    `— ${instanceName}`,
  ].join('\n')

  const html = `<!doctype html><html lang="${escape(wordsLanguage(language))}"><body style="margin:0;background:#f6f3ec;font-family:'Public Sans',Arial,sans-serif;color:#23211d">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
<div style="background:#fffdf8;border:1px solid #e0d9ca;border-radius:16px;padding:28px">
<div style="margin-bottom:18px"><img src="cid:${EMAIL_LOGO.cid}" width="${EMAIL_LOGO.width}" height="${EMAIL_LOGO.height}" alt="Slandr" style="display:block;border:0;outline:none"><div style="font-size:13px;color:#605a4e;margin-top:4px">${escape(instanceName)}</div></div>
<h1 style="font-family:Georgia,serif;font-size:24px;margin:0 0 16px">${escape(heading)}</h1>
${paragraphs.map((p) => `<p style="font-size:15px;line-height:1.5;margin:0 0 14px">${escape(p)}</p>`).join('\n')}
${action ? `<p style="margin:22px 0"><a href="${escape(action.url)}" style="display:inline-block;background:#7b1b4e;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px">${escape(action.label)}</a></p>
<p style="font-size:12px;color:#605a4e;word-break:break-all">${escape(t('Or open: {{url}}', { url: action.url }))}</p>` : ''}
${footnote ? `<p style="font-size:13px;color:#605a4e;margin:18px 0 0">${escape(footnote)}</p>` : ''}
</div></div></body></html>`
  return { text, html }
}
