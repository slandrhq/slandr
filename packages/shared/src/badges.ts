import { z } from 'zod'
import { Accents, type Accent } from './schemas/user.js'
import { hasInvisible, readsAs } from './lookalike.js'
import { FILLED_IN_LATER, tk } from './i18n/index.js'
import { inEnglish, type Translate } from './i18n/words.js'

/**
 * Badges (0.9.19, part nine): a small round mark on someone's profile card, given by the instance (seen everywhere on
 * it) or by a server (seen inside it). Every badge is a coin: one of the icons below drawn in one of the nine accents on
 * a disc of the same hue (the client's --badge-<accent> tokens, the disc at --badge-disc), or an uploaded still picture
 * cut to a circle. Four are built in: Founder and Bug hunter given by hand, Staff and Years here worked out from the
 * account (never stored). The badge's own words name where it's from, since when and who gave it.
 */

/** The icon set's groups, in the order the picker lists them (phrases for the catalog; the English is also the id). */
export const BADGE_ICON_GROUPS = [tk('Firsts'), tk('Helping'), tk('Skill and wins'), tk('Roles and teams'), tk('Making'), tk('Events and time'), tk('Gaming'), tk('Learning'), tk('Fun')] as const
export type BadgeIconGroup = (typeof BADGE_ICON_GROUPS)[number]

/** One icon a badge can wear: a 24-unit path drawn with a 2 px round stroke, no fill (ContextMenu's style). */
export interface BadgeIcon { id: string; name: string; group: BadgeIconGroup; d: string }

/**
 * The 48 icons (boards 19.40-2; decided 2026-10-25: the board's 32, the six it left out and ten more). Order
 * is the picker's: by group, then as drawn. An id is stored on a badge, so ids never change once shipped. A name is a
 * phrase for the catalog, translated where drawn (`t(icon.name)`).
 */
