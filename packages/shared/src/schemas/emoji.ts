import { z } from 'zod'
import { tk } from '../i18n/index.js'
import { inEnglish, type Translate } from '../i18n/words.js'

// A server's own emoji (0.7.7): named like :wood_glue:, used only in that
// server. In a message it's the token <:name:id>, so a renamed emoji still
// shows and a deleted one falls back to its :name:.
export const EMOJI_NAME = /^[a-z0-9_]{2,32}$/
export const EmojiNameSchema = z.string().trim().toLowerCase().regex(EMOJI_NAME, tk('Letters, numbers and _ only, 2 to 32 of them'))
export const CUSTOM_EMOJI_PATTERN = /<:([a-z0-9_]{2,32}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/
export const customEmojiToken = (e: { id: string; name: string }) => `<:${e.name}:${e.id}>`
/** The ids of the server emoji a message uses. */
export const customEmojiIn = (content: string) => [...content.matchAll(new RegExp(CUSTOM_EMOJI_PATTERN.source, 'g'))].map((m) => m[2])
// A reaction with a server's emoji is stored as "custom:<id>".
export const customReaction = (id: string) => `custom:${id}`
export const CUSTOM_REACTION = /^custom:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
export interface ServerEmoji {
  id: string; name: string; url: string; animated: boolean; createdBy: { id: string; name: string } | null; createdAt: string
  /** Brought in by an import (0.9.19): from Discord, or from an archive; null for one uploaded here */
  importedFrom: 'discord' | 'archive' | null
}
export const RenameEmojiSchema = z.object({ name: EmojiNameSchema })

// Many at once (0.9.12): a zip of emoji, GIFs or sounds uploaded to a server, and the server's own downloaded as one.
// The zip holds nothing but the files: each file's name becomes its name.
export const MEDIA_ZIP_KINDS = ['emoji', 'gifs', 'sounds'] as const
export type MediaZipKind = (typeof MEDIA_ZIP_KINDS)[number]
/** The largest zip taken (the proxy in front allows a little more, for the form around it). */
export const MEDIA_ZIP_MAX_BYTES = 100 * 1024 * 1024
/** How many files of a zip are looked at; the rest are counted as not tried. */
export const MEDIA_ZIP_MAX_FILES = 500
/** Archives that aren't zips, by how their names end: picked by mistake often enough to be told what to do instead. */
export const OTHER_ARCHIVE = /\.(rar|7z|tar|gz|tgz|bz2|tbz2|xz|txz|zst)$/i
/** What to do with one, named by its file's name: said by the page before anything is sent, in the language of `t` (English without one). */
export const zipInstead = (file: string, t: Translate = inEnglish) => t('{{file}} isn’t a zip, and Slandr takes zip files. Extract it, zip the folder, and upload that.', { file })
/** What a zip upload did: how many were added, each file that wasn't with why, and how many weren't tried because the server was full. */
export interface MediaZipResult {
  kind: MediaZipKind
  added: number
  skipped: { file: string; why: string }[]
  notTried: number
  /** What the server holds now, and may hold */
  count: number
  limit: number
}
