import { and, eq, inArray } from 'drizzle-orm'
import { EVERYONE_TOKEN, HERE_TOKEN, Permissions, ROLE_MENTION_PATTERN, mentionedRoleIds } from '@slandr/shared'
import { roles, type getDb } from '../db/index.js'
import { can, type ChannelAccess } from './access.js'
import { locksFor } from './locks.js'

type Db = ReturnType<typeof getDb>

/**
 * Mentions of many at once (0.7.5), as the sender may make them: @everyone
 * and @here only with Mention everyone, a role only if it's mentionable (or
 * with Mention everyone). Anything else is sent as plain text, as are all of
 * them in direct messages. While an instance Admin locks mentions of everyone
 * (0.9.21), Mention everyone is withheld and a role anyone may mention is
 * plain text too: it reads as written and notifies nobody.
 */
export async function allowedMentions(db: Db, content: string, access: ChannelAccess): Promise<string> {
  const groups = content.includes(EVERYONE_TOKEN) || content.includes(HERE_TOKEN)
  const roleIds = mentionedRoleIds(content)
  if (!groups && !roleIds.length) return content
  const all = !access.dm && can(access, Permissions.MENTION_EVERYONE)
  let out = all ? content : content.replaceAll(EVERYONE_TOKEN, '@everyone').replaceAll(HERE_TOKEN, '@here')
  if (!roleIds.length) return out
  const found = access.dm || !access.channel.serverId ? [] : await db.select({ id: roles.id, name: roles.name, mentionable: roles.mentionable }).from(roles)
    .where(and(eq(roles.serverId, access.channel.serverId), inArray(roles.id, roleIds)))
  const byId = new Map(found.map((r) => [r.id, r]))
  const silenced = !all && !!access.channel.serverId && !access.dm && !!(await locksFor(db, access.channel.serverId)).mentions
  out = out.replace(ROLE_MENTION_PATTERN, (token, id: string) => {
    const role = byId.get(id)
    if (!role) return '@deleted-role'
    return all || (role.mentionable && !silenced) ? token : `@${role.name}`
  })
  return out
}