export const BADGE_ICONS: readonly BadgeIcon[] = [
  { id: 'flag', name: tk('Flag'), group: tk('Firsts'), d: 'M6 21V3M6 4l12 4-12 4' },
  { id: 'seedling', name: tk('Seedling'), group: tk('Firsts'), d: 'M12 21v-8M12 13c0-4.4 3.2-7.5 8-7.5 0 4.4-3.2 7.5-8 7.5zM12 15.5c0-3.4-2.6-6-6.5-6 0 3.4 2.6 6 6.5 6' },
  { id: 'key', name: tk('Key'), group: tk('Firsts'), d: 'M7.5 8a4 4 0 1 1 0 8a4 4 0 1 1 0-8M11.5 12H21M18 12v3M21 12v3' },
  { id: 'compass', name: tk('Compass'), group: tk('Firsts'), d: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M15.5 8.5l-2 5-5 2 2-5z' },
  { id: 'heart', name: tk('Heart'), group: tk('Helping'), d: 'M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z' },
  { id: 'lifering', name: tk('Life ring'), group: tk('Helping'), d: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8M5.6 5.6l3.6 3.6M14.8 14.8l3.6 3.6M18.4 5.6l-3.6 3.6M9.2 14.8l-3.6 3.6' },
  { id: 'hands', name: tk('Helping hand'), group: tk('Helping'), d: 'M14 11.5s-3.4-2-3.4-4.5A1.8 1.8 0 0 1 14 5.9a1.8 1.8 0 0 1 3.4 1.1c0 2.5-3.4 4.5-3.4 4.5zM2.5 13.5v7M2.5 14.5h3l3.2 1.4h4.1a1.5 1.5 0 0 1 0 3H9M12.8 18.9l5.2-2.6a1.6 1.6 0 0 1 1.9 2.5L16 21.5H8.5l-6-1.5' },
  { id: 'chat', name: tk('Chat bubble'), group: tk('Helping'), d: 'M12 4c4.7 0 8.5 3.1 8.5 7s-3.8 7-8.5 7c-1 0-2-.1-2.9-.4L4.5 20l1.2-3.9C4.3 14.8 3.5 13 3.5 11c0-3.9 3.8-7 8.5-7zM8.5 11h.01M12 11h.01M15.5 11h.01' },
  { id: 'globe', name: tk('Globe'), group: tk('Helping'), d: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9s1.3-6.5 3.8-9z' },
  { id: 'trophy', name: tk('Trophy'), group: tk('Skill and wins'), d: 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4' },
  { id: 'medal', name: tk('Medal'), group: tk('Skill and wins'), d: 'M12 11a4.5 4.5 0 1 1 0 9a4.5 4.5 0 1 1 0-9M9 11.8L6.5 3h3.5l2 5.5M15 11.8L17.5 3H14l-2 5.5' },
  { id: 'star', name: tk('Star'), group: tk('Skill and wins'), d: 'M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8-4.2-4.1 5.9-.9z' },
  { id: 'crown', name: tk('Crown'), group: tk('Skill and wins'), d: 'M4 17l1.5-10 4.5 4 2-6 2 6 4.5-4L20 17zM4 20.5h16' },
  { id: 'target', name: tk('Target'), group: tk('Skill and wins'), d: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2' },
  { id: 'bolt', name: tk('Lightning'), group: tk('Skill and wins'), d: 'M13 3L5 13.5h6L10 21l8-10.5h-6z' },
  { id: 'sword', name: tk('Sword'), group: tk('Skill and wins'), d: 'M20 4l-1.2 4.6L9.6 17 7 14.4 15.4 5.2zM5.5 12.5l6 6M7.5 16.5l-3 3M3.8 20.2h.01' },
  { id: 'shield', name: tk('Shield'), group: tk('Roles and teams'), d: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6zM12 8v8M8.5 11.5h7' },
  { id: 'whistle', name: tk('Whistle'), group: tk('Roles and teams'), d: 'M9 9a5 5 0 1 0 0 10a5 5 0 1 0 0-10M9 9h12v4.5h-7.2M9 14h.01' },
  { id: 'megaphone', name: tk('Megaphone'), group: tk('Roles and teams'), d: 'M3 10v4h3l9 5V5L6 10zM6 14l1.5 6h3L9 15M18.5 9.5a3.5 3.5 0 0 1 0 5' },
  { id: 'lanyard', name: tk('Lanyard'), group: tk('Roles and teams'), d: 'M5 7h14v14H5zM10 3h4v4h-4zM9 17.5h6M12 10a2 2 0 1 1 0 4a2 2 0 1 1 0-4' },
  { id: 'armband', name: tk('Armband'), group: tk('Roles and teams'), d: 'M4 7.5c5.3 1.6 10.7 1.6 16 0v9c-5.3 1.6-10.7 1.6-16 0zM13.8 10.5a2.6 2.6 0 1 0 0 3.6M7 3v4.9M17 3v4.9M7 18.6V21M17 18.6V21' },
  { id: 'brush', name: tk('Paintbrush'), group: tk('Making'), d: 'M19 3l2 2-8.5 8.5-2-2zM10.5 11.5c-2 0-3.5 1.5-3.5 3.5 0 1.5-1 2.5-3 3 1.5 1.5 3 2 5 2 2.5 0 4-1.8 4-4z' },
  { id: 'wrench', name: tk('Wrench'), group: tk('Making'), d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z' },
  { id: 'code', name: tk('Code'), group: tk('Making'), d: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14' },
  { id: 'camera', name: tk('Camera'), group: tk('Making'), d: 'M4 8h3l2-3h6l2 3h3v11H4zM12 10.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7' },
  { id: 'music', name: tk('Music note'), group: tk('Making'), d: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0a3 3 0 1 1 6 0M20 16a3 3 0 1 1-6 0a3 3 0 1 1 6 0' },
  { id: 'pencil', name: tk('Pencil'), group: tk('Making'), d: 'M15 5l1.5-1.5a1.4 1.4 0 0 1 2 0l2 2a1.4 1.4 0 0 1 0 2L19 9M15 5l4 4M15 5L5 15l-1 5 5-1 10-10M5 15l4 4' },
  { id: 'mic', name: tk('Microphone'), group: tk('Making'), d: 'M12 2.5a3.5 3.5 0 0 1 3.5 3.5v5a3.5 3.5 0 0 1-7 0V6A3.5 3.5 0 0 1 12 2.5zM8.5 7h2.5M8.5 10h2.5M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7' },
  { id: 'calendar', name: tk('Calendar'), group: tk('Events and time'), d: 'M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM4 10h16M8 3v5M16 3v5M8 14h3' },
  { id: 'hourglass', name: tk('Hourglass'), group: tk('Events and time'), d: 'M6 3h12M6 21h12M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9s10 4 10 9' },
  { id: 'cake', name: tk('Cake'), group: tk('Events and time'), d: 'M4 21h16M5 21v-7h14v7M5 17.5c2.3 1.4 4.7 1.4 7 0s4.7-1.4 7 0M12 14v-4M12 7.5c-1-1-1-2.5 0-4 1 1.5 1 3 0 4z' },
  { id: 'gift', name: tk('Gift'), group: tk('Events and time'), d: 'M4 10h16v3H4zM5 13v8h14v-8M12 10v11M12 10c-1.5-3.5-5-4-5.5-2s2.5 2 5.5 2zM12 10c1.5-3.5 5-4 5.5-2s-2.5 2-5.5 2z' },
  { id: 'moon', name: tk('Moon'), group: tk('Events and time'), d: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z' },
  { id: 'controller', name: tk('Controller'), group: tk('Gaming'), d: 'M7 8h10a4 4 0 0 1 4 4v3a3 3 0 0 1-5.4 1.8L14.5 15h-5l-1.1 1.8A3 3 0 0 1 3 15v-3a4 4 0 0 1 4-4zM8 10.5v3M6.5 12h3M15.5 11h.01M17.5 13h.01' },
  { id: 'dice', name: tk('Dice'), group: tk('Gaming'), d: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01' },
  { id: 'bug', name: tk('Bug'), group: tk('Gaming'), d: 'M9 7.5a3 3 0 0 1 6 0M8 10h8v4a4 4 0 0 1-8 0zM12 10v8M3.5 12H8M16 12h4.5M4.5 18l3.5-2M19.5 18L16 16M4.5 6.5l3.5 2.3M19.5 6.5L16 8.8' },
  { id: 'joystick', name: tk('Joystick'), group: tk('Gaming'), d: 'M4 20v-2.5A1.5 1.5 0 0 1 5.5 16h13a1.5 1.5 0 0 1 1.5 1.5V20zM12 16V9M12 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6M15.5 16v-1.5h3V16' },
  { id: 'ghost', name: tk('Ghost'), group: tk('Gaming'), d: 'M5 21V10a7 7 0 0 1 14 0v11l-2.3-1.8L14.3 21 12 19.2 9.7 21l-2.4-1.8zM9.5 10.5h.01M14.5 10.5h.01' },
  { id: 'book', name: tk('Book'), group: tk('Learning'), d: 'M7 4h11v13a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-1h11v1a3 3 0 0 0 3 3M7 4a2 2 0 0 0-2 2v10' },
  { id: 'gradcap', name: tk('Graduation cap'), group: tk('Learning'), d: 'M2 9l10-4 10 4-10 4zM6 11v5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5M22 9v6' },
  { id: 'bulb', name: tk('Lightbulb'), group: tk('Learning'), d: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z' },
  { id: 'puzzle', name: tk('Puzzle piece'), group: tk('Learning'), d: 'M3.2 8.3h4.9a2.6 2.6 0 1 1 3.2 0h4.9v4.4a2.6 2.6 0 1 1 0 3.2v4.4h-13z' },
  { id: 'rocket', name: tk('Rocket'), group: tk('Fun'), d: 'M12 15l-3-3c1.5-4.5 4.5-7.5 10-8-.5 5.5-3.5 8.5-8 10zM9 12l-4-1 3-3h4M12 15l1 4 3-3v-4M6 16c-1.5.5-2 2.5-2 4 1.5 0 3.5-.5 4-2' },
  { id: 'flame', name: tk('Flame'), group: tk('Fun'), d: 'M12 21c-3.9 0-7-2.7-7-6.5 0-3.3 2.4-5.4 3.6-8 .4 1.8 1.5 3 2.6 3.2C11 7 12 4.5 14 3c.3 3.2 5 5.9 5 11.2 0 3.9-3.1 6.8-7 6.8zM12 21c-1.7 0-3-1.3-3-3.1 0-1.9 1.6-2.7 3-4.9 1.4 2.2 3 3 3 4.9 0 1.8-1.3 3.1-3 3.1z' },
  { id: 'coffee', name: tk('Coffee'), group: tk('Fun'), d: 'M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10.5h1.5a2.5 2.5 0 0 1 0 5H17M8 3c-.8 1 .8 2 0 3M12 3c-.8 1 .8 2 0 3' },
  { id: 'paw', name: tk('Paw print'), group: tk('Fun'), d: 'M12 13c-2.5 0-5 2.6-5 4.6 0 1.5 1.2 2.4 2.6 2.4.9 0 1.6-.4 2.4-.4s1.5.4 2.4.4c1.4 0 2.6-.9 2.6-2.4 0-2-2.5-4.6-5-4.6zM5.5 8.9a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2M9.5 4.9a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2M14.5 4.9a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2M18.5 8.9a1.6 1.6 0 1 0 0 3.2a1.6 1.6 0 1 0 0-3.2' },
  { id: 'leaf', name: tk('Leaf'), group: tk('Fun'), d: 'M20 4c-9 0-14 4.5-14 11 0 1.2.2 2.2.6 3 .9.4 1.9.6 3 .6 6.5 0 10.4-5.6 10.4-14.6zM4 20l8.5-8.5' },
  { id: 'sparkles', name: tk('Sparkles'), group: tk('Fun'), d: 'M10 4l1.6 4.4L16 10l-4.4 1.6L10 16l-1.6-4.4L4 10l4.4-1.6zM17.5 14l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8zM18 3.5v3M16.5 5h3' },
]

export const BADGE_ICON_IDS = BADGE_ICONS.map((i) => i.id) as [string, ...string[]]
const ICON_BY_ID = new Map(BADGE_ICONS.map((i) => [i.id, i]))
export const badgeIcon = (id: string | null | undefined) => (id ? ICON_BY_ID.get(id) ?? null : null)

/** Years here's picture: a plain ring, stamped with the number (the Medal's ribbon leaves the number no room at 20 px). */
export const BADGE_RING_PATH = 'M12 2.6a9.4 9.4 0 1 0 0 18.8a9.4 9.4 0 1 0 0-18.8'

/** The built-in four, by the key stored on their row. */
export const BUILTIN_BADGE_KINDS = ['founder', 'bug_hunter', 'staff', 'years'] as const
export type BuiltinBadge = (typeof BUILTIN_BADGE_KINDS)[number]

export interface BuiltinBadgeInfo {
  name: string
  /** One of BADGE_ICONS, or null for Years here's ring with its number (BADGE_RING_PATH) */
  icon: string | null
  colour: Accent
  /** Given by hand, or worked out from the account: Staff from its role, Years here from its age */
  automatic: boolean
}
// Their names are phrases for the catalog, though the server sends them as a badge's name in English for now (and
// compares names with them: builtinBadgeNamed)
export const BUILTIN_BADGES: Record<BuiltinBadge, BuiltinBadgeInfo> = {
  founder: { name: tk('Founder'), icon: 'seedling', colour: 'ochre', automatic: false },
  bug_hunter: { name: tk('Bug hunter'), icon: 'bug', colour: 'pine', automatic: false },
  staff: { name: tk('Staff'), icon: 'lanyard', colour: 'iris', automatic: true },
  years: { name: tk('Years here'), icon: null, colour: 'ocean', automatic: true },
}
export const isBuiltinBadge = (value: unknown): value is BuiltinBadge => (BUILTIN_BADGE_KINDS as readonly unknown[]).includes(value)
/**
 * A name as it reads, for telling lookalikes apart: compatibility forms folded (NFKC: full-width and styled letters to
 * plain ones), case folded, and everything that isn't a letter or a digit dropped (spaces, punctuation, symbols, format
 * characters), so "Staff.", "S t a f f" and "ＳＴＡＦＦ" all read "staff".
 */
export const badgeNameKey = (name: string) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/**
 * Whether a name is a built-in badge's or reads as one: a server's badge can't take one (19.44-4). Read as it looks
 * (lookalike.ts, 0.9.20: nothing invisible, no accents, Cyrillic and Greek lookalikes, digits for letters, a plural:
 * "Staffㅤ", "Ѕtaff", "St4ff", "Staffs", "Staff2"), and whole, so a name that holds one among other words is its own:
 * "Founders club".
 */
export const builtinBadgeNamed = (name: string) => {
  const hit = readsAs(name, BUILTIN_BADGE_KINDS.map((k) => BUILTIN_BADGES[k].name))
  return BUILTIN_BADGE_KINDS.find((k) => BUILTIN_BADGES[k].name === hit) ?? null
}
/** Whether an icon and colour together are a built-in badge's look (Staff's lanyard in Iris…): a server's badge can't copy one. */
export const builtinBadgeLook = (icon: string | null | undefined, colour: string | null | undefined) =>
  BUILTIN_BADGE_KINDS.find((k) => BUILTIN_BADGES[k].icon !== null && BUILTIN_BADGES[k].icon === icon && BUILTIN_BADGES[k].colour === colour) ?? null

/**
 * A built-in badge's own words, until an admin writes the instance's (only the description of a built-in is editable).
 * Years here says how many when it's for one person. In the language of `t` (English without one).
 */
export function builtinBadgeWords(kind: BuiltinBadge, instanceName: string, years?: number, t: Translate = inEnglish) {
  switch (kind) {
    case 'founder': return t('Here before {{instance}} opened: one of its first testers.', { instance: instanceName })
    case 'bug_hunter': return t('Found a bug in Slandr and reported it, and it was fixed.')
    case 'staff': return t('Helps run {{instance}}.', { instance: instanceName })
    case 'years': return years
      ? t('On {{instance}} for {{count}} years.', { instance: instanceName, count: years, defaultValue_one: 'On {{instance}} for a year.' })
      : t('On {{instance}} for a year or more, counted from the day the account was made.', { instance: instanceName })
  }
}

/** How many badges the instance may make (built-ins not counted), and each server by default (an entitlement a module can raise). */
export const INSTANCE_BADGE_LIMIT = 50
export const DEFAULT_SERVER_BADGES = 10
export const SERVER_BADGE_LIMIT_MAX = 100
/** Places in the card's one row: past this, one fewer and "+N" (19.41-4). */
export const CARD_BADGE_PLACES = 8
export const BADGE_NAME_MAX = 32
export const BADGE_DESCRIPTION_MAX = 100
/** People given or taken in one press (Give to… on a badge's page) */
export const BADGE_GIVE_MAX = 500

// Its messages are catalog keys with named values (issueValues fills in {{max}})
export const BadgeNameSchema = z.string().trim()
  .min(1, tk('Give it a name'))
  .max(BADGE_NAME_MAX, tk('A name can be up to {{max}} characters', FILLED_IN_LATER))
  // eslint-disable-next-line no-control-regex
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), tk('A name is one line of text'))
  // (format and default-ignorable characters, lookalike.ts: zero-width, bidi controls, the Hangul fillers… since 0.9.20)
  .refine((s) => !hasInvisible(s), tk('A name can’t hold invisible characters'))
export const BadgeDescriptionSchema = z.string().trim()
  .max(BADGE_DESCRIPTION_MAX, tk('A description can be up to {{max}} characters', FILLED_IN_LATER))
  // eslint-disable-next-line no-control-regex
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), tk('A description is one line of text'))
  .refine((s) => !hasInvisible(s), tk('A description can’t hold invisible characters'))
export const BadgeIconSchema = z.enum(BADGE_ICON_IDS, { errorMap: () => ({ message: tk('Pick one of the icons') }) })
export const BadgeColourSchema = z.enum(Accents, { errorMap: () => ({ message: tk('Pick one of the nine colours') }) })

/** Make a badge with an icon (JSON). One with a picture is a multipart form: name, description and the file. */
export const MakeBadgeSchema = z.object({
  name: BadgeNameSchema,
  description: BadgeDescriptionSchema.optional().default(''),
  icon: BadgeIconSchema,
  colour: BadgeColourSchema,
})
/** Change a badge: a built-in one takes only `description` (null: its own words again) and `enabled`. An icon and a colour together put a picture away. */
export const UpdateBadgeSchema = z.object({
  name: BadgeNameSchema.optional(),
  description: BadgeDescriptionSchema.nullable().optional(),
  icon: BadgeIconSchema.optional(),
  colour: BadgeColourSchema.optional(),
  enabled: z.boolean().optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), tk('Nothing to change'))
const People = z.array(z.string().min(1).max(64)).min(1, tk('Pick someone')).max(BADGE_GIVE_MAX, tk('Up to {{max}} people at once', FILLED_IN_LATER))
/**
 * Give it to people. `restore` is Undo after taking it away: what the take answered (TakenBadge), so each keeps when and
 * by whom it was first given, if the audit log's entry for that take (yours, in the last 10 minutes) says the same.
 */
export const GiveBadgeSchema = z.object({
  userIds: People,
  restore: z.array(z.object({ userId: z.string().min(1).max(64), givenAt: z.string().datetime({ offset: true }), givenById: z.string().min(1).max(64).nullable() })).max(BADGE_GIVE_MAX).optional(),
})
export const TakeBadgeSchema = z.object({ userIds: People })
export const BadgeSettingsSchema = z.object({ serverLimit: z.number().int().min(0).max(SERVER_BADGE_LIMIT_MAX) })
export const HideBadgeSchema = z.object({ hidden: z.boolean() })

/** Who gave a badge: their name as it is now (null once the account is gone) */
export interface BadgeGiver { id: string; name: string }

/** A badge as its list and its page show it (Instance admin → Badges, Server settings → Badges) */
export interface Badge {
  id: string
  /** null: the instance's */
  serverId: string | null
  builtin: BuiltinBadge | null
  name: string
  /** What the card shows: its own words, or a built-in's default */
  description: string
  /** A built-in's description was written here (null on a built-in goes back to its own words) */
  customDescription: boolean
  icon: string | null
  colour: Accent | null
  picture: string | null
  enabled: boolean
  /** Staff and Years here: worked out, never given */
  automatic: boolean
  /** How many hold it now (bots, webhooks and demo accounts left out; for an automatic one, those it's worked out for) */
  holders: number
  createdAt: string
}

/** Someone who holds a badge, on its page */
export interface BadgeHolder {
  id: string
  name: string
  image: string | null
  email: string | null
  givenAt: string | null
  givenBy: BadgeGiver | null
  /** Years here: how many */
  years?: number
}

/** A badge as a person holds it: what a card shows, in its order */
export interface HeldBadge {
  id: string
  /** null: the instance's */
  serverId: string | null
  builtin: BuiltinBadge | null
  name: string
  description: string
  icon: string | null
  colour: Accent | null
  picture: string | null
  automatic: boolean
  /** Years here: how many */
  years?: number
  /** Staff: the role that makes it theirs ("Moderator"), or "Creator" */
  role?: string
  /** Given by hand: when and by whom */
  givenAt: string | null
  givenBy: BadgeGiver | null
  /** Your own list only: kept off your card */
  hidden?: boolean
}

/** A badge given to you since you last looked: your dashboard's line ("slandr.app gave you the Founder badge") */
export interface BadgeNews { id: string; name: string; serverId: string | null; from: string; givenAt: string }

/** Taking a badge away answers with what Undo needs to put each one back as it was. */
export interface TakenBadge { userId: string; givenAt: string; givenById: string | null }

/** Sent on badges:changed: which list changed (a server's, or the instance's at null), and whose badges if only some people's. Never a name. */
export interface BadgesChanged { serverId: string | null; userIds?: string[] }
