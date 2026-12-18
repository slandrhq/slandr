import { z } from 'zod'
import { tk } from '../i18n/index.js'
import { BannerDesignSchema, type BannerDesign } from '@slandr/interface'

export const ServerSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable(),
  iconUrl: z.string().url().nullable(),
  ownerId: z.string(),
  createdAt: z.coerce.date(),
})

// A made server icon (4.1): letters or a symbol on one of these colors,
// instead of an uploaded image.
export const ServerIconColors = ['plum', 'crimson', 'amber', 'ochre', 'moss', 'pine', 'ocean', 'iris', 'violet', 'slate'] as const
export type ServerIconColor = (typeof ServerIconColors)[number]
/** Each colour's hex, for what the server draws itself (its card image, its page's band) and the app alike */
export const ServerIconHex: Record<ServerIconColor, string> = {
  plum: '#A3195E', crimson: '#C0183F', amber: '#C2410C', ochre: '#9A6300', moss: '#4A7A0E',
  pine: '#12795A', ocean: '#0B6E9E', iris: '#2F4FD0', violet: '#6D3AD8', slate: '#46536B',
}
/** A server's own colour: its icon's, else null (the instance's accent) */
export function serverColor(iconColor: string | null | undefined): string | null {
  return iconColor && iconColor in ServerIconHex ? ServerIconHex[iconColor as ServerIconColor] : null
}
export const ServerIconStyles = ['made', 'upload'] as const
export type ServerIconStyle = (typeof ServerIconStyles)[number]

/** Characters as a person counts them (an emoji or accented letter is one). */
export function graphemes(text: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new () => { segment: (t: string) => Iterable<{ segment: string }> } }).Segmenter
  return Seg ? Array.from(new Seg().segment(text), (s) => s.segment) : Array.from(text)
}

/** The icon's letters when none are chosen: the first letters of the first two words. */
export function serverInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const first = (w: string) => graphemes(w)[0] ?? ''
  return (words.length > 1 ? first(words[0]) + first(words[1]) : first(words[0] ?? '') || '?').toUpperCase()
}

// Up to two characters (letters or a symbol); empty means the initials.
export const ServerIconLabelSchema = z.string().trim().max(32)
  .refine((t) => graphemes(t).length <= 2, tk('Up to two letters or a symbol'))
  .transform((t) => t || null)

export const CreateServerSchema = z.object({
  name: z.string().min(1, tk('Server name is required')).max(100),
  description: z.string().max(500).optional(),
  iconColor: z.enum(ServerIconColors).optional(),
  iconLabel: ServerIconLabelSchema.nullable().optional(),
})

// No iconUrl: icons will come from the upload route and live on this
// instance. An arbitrary URL would let anyone with Manage server point the
// icon at a tracking pixel that logs every member who sees it.
export const UpdateServerSchema = z.object({
  name: z.string().trim().min(1, tk('Server name is required')).max(100).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  // Only accepted while the instance's verification is 'servers'.
  requireVerifiedEmail: z.boolean().optional(),
  // A made icon: its color and letters, and whether it (or the image) shows
  iconColor: z.enum(ServerIconColors).nullable().optional(),
  iconLabel: ServerIconLabelSchema.nullable().optional(),
  iconStyle: z.enum(ServerIconStyles).optional(),
  // Its banner at the top of the channel list and a phone's channel drawer (0.9.18), off until turned on
  bannerInApp: z.boolean().optional(),
  // A banner made here (0.9.21): a colour, a gradient or a pattern, with a line of text; null removes it. An uploaded one wins
  bannerDesign: BannerDesignSchema.nullable().optional(),
  // A public server's Search and sharing (0.9.18): its words for search results and shared links (empty: its name
  // and description), and whether search engines are asked to leave its page alone
  searchTitle: z.string().trim().max(70, tk('Keep the title under 70 characters')).nullable().optional().transform((t) => (t === undefined ? undefined : t || null)),
  searchDescription: z.string().trim().max(160, tk('Keep the description under 160 characters')).nullable().optional().transform((t) => (t === undefined ? undefined : t || null)),
  searchHidden: z.boolean().optional(),
})

