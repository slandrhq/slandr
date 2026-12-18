import { EventEmitter } from 'node:events'
import { z } from 'zod'
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { account, memberRoles, roles, serverMembers, servers, user, type DiscordRolesLook, type getDb } from '../db/index.js'
import { discordGet, snowflake } from './discord.js'
import { openSealed } from './secrets.js'
import { rehomeSoon } from './reports.js'

type Db = ReturnType<typeof getDb>
/** What this needs of Better Auth: a live access token for someone's connected account (refreshed if need be). */
export interface TokenSource { getAccessToken(args: { body: { accountId: string; userId: string } }): Promise<{ accessToken?: string | null; scopes?: string[] }> }

/**
 * Roles that follow people (0.9.10). A server moved from Discord keeps the
 * Discord server's id and each role's; when someone who signed in with
 * Discord is a member of such a server, Discord is asked, with their own
 * token and the `guilds.members.read` scope, which roles they hold there,
 * and the matching roles here are granted. It happens at their own sign-in
 * with Discord, when they join such a server, when they connect Discord to
 * their account, and when they press Check my Discord roles again; never
 * in the background, and nothing is kept about anyone who never comes.
 * Roles are only ever granted, never taken away.
 */
export const SCOPE = 'guilds.members.read'
/** The list of someone's Discord servers, asked for on a button only (Find my communities), never at sign-in. */
export const GUILDS_SCOPE = 'guilds'
const MemberSchema = z.object({ roles: z.array(snowflake).max(1000).default([]) }).passthrough()

export interface SyncOutcome { serverId: string; name: string; look: DiscordRolesLook | null; /** The roles granted just now, by id */ granted: string[] }
export const discordRoleEvents = new EventEmitter<{ granted: [{ userId: string; serverId: string; roleIds: string[] }] }>()

/** Someone's connected Discord account, and whether it may look at their memberships. */
export async function discordAccount(db: Db, userId: string) {
  const [row] = await db.select({ id: account.id, scope: account.scope }).from(account).where(and(eq(account.userId, userId), eq(account.providerId, 'discord'))).limit(1)
  if (!row) return null
  const scopes = (row.scope ?? '').split(/[,\s]+/)
  return { id: row.id, hasScope: scopes.includes(SCOPE), hasGuilds: scopes.includes(GUILDS_SCOPE) }
}

/**
 * The person's own Discord token: through Better Auth, which refreshes it
 * when it has run out (that needs the Discord sign-in to be set up, as it
 * is wherever an account was connected); else the stored token itself,
 * while it lasts.
 */
async function userToken(db: Db, tokens: TokenSource, accountId: string, userId: string): Promise<string | null> {
  try {
    const got = await tokens.getAccessToken({ body: { accountId, userId } })
    if (got.accessToken) return got.accessToken
  } catch { /* no Discord sign-in set up here, or the refresh failed: the stored token, below */ }
  const [row] = await db.select({ token: account.accessToken, until: account.accessTokenExpiresAt }).from(account).where(eq(account.id, accountId)).limit(1)
  if (!row?.token || (row.until && row.until.getTime() < Date.now())) return null
  // Sealed by Better Auth (under the current secret, or an earlier one still listed: 0.10.0, S97), or kept as it came
  return /^[0-9a-f]+$/i.test(row.token) && row.token.length % 2 === 0 ? (await openSealed(row.token))?.plain ?? null : row.token
}

/** The servers here that came from Discord and this person is in (or the ones named, of those). */
async function importedMemberships(db: Db, userId: string, only?: string[]) {
  return db.select({ serverId: servers.id, name: servers.name, guildId: servers.discordGuildId, look: serverMembers.discordRoles })
    .from(serverMembers).innerJoin(servers, eq(servers.id, serverMembers.serverId))
    .where(and(eq(serverMembers.userId, userId), isNotNull(servers.discordGuildId), only ? inArray(servers.id, only) : undefined))
}

/**
 * Look at Discord for the servers this person is in that came from there,
 * and grant what matches. `only` limits it to some servers (a join).
 * Returns what was found for each; nothing is recorded when Discord can't
 * be reached.
 */
