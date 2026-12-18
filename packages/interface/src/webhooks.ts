import { z } from 'zod'

/**
 * What an incoming webhook accepts (docs/api/webhooks.md): `content`, chat
 * Markdown up to 4,000 characters, or `text` in its place for tools that
 * speak Slack's shape. Since 0.9.10 it also takes what was sent to a
 * Discord webhook: `username` (said first), `embeds` (written out as
 * text and links) and the rest of Discord's shape, ignored.
 */
const Embed = z.object({
  title: z.string().trim().max(256).optional(),
  description: z.string().trim().max(4096).optional(),
  url: z.string().trim().url().max(2048).optional(),
  author: z.object({ name: z.string().trim().max(256).optional(), url: z.string().trim().url().max(2048).optional() }).optional(),
  fields: z.array(z.object({ name: z.string().trim().max(256), value: z.string().trim().max(1024) })).max(25).optional(),
  image: z.object({ url: z.string().trim().url().max(2048).optional() }).optional(),
  thumbnail: z.object({ url: z.string().trim().url().max(2048).optional() }).optional(),
  footer: z.object({ text: z.string().trim().max(2048).optional() }).optional(),
})
/** @since 0.8.0 */
export const WebhookPostSchema = z.object({
  content: z.string().trim().max(4000).optional(),
  text: z.string().trim().max(4000).optional(),
  username: z.string().trim().max(80).optional(),
  embeds: z.array(Embed).max(10).optional(),
  // Into a forum (0.9.11): the title of the post it starts, as Discord has it. Without one, the first line is the title.
  thread_name: z.string().trim().max(100).optional(),
}).refine((b) => webhookText(b).length > 0, { message: 'Send some content.' }) // i18n-english: the webhook API's answer to a program

/** @since 0.8.0 */
export type WebhookPost = z.infer<typeof WebhookPostSchema>

/**
 * The message a post becomes: `username` in bold first when it's given,
 * then `content` (or `text`), then each embed as its author, its title
 * (linked), description, fields, image and footer. 4,000 characters at
 * most.
 * @since 0.9.10
 */
export function webhookText(b: { content?: string; text?: string; username?: string; embeds?: z.infer<typeof Embed>[] }): string {
  const parts: string[] = []
  if (b.username) parts.push(`**${b.username.replace(/\*/g, '')}**`)
  const content = b.content ?? b.text ?? ''
  if (content) parts.push(content)
  for (const e of b.embeds ?? []) {
    const lines: string[] = []
    if (e.author?.name) lines.push(e.author.url ? `[${e.author.name}](${e.author.url})` : e.author.name)
    if (e.title) lines.push(e.url ? `**[${e.title}](${e.url})**` : `**${e.title}**`)
    else if (e.url) lines.push(e.url)
    if (e.description) lines.push(e.description)
    for (const f of e.fields ?? []) lines.push(`**${f.name}:** ${f.value}`)
    const picture = e.image?.url ?? e.thumbnail?.url
    if (picture) lines.push(picture)
    if (e.footer?.text) lines.push(e.footer.text)
    if (lines.length) parts.push(lines.join('\n'))
  }
  const text = parts.join('\n\n')
  return text.length > 4000 ? `${text.slice(0, 3999)}…` : text
}

/**
 * Outgoing webhooks (0.9.2, docs/api/webhooks.md): Slandr calls your
 * address when something happens in a server. Every call is a POST of one
 * JSON `WebhookEvent`, signed with the webhook's secret.
 * @since 0.9.2
 */
export const WebhookEvents = {
  /** @since 0.9.2 */
  MESSAGE_POSTED: 'message.posted',
  /** @since 0.9.2 */
  MESSAGE_EDITED: 'message.edited',
  /** @since 0.9.2 */
  MESSAGE_DELETED: 'message.deleted',
  /** @since 0.9.2 */
  MEMBER_JOINED: 'member.joined',
  /** @since 0.9.2 */
  MEMBER_LEFT: 'member.left',
  /** @since 0.9.2 */
  CHANNEL_CREATED: 'channel.created',
  /** @since 0.9.2 */
  CHANNEL_UPDATED: 'channel.updated',
  /** @since 0.9.2 */
  CHANNEL_DELETED: 'channel.deleted',
} as const
/** @since 0.9.2 */
export type WebhookEventName = (typeof WebhookEvents)[keyof typeof WebhookEvents]
/** @since 0.9.2 */
export const WEBHOOK_EVENT_NAMES = Object.values(WebhookEvents) as [WebhookEventName, ...WebhookEventName[]]

/**
 * The version of the payload below; a breaking change raises it.
 * @since 0.9.2
 */
export const WEBHOOK_PAYLOAD_VERSION = 1

/**
 * What each event carries in `data`. Ids only where the text isn't the webhook's to send.
 * @since 0.9.2
 */
export interface WebhookEventData {
  'message.posted': { message: { id: string; channelId: string; parentId: string | null; content: string; createdAt: string; author: { id: string; name: string; bot: boolean } } }
  'message.edited': { message: { id: string; channelId: string; content: string; editedAt: string } }
  'message.deleted': { message: { id: string; channelId: string } }
  'member.joined': { member: { id: string; name: string; bot: boolean } }
  'member.left': { member: { id: string } }
  'channel.created': { channel: { id: string; name: string; type: string } }
  'channel.updated': { channel: { id: string; name: string; type: string } }
  'channel.deleted': { channel: { id: string } }
  /** Sent by "Send a test call"; never retried. */
  ping: { message: string }
}

/** @since 0.9.2 */
export interface WebhookEvent<E extends keyof WebhookEventData = keyof WebhookEventData> {
  version: typeof WEBHOOK_PAYLOAD_VERSION
  /** Unique per event: the same id on every retry, so a receiver can drop repeats */
  id: string
  event: E
  createdAt: string
  /** The instance's address, e.g. https://chat.example.com */
  instance: string
  serverId: string
  data: WebhookEventData[E]
}

/**
 * The headers on every call.
 * @since 0.9.2
 */
export const WebhookHeaders = {
  EVENT: 'x-slandr-event',
  DELIVERY: 'x-slandr-delivery',
  /** Unix seconds, when this try was sent */
  TIMESTAMP: 'x-slandr-timestamp',
  /** `v1=<hex>`: HMAC-SHA256 of `<timestamp>.<body>` with the webhook's secret */
  SIGNATURE: 'x-slandr-signature',
} as const

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')

/**
 * The signature header's value for a body sent at `timestamp`. Uses Web Crypto: Node 20+, browsers, workers.
 * @since 0.9.2
 */
export async function signWebhook(secret: string, timestamp: string | number, body: string) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `v1=${hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${body}`)))}`
}

/**
 * Whether a call really came from the instance: the signature matches the
 * raw body, and the timestamp is within `toleranceSeconds` of now (so a
 * recorded call can't be replayed later). Pass the body exactly as received.
 * @since 0.9.2
 */
export async function verifyWebhook(secret: string, headers: { timestamp: string | null | undefined; signature: string | null | undefined }, body: string, toleranceSeconds = 300) {
  const { timestamp, signature } = headers
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return false
  const expected = await signWebhook(secret, timestamp, body)
  if (expected.length !== signature.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return diff === 0
}
