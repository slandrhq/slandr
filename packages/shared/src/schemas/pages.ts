import { z } from 'zod'
import { FILLED_IN_LATER, tk } from '../i18n/index.js'

// Pages (0.7.4): channels of Markdown pages, drawn by parseDocument.
export const PAGE_TITLE_MAX = 100
export const PAGE_MAX_LENGTH = 100_000
export const PAGE_NOTE_MAX = 200
export const PAGES_PER_CHANNEL_MAX = 200
// Pictures and files uploaded to a page (0.9.6), kept with it and its history.
export const PAGE_FILES_MAX = 100
const PAGE_FILE = /^\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([^\s()/?#]+)$/i
/** A link to an upload on this instance: its id and name, else null. */
export function uploadLink(href: string): { id: string; filename: string } | null {
  const m = PAGE_FILE.exec(href)
  if (!m) return null
  try { return { id: m[1], filename: decodeURIComponent(m[2]) } } catch { return { id: m[1], filename: m[2] } }
}
/** The Markdown for an upload, as the editor puts it in: a picture shown, or a link to download. */
export function uploadMarkdown(file: { url: string; filename: string; image: boolean }) {
  // Brackets in the name would end the link early.
  const url = file.url.replace(/\(/g, '%28').replace(/\)/g, '%29')
  const text = (file.image ? file.filename.replace(/\.[^.]*$/, '') : file.filename).replace(/[[\]\n]/g, ' ').trim() || 'file'
  return file.image ? `![${text}](${url})` : `[${text}](${url})`
}
// One editor at a time: the open editor renews its lock; one that stops
// being renewed (a closed laptop, a lost connection) lets go after this.
export const PAGE_LOCK_SECONDS = 120
export const PAGE_LOCK_RENEW_SECONDS = 30

const PageTitleSchema = z.string().trim().min(1, tk('Give the page a title')).max(PAGE_TITLE_MAX, tk('Keep the title under {{max}} characters', FILLED_IN_LATER))
const PageContentSchema = z.string().max(PAGE_MAX_LENGTH, tk('Keep a page under {{max, number}} characters', FILLED_IN_LATER))

export const CreatePageSchema = z.object({
  title: PageTitleSchema,
  content: PageContentSchema.default(''),
})

export const SavePageSchema = z.object({
  title: PageTitleSchema,
  content: PageContentSchema,
  // The version the editor started from: a save over a newer one is refused
  // with both texts, so nothing is lost silently.
  baseVersion: z.number().int().min(1),
  // What changed, shown in History (optional)
  note: z.string().trim().max(PAGE_NOTE_MAX).optional(),
})

export const ReorderPagesSchema = z.object({ pageIds: z.array(z.string().uuid()).min(1).max(PAGES_PER_CHANNEL_MAX) })

export interface PageAuthor { id: string; name: string; image: string | null }

/** Who's editing a page, until when (renewed while their editor is open). */
export interface PageLock { userId: string; name: string; until: string }

/** A page in its channel's list. */
export interface PageSummary {
  id: string
  channelId: string
  title: string
  position: number
  version: number
  updatedAt: string
  updatedBy: PageAuthor | null
  // Changed since you last read it, by someone else
  updated: boolean
  lock: PageLock | null
  // Its discussion: the thread under this message (3.60)
  threadRootId: string
}

/** A page, opened. */
export interface Page extends PageSummary {
  content: string
  createdAt: string
  replyCount: number
}

export interface PageVersionSummary {
  version: number
  title: string
  note: string | null
  author: PageAuthor | null
  createdAt: string
  // Restored from this earlier version
  restoredFrom: number | null
}

export interface PageVersion extends PageVersionSummary { content: string }
