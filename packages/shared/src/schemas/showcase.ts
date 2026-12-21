import { z } from 'zod'
import { BioSchema, UserNameSchema } from './user.js'
import { ChannelNameSchema, FORUM_TAG_COLORS, POST_TITLE_MAX } from './channel.js'
import { POLL_ANSWER_MAX, POLL_QUESTION_MAX } from './polls.js'
import { EVENT_DESCRIPTION_MAX, EVENT_NAME_MAX, EVENT_PLACE_MAX } from './events.js'
import { ServerIconColors } from './server.js'

/**
 * A showcase seed (0.9.19): everything a demo server is built from, in one JSON file beside its pictures, which
 * `deploy/slandr showcase` (apps/server/src/scripts/showcase.ts) builds through the API, and slandr.dev's in-browser
 * demo reads too (0.10.2). Slandr Tour's is apps/server/showcase/slandr-tour/.
 *
 * Plain data only, so a deployer's seed can't run anything in the server's container: local ids and names, never a
 * server's id or a token. The cast are demo accounts, found by name. Ids are the seed's own (`chat-07`); a reply
 * names the message whose thread it goes in, a forward the message it forwards; `@mara` in a text is a mention of
 * that cast member and `@host` of whoever runs the tool (the server's Principal). `{host}` is their name. Dates are
 * written from the day the tool runs, in the seed's time zone, so events never go stale.
 */
export const SHOWCASE_FORMAT = 1

/** A cast member's key, `host` being whoever runs the tool */
const KEY_RE = /^[a-z][a-z0-9-]{0,31}$/
export const SHOWCASE_HOST = 'host'
const Key = z.string().regex(KEY_RE, 'A key is lowercase letters, numbers and hyphens, starting with a letter') // i18n-english: the showcase tool's (an operator's, in a terminal)
const Author = z.string().regex(KEY_RE, 'An author is a cast member’s key, or host') // i18n-english: the showcase tool's (an operator's, in a terminal)
const LocalId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'An id is lowercase letters, numbers and hyphens') // i18n-english: the showcase tool's (an operator's, in a terminal)
/** A picture (or the tour's video) in the seed's media folder: no folders above it, nothing but a plain name */
export const SHOWCASE_PICTURE_TYPES = ['svg', 'png', 'jpg', 'jpeg', 'webp'] as const
const MediaFile = z.string().regex(/^media\/[a-z0-9][a-z0-9_-]{0,80}\.(svg|png|jpe?g|webp)$/, 'A picture is media/<name>.svg, .png, .jpg or .webp') // i18n-english: the showcase tool's (an operator's, in a terminal)
const VideoFile = z.string().regex(/^media\/[a-z0-9][a-z0-9_-]{0,80}\.(mp4|webm)$/, 'A video is media/<name>.mp4 or .webm') // i18n-english: the showcase tool's (an operator's, in a terminal)
/** Whether a file of a seed's is a video */
export const isShowcaseVideo = (file: string) => /\.(mp4|webm)$/.test(file)
const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A time is HH:MM, 24-hour') // i18n-english: the showcase tool's (an operator's, in a terminal)
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'A colour is #rrggbb') // i18n-english: the showcase tool's (an operator's, in a terminal)

export const SHOWCASE_WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

/**
 * A date: an ISO date with its offset, a number of days from the day the tool runs (`{ "in_days": 3, "at": "19:00" }`,
 * 0 for that day), or the next such weekday after that day (`{ "next": "thursday", "at": "19:00" }`, with `weeks` to
 * skip some), at a time on the seed zone's clock. Only events take dates, and an event is ahead.
 */
export const SeedDateSchema = z.union([
  z.string().datetime({ offset: true }),
  z.object({ in_days: z.number().int().min(0).max(366), at: Clock }).strict(),
  z.object({ next: z.enum(SHOWCASE_WEEKDAYS), at: Clock, weeks: z.number().int().min(0).max(52).optional() }).strict(),
])
export type SeedDate = z.infer<typeof SeedDateSchema>

const Text = z.string().trim().min(1).max(4000)
const Reactions = z.record(z.string().trim().min(1).max(64), z.array(Author).min(1).max(50))
const Files = z.array(z.object({ file: MediaFile, alt: z.string().trim().max(1500).optional() }).strict()).min(1).max(10)

