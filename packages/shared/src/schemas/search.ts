import { z } from 'zod'
import type { AttachmentInfo, ReactionSummary } from './message.js'

// GET /api/servers/:serverId/search and /api/dms/:channelId/search (3.4, 2.3).
// The chips are fields of their own; the same filters can also be typed into
// q as from:, in: and has: (see parseSearch).
export const SearchQuerySchema = z.object({
  q: z.string().max(200).default(''),
  channelId: z.string().uuid().optional(),
  authorId: z.string().min(1).max(100).optional(),
  // has:link, has:file (any), has:image (3.4, 3.19)
  has: z.enum(['link', 'file', 'image']).optional(),
  // Only messages sent after this moment (the Date chip)
  after: z.coerce.date().optional(),
  // The next page: messages older than this one
  before: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(25),
})

export type SearchQuery = z.infer<typeof SearchQuerySchema>

export interface ParsedSearch {
  // The words to find, lowercased; each also matches longer words it starts
  terms: string[]
  // from:mara → people whose name starts with "mara"
  from?: string
  // in:build-log → that channel
  in?: string
  has?: 'link' | 'file' | 'image'
}

const MAX_TERMS = 10

/** The words of a search, lowercased, without punctuation. */
export function searchTerms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MAX_TERMS)
}

/** Splits "from:mara in:general drive" into its filters and its words. */
export function parseSearch(q: string): ParsedSearch {
  const parsed: ParsedSearch = { terms: [] }
  const words: string[] = []
  for (const token of q.trim().split(/\s+/)) {
    const op = /^(from|in|has):(.+)$/i.exec(token)
    if (!op) {
      words.push(token)
      continue
    }
    const [, key, value] = op
    const k = key.toLowerCase()
    if (k === 'from') parsed.from = value.replace(/^@/, '')
    else if (k === 'in') parsed.in = value.replace(/^#/, '').toLowerCase()
    else if (/^(links?|files?|images?|photos?)$/i.test(value)) {
      const v = value.toLowerCase()
      parsed.has = v.startsWith('link') ? 'link' : v.startsWith('file') ? 'file' : 'image'
    }
    else words.push(token)
  }
  parsed.terms = searchTerms(words.join(' '))
  return parsed
}

// ------------------------------------------------------------------ the Media view (0.9.18)
/**
 * GET /api/servers/:serverId/media: every picture in the server's channels you can read, newest first. `kind` is
 * 'pictures' until videos come; `before` is the last attachment of the page before, for the next page.
 */
export const MediaQuerySchema = z.object({
  channelId: z.string().uuid().optional(),
  authorId: z.string().min(1).max(100).optional(),
  // Pictures and videos, or one of the two (0.9.18)
  kind: z.enum(['all', 'pictures', 'videos']).default('all'),
  before: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(60),
})
export type MediaQuery = z.infer<typeof MediaQuerySchema>
/** How the Media view shows its pictures, each person's choice across servers */
export const MEDIA_VIEWS = ['masonry', 'grid'] as const
export type MediaView = (typeof MEDIA_VIEWS)[number]

/** One picture in the Media view, with the message it came in: who, where, when, its words and reactions. */
export interface MediaItem {
  attachment: AttachmentInfo
  /** Which of its message's pictures it is (from 0), and how many there are */
  index: number
  pictures: number
  message: {
    id: string
    channelId: string
    channelName: string
    /** A reply in a thread: the message it replies to */
    parentId: string | null
    authorId: string | null
    author: { id: string; name: string; image: string | null; bot?: boolean } | null
    importedAuthor: string | null
    content: string
    createdAt: string
    editedAt: string | null
    sensitive: boolean
    reactions: ReactionSummary[]
    /** People and roles it mentions, as the message's mentions are (<@id> named only if they're here) */
    mentions: { id: string; name: string | null; deleted: boolean; kind?: 'role'; color?: string | null }[]
    /** A gallery's or a forum's post: its first message carries it */
    post?: { title: string; firstLine: string; replies: number }
    /** A forward's copy: whose message it was, by the name they have now (or had then, their account gone) */
    forwardedFrom?: string
  }
}
export interface MediaPage { items: MediaItem[]; hasMore: boolean; total: number | null }