export type Server = z.infer<typeof ServerSchema>
export type CreateServerInput = z.infer<typeof CreateServerSchema>
export type UpdateServerInput = z.infer<typeof UpdateServerSchema>

// Your server order (0.7.7): your servers' ids, top first.
export const ServerOrderSchema = z.object({ serverIds: z.array(z.string().uuid()).min(1).max(1000) })

// A profile for each server (0.7.7): a nickname, and optionally an avatar,
// banner and About of their own, shown only in that server.
export const NICKNAME_MAX = 32
export const NicknameSchema = z.string().trim().min(1, tk('Write a nickname, or clear it')).max(NICKNAME_MAX, tk('Keep it under 32 characters'))
export const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, tk('A color like #2f6f5e'))
export const ServerProfileSchema = z.object({
  nickname: NicknameSchema.nullable().optional(),
  bio: z.string().trim().max(190, tk('Keep it under 190 characters')).nullable().optional(),
  bannerColor: HexColorSchema.nullable().optional(),
  // A banner made in the app for this server (0.9.21); null removes it
  bannerDesign: BannerDesignSchema.nullable().optional(),
})
// Someone with Manage nicknames: their nickname, or their whole server profile cleared.
export const SetNicknameSchema = z.object({ nickname: NicknameSchema.nullable().optional(), clearProfile: z.boolean().optional() })

// ------------------------------------------------------------------
// Large servers (0.9.0): the member list comes in pages, and the app keeps
// the people it has seen in a cache rather than every member at once.
// ------------------------------------------------------------------
/** A server with this many members or fewer is loaded whole (one page) and searched in the app. */
export const FULL_MEMBER_LIST_UP_TO = 500
/** The most members one page of GET /members returns. */
export const MEMBER_PAGE_MAX = 500
/** The most ids one GET /members?ids= batch takes. */
export const MEMBER_BATCH_MAX = 100
/** The most people a name search (GET /members?q=) returns. */
export const MEMBER_SEARCH_MAX = 25
/** Channels and categories one server may have (the channel list isn't paged). */
export const MAX_CHANNELS_PER_SERVER = 500

/**
 * A server archive (0.9.2): a whole server as one zip, made by Server
 * settings → Export and read by Create a server → Import. `archive.json`
 * describes the server; each channel's messages are a file of JSON lines
 * under `channels/`; uploaded files, emoji and GIFs are files beside them.
 * People are named, never identified: an archive holds no accounts, so
 * everyone in it is a `p<number>` with a display name.
 */
export const ARCHIVE_FORMAT = 'slandr-server-archive'
/**
 * 2 since 0.9.11: permission sets carry the nine permissions of that release (a version 1 archive gets them by rule,
 * upgradePermissions). 3 since 0.9.18: a forum's layout and gallery view, Most reactions, a gallery's posts without a
 * title, Sensitive and pictures' alt text, which an older Slandr would drop or refuse; it says the archive is newer instead.
 * 4 since 0.9.21: the server's banner, its uploaded picture and the one made in the app, and whether it's shown at the
 * top of the channel list. Versions 1 to 3 still import (without a banner).
 */
export const ARCHIVE_VERSION = 4
/** The largest archive that can be made or uploaded: the zip format's limit without its 64-bit extension. */
export const ARCHIVE_MAX_BYTES = 4 * 1024 ** 3 - 64 * 1024 ** 2
/** What an import takes at most, so a hostile archive can't make a server no instance could hold. */
export const ARCHIVE_LIMITS = { channels: 500, roles: 250, emoji: 2000, gifs: 2000, sounds: 500, events: 200, people: 200_000, entries: 2_000_000, manifestBytes: 64 * 1024 ** 2, lineBytes: 256 * 1024 } as const
/** Days an export is kept for download. */
export const ARCHIVE_EXPORT_DAYS = 7