const PollSchema = z.object({
  question: z.string().trim().min(1).max(POLL_QUESTION_MAX),
  answers: z.array(z.object({
    text: z.string().trim().min(1).max(POLL_ANSWER_MAX),
    emoji: z.string().trim().max(16).optional(),
    votes: z.array(Author).max(50).optional(),
  }).strict()).min(2).max(10),
  multiple: z.boolean().optional(),
  /** How long it runs from when it's posted: 1, 2, 3, 5 or 7 days (a week, the default) */
  days: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(5), z.literal(7)]).optional(),
}).strict()

/**
 * A message in a text channel or a stage's chat. With `thread`, it's a reply in that message's thread; with `poll`,
 * the poll's question is its text; with `forward`, it forwards an earlier message here and its text is the line
 * that goes with it.
 */
const MessageSchema = z.object({
  id: LocalId,
  by: Author,
  text: Text.optional(),
  thread: LocalId.optional(),
  pin: z.boolean().optional(),
  reactions: Reactions.optional(),
  poll: PollSchema.optional(),
  forward: z.object({ of: LocalId }).strict().optional(),
  files: Files.optional(),
}).strict()

/** A reply in a forum post's thread, or under a page */
const ReplySchema = z.object({ id: LocalId, by: Author, text: Text, reactions: Reactions.optional() }).strict()

/** A post in a forum, or in a gallery (a forum whose posts each start with a picture) */
const PostSchema = z.object({
  id: LocalId,
  by: Author,
  title: z.string().trim().min(1).max(POST_TITLE_MAX),
  text: Text.optional(),
  tags: z.array(z.string().trim().min(1).max(24)).max(5).optional(),
  pin: z.boolean().optional(),
  files: Files.optional(),
  reactions: Reactions.optional(),
  replies: z.array(ReplySchema).max(100).optional(),
}).strict()

/** A page: Markdown, whose pictures are written ![alt](media/name.svg) and uploaded to the page as it's made */
const PageSchema = z.object({
  id: LocalId,
  by: Author,
  title: z.string().trim().min(1).max(100),
  text: z.string().trim().min(1).max(100_000),
  replies: z.array(ReplySchema).max(100).optional(),
}).strict()

export const SHOWCASE_CHANNEL_TYPES = ['text', 'forum', 'gallery', 'pages', 'stage', 'voice'] as const
/**
 * Who posts in a channel: everyone (the default), only the cast and the host (a read-mostly feature channel:
 * everyone else reacts, votes and reads), or only the host.
 */
export const SHOWCASE_POSTING = ['everyone', 'cast', 'host'] as const

const ChannelSchema = z.object({
  name: ChannelNameSchema,
  type: z.enum(SHOWCASE_CHANNEL_TYPES).default('text'),
  topic: z.string().trim().max(1024).optional(),
  posting: z.enum(SHOWCASE_POSTING).optional(),
  slow_mode: z.union([z.literal(0), z.literal(5), z.literal(10), z.literal(30), z.literal(60), z.literal(300), z.literal(900), z.literal(3600)]).optional(),
  /** A voice channel's limit: how many people it takes at once */
  member_limit: z.number().int().min(1).max(99).optional(),
  /** With --backdate, the cast's posts here are spread over this many past days (7 by default) */
  spread_days: z.number().int().min(1).max(365).optional(),
  messages: z.array(MessageSchema).max(1000).optional(),
  tags: z.array(z.object({ name: z.string().trim().min(1).max(24), color: z.enum(FORUM_TAG_COLORS).optional(), moderated: z.boolean().optional() }).strict()).max(20).optional(),
  posts: z.array(PostSchema).max(200).optional(),
  pages: z.array(PageSchema).max(100).optional(),
}).strict()

const EventSchema = z.object({
  name: z.string().trim().min(1).max(EVENT_NAME_MAX),
  description: z.string().trim().max(EVENT_DESCRIPTION_MAX).optional(),
  kind: z.enum(['place', 'stage', 'voice']),
  place: z.string().trim().min(1).max(EVENT_PLACE_MAX).optional(),
  channel: ChannelNameSchema.optional(),
  starts: SeedDateSchema,
  ends: SeedDateSchema.optional(),
  interested: z.array(Author).max(50).optional(),
}).strict()

