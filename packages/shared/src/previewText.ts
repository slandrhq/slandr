/*
 * What the server takes from a site's answer for a link preview (3.21; the
 * two lists, 0.9.15), written here so it can be tested on its own: HTML
 * read as plain text, the hidden marks dropped, and each site's adult flags
 * read by one rule: when unsure, hide. A flag the site always sends that
 * isn't there, or isn't what it should be, hides the picture.
 */

// Control characters, invisible ones (a soft hyphen, the word joiner and its kin, the line and paragraph separators)
// and the marks that turn text around: a name or a post can carry them to hide or flip what follows
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

/** A site's text without its hidden marks. */
export const stripHidden = (s: string) => s.replace(HIDDEN, '')

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', middot: '·',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™',
}

/**
 * Some HTML a site sent (an oEmbed `html`, a description), as plain text: scripts, styles and frames taken out
 * whole, every tag removed, entities read, hidden marks dropped. What comes out is shown as text, never as HTML.
 * Every pattern is linear: none scans on to the end again from each `<` (a description of 50,000 of them took
 * over half a second before), so the slice it reads takes milliseconds however it's written.
 */
export function htmlToText(html: string, max = 500): string | null {
  const text = html.slice(0, 50_000)
    // A block that's never closed runs to the end, in the same pass (no second look from every opening)
    .replace(/<(script|style|iframe|noscript|template|object|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|blockquote|li|h[1-6]|section)\s*>/gi, '\n')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    // A tag ends at its > or at the next <, so no < is read past again
    .replace(/<[^<>]*>/g, '')
    .replace(/<[^<>]*$/, '')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? whole
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ''
    })
  const lines = stripHidden(text).split('\n').map((l) => l.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
  const joined = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!joined) return null
  return joined.length > max ? `${joined.slice(0, max - 1).trimEnd()}…` : joined
}

type Answer = Record<string, unknown>
const obj = (v: unknown): Answer => (v && typeof v === 'object' && !Array.isArray(v) ? v as Answer : {})

/** A Discord invite's server icon: only for a server Discord says is ordinary (nsfw_level 0, default, or 2, safe). */
export function discordShowsIcon(guild: Answer): boolean {
  return guild.nsfw !== true && (guild.nsfw_level === 0 || guild.nsfw_level === 2)
}

/**
 * A Steam game's picture: only when Steam says it asks no age (required_age 0) and lists its content
 * descriptors without the adult-only ones (3: adult only sexual content, 4: frequent nudity or sexual content).
 */
export function steamShowsPicture(data: Answer): boolean {
  const age = typeof data.required_age === 'number' ? data.required_age : typeof data.required_age === 'string' && /^\d{1,3}$/.test(data.required_age) ? Number(data.required_age) : null
  const ids = obj(data.content_descriptors).ids
  return age === 0 && Array.isArray(ids) && !ids.some((i) => String(i) === '3' || String(i) === '4')
}

/** A Dailymotion video's picture: only when Dailymotion says it isn't explicit. */
export const dailymotionShowsPicture = (video: Answer) => video.explicit === false

/**
 * Twitch's content classification labels Slandr treats as adult: sexual themes, graphic violence, drugs or
 * intoxication, gambling, and a game rated for adults. Profanity and politics are words and subjects, not
 * something a picture shows.
 */
export const TWITCH_ADULT_LABELS = ['SexualThemes', 'ViolentGraphic', 'DrugsIntoxication', 'Gambling', 'MatureGame'] as const

/**
 * A Twitch picture: only when the channel's labels are there and none is adult, and, for a live stream, when the
 * stream says it isn't for mature audiences (`is_mature` false). A clip's or a past broadcast's channel is read
 * the same way.
 */
export function twitchShowsPicture(channel: Answer | null | undefined, stream?: Answer | null): boolean {
  const labels = channel?.content_classification_labels
  if (!Array.isArray(labels) || labels.some((l) => typeof l !== 'string' || (TWITCH_ADULT_LABELS as readonly string[]).includes(l))) return false
  return stream === undefined || (!!stream && stream.is_mature === false)
}
