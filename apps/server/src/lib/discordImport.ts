import { ARCHIVE_FORMAT, ARCHIVE_VERSION, EVENT_DESCRIPTION_MAX, EVENT_NAME_MAX, EVENT_PLACE_MAX, FORUM_TAG_COLORS, FORUM_TAGS_MAX, Permissions, SOUND_NAME_MAX, type ArchiveChannel, type ArchiveManifest, type ArchiveMessage, type ArchiveSummary } from '@slandr/shared'
import type { ArchivePreview } from '../db/index.js'
import { checkManifest, type ArchiveSource } from './archiveImport.js'
import {
  discordFile, discordGet, snowflakeDate, DiscordChannelSchema, DiscordEventListSchema, DiscordGuildListSchema, DiscordSoundListSchema, DiscordGuildSchema, DiscordIntegrationListSchema, DiscordWebhookListSchema,
  type DiscordChannel, type DiscordGuild, type DiscordRole,
} from './discord.js'
import { VERSION } from './version.js'
import { z } from 'zod'

/**
 * Moving in from Discord (0.9.10): the owner's own bot reads their Discord
 * server's structure, and it becomes an archive the importer fills a new
 * server from, like an uploaded one. Categories and channels with their
 * topics and permission overwrites, roles in Discord's order with their
 * permissions translated as far as they go, and custom emoji. Since 0.9.11
 * a forum comes as a forum with its tags (since 0.9.18 a media channel as a
 * forum with the Gallery layout), a stage channel as a stage, the soundboard's sounds as sounds, and the scheduled events
 * still to come as events. Messages, forum posts,
 * members, pins, threads, files and bans stay on Discord: the import is the
 * owner's setup, not anyone's words, and each person's roles are granted
 * when they sign in with Discord themselves (lib/discordRoles).
 */

// Discord's channel types, as far as the import knows them
const TEXT = 0, VOICE = 2, CATEGORY = 4, ANNOUNCEMENT = 5, STAGE = 13, FORUM = 15, MEDIA = 16

/** Discord's permission bits that mean something here, and the Slandr bit each becomes. */
const TRANSLATED: [bigint, bigint][] = [
  [1n << 0n, Permissions.CREATE_INVITE], [1n << 1n, Permissions.KICK_MEMBERS], [1n << 2n, Permissions.BAN_MEMBERS], [1n << 3n, Permissions.ADMINISTRATOR],
  [1n << 4n, Permissions.MANAGE_CHANNELS], [1n << 5n, Permissions.MANAGE_SERVER], [1n << 9n, Permissions.VIDEO], [1n << 10n, Permissions.VIEW_CHANNEL],
  [1n << 11n, Permissions.SEND_MESSAGES], [1n << 13n, Permissions.MANAGE_MESSAGES], [1n << 15n, Permissions.ATTACH_FILES], [1n << 16n, Permissions.READ_HISTORY],
  [1n << 17n, Permissions.MENTION_EVERYONE], [1n << 20n, Permissions.CONNECT_VOICE], [1n << 21n, Permissions.SPEAK], [1n << 22n, Permissions.MUTE_MEMBERS],
  [1n << 23n, Permissions.DEAFEN_MEMBERS], [1n << 24n, Permissions.MOVE_MEMBERS], [1n << 26n, Permissions.CHANGE_NICKNAME], [1n << 27n, Permissions.MANAGE_NICKNAMES],
  [1n << 28n, Permissions.MANAGE_ROLES], [1n << 30n, Permissions.MANAGE_EMOJI], [1n << 43n, Permissions.MANAGE_EMOJI], [1n << 49n, Permissions.CREATE_POLLS], [1n << 51n, Permissions.PIN_MESSAGES],
  // 0.9.11: the eight that got a permission of their own here
  [1n << 6n, Permissions.ADD_REACTIONS], [1n << 38n, Permissions.SEND_IN_THREADS], [1n << 34n, Permissions.MANAGE_THREADS], [1n << 40n, Permissions.TIMEOUT_MEMBERS],
  [1n << 32n, Permissions.REQUEST_TO_SPEAK], [1n << 33n, Permissions.MANAGE_EVENTS], [1n << 44n, Permissions.CREATE_EVENTS], [1n << 42n, Permissions.USE_SOUNDBOARD],
]
/**
 * The rest, by Discord's own names, for the report. Left out on purpose:
 * what everyone has here anyway (embeds, outside emoji and stickers, voice
 * activity, starting a thread).
 */