const SeedObject = z.object({
  format: z.literal(SHOWCASE_FORMAT),
  /** The time zone its dates are written in, e.g. America/Denver */
  zone: z.string().min(1).max(64),
  server: z.object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(500).optional(),
    icon: MediaFile.optional(),
    icon_color: z.enum(ServerIconColors).optional(),
    icon_label: z.string().trim().min(1).max(2).optional(),
    banner: MediaFile.optional(),
    /** Instance themes by name: what it wears, and its partner of the other kind (light or dark) */
    theme: z.object({ wears: z.string().trim().min(1).max(64), partner: z.string().trim().min(1).max(64).optional() }).strict().optional(),
    /** The channel where a real person answers, named on the demo accounts' cards */
    help_channel: ChannelNameSchema.optional(),
    search: z.object({ title: z.string().trim().max(70).optional(), description: z.string().trim().max(160).optional() }).strict().optional(),
  }).strict(),
  cast: z.array(z.object({ key: Key, name: UserNameSchema, about: BioSchema.optional() }).strict()).min(1).max(25),
  roles: z.array(z.object({ name: z.string().trim().min(1).max(100), color: Hex.optional(), members: z.array(Author).max(25) }).strict()).max(20).optional(),
  emoji: z.array(z.object({ name: z.string().regex(/^[a-z0-9_]{2,32}$/, 'Letters, numbers and _ only, 2 to 32 of them'), file: MediaFile }).strict()).max(20).optional(), // i18n-english: the showcase tool's (an operator's, in a terminal)
  categories: z.array(z.object({ name: z.string().trim().min(1).max(100), channels: z.array(ChannelSchema).min(1).max(50) }).strict()).min(1).max(20),
  events: z.array(EventSchema).max(20).optional(),
  /** A bot that belongs here (the tour names one): the tool checks it's a member and says what's left */
  bot: z.object({ name: z.string().trim().min(1).max(64), answers_in: ChannelNameSchema.optional(), lines: z.array(z.object({ channel: ChannelNameSchema, text: Text }).strict()).max(10).optional() }).strict().optional(),
  /** The tour video on the server's public page (a public server only) */
  video: z.object({ file: VideoFile, poster_at: z.number().min(0).max(120).optional() }).strict().optional(),
}).strict()
export const ShowcaseSeedSchema = SeedObject.superRefine((seed, ctx) => {
  for (const problem of seedProblems(seed)) ctx.addIssue({ code: 'custom', message: problem.message, path: problem.path })
})
export type ShowcaseSeed = z.infer<typeof ShowcaseSeedSchema>
export type ShowcaseChannel = ShowcaseSeed['categories'][number]['channels'][number]
export type ShowcaseMessage = NonNullable<ShowcaseChannel['messages']>[number]
export type ShowcasePost = NonNullable<ShowcaseChannel['posts']>[number]
export type ShowcasePage = NonNullable<ShowcaseChannel['pages']>[number]
export type ShowcaseReply = NonNullable<ShowcasePost['replies']>[number]
export type ShowcaseEvent = NonNullable<ShowcaseSeed['events']>[number]

/**
 * An overlay (0.9.19): lines of your own on top of a seed, for one instance's showcase (slandr.app's office-hours pin
 * and its maker's note, on the built-in Slandr Tour). Messages by channel name: one with the id of a message of the
 * seed takes its place (posted already, it's edited to the overlay's words), a new id is added after the channel's own. Plain text only (no files), and the seed with it is
 * checked as any seed is. `deploy/slandr showcase --with <file>`.
 */
export const ShowcaseOverlaySchema = z.object({
  format: z.literal(SHOWCASE_FORMAT),
  channels: z.record(ChannelNameSchema, z.object({ messages: z.array(MessageSchema.refine((m) => !m.files, 'An overlay’s lines carry no files')).min(1).max(100) }).strict()), // i18n-english: the showcase tool's (an operator's, in a terminal)
}).strict()
export type ShowcaseOverlay = z.infer<typeof ShowcaseOverlaySchema>

/**
 * A seed (as read, before it's checked) with an overlay's lines in it. Returns the merged seed to check with
 * ShowcaseSeedSchema, the seed's own messages the overlay took the place of (by id: the tool edits one already posted
 * with the seed's words into the overlay's), and the channels the overlay names that the seed hasn't.
 */
