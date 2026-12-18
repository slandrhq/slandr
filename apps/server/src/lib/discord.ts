import { z } from 'zod'
import { config } from '../config.js'
import { VERSION } from './version.js'
import { tk, FILLED_IN_LATER } from '@slandr/shared'
import { Refusal } from './i18n.js'

/**
 * Discord's REST API with a bot token (0.9.10): only what moving in reads.
 * Everything Discord answers is checked against a schema before it's used,
 * and its rate limits are kept to (a 429 says how long to wait).
 */
const LIVE = { api: 'https://discord.com/api/v10', cdn: 'https://cdn.discordapp.com' }

/** Where to call. Outside production a token `test:<port>:…` means a stand-in on this machine. */
export function discordEndpoints(token: string) {
  const m = config.DISCORD_TEST_ENDPOINTS === 'on' ? /^test:(\d{2,5}):/.exec(token) : null
  return m ? { api: `http://localhost:${m[1]}/api`, cdn: `http://localhost:${m[1]}/cdn` } : LIVE
}

/** What Discord said no to, in words for the person. */
/** Discord's refusal (0.9.20: a Refusal, said in the importer's words where it's sent) */
export class DiscordError extends Refusal {
  constructor(phrase: string, readonly status: number, values: Record<string, unknown> = {}) { super(phrase, values) }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// A bot's token, or (`bearer`) a person's own, from their sign-in with Discord
const HEADERS = (token: string, bearer = false) => ({ authorization: `${bearer ? 'Bearer' : 'Bot'} ${token}`, 'user-agent': `DiscordBot (https://slandr.dev, ${VERSION})`, accept: 'application/json' }) // i18n-english: the User-Agent Discord asks for

/**
 * GET one of Discord's resources. A 429 is waited out and tried again (five
 * times at most); 401 and 403 become a DiscordError the import page shows.
 * `missing` makes a 403 or 404 answer null instead (a list the bot may not see).
 */
export async function discordGet<T>(token: string, path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, { missing = false, bearer = false } = {}): Promise<T | null> {
  const { api } = discordEndpoints(token)
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(`${api}${path}`, { headers: HEADERS(token, bearer), signal: AbortSignal.timeout(20_000), redirect: 'error' })
    } catch {
      throw new DiscordError(tk('Discord couldn’t be reached from this instance. Try again in a moment.'), 0)
    }
    if (res.status === 429 && attempt < 5) {
      const body = await res.json().catch(() => null) as { retry_after?: number } | null
      await sleep(Math.min(30, Math.max(0.5, Number(body?.retry_after ?? res.headers.get('retry-after') ?? 1))) * 1000)
      continue
    }
    if (res.status === 401) throw new DiscordError(bearer ? tk('Discord doesn’t accept your sign-in any more. Connect Discord again.') : tk('Discord doesn’t accept that bot token. Copy it again from the application’s Bot page; a reset token replaces the old one.'), 401)
    if ((res.status === 403 || res.status === 404) && missing) { await res.arrayBuffer().catch(() => undefined); return null }
    if (res.status === 403) throw new DiscordError(tk('The bot isn’t allowed to see that. Add it to the Discord server with permission to view channels.'), 403)
    if (res.status === 404) throw new DiscordError(tk('Discord has no such server for this bot. Add the bot to it, then try again.'), 404)
    if (!res.ok) throw new DiscordError(tk('Discord answered {{status}}. Try again in a moment.', FILLED_IN_LATER), res.status, { status: res.status })
    const json = await res.json().catch(() => null)
    const parsed = schema.safeParse(json)
    if (!parsed.success) throw new DiscordError(tk('Discord answered in a way this version of Slandr doesn’t read. An update may be needed.'), res.status)
    // Near the route's limit: let the bucket refill before the next call, rather than earn a 429.
    if (res.headers.get('x-ratelimit-remaining') === '0') await sleep(Math.min(10, Number(res.headers.get('x-ratelimit-reset-after') ?? 1)) * 1000)
    return parsed.data
  }
}

/** A file from Discord's CDN, up to `max` bytes; null when it isn't there, 'too-large' past the limit. */
export async function discordFile(token: string, path: string, max: number): Promise<Buffer | null | 'too-large'> {
  const { cdn } = discordEndpoints(token)
  let res: Response
  try {
    res = await fetch(`${cdn}${path}`, { signal: AbortSignal.timeout(30_000), redirect: 'error' })
  } catch {
    return null
  }
  if (!res.ok || !res.body) { await res.arrayBuffer().catch(() => undefined); return null }
  if (Number(res.headers.get('content-length') ?? 0) > max) { await res.body.cancel().catch(() => undefined); return 'too-large' }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > max) { await res.body.cancel().catch(() => undefined); return 'too-large' }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