export interface ArchivePerson { id: string; name: string; bot?: boolean }
/** `seeded` (0.9.21): which of the roles a server is seeded with it is, kept through a move; an older archive has none */
export interface ArchiveRole { id: string; name: string; everyone: boolean; permissions: string; color: string | null; position: number; pickable: boolean; mentionable: boolean; members: string[]; seeded?: 'provost' | 'proctor' }
export interface ArchiveOverride { kind: 'role' | 'user'; subject: string; allow: string; deny: string }
export interface ArchiveChannel {
  id: string; name: string; type: 'text' | 'voice' | 'video' | 'pages' | 'category' | 'forum' | 'stage'; topic: string | null; position: number
  parentId: string | null; permissionsSynced: boolean; isPrivate: boolean; memberLimit: number | null; slowModeSeconds: number
  /** A voice channel's own number of people talking at once (0.9.18, part seven); null: off */
  talkLimit?: number | null
  overrides: ArchiveOverride[]; moderators: string[]
  /** The file of its messages, one JSON object a line, oldest first (text, voice and video channels, and a forum's posts with their replies) */
  messages: string | null
  /** A forum (0.9.11): what it asks of a post, how its list starts out, and its tags; its layout and where a gallery's view starts (0.9.18) */
  forum?: { requireTag: boolean; sort: 'activity' | 'newest' | 'reactions'; tags: { id: string; name: string; color: string | null; moderated: boolean }[]; layout?: 'list' | 'gallery'; galleryView?: 'masonry' | 'grid' | 'large' | 'list' }
  /** A page's pictures and files (0.9.6): the ones its text uses, each under the id the text names it by */
  pages?: { title: string; content: string; position: number; createdAt: string; updatedAt: string; files?: (ArchiveFile & { id: string })[] }[]
}
export interface ArchiveFile { name: string; type: string; bytes: number; width: number | null; height: number | null; /** Its path in the zip; null when files were left out */ file: string | null; /** A picture's alt text (0.9.18) */ alt?: string }
export interface ArchiveMessage {
  id: string; author: string | null; at: string; editedAt: string | null; parentId: string | null; content: string
  pinnedAt: string | null; repliesLocked?: boolean
  /** Its thread is locked (0.9.11) */
  threadLocked?: boolean
  /** Its pictures marked Sensitive (0.9.18) */
  sensitive?: boolean
  /** A forum's post (0.9.11): its title, its tags by their ids in the channel's `forum.tags`, and whether it's closed or pinned to the top */
  post?: { title: string; tags: string[]; closedAt: string | null; pinnedAt: string | null }
  /** A forwarded message (0.9.11): who wrote what it forwards (their name then), what it said and when. Where it came from isn't kept. */
  forward?: { author: string; content: string; at: string }
  reactions: { emoji: string; count: number }[]
  files: ArchiveFile[]
  poll?: { question: string; multiple: boolean; anonymous: boolean; endsAt: string; endedAt: string | null; answers: { text: string; emoji: string | null; votes: number }[] }
}
export interface ArchiveManifest {
  format: typeof ARCHIVE_FORMAT
  version: number
  exportedAt: string
  /** Where it came from, and the Slandr that made it */
  instance: string
  slandr: string
  includesFiles: boolean
  server: {
    name: string; description: string | null
    icon: { file: string | null; color: string | null; label: string | null; style: string | null }
    welcome: string; rules: string; rulesRequired: boolean; onboardingEnabled: boolean; pickQuestion: string; startChannels: string[]
    requireVerifiedEmail: boolean; newMemberWaitMinutes: number; newMemberNeedsEmail: boolean; spamLimits: boolean
    /** People talking at once in a new voice channel (0.9.18, part seven); null: off */
    talkLimitDefault?: number | null
    /** What it calls its owner (0.9.20); null: the default, "Principal". Checked again on import, as the Principal's own choice is */
    ownerTitle?: string | null
    /**
     * Its own theme (0.9.18, part ten): `light`, `dark` or `midnight`, or `own:<id>` for one of `themes`; null is each
     * member's own. One of the instance's installs doesn't travel (it's that instance's): null.
     */
    theme?: { wears: string | null; partner: string | null }
    /**
     * Its banner (version 4, 0.9.21): the uploaded picture (`file`, in the archive whatever `includesFiles` says, like the
     * icon), the one made in the app (`design`), and whether it's shown at the top of the channel list (`inApp`)
     */
    banner?: { file: string | null; design: BannerDesign | null; inApp: boolean }
  }
  people: ArchivePerson[]
  roles: ArchiveRole[]
  channels: ArchiveChannel[]
  emoji: { id: string; name: string; animated: boolean; file: string }[]
  gifs: { file: string; width: number; height: number; alt: string }[]
  /** The soundboard's sounds (0.9.11), each a file in the archive whatever `includesFiles` says, like emoji */
  sounds?: { id: string; name: string; file: string }[]
  /** Themes it uploaded for itself (0.9.18, part ten): each a theme package (theme.json and its fonts), checked again on import */
  themes?: { id: string; name: string; file: string }[]
  /** Scheduled events that hadn't ended (0.9.11); `channel` is the id of the stage or voice channel it's in, in `channels` */
  events?: { name: string; description: string; startsAt: string; endsAt: string | null; kind: 'stage' | 'voice' | 'place'; channel: string | null; place: string | null }[]
}
/** `summary.json`, the zip's last entry: what was written, so a reader can tell a whole archive from a cut-off one. */
export interface ArchiveSummary { channels: number; roles: number; emoji: number; messages: number; files: number; bytes: number }