export function mergeShowcaseOverlay(seed: unknown, overlay: ShowcaseOverlay): { seed: unknown; replaced: Record<string, { text?: string }>; missing: string[] } {
  const copy = JSON.parse(JSON.stringify(seed)) as { categories?: { channels?: { name?: string; messages?: { id?: string; text?: string }[] }[] }[] }
  const missing: string[] = []
  const replaced: Record<string, { text?: string }> = {}
  for (const [name, { messages }] of Object.entries(overlay.channels)) {
    const channel = (copy.categories ?? []).flatMap((c) => c.channels ?? []).find((ch) => ch.name === name)
    if (!channel) { missing.push(name); continue }
    const list = (channel.messages ??= [])
    for (const m of messages) {
      const at = list.findIndex((x) => x.id === m.id)
      if (at === -1) list.push(m)
      else { replaced[m.id] = { text: list[at].text }; list[at] = m }
    }
  }
  return { seed: copy, replaced, missing }
}

/** `@everyone` and `@here` (as typed, or as the app writes them): a showcase pings nobody */
const PINGS_ALL = /(^|[^\w])@(everyone|here)\b|<!(everyone|here)>/i

type Path = (string | number)[]

/**
 * What's wrong with a seed beyond its shape: names and ids that repeat, an author or a tag or a channel that isn't
 * there, a reply to a message that comes later, a feature in a channel that can't hold it, a ping to everyone. The
 * tool reconciles by author and text, so the same person saying the same thing twice in one place is refused too.
 */
