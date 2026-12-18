import { z } from 'zod'
import { tk } from '../i18n/index.js'

export const SmtpEncryptions = ['starttls', 'tls', 'none'] as const
export type SmtpEncryption = (typeof SmtpEncryptions)[number]

// What is typed into these settings is written into the Creator's notices and into each mail's From (0.9.13): no control
// character (C0 or C1), no line or paragraph separator, and no direction mark, override or isolate, anywhere.
const ODD = String.raw`\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069`
// Nor, in Send as, anything that can't be seen or that looks like what a mail program reads (0.9.13): zero-width and
// joining characters, the byte order mark, a soft hyphen, the tag characters, spaces that aren't a plain space, and the
// fullwidth and small forms of `@ < > : ;`. A name changed by someone who isn't the Creator is saved at once.
const UNSEEN = String.raw`\u00a0\u00ad\u1680\u180e\u2000-\u200d\u202f\u205f\u2060-\u2064\u3000\ufeff\ufe54\ufe55\ufe64\ufe65\ufe6b\uff1a\uff1b\uff1c\uff1e\uff20\u{e0000}-\u{e007f}`
// "Slandr <no-reply@example.com>" or "no-reply@example.com": exactly ONE address. The name holds nothing a mail program
// reads as more than a name: no address or the start of another (`@ , " < >`), no comment, group or escape (`( ) : ; \`),
// no encoded word (`=?`). The address is read one way only (0.9.13): no comment, group or literal (`( ) : [ ]`) and no
// empty part (`..`), so the mail's From and its envelope sender are always the address saved and shown.
const PART = String.raw`[^\s@<>,";\\()\[\]:${ODD}${UNSEEN}]+`
const ADDRESS = String.raw`(?![^>]*\.\.)${PART}@${PART}\.${PART}`
const NAME = String.raw`(?![^<]*=\?)[^<>@,"()\\:;${ODD}${UNSEEN}]{1,100}`
const FROM = new RegExp(String.raw`^(?:${NAME}<${ADDRESS}>|${ADDRESS})$`, 'u')
const PLAIN = new RegExp(String.raw`^[^${ODD}]*$`)

/** The Email settings form (6.5). An empty password keeps the saved one. */
export const EmailSettingsSchema = z.object({
  host: z.string().trim().min(1, tk('The mail server is required')).max(255).regex(new RegExp(String.raw`^[^\s/:${ODD}]+$`), tk('Just the host name, like smtp.example.com')),
  port: z.number().int().min(1).max(65535),
  encryption: z.enum(SmtpEncryptions),
  username: z.string().trim().max(255).regex(PLAIN, tk('No line breaks or control characters')).optional().default(''),
  password: z.string().max(255).optional().default(''),
  from: z.string().trim().regex(FROM, tk('Use an address, or Name <address>')),
})

export type EmailSettingsInput = z.infer<typeof EmailSettingsSchema>

/** What the Email page shows: never the password, only whether one is saved. */
export interface EmailSettingsInfo {
  host: string | null
  port: number | null
  encryption: SmtpEncryption | null
  username: string | null
  from: string | null
  passwordSet: boolean
  enabled: boolean
  lastTestAt: string | null
}

/**
 * A mail server waiting for the Creator (0.9.13): someone who isn't the
 * Creator chose a new server, port, encryption, username or password, and
 * nothing sends through it until the Creator approves. Never the password.
 */
export interface EmailProposalInfo {
  id: string
  host: string
  port: number
  encryption: SmtpEncryption
  username: string | null
  from: string
  passwordSet: boolean
  /** It signs in with the password saved now (a new Send as address alone, on the same server and login) */
  passwordKept: boolean
  proposedBy: { id: string; name: string }
  proposedAt: string
  /** When it is dropped if nobody answers (30 days) */
  expiresAt: string
  /** You proposed it (you may withdraw it) */
  mine: boolean
  /** You are the Creator (you may approve or refuse it) */
  canAnswer: boolean
  /** The notice went out through the server in use when it was proposed */
  toldOldServer: boolean
  /** Whoever proposed it still holds Manage email */
  proposerStillHolds: boolean
}

/** Which server a test email goes through: the one in use, or the one waiting (0.9.13). */
export const EmailTestSchema = z.object({ which: z.enum(['current', 'proposed']).optional().default('current') })