/** An export or import as its page shows it. */
export interface ServerArchiveView {
  id: string
  kind: 'export' | 'import'
  /** An import waits as 'uploaded' until it's confirmed */
  status: 'uploaded' | 'working' | 'ready' | 'failed' | 'cancelled'
  /** Where an import reads from (0.9.10): an uploaded archive, or Discord through the owner's bot */
  source: 'archive' | 'discord'
  /** An uploaded archive, before it's imported: what it says it holds; or the Discord server as the bot saw it */
  preview?: {
    name: string; instance: string; exportedAt: string; includesFiles: boolean; channels: number; roles: number; emoji: number; messages: number; files: number
    /** Soundboard sounds and upcoming events (0.9.11) */
    sounds?: number; events?: number
    source?: 'archive' | 'discord'
    /** `media` (0.9.18): how many of `forums` are Discord media channels, and their names; they come as galleries */
    discord?: { guildId: string; members: number | null; since: string; stages: number; forums: number; media?: number; mediaNames?: string[]; icon: string | null }
  } | null
  includeFiles: boolean
  progress: { step: 'structure' | 'messages' | 'files' | 'finishing'; label?: string; done: number; total: number } | null
  /** `changed` (0.9.18): what came along as something else (a Discord media channel as a gallery, an announcement channel as a text channel) */
  /** `videos` (0.9.19, part twelve): the archive's videos still waiting their turn when it finished, and those that failed by then */
  report: { channels: number; roles: number; emoji: number; messages: number; files: number; sounds?: number; events?: number; videos?: { preparing: number; failed: number }; skipped: { what: string; why: string }[]; changed?: { what: string; why: string }[] } | null
  serverId: string | null
  size: number | null
  error: string | null
  createdAt: string
  readyAt: string | null
  expiresAt: string | null
}

