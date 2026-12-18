import type { FastifyInstance } from 'fastify'
import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm'
import { SocketEvents, inEnglish, themeContrast, type Translate, type MyServerThemes, type ServerThemeRef, type ServerThemeUpload, type ThemeBase, type ThemeFile, type WornServerTheme } from '@slandr/shared'
import { instanceThemes, serverMembers, serverThemes, servers, user, type InstanceTheme, type ServerThemeRow, type getDb } from '../db/index.js'
import { serverRoom } from '../socket/handlers/presence.js'
import { fontKey } from './themes.js'
import { listFor } from './i18n.js'
import { countedMembersSql } from './demo.js'

type Db = ReturnType<typeof getDb>

/**
 * A server's own theme (0.9.18, part ten; shared/schemas/serverThemes.ts). What a server wears is a reference
 * (servers.theme, servers.theme_partner): Light, Dark or Midnight, one of the instance's installs, or one of its own
 * uploads (server_themes). Here those references become what the app is given: the checked file, with the package its
 * fonts are served from, and the contrast checks it fails now. A theme that fails one is never worn (asks 11): its
 * members see their own, and its moderators see why.
 */
const BUILT_IN_NAMES: Record<ThemeBase, string> = { light: 'Light', dark: 'Dark', midnight: 'Midnight' }

export type ParsedRef = { kind: 'built-in'; base: ThemeBase } | { kind: 'instance'; id: string } | { kind: 'server'; id: string }
export function parseRef(ref: string | null | undefined): ParsedRef | null {
  if (!ref) return null
  if (ref === 'light' || ref === 'dark' || ref === 'midnight') return { kind: 'built-in', base: ref }
  const m = /^(instance|server):([0-9a-f-]{36})$/.exec(ref)
  return m ? { kind: m[1] as 'instance' | 'server', id: m[2] } : null
}

// The checks a theme fails, kept by the row's id: a row is never edited (a replaced upload is a new row), and the
// checks only change with the code, which a restart brings
// (and by language, 0.9.20: the words are the reader's)
const failing = new Map<string, string[]>()
export function contrastFails(key: string, file: ThemeFile, t: Translate = inEnglish, language: string | null = null): string[] {
  const kept = `${language ?? 'en'}:${key}`
  let fails = failing.get(kept)
  if (!fails) {
    fails = themeContrast(file, t, listFor(language)).filter((line) => !line.ok).map((line) => line.text)
    failing.set(kept, fails)
  }
  return fails
}

export const builtInView = (base: ThemeBase): WornServerTheme => ({ ref: base, name: BUILT_IN_NAMES[base], base, kind: 'built-in', file: null, fails: [] })
export function instanceView(row: Pick<InstanceTheme, 'id' | 'name' | 'theme'>, t: Translate = inEnglish, language: string | null = null): WornServerTheme {
  const file = { ...row.theme, package: row.id }
  return { ref: `instance:${row.id}`, name: row.name, base: file.base, kind: 'instance', file, fails: contrastFails(`instance:${row.id}`, file, t, language) }
}
export function serverThemeView(row: Pick<ServerThemeRow, 'id' | 'name' | 'theme'>, t: Translate = inEnglish, language: string | null = null): WornServerTheme {
  const file = { ...row.theme, package: row.id }
  return { ref: `server:${row.id}`, name: row.name, base: file.base, kind: 'server', file, fails: contrastFails(`server:${row.id}`, file, t, language) }
}
export function uploadView(row: ServerThemeRow, by: { id: string; name: string } | null, t: Translate = inEnglish, language: string | null = null): ServerThemeUpload {
  const view = serverThemeView(row, t, language)
  return {
    id: row.id, name: row.name, author: row.theme.author ?? null, fileName: row.fileName, bytes: row.bytes, format: row.theme.slandrTheme,
    fonts: row.theme.fonts?.length ?? 0, uploadedBy: by, createdAt: row.createdAt.toISOString(), theme: view.file!, fails: view.fails,
  }
}

/**
 * What these references are now, for the servers that hold them: `pairs` is each reference with the server it's on (a
 * server's upload counts only on its own server). The answer is a lookup by server and reference; a theme that's gone,
 * or an install that's turned off, is null.
 */
export type WornLookup = (serverId: string, ref: string | null) => WornServerTheme | null
// (`t`, `language`: the reader's, for the checks' words where they're read: Server settings → Theme, 0.9.20)
export async function resolveRefs(db: Db, pairs: { serverId: string; ref: string | null }[], t: Translate = inEnglish, language: string | null = null): Promise<WornLookup> {
  const out = new Map<string, WornServerTheme | null>()
  const key = (serverId: string, ref: string) => `${serverId} ${ref}`
  const parsed = pairs.flatMap((p) => { const r = parseRef(p.ref); return r ? [{ serverId: p.serverId, ref: p.ref!, r }] : [] })
  const instanceIds = [...new Set(parsed.flatMap((p) => (p.r.kind === 'instance' ? [p.r.id] : [])))]
  const uploadIds = [...new Set(parsed.flatMap((p) => (p.r.kind === 'server' ? [p.r.id] : [])))]
  const installs = instanceIds.length ? await db.select().from(instanceThemes).where(and(inArray(instanceThemes.id, instanceIds), eq(instanceThemes.enabled, true))) : []
  const uploads = uploadIds.length ? await db.select().from(serverThemes).where(inArray(serverThemes.id, uploadIds)) : []
  for (const { serverId, ref, r } of parsed) {
    const install = r.kind === 'instance' ? installs.find((one) => one.id === r.id) : undefined
    const upload = r.kind === 'server' ? uploads.find((one) => one.id === r.id && one.serverId === serverId) : undefined
    out.set(key(serverId, ref), r.kind === 'built-in' ? builtInView(r.base) : install ? instanceView(install, t, language) : upload ? serverThemeView(upload, t, language) : null)
  }
  return (serverId, ref) => (ref ? out.get(key(serverId, ref)) ?? null : null)
}
/** One server's: what it wears and its partner. */
export async function wornBy(db: Db, serverId: string, wears: string | null, partner: string | null, t: Translate = inEnglish, language: string | null = null) {
  const look = await resolveRefs(db, [{ serverId, ref: wears }, { serverId, ref: partner }], t, language)
  return { worn: look(serverId, wears), partnerWorn: look(serverId, partner) }
}