const UNTRANSLATED: Record<string, string> = {
  7: 'View Audit Log', 8: 'Priority Speaker', 12: 'Send TTS Messages', 19: 'View Server Insights', 29: 'Manage Webhooks', 31: 'Use Application Commands',
  36: 'Create Private Threads', 39: 'Use Activities', 41: 'View Creator Monetization Analytics',
  46: 'Send Voice Messages', 48: 'Set Voice Channel Status', 50: 'Use External Apps', 52: 'Bypass Slowmode',
}
/** A Discord permission set as Slandr's bits. Administrator carries everything, as it does there. */
export function translatePermissions(discord: string): bigint {
  const bits = BigInt(discord)
  const out = TRANSLATED.reduce((out, [theirs, ours]) => (bits & theirs ? out | ours : out), 0n)
  // Discord has no permission for running a stage: its stage moderators are the ones who can mute and move people. Here that's Manage stage (0.9.11).
  const moderates = (1n << 22n) | (1n << 24n)
  return (bits & moderates) === moderates ? out | Permissions.MANAGE_STAGE : out
}
/** The Discord permissions in a set that have no equivalent here, by name. */
export function untranslated(discord: string): string[] {
  const bits = BigInt(discord)
  return Object.entries(UNTRANSLATED).filter(([bit]) => bits & (1n << BigInt(bit))).map(([, name]) => name)
}
const hex = (color: number) => (color ? `#${color.toString(16).padStart(6, '0')}` : null)
const EVERYONE = '@everyone'
/**
 * The names Slandr's base role goes by (Members on Roles, @everyone in a mention): a Discord role of its own with one of
 * them would stand beside the base role under the same name, so it comes marked as Discord's, its members and
 * permissions as they were (0.9.19).
 */
const BASE_ROLE_NAMES = new Set(['members', 'everyone', '@everyone'])
const roleName = (name: string) => {
  const trimmed = name.trim().slice(0, 100) || 'role'
  return BASE_ROLE_NAMES.has(trimmed.toLowerCase()) ? `${trimmed.replace(/^@/, '')} (Discord)` : trimmed
}

/** The Discord servers the bot is in. */
export async function botGuilds(token: string) {
  const list = await discordGet(token, '/users/@me/guilds', DiscordGuildListSchema)
  return (list ?? []).map((g) => ({ id: g.id, name: g.name.trim().slice(0, 100) || 'Untitled', icon: g.icon ?? null }))
}

interface Looked { guild: DiscordGuild; channels: DiscordChannel[] }
async function look(token: string, guildId: string): Promise<Looked> {
  const guild = await discordGet(token, `/guilds/${guildId}?with_counts=true`, DiscordGuildSchema)
  const channels = await discordGet(token, `/guilds/${guildId}/channels`, z.array(DiscordChannelSchema).max(2000))
  if (!guild || !channels) throw new Error('unreachable')
  return { guild, channels }
}
const kept = (c: DiscordChannel) => [TEXT, VOICE, CATEGORY, ANNOUNCEMENT, FORUM, MEDIA, STAGE].includes(c.type)
// What the bot may not be allowed to read answers 403 or 404: the import goes on without it.
const soundsOf = async (token: string, guildId: string) => ((await discordGet(token, `/guilds/${guildId}/soundboard-sounds`, DiscordSoundListSchema, { missing: true }))?.items ?? []).filter((s) => s.available)
const eventsOf = async (token: string, guildId: string) => ((await discordGet(token, `/guilds/${guildId}/scheduled-events`, DiscordEventListSchema, { missing: true })) ?? []).filter((e) => e.status === 1 || e.status === 2)