// ------------------------------------------------------------------ public servers (0.9.10)
/** A public server as Find a server and the instance's front page show it. */
export interface PublicServerCard {
  id: string
  name: string
  description: string | null
  iconUrl: string | null
  iconColor: string | null
  iconLabel: string | null
  iconStyle: 'made' | 'upload' | null
  /** Null when the Principal keeps it to themselves */
  memberCount: number | null
  /** The server's own link (0.9.2), when it has one: its page is /s/<slug> */
  slug: string | null
  /** The invite its page sends a stranger through to sign up and land there (null only while it isn't public) */
  joinCode: string | null
  publicSince: string
  ageRestricted: boolean
  /** Its banner (0.9.18), 3 : 1; an animated one is its .anim.webp, with its first frame beside it at .webp */
  bannerUrl: string | null
  /** Its banner made in the app (0.9.21), drawn where there's no uploaded one */
  bannerDesign: BannerDesign | null
  /** A demo server (0.9.19), marked by an instance admin: the Demo tag beside its name */
  demo: boolean
  /** Its tour video (0.9.19): under Join on its page, a "Tour · m:ss" mark on its card */
  tour: ServerTour | null
  /** Signed in: whether you're in it already */
  member?: boolean
}
// ------------------------------------------------------------------ tour videos (0.9.19)
/** The longest a tour video may run, and the largest it may be uploaded at (MP4 or WebM; H.265 refused). */
export const TOUR_MAX_MS = 120_000
export const TOUR_MAX_BYTES = 100 * 1024 * 1024
/** A public server's tour video, as its page and its card show it. */
export interface ServerTour {
  url: string
  posterUrl: string
  durationMs: number
  width: number | null
  height: number | null
}
/** …and as Server settings → Search and sharing shows it, to Manage server. */
export interface ServerTourSettings extends ServerTour {
  contentType: string
  bytes: number
  codec: string | null
  fileName: string | null
  /** The frame its poster was taken at (null: the frame Slandr took, or a picture) */
  posterAtMs: number | null
  uploadedBy: { id: string; name: string } | null
  createdAt: string
}
/**
 * A tour video on its way (0.9.19, part twelve): waiting its turn (`ahead`: the videos before it), being prepared, or
 * failed (why, until it's dismissed or another is added). The tour shown meanwhile is the one before it, if any; the
 * public page shows nothing new until it's ready.
 */
export interface TourPending {
  state: 'waiting' | 'preparing' | 'failed'
  ahead: number
  fileName: string | null
  reason: 'unreadable' | 'cut-off' | 'too-large' | 'refused' | 'hevc' | 'long' | 'error' | 'gone' | 'no-keyframe' | null
  createdAt: string
}
/** "1:48": a tour's length as its marks say it. */
export function tourLength(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** A server's public state, for Server settings → Overview. */
export interface PublicState {
  public: boolean
  publicSince: string | null
  /** A request waiting on an Admin */
  askedAt: string | null
  /** The last decision against it, with the Admin's reason, until the Principal asks again */
  outcome: 'declined' | 'removed' | null
  note: string | null
  decidedAt: string | null
  showMemberCount: boolean
  slug: string | null
  /** The instance allows public servers at all */
  allowed: boolean
  /** You may turn it on yourself (you hold Public servers on the instance) */
  decides: boolean
  /** Search and sharing (0.9.18): its own words and picture, and what goes out without them */
  search: {
    title: string | null
    description: string | null
    /** A preview image of its own (null: its card) */
    image: string | null
    hidden: boolean
    /** Kept out whatever its switch says: 18+, or the whole instance kept out */
    ageRestricted: boolean
    instanceHidden: boolean
    /** The card the server draws itself: its banner over a strip with its icon and name, or those on its colour */
    cardUrl: string | null
    auto: { title: string; description: string }
  }
}
export const PublicActionSchema = z.object({
  action: z.enum(['ask', 'withdraw', 'on', 'off']).optional(),
  showMemberCount: z.boolean().optional(),
}).refine((a) => a.action !== undefined || a.showMemberCount !== undefined, { message: tk('Nothing to change') })
export const PublicDecisionSchema = z.object({ note: z.string().trim().max(500).optional() })
export const PublicMarkSchema = z.object({ ageRestricted: z.boolean() })