export function seedProblems(seed: z.output<typeof SeedObject>): { path: Path; message: string }[] {
  const out: { path: Path; message: string }[] = []
  const add = (path: Path, message: string) => out.push({ path, message })
  try { new Intl.DateTimeFormat('en-US', { timeZone: seed.zone }) } catch { add(['zone'], `${seed.zone} isn’t a time zone`) } // i18n-english: the showcase tool's (an operator's, in a terminal)
  const cast = new Set<string>()
  seed.cast.forEach((c, i) => {
    if (c.key === SHOWCASE_HOST) add(['cast', i, 'key'], 'host is whoever runs the tool, not a cast member') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (cast.has(c.key)) add(['cast', i, 'key'], `${c.key} is in the cast twice`) // i18n-english: the showcase tool's (an operator's, in a terminal)
    cast.add(c.key)
  })
  const names = seed.cast.map((c) => c.name.trim().toLowerCase())
  names.forEach((n, i) => { if (names.indexOf(n) !== i) add(['cast', i, 'name'], `Two of the cast are called ${seed.cast[i].name}: they're found by name`) }) // i18n-english: the showcase tool's (an operator's, in a terminal)
  const author = (who: string, path: Path) => { if (who !== SHOWCASE_HOST && !cast.has(who)) add(path, `${who} isn’t in the cast`) } // i18n-english: the showcase tool's (an operator's, in a terminal)
  const emoji = new Set((seed.emoji ?? []).map((e) => e.name))
  const reactions = (r: Record<string, string[]> | undefined, path: Path) => {
    for (const [e, who] of Object.entries(r ?? {})) {
      const custom = /^:([a-z0-9_]{2,32}):$/.exec(e)
      if (custom && !emoji.has(custom[1])) add([...path, e], `:${custom[1]}: isn’t one of the seed’s emoji`) // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (new Set(who).size !== who.length) add([...path, e], 'Someone reacts twice with the same emoji') // i18n-english: the showcase tool's (an operator's, in a terminal)
      who.forEach((w, i) => author(w, [...path, e, i]))
    }
  }
  const text = (t: string | undefined, path: Path) => {
    if (!t) return
    if (PINGS_ALL.test(t)) add(path, 'No @everyone or @here: a showcase pings nobody') // i18n-english: the showcase tool's (an operator's, in a terminal)
    // A mention is a cast member's key or host: anything else written @word would be posted as plain text
    for (const m of t.matchAll(/(^|[^\w@])@([a-z][a-z0-9-]*)/g)) if (m[2] !== SHOWCASE_HOST && !cast.has(m[2])) add(path, `@${m[2]} isn’t a cast member’s key (or host)`) // i18n-english: the showcase tool's (an operator's, in a terminal)
  }
  ;(seed.roles ?? []).forEach((r, i) => r.members.forEach((m, j) => author(m, ['roles', i, 'members', j])))
  const channels = new Map<string, string>()
  const ids = new Set<string>()
  const newId = (id: string, path: Path) => { if (ids.has(id)) add(path, `The id ${id} is used twice`); ids.add(id) } // i18n-english: the showcase tool's (an operator's, in a terminal)
  seed.categories.forEach((cat, ci) => cat.channels.forEach((ch, chi) => {
    const at: Path = ['categories', ci, 'channels', chi]
    const type = ch.type
    if (channels.has(ch.name)) add([...at, 'name'], `#${ch.name} is there twice`) // i18n-english: the showcase tool's (an operator's, in a terminal)
    channels.set(ch.name, type)
    const chat = type === 'text' || type === 'stage'
    if (ch.messages?.length && !chat) add([...at, 'messages'], 'Only a text channel or a stage’s chat holds messages') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (ch.posts?.length && type !== 'forum' && type !== 'gallery') add([...at, 'posts'], 'Only a forum or a gallery holds posts') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (ch.tags?.length && type !== 'forum' && type !== 'gallery') add([...at, 'tags'], 'Only a forum or a gallery has tags') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (ch.pages?.length && type !== 'pages') add([...at, 'pages'], 'Only a pages channel holds pages') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (ch.member_limit !== undefined && type !== 'voice') add([...at, 'member_limit'], 'Only a voice channel has a member limit') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (ch.slow_mode !== undefined && !chat && type !== 'forum' && type !== 'gallery') add([...at, 'slow_mode'], 'Slow mode is for a text channel, a stage’s chat or a forum') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (ch.posting && type === 'voice') add([...at, 'posting'], 'A voice channel has no posts') // i18n-english: the showcase tool's (an operator's, in a terminal)
    // Top level: id -> said, for the threads after it; what each author has said, here and in each thread
    const top = new Set<string>()
    const said = new Map<string, Set<string>>()
    const once = (scope: string, who: string, what: string, path: Path) => {
      const k = `${scope}|${who}`
      const set = said.get(k) ?? new Set<string>()
      if (set.has(what)) add(path, `${who} says the same thing twice here: the tool matches by author and text`) // i18n-english: the showcase tool's (an operator's, in a terminal)
      set.add(what); said.set(k, set)
    }
    ;(ch.messages ?? []).forEach((m, mi) => {
      const mp: Path = [...at, 'messages', mi]
      newId(m.id, [...mp, 'id'])
      author(m.by, [...mp, 'by'])
      text(m.text, [...mp, 'text'])
      reactions(m.reactions, [...mp, 'reactions'])
      const kinds = [m.poll, m.forward].filter(Boolean).length
      if (kinds > 1) add(mp, 'A message is a poll or a forward, not both') // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (m.poll && m.text) add([...mp, 'text'], 'A poll’s question is its text: leave text out') // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (m.poll && m.files) add([...mp, 'files'], 'A poll carries no files') // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (m.forward && m.files) add([...mp, 'files'], 'A forward carries no files of its own') // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (!m.poll && !m.forward && !m.text && !m.files) add(mp, 'A message needs text, files or a poll') // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (m.thread) {
        if (!top.has(m.thread)) add([...mp, 'thread'], `${m.thread} isn’t an earlier message here (a reply goes in an earlier message’s thread)`) // i18n-english: the showcase tool's (an operator's, in a terminal)
        if (m.poll || m.forward || m.pin) add(mp, 'A reply in a thread is plain: no poll, forward or pin') // i18n-english: the showcase tool's (an operator's, in a terminal)
      } else top.add(m.id)
      m.poll?.answers.forEach((a, ai) => (a.votes ?? []).forEach((v, vi) => author(v, [...mp, 'poll', 'answers', ai, 'votes', vi])))
      if (m.poll && !m.poll.multiple) {
        const voters = m.poll.answers.flatMap((a) => a.votes ?? [])
        if (new Set(voters).size !== voters.length) add([...mp, 'poll'], 'Someone votes twice in a poll of one answer') // i18n-english: the showcase tool's (an operator's, in a terminal)
      }
      if (m.forward && !ids.has(m.forward.of)) add([...mp, 'forward', 'of'], `${m.forward.of} isn’t an earlier message (it’s forwarded after it’s posted)`) // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (m.forward && m.forward.of === m.id) add([...mp, 'forward', 'of'], 'A message can’t forward itself') // i18n-english: the showcase tool's (an operator's, in a terminal)
      const what = m.poll ? `poll:${m.poll.question}` : m.forward ? `forward:${m.forward.of}:${m.text ?? ''}` : `text:${m.text ?? ''}|${(m.files ?? []).map((f) => f.file).join(',')}`
      once(m.thread ?? '', m.by, what, mp)
    })
    const tags = new Set((ch.tags ?? []).map((t) => t.name))
    ;(ch.posts ?? []).forEach((p, pi) => {
      const pp: Path = [...at, 'posts', pi]
      newId(p.id, [...pp, 'id'])
      author(p.by, [...pp, 'by'])
      text(p.text, [...pp, 'text'])
      reactions(p.reactions, [...pp, 'reactions'])
      if (type === 'gallery' && !p.files?.length) add(pp, 'A gallery post starts with a picture') // i18n-english: the showcase tool's (an operator's, in a terminal)
      if (!p.text && !p.files?.length) add(pp, 'A post needs text or a picture') // i18n-english: the showcase tool's (an operator's, in a terminal)
      ;(p.tags ?? []).forEach((t, ti) => { if (!tags.has(t)) add([...pp, 'tags', ti], `#${ch.name} has no tag ${t}`) }) // i18n-english: the showcase tool's (an operator's, in a terminal)
      once('', p.by, `post:${p.title}`, pp)
      ;(p.replies ?? []).forEach((r, ri) => {
        newId(r.id, [...pp, 'replies', ri, 'id'])
        author(r.by, [...pp, 'replies', ri, 'by'])
        text(r.text, [...pp, 'replies', ri, 'text'])
        reactions(r.reactions, [...pp, 'replies', ri, 'reactions'])
        once(p.id, r.by, r.text, [...pp, 'replies', ri])
      })
    })
    const titles = new Set<string>()
    ;(ch.pages ?? []).forEach((p, pi) => {
      const pp: Path = [...at, 'pages', pi]
      newId(p.id, [...pp, 'id'])
      author(p.by, [...pp, 'by'])
      if (titles.has(p.title.toLowerCase())) add([...pp, 'title'], `Two pages are called ${p.title}: pages are matched by title`) // i18n-english: the showcase tool's (an operator's, in a terminal)
      titles.add(p.title.toLowerCase())
      for (const m of p.text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) if (!MediaFile.safeParse(m[1]).success) add([...pp, 'text'], `${m[1]}: a page’s pictures come from the seed’s media folder (media/<name>.svg)`) // i18n-english: the showcase tool's (an operator's, in a terminal)
      ;(p.replies ?? []).forEach((r, ri) => {
        newId(r.id, [...pp, 'replies', ri, 'id'])
        author(r.by, [...pp, 'replies', ri, 'by'])
        text(r.text, [...pp, 'replies', ri, 'text'])
        once(p.id, r.by, r.text, [...pp, 'replies', ri])
      })
    })
  }))
  const help = seed.server.help_channel
  if (help && !['text', 'forum', 'gallery'].includes(channels.get(help) ?? '')) add(['server', 'help_channel'], `#${help} isn’t a text channel or a forum of the seed`) // i18n-english: the showcase tool's (an operator's, in a terminal)
  ;(seed.events ?? []).forEach((e, i) => {
    const at: Path = ['events', i]
    if (e.kind === 'place' && !e.place) add([...at, 'place'], 'Say where it is') // i18n-english: the showcase tool's (an operator's, in a terminal)
    if (e.kind !== 'place') {
      if (!e.channel) add([...at, 'channel'], 'Name the channel') // i18n-english: the showcase tool's (an operator's, in a terminal)
      else if (channels.get(e.channel) !== e.kind) add([...at, 'channel'], `#${e.channel} isn’t a ${e.kind} channel of the seed`) // i18n-english: the showcase tool's (an operator's, in a terminal)
    }
    ;(e.interested ?? []).forEach((w, wi) => author(w, [...at, 'interested', wi]))
  })
  if (seed.bot) {
    if (seed.bot.answers_in && !channels.has(seed.bot.answers_in)) add(['bot', 'answers_in'], `#${seed.bot.answers_in} isn’t in the seed`) // i18n-english: the showcase tool's (an operator's, in a terminal)
    seed.bot.lines?.forEach((l, i) => {
      if (!channels.has(l.channel)) add(['bot', 'lines', i, 'channel'], `#${l.channel} isn’t in the seed`) // i18n-english: the showcase tool's (an operator's, in a terminal)
      text(l.text, ['bot', 'lines', i, 'text'])
    })
  }
  return out
}