/** GET /api/users/me/server-themes: every server of theirs that wears a theme or that they keep in their own. */
export async function myServerThemes(db: Db, userId: string): Promise<MyServerThemes> {
  const [me] = await db.select({ use: user.useServerThemes }).from(user).where(eq(user.id, userId)).limit(1)
  const rows = await db.select({ serverId: servers.id, wears: servers.theme, partner: servers.themePartner, own: serverMembers.ownThemeAt })
    .from(serverMembers).innerJoin(servers, eq(servers.id, serverMembers.serverId))
    .where(and(eq(serverMembers.userId, userId), or(isNotNull(servers.theme), isNotNull(serverMembers.ownThemeAt))))
  const look = await resolveRefs(db, rows.flatMap((r) => [{ serverId: r.serverId, ref: r.wears }, { serverId: r.serverId, ref: r.partner }]))
  const out: MyServerThemes = { useServerThemes: me?.use ?? true, servers: {} }
  for (const r of rows) out.servers[r.serverId] = { wears: look(r.serverId, r.wears), partner: look(r.serverId, r.partner), own: r.own?.toISOString() ?? null }
  return out
}

/** A server's theme changed: its members ask what to wear again (and an open Theme page reloads). */
export const announceServerTheme = (fastify: FastifyInstance, serverIds: string | string[]) => {
  const ids = [...new Set(Array.isArray(serverIds) ? serverIds : [serverIds])]
  if (ids.length) fastify.io.to(ids.map(serverRoom)).emit(SocketEvents.SERVER_THEME, { serverId: ids.length === 1 ? ids[0] : null })
}

/**
 * A reference no longer stands (an install turned off or removed, an upload removed): every server wearing it goes
 * back to each member's own, and one with it as a partner loses the partner. The servers it reached, announced.
 */
export async function takeOffRef(fastify: FastifyInstance, ref: ServerThemeRef): Promise<{ id: string; name: string }[]> {
  const db = fastify.db
  const worn = await db.update(servers).set({ theme: null, themePartner: null }).where(eq(servers.theme, ref)).returning({ id: servers.id, name: servers.name })
  const paired = await db.update(servers).set({ themePartner: null }).where(eq(servers.themePartner, ref)).returning({ id: servers.id, name: servers.name })
  const reached = [...worn, ...paired]
  announceServerTheme(fastify, reached.map((s) => s.id))
  return worn
}

/** An upload's fonts, out of storage (its row is gone or going). */
export async function removeUploadFiles(fastify: FastifyInstance, rows: Pick<ServerThemeRow, 'id' | 'theme'>[]) {
  for (const row of rows) for (const f of row.theme.fonts ?? []) await fastify.storage.remove(fontKey(row.id, f.file)).catch(() => undefined)
}

/** A server going: its uploads' fonts go first (the rows cascade with it). */
export async function removeServerThemeFiles(fastify: FastifyInstance, serverId: string) {
  await removeUploadFiles(fastify, await fastify.db.select({ id: serverThemes.id, theme: serverThemes.theme }).from(serverThemes).where(eq(serverThemes.serverId, serverId)))
}

/** The uploads of one server, newest last, with who uploaded each. */
export async function uploadsOf(db: Db, serverId: string, t: Translate = inEnglish, language: string | null = null): Promise<ServerThemeUpload[]> {
  const rows = await db.select({ row: serverThemes, byId: user.id, byName: user.name }).from(serverThemes).leftJoin(user, eq(user.id, serverThemes.uploadedBy))
    .where(eq(serverThemes.serverId, serverId)).orderBy(asc(serverThemes.createdAt))
  return rows.map((r) => uploadView(r.row, r.byId ? { id: r.byId, name: r.byName! } : null, t, language))
}

/** Instance admin → Themes: every server's uploads, with the server, who uploaded it and how many members see it. */
export async function uploadsAcross(db: Db) {
  return db.select({
    row: serverThemes, byId: user.id, byName: user.name,
    server: { id: servers.id, name: servers.name, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle, wears: servers.theme, partner: servers.themePartner },
    // Demo accounts (0.9.19) left out, as in every count
    members: countedMembersSql(servers.id),
  }).from(serverThemes).innerJoin(servers, eq(servers.id, serverThemes.serverId)).leftJoin(user, eq(user.id, serverThemes.uploadedBy))
    .orderBy(asc(serverThemes.createdAt))
}