/** What the import would make, for the page that asks the owner to confirm. */
export async function describeGuild(token: string, guildId: string): Promise<ArchivePreview> {
  const { guild, channels } = await look(token, guildId)
  const icon = guild.icon ? `${guild.icon.startsWith('a_') ? 'gif' : 'png'}` : null
  return {
    name: guild.name.trim().slice(0, 100) || 'Untitled', instance: 'Discord', exportedAt: new Date().toISOString(), includesFiles: true,
    channels: channels.filter(kept).length, roles: guild.roles.filter((r) => !r.managed).length, emoji: guild.emojis.filter((e) => e.id && e.available).length,
    messages: 0, files: 0, source: 'discord', sounds: (await soundsOf(token, guildId)).length, events: (await eventsOf(token, guildId)).length,
    discord: {
      guildId: guild.id, members: guild.approximate_member_count ?? null, since: snowflakeDate(guild.id).toISOString(),
      stages: channels.filter((c) => c.type === STAGE).length, forums: channels.filter((c) => c.type === FORUM || c.type === MEDIA).length,
      // Media channels come as galleries (0.9.18)
      media: channels.filter((c) => c.type === MEDIA).length, mediaNames: channels.filter((c) => c.type === MEDIA).map((c) => (c.name ?? 'channel').slice(0, 100)).slice(0, 8),
      icon: icon ? `/icons/${guild.id}/${guild.icon}.${icon}` : null,
    },
  }
}

/**
 * The Discord server as an archive source: its manifest built from what the
 * bot reads, its files fetched from Discord's CDN as the importer asks for
 * them, and no messages. The ids in the manifest are Discord's own, which
 * the importer keeps on what it makes (`external`).
 */