// ---------------------------------------------------------------- dates

const zoned = new Map<string, Intl.DateTimeFormat>()
/** The wall clock in a zone at an instant: [year, month (1–12), day, hour, minute, second, weekday (0 = Sunday)] */
function wallClock(at: number, zone: string) {
  let f = zoned.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' })
    zoned.set(zone, f)
  }
  const p: Record<string, string> = {}
  for (const part of f.formatToParts(new Date(at))) p[part.type] = part.value
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)
  return [Number(p.year), Number(p.month), Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second), weekday] as const
}

/** How far a zone's clock is ahead of UTC at an instant, in milliseconds */
function offsetAt(at: number, zone: string) {
  const [y, mo, d, h, mi, s] = wallClock(at, zone)
  return Date.UTC(y, mo - 1, d, h, mi, s) - Math.floor(at / 1000) * 1000
}

/**
 * The instant a zone's clock reads this date and time. Around a change of the clocks: a time that doesn't happen (2:30
 * on the morning they go forward) is the hour after it, and one that happens twice (1:30 on the morning they go back)
 * the first of the two.
 */
export function zonedInstant(year: number, month: number, day: number, hour: number, minute: number, zone: string): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute)
  // Around a first guess (the offset at the wanted reading taken as UTC), the offsets the zone has within a day and
  // more either side: one on most days, the two of a change of the clocks otherwise, in any zone up to UTC±14
  const guess = wanted - offsetAt(wanted, zone)
  const offsets = new Set([-26, -13, 0, 13, 26].map((h) => offsetAt(guess + h * 3_600_000, zone)))
  const candidates = [...offsets].map((o) => wanted - o)
  const fits = candidates.filter((t) => {
    const [y, mo, d, h, mi] = wallClock(t, zone)
    return y === year && mo === month && d === day && h === hour && mi === minute
  })
  // The first that fits; none fits in the skipped hour, and the offset from before the change reads as the time after it
  return new Date(fits.length ? Math.min(...fits) : Math.max(...candidates))
}