export async function syncDiscordRoles(db: Db, tokens: TokenSource, userId: string, only?: string[]): Promise<SyncOutcome[]> {
  // A deactivated account is given nothing and nothing is written for it (0.10.0 F9, "W0-4, extended"): at its Discord
  // sign-in, after a join, or when it asks again. Discord isn't asked
  const [self] = await db.select({ deactivatedAt: user.deactivatedAt }).from(user).where(eq(user.id, userId)).limit(1)
  if (!self || self.deactivatedAt) return []
  const memberships = await importedMemberships(db, userId, only)
  if (!memberships.length) return []
  const linked = await discordAccount(db, userId)
  if (!linked) return memberships.map((m) => ({ serverId: m.serverId, name: m.name, look: m.look ?? null, granted: [] }))
  const now = new Date().toISOString()
  const record = async (serverId: string, look: DiscordRolesLook) => { await db.update(serverMembers).set({ discordRoles: look }).where(and(eq(serverMembers.userId, userId), eq(serverMembers.serverId, serverId))) }
  if (!linked.hasScope) {
    const out: SyncOutcome[] = []
    for (const m of memberships) { const look = { at: now, state: 'needs-scope' as const, roles: [] }; await record(m.serverId, look); out.push({ serverId: m.serverId, name: m.name, look, granted: [] }) }
    return out
  }
  const token = await userToken(db, tokens, linked.id, userId)
  if (!token) return memberships.map((m) => ({ serverId: m.serverId, name: m.name, look: m.look ?? null, granted: [] }))

  const out: SyncOutcome[] = []
  for (const m of memberships) {
    let member: z.infer<typeof MemberSchema> | null
    try {
      member = await discordGet(token, `/users/@me/guilds/${m.guildId}/member`, MemberSchema, { missing: true, bearer: true })
    } catch {
      // Discord couldn't be reached, or refused the token: say nothing new.
      out.push({ serverId: m.serverId, name: m.name, look: m.look ?? null, granted: [] })
      continue
    }
    if (!member) {
      const look = { at: now, state: 'not-member' as const, roles: [] }
      await record(m.serverId, look)
      out.push({ serverId: m.serverId, name: m.name, look, granted: [] })
      continue
    }
    const matching = member.roles.length
      ? await db.select({ id: roles.id, name: roles.name }).from(roles).where(and(eq(roles.serverId, m.serverId), inArray(roles.discordRoleId, member.roles), sql`${roles.position} > 0`))
      : []
    const held = new Set((await db.select({ roleId: memberRoles.roleId }).from(memberRoles).where(and(eq(memberRoles.userId, userId), eq(memberRoles.serverId, m.serverId)))).map((r) => r.roleId))
    const fresh = matching.filter((r) => !held.has(r.id))
    if (fresh.length) {
      await db.insert(memberRoles).values(fresh.map((r) => ({ userId, serverId: m.serverId, roleId: r.id }))).onConflictDoNothing()
      // Roles given from Discord (here, or at sign-in): who handles reports is checked after any change to roles (0.9.18)
      rehomeSoon([m.serverId])
    }
    const look: DiscordRolesLook = { at: now, state: matching.length ? 'granted' : 'none', roles: matching.map((r) => r.name) }
    await record(m.serverId, look)
    if (fresh.length) discordRoleEvents.emit('granted', { userId, serverId: m.serverId, roleIds: fresh.map((r) => r.id) })
    out.push({ serverId: m.serverId, name: m.name, look, granted: fresh.map((r) => r.id) })
  }
  await db.update(user).set({ updatedAt: new Date() }).where(eq(user.id, userId))
  return out
}

/** For Security: whether Discord is connected with the scope, and the last look at each imported server this person is in. */
export async function discordRolesView(db: Db, userId: string) {
  const linked = await discordAccount(db, userId)
  const memberships = await importedMemberships(db, userId)
  const [{ n: imported }] = await db.select({ n: sql<number>`count(*)::int` }).from(servers).where(isNotNull(servers.discordGuildId))
  return {
    connected: !!linked, hasScope: !!linked?.hasScope, hasGuilds: !!linked?.hasGuilds, imported: imported > 0,
    servers: memberships.map((m) => ({ id: m.serverId, name: m.name, look: m.look ?? null })),
  }
}

// ------------------------------------------------------------------ Find my communities from Discord
const GuildListSchema = z.array(z.object({ id: snowflake }).passthrough()).max(1000)
export class CommunitiesRefused extends Error {
  constructor(message: string, readonly code: 'NOT_CONNECTED' | 'NEEDS_SCOPE' | 'DISCORD') { super(message) }
}
export interface Community { id: string; name: string; description: string | null; iconUrl: string | null; iconColor: string | null; iconLabel: string | null; iconStyle: string | null; public: boolean; member: boolean }

/**
 * The servers here that came from Discord servers this person is in:
 * Discord's list of their servers (the `guilds` scope, asked for on the
 * button) compared with the imported servers, and dropped. Public or not,
 * each is theirs to join: they were in it there.
 */
export async function findCommunities(db: Db, tokens: TokenSource, userId: string): Promise<{ communities: Community[]; elsewhere: number }> {
  const linked = await discordAccount(db, userId)
  if (!linked) throw new CommunitiesRefused('Connect Discord to this account first.', 'NOT_CONNECTED')
  if (!linked.hasGuilds) throw new CommunitiesRefused('Discord hasn’t been asked for the list of your servers yet.', 'NEEDS_SCOPE')
  const token = await userToken(db, tokens, linked.id, userId)
  if (!token) throw new CommunitiesRefused('Discord doesn’t accept your sign-in any more. Connect Discord again.', 'DISCORD')
  let guilds: { id: string }[] | null
  try { guilds = await discordGet(token, '/users/@me/guilds?limit=200', GuildListSchema, { bearer: true }) } catch (err) { throw new CommunitiesRefused(err instanceof Error ? err.message : 'Discord couldn’t be asked just now.', 'DISCORD') }
  const ids = (guilds ?? []).map((g) => g.id)
  if (!ids.length) return { communities: [], elsewhere: 0 }
  const rows = await db.select({
    id: servers.id, name: servers.name, description: servers.description, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
    public: servers.public, guildId: servers.discordGuildId,
    member: sql<boolean>`exists (select 1 from ${serverMembers} where ${serverMembers.serverId} = ${servers.id} and ${serverMembers.userId} = ${userId})`,
  }).from(servers).where(inArray(servers.discordGuildId, ids)).orderBy(servers.name)
  const here = new Set(rows.map((r) => r.guildId))
  return { communities: rows.map(({ guildId: _g, ...r }) => r), elsewhere: ids.filter((id) => !here.has(id)).length }
}

/** Whether this person is in the Discord server a server here came from, asked of Discord now (their own token). */
export async function inItOnDiscord(db: Db, tokens: TokenSource, userId: string, serverId: string): Promise<boolean> {
  const [s] = await db.select({ guild: servers.discordGuildId }).from(servers).where(eq(servers.id, serverId)).limit(1)
  const linked = await discordAccount(db, userId)
  if (!s?.guild || !linked?.hasScope) return false
  const token = await userToken(db, tokens, linked.id, userId)
  if (!token) return false
  try { return !!(await discordGet(token, `/users/@me/guilds/${s.guild}/member`, MemberSchema, { missing: true, bearer: true })) } catch { return false }
}