export async function openDiscordSource(token: string, guildId: string): Promise<ArchiveSource> {
  const { guild, channels } = await look(token, guildId)
  const notes: { what: string; why: string; changed?: boolean }[] = []
  const note = (what: string, why: string) => notes.push({ what, why })
  // What came along as something else (0.9.18): its own short list in the report
  const changed = (what: string, why: string) => notes.push({ what, why, changed: true })

  // ---------------------------------------------------------------- roles: Discord's order, bottom first; @everyone is the guild's own id
  const missing = new Set<string>()
  const roles = guild.roles.filter((r) => !r.managed || r.id === guild.id).sort((a, b) => a.position - b.position).map((r: DiscordRole, i) => {
    for (const name of untranslated(r.permissions)) missing.add(name)
    return {
      id: r.id, name: r.id === guild.id ? EVERYONE : roleName(r.name), everyone: r.id === guild.id,
      permissions: translatePermissions(r.permissions).toString(), color: hex(r.color), position: i, pickable: false, mentionable: r.mentionable, members: [],
    }
  })
  if (!roles.some((r) => r.everyone)) roles.unshift({ id: guild.id, name: EVERYONE, everyone: true, permissions: '0', color: null, position: 0, pickable: false, mentionable: false, members: [] })
  const managed = guild.roles.filter((r) => r.managed && r.id !== guild.id)
  if (managed.length) note(`${managed.length} ${managed.length === 1 ? 'role' : 'roles'} that belonged to bots or integrations (${managed.map((r) => r.name).slice(0, 6).join(', ')}${managed.length > 6 ? '…' : ''})`, 'Discord manages those itself; they have no place here.')
  if (missing.size) note(`${missing.size} ${missing.size === 1 ? 'permission has' : 'permissions have'} no equivalent here: ${[...missing].join(', ')}`, 'Roles came over without them. Everything else translated.')

  // ---------------------------------------------------------------- channels: what Slandr has, and what it doesn't yet
  const roleIds = new Set(roles.map((r) => r.id))
  const forums = channels.filter((c) => c.type === FORUM || c.type === MEDIA)
  const announcements = channels.filter((c) => c.type === ANNOUNCEMENT)
  let personal = 0
  const out: ArchiveChannel[] = channels.filter(kept).map((c) => {
    const everyoneDeny = c.permission_overwrites.find((o) => o.id === guild.id)
    const overrides = c.permission_overwrites.flatMap((o) => {
      if (o.type === 1) { personal++; return [] }
      if (!roleIds.has(o.id)) return []
      return [{ kind: 'role' as const, subject: o.id, allow: translatePermissions(o.allow).toString(), deny: translatePermissions(o.deny).toString() }]
    })
    const type = c.type === VOICE ? 'voice' : c.type === CATEGORY ? 'category' : c.type === STAGE ? 'stage' : c.type === FORUM || c.type === MEDIA ? 'forum' : 'text'
    // A forum's tags (0.9.11): Discord's names, with the emoji in front when it's a plain one; the colors are Slandr's, in turn
    const tags = (c.available_tags ?? []).slice(0, FORUM_TAGS_MAX).flatMap((t, i) => {
      const name = `${t.emoji_name && !t.emoji_id ? `${t.emoji_name} ` : ''}${t.name.trim()}`.trim().slice(0, 24)
      return name ? [{ id: t.id, name, color: FORUM_TAG_COLORS[i % FORUM_TAG_COLORS.length], moderated: t.moderated }] : []
    })
    return {
      id: c.id, name: (c.name ?? '').trim().slice(0, 100) || (type === 'category' ? 'Category' : 'channel'), type, topic: c.topic?.trim().slice(0, 1024) || null,
      position: c.position ?? 0, parentId: c.type === CATEGORY ? null : c.parent_id ?? null, permissionsSynced: !c.permission_overwrites.length,
      isPrivate: !!everyoneDeny && !!(BigInt(everyoneDeny.deny) & (1n << 10n)),
      memberLimit: c.type === VOICE && c.user_limit ? Math.min(99, Math.max(1, c.user_limit)) : null,
      slowModeSeconds: c.type === VOICE || c.type === CATEGORY || c.type === STAGE ? 0 : Math.min(21_600, Math.max(0, c.rate_limit_per_user ?? 0)),
      overrides, moderators: [], messages: null,
      // What it asks of a post and how its list starts out; its guidelines are its topic
      // A media channel (type 16) is a gallery here (0.9.18): a forum with the Gallery layout
      ...(type === 'forum' && { forum: { requireTag: !!((c.flags ?? 0) & (1 << 4)) && tags.length > 0, sort: c.default_sort_order === 1 ? 'newest' as const : 'activity' as const, tags, layout: c.type === MEDIA ? 'gallery' as const : 'list' as const } }),
    }
  })
  const names = (list: DiscordChannel[]) => list.map((c) => `#${c.name ?? 'channel'}`).slice(0, 8).join(', ') + (list.length > 8 ? '…' : '')
  const media = forums.filter((c) => c.type === MEDIA)
  if (media.length) changed(`${names(media)} (${media.length === 1 ? 'a media channel' : 'media channels'})`, `${media.length === 1 ? 'A gallery here: a forum' : 'Galleries here: forums'} with the Gallery layout, ${media.length === 1 ? 'its' : 'their'} tags kept. Each post needs a picture, as on Discord.`)
  const tagless = forums.filter((c) => (c.available_tags?.length ?? 0) > FORUM_TAGS_MAX)
  if (tagless.length) note(`Tags past the first ${FORUM_TAGS_MAX} in ${names(tagless)}`, `A forum here has ${FORUM_TAGS_MAX} tags at most.`)
  if (announcements.length) changed(`${names(announcements)} (${announcements.length === 1 ? 'an announcement channel' : 'announcement channels'})`, `${announcements.length === 1 ? 'A text channel' : 'Text channels'} here; nothing follows or is followed.`)
  if (channels.some((c) => c.nsfw)) note('Age-restricted channels', 'Slandr has no age restriction on a channel yet; they came over as ordinary channels. Make them private if that matters.')
  if (personal) note(`${personal} ${personal === 1 ? 'permission set' : 'permissions set'} for particular people`, 'People aren’t moved. Set them again as members arrive.')

  // ---------------------------------------------------------------- emoji, and the icon: fetched from Discord's CDN when the importer asks
  const emoji = guild.emojis.filter((e): e is typeof e & { id: string } => !!e.id && e.available).map((e) => ({ id: e.id, name: (e.name ?? 'emoji').slice(0, 40), animated: e.animated, file: `emoji/${e.id}` }))
  const files = new Map<string, string>()
  for (const e of emoji) files.set(e.file, `/emojis/${e.id}.${e.animated ? 'gif' : 'png'}?size=128`)
  const iconExt = guild.icon ? (guild.icon.startsWith('a_') ? 'gif' : 'png') : null
  if (guild.icon) files.set('icon.webp', `/icons/${guild.id}/${guild.icon}.${iconExt}?size=512`)

  // ---------------------------------------------------------------- bots and webhooks, where the bot may look, so the owner knows what to set up again
  const webhooks = await discordGet(token, `/guilds/${guildId}/webhooks`, DiscordWebhookListSchema, { missing: true })
  const integrations = await discordGet(token, `/guilds/${guildId}/integrations`, DiscordIntegrationListSchema, { missing: true })
  const bots = (integrations ?? []).filter((i) => i.type === 'discord' || i.application).map((i) => i.application?.name || i.name || '').filter(Boolean)
  const hooks = (webhooks ?? []).map((w) => w.name || '').filter(Boolean)
  if (webhooks === null && integrations === null) note('Bots and webhooks', 'They’re made again here, by hand. The bot couldn’t list the ones you had (that takes Manage Webhooks and Manage Server on Discord).')
  else if (bots.length || hooks.length) note(`Bots and webhooks to set up again${bots.length ? `: ${bots.slice(0, 8).join(', ')}` : ''}${hooks.length ? `${bots.length ? ';' : ':'} webhooks ${hooks.slice(0, 8).join(', ')}` : ''}`, 'Their secrets are Discord’s. Make them again here.')
  note('Who held each role', 'Granted to each person when they sign in with Discord, from their own membership there.')
  note(`Messages, ${forums.length ? 'forum posts, ' : ''}pins, threads, files and bans`, 'They stay on Discord: the import brings your setup, not what people wrote.')

  // ---------------------------------------------------------------- the soundboard and the events to come (0.9.11), where the bot may read them
  const sounds = (await soundsOf(token, guildId)).map((s) => ({ id: s.sound_id, name: s.name.trim().slice(0, SOUND_NAME_MAX) || 'Sound', file: `sounds/${s.sound_id}` }))
  for (const s of sounds) files.set(s.file, `/soundboard-sounds/${s.id}`)
  const coming = await eventsOf(token, guildId)
  const events = coming.map((e) => ({
    name: e.name.trim().slice(0, EVENT_NAME_MAX) || 'Event', description: (e.description ?? '').trim().slice(0, EVENT_DESCRIPTION_MAX),
    startsAt: new Date(e.scheduled_start_time).toISOString(), endsAt: e.scheduled_end_time ? new Date(e.scheduled_end_time).toISOString() : null,
    kind: e.entity_type === 1 ? 'stage' as const : e.entity_type === 2 ? 'voice' as const : 'place' as const,
    channel: e.entity_type === 3 ? null : e.channel_id ?? null, place: e.entity_type === 3 ? e.entity_metadata?.location?.trim().slice(0, EVENT_PLACE_MAX) || null : null,
  }))
  const repeating = coming.filter((e) => e.recurrence_rule).length
  if (repeating) note(`${repeating} repeating ${repeating === 1 ? 'event' : 'events'}`, 'An event here is one date. Each came over as its next one: Duplicate makes the one after.')
  if (coming.length) note('Who was Interested in each event', 'People aren’t moved. They mark it again here.')

  const manifest: ArchiveManifest = checkManifest({
    format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, exportedAt: new Date().toISOString(), instance: 'Discord', slandr: VERSION, includesFiles: true,
    server: {
      name: guild.name.trim().slice(0, 100) || 'Untitled', description: guild.description?.trim().slice(0, 500) || null,
      icon: { file: guild.icon ? 'icon.webp' : null, color: null, label: null, style: guild.icon ? 'image' : null },
      welcome: '', rules: '', rulesRequired: false, onboardingEnabled: false, pickQuestion: '', startChannels: [],
      requireVerifiedEmail: false, newMemberWaitMinutes: 0, newMemberNeedsEmail: false, spamLimits: true,
    },
    people: [], roles, channels: out, emoji, gifs: [], sounds, events,
  })
  const summary: ArchiveSummary = { channels: out.length, roles: roles.length, emoji: emoji.length, messages: 0, files: 0, bytes: 0 }
  return {
    manifest, summary, notes, external: { kind: 'discord', guildId: guild.id },
    async *messages(_channel: ArchiveChannel): AsyncIterable<ArchiveMessage> { /* nothing comes from Discord */ },
    file: (path, max) => { const at = files.get(path); return at ? discordFile(token, at, max) : Promise.resolve(null) },
    close: async () => undefined,
  }
}