/**
 * A seed's date as an instant, from the day the tool runs (`now`) in the seed's zone: `{ in_days, at }` counts days on
 * that zone's calendar (so 19:00 stays 19:00 across a change of the clocks), `{ next, at }` is the next such weekday
 * after today (never today), and an ISO date is itself.
 */
export function resolveSeedDate(date: SeedDate, now: Date | number, zone: string): Date {
  if (typeof date === 'string') return new Date(date)
  const [y, mo, d, , , , weekday] = wallClock(typeof now === 'number' ? now : now.getTime(), zone)
  const [h, mi] = date.at.split(':').map(Number)
  const days = 'in_days' in date
    ? date.in_days
    : ((SHOWCASE_WEEKDAYS.indexOf(date.next) - weekday + 7) % 7 || 7) + 7 * (date.weeks ?? 0)
  // Calendar arithmetic on the date alone (UTC has no clock changes), then that day's time in the zone
  const day = new Date(Date.UTC(y, mo - 1, d + days))
  return zonedInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi, zone)
}

/**
 * What's worth saying about a seed that isn't wrong with it, on the day the tool runs: an event written at an ISO date
 * that has passed (the tool leaves it out; the date wants changing).
 */
export function seedWarnings(seed: ShowcaseSeed, now: Date | number = Date.now()): string[] {
  const at = typeof now === 'number' ? now : now.getTime()
  return (seed.events ?? []).flatMap((e) => {
    const end = e.ends ?? e.starts
    if (typeof end !== 'string' || new Date(end).getTime() > at) return []
    return [`The event “${e.name}” is written at a date that has passed (${end}): it’s left out until its date is changed.`] // i18n-english: the showcase tool's (an operator's, in a terminal)
  })
}

/** `@key` in a seed's text as the app's mentions (`<@id>`), for the keys given; `{host}` as the host's name */
export function seedText(text: string, ids: Record<string, string>, hostName: string): string {
  return text
    .replace(/\{host\}/g, hostName)
    .replace(/(^|[^\w@])@([a-z][a-z0-9-]*)/g, (all, before: string, key: string) => (ids[key] ? `${before}<@${ids[key]}>` : all))
}