// ------------------------------------------------------------------ what Discord answers with, as far as it's read
export const snowflake = z.string().regex(/^\d{1,25}$/)
/** When a snowflake was made: Discord's epoch is 2015-01-01. */
export const snowflakeDate = (id: string) => new Date(Number(BigInt(id) >> 22n) + 1_420_070_400_000)

// (Every list from Discord has a length its own limits never reach, 0.10.0: an answer past it is refused as malformed
// rather than read issue by issue. Discord's: 200 servers a person, 250 roles and 250 emoji a server, 500 channels.)
export const DiscordGuildListSchema = z.array(z.object({ id: snowflake, name: z.string().max(200), icon: z.string().max(100).nullable().optional() }).passthrough()).max(1000)
export const DiscordRoleSchema = z.object({
  id: snowflake, name: z.string().max(200), color: z.number().int().min(0).max(0xffffff).default(0), position: z.number().int().default(0),
  permissions: z.string().regex(/^\d{1,30}$/).default('0'), managed: z.boolean().default(false), mentionable: z.boolean().default(false),
}).passthrough()
export const DiscordEmojiSchema = z.object({
  id: snowflake.nullable(), name: z.string().max(100).nullable(), animated: z.boolean().default(false), available: z.boolean().default(true), managed: z.boolean().default(false),
}).passthrough()
export const DiscordGuildSchema = z.object({
  id: snowflake, name: z.string().max(200), icon: z.string().max(100).nullable().optional(), description: z.string().max(2000).nullable().optional(),
  approximate_member_count: z.number().int().optional(), roles: z.array(DiscordRoleSchema).max(1000).default([]), emojis: z.array(DiscordEmojiSchema).max(2000).default([]),
}).passthrough()
export const DiscordChannelSchema = z.object({
  id: snowflake, type: z.number().int(), name: z.string().max(200).nullable().optional(), topic: z.string().max(4096).nullable().optional(),
  position: z.number().int().optional(), parent_id: snowflake.nullable().optional(), nsfw: z.boolean().optional(),
  rate_limit_per_user: z.number().int().optional(), user_limit: z.number().int().optional(),
  // A forum or media channel (0.9.11): its tags, how its list is ordered (0: latest activity, 1: creation date), and its flags (1 << 4: a post needs a tag)
  available_tags: z.array(z.object({ id: snowflake, name: z.string().max(100).default(''), moderated: z.boolean().default(false), emoji_id: snowflake.nullable().optional(), emoji_name: z.string().max(100).nullable().optional() }).passthrough()).max(100).optional(),
  default_sort_order: z.number().int().nullable().optional(), flags: z.number().int().optional(),
  permission_overwrites: z.array(z.object({ id: snowflake, type: z.number().int(), allow: z.string().regex(/^\d{1,30}$/).default('0'), deny: z.string().regex(/^\d{1,30}$/).default('0') }).passthrough()).max(5000).default([]),
}).passthrough()
/** GET /guilds/:id/soundboard-sounds (0.9.11): `{ items }`; each sound's file is on the CDN at /soundboard-sounds/<sound_id>, MP3 or Ogg, 512 KB and 5.2 seconds at most */
export const DiscordSoundListSchema = z.object({ items: z.array(z.object({ sound_id: snowflake, name: z.string().max(200).default(''), available: z.boolean().default(true) }).passthrough()).max(1000).default([]) }).passthrough()
/** GET /guilds/:id/scheduled-events (0.9.11). status 1: scheduled, 2: active; entity_type 1: a stage, 2: a voice channel, 3: somewhere else (entity_metadata.location) */
export const DiscordEventListSchema = z.array(z.object({
  id: snowflake, name: z.string().max(200).default(''), description: z.string().max(4000).nullable().optional(),
  scheduled_start_time: z.string().max(40), scheduled_end_time: z.string().max(40).nullable().optional(),
  status: z.number().int(), entity_type: z.number().int(), channel_id: snowflake.nullable().optional(),
  entity_metadata: z.object({ location: z.string().max(400).nullable().optional() }).passthrough().nullable().optional(),
  recurrence_rule: z.unknown().optional(),
}).passthrough()).max(1000)
export const DiscordWebhookListSchema = z.array(z.object({ name: z.string().max(200).nullable().optional() }).passthrough()).max(10_000)
export const DiscordIntegrationListSchema = z.array(z.object({ name: z.string().max(200).optional(), type: z.string().max(40).optional(), application: z.object({ name: z.string().max(200).optional() }).passthrough().nullable().optional() }).passthrough()).max(1000)
export type DiscordGuild = z.infer<typeof DiscordGuildSchema>
export type DiscordChannel = z.infer<typeof DiscordChannelSchema>
export type DiscordRole = z.infer<typeof DiscordRoleSchema>
