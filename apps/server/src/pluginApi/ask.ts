import type { FastifyInstance } from 'fastify'
import { asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { InstancePermissions, Permissions, hasInstanceAccess, type ChannelType, type InstanceAccess, type InstancePermission, type Permission } from '@slandr/shared'
import { channels, servers } from '../db/index.js'
import { ageOpenSql, can, getServerAccess, seesEveryChannel, visibleChannelsSql, type ServerAccess } from '../lib/access.js'
import { getInstanceSettings } from '../lib/instance.js'
import { isDemo } from '../lib/demo.js'
import { ACTIVE_KEY } from '../socket/handlers/presence.js'

/**
 * What a plugin can ask Slandr (0.9.19 as modules' asks; the Plugin API's since 0.9.21, its types in
 * @slandr/plugin/server): who may do what, the names to show, and counts of people. A plugin can't import Slandr's own
 * code (the server is one bundled file) and shouldn't read its tables (their shape may change in any release), so
 * these are the answers it needs, kept in step with the tables here.
 *
 * Counts are of people, never of who: numbers only, demo accounts and bots (webhooks among them) always left out.
 * They're read from what Slandr already keeps (each account's last active time, the messages, reactions and votes),
 * so nothing new is stored about anyone; a call leaves nothing behind, so calls aren't in them. `since` is an instant:
 * where a day or a week starts is the plugin's to decide.
 */

/**
 * Not a demo account and not a bot: a condition, as SQL text, on an alias of the "user" table (`countedSql('u')` is
 * `("u".demo_at is null and not "u".is_bot)`), for a plugin's own queries (`sql.raw()` in Drizzle). Plain text, so it
 * fits whatever a plugin builds its SQL with; the alias is checked, so nothing else gets in.
 */
export function countedSql(alias: string): string {
  // Lower case only: quoted here, a mixed-case alias wouldn't be the one the plugin's query wrote unquoted
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`countedSql: "${alias}" isn't a lower-case table alias`)
  return `("${alias}".demo_at is null and not "${alias}".is_bot)`
}
const counted = sql.raw(countedSql('u'))

/** Every channel of the server, private ones included: whoever sees every channel, or administers (lib/access.ts's own test in visibleChannelsSql). */
const seesAll = (access: ServerAccess) => seesEveryChannel(access) || can(access, Permissions.ADMINISTRATOR)

export function pluginAsk(fastify: FastifyInstance) {
  const db = fastify.db
  const n = async (query: SQL) => Number((await db.execute<{ n: number | string }>(query)).rows[0]?.n ?? 0)

  /** The channels of a server someone with this access sees, or 'all' (the channel list's own rule: lib/access.ts). */
  async function channelsSeen(access: ServerAccess, userId: string, serverId: string): Promise<string[] | 'all'> {
    if (seesAll(access)) return 'all'
    const rows = await db.select({ id: channels.id }).from(channels).where(visibleChannelsSql(access, userId, serverId))
    return rows.map((r) => r.id)
  }

  return {
    /** Slandr's permission bits (`@slandr/interface`'s), so a plugin asks with them and copies none: on the instance, and in a server. */
    permissions: Object.freeze({ instance: InstancePermissions, server: Permissions }),
    access: {
      /**
       * What this person may do in a server (their permissions, rank, whether it's theirs), or null when they can't see
       * it. An instance Admin looking in without being a member gets their look's access: check `adminView` to tell a
       * member from an Admin looking in.
       */
      server: (userId: string, serverId: string): Promise<ServerAccess | null> => getServerAccess(db, userId, serverId),
      /**
       * The channels of a server this person can see, as ids, or 'all' when they see every one (its Principal, whoever
       * manages channels or administers, an instance Admin looking in): the rule the channel list follows, private
       * channels and channel moderators included. None ([]) when they can't see the server. Name a channel to someone
       * only when it's here.
       */
      async channels(userId: string, serverId: string): Promise<string[] | 'all'> {
        const access = await getServerAccess(db, userId, serverId)
        return access ? channelsSeen(access, userId, serverId) : []
      },
      /** Whether someone's instance access (`request.user.instance`) holds an instance permission: Slandr's own check (an account still to set a password holds none of what runs the instance). */
      instance: (instance: InstanceAccess | null | undefined, permission: InstancePermission): boolean => hasInstanceAccess(instance, permission),
      /** Whether a server access (from `access.server`) holds a permission, less what an instance Admin has locked there: Slandr's own can(). */
      can: (access: ServerAccess, permission: Permission): boolean => can(access, permission),
      /** Whether a server access sees every channel, private ones included: its Principal, an Admin looking in, or Manage channels (Administrator holds it). */
      seesEveryChannel: (access: ServerAccess): boolean => seesEveryChannel(access),
    },
    directory: {
      /**
       * Servers' names, whether each is public (since when: null while it isn't) and whether it's a demo server, and
       * its icon as Slandr draws it: a picture (`iconUrl`, a path on this instance), else its letters (`iconLabel`, null:
       * the name's first) on its colour (`iconColor`, one of `ServerIconColors` in `@slandr/shared`, such as 'ocean';
       * null: Slandr's own pick). Ids that aren't a server are left out.
       */
      async serverNames(ids: string[]): Promise<{ id: string; name: string; public: boolean; publicSince: Date | null; demo: boolean; iconUrl: string | null; iconColor: string | null; iconLabel: string | null }[]> {
        if (!ids.length) return []
        const rows = await db.select({ id: servers.id, name: servers.name, public: servers.public, publicSince: servers.publicSince, demoAt: servers.demoAt, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel })
          .from(servers).where(inArray(servers.id, [...new Set(ids)]))
        return rows.map((r) => ({ id: r.id, name: r.name, public: r.public, publicSince: r.public ? r.publicSince : null, demo: !!r.demoAt, iconUrl: r.iconUrl, iconColor: r.iconColor, iconLabel: r.iconLabel }))
      },
      /** Channels' names, kinds ('text', 'voice', 'forum'…) and the server each is in (name null: a direct message or a group, which have no name here). */
      async channelNames(ids: string[]): Promise<{ id: string; name: string | null; type: ChannelType; serverId: string | null }[]> {
        if (!ids.length) return []
        const rows = await db.select({ id: channels.id, name: channels.name, type: channels.type, serverId: channels.serverId }).from(channels).where(inArray(channels.id, [...new Set(ids)]))
        return rows.map((r) => ({ id: r.id, name: r.serverId ? r.name : null, type: r.type as ChannelType, serverId: r.serverId }))
      },
      /**
       * Every public server now, newest first, with when it became public, whether it's age-restricted and whether it's a
       * demo server (both among them: a page shown signed out leaves age-restricted ones out, as Slandr's front page
       * does): none while the instance has public servers off (no public pages then).
       */
      async publicServers(): Promise<{ id: string; name: string; publicSince: Date | null; ageRestricted: boolean; demo: boolean }[]> {
        if (!(await getInstanceSettings(db)).publicServers) return []
        const rows = await db.select({ id: servers.id, name: servers.name, publicSince: servers.publicSince, ageRestricted: servers.ageRestricted, demoAt: servers.demoAt }).from(servers)
          .where(eq(servers.public, true)).orderBy(desc(servers.publicSince), asc(servers.name))
        return rows.map((r) => ({ id: r.id, name: r.name, publicSince: r.publicSince, ageRestricted: r.ageRestricted, demo: !!r.demoAt }))
      },
    },
    people: {
      /** Whether an account is a demo account. */
      isDemo: (userId: string) => isDemo(db, userId),
      countedSql,
    },
    counts: {
      /** Accounts on the instance now: not deactivated, demo accounts and bots left out. */
      accountsNow: () => n(sql`select count(*)::int as n from "user" u where ${counted} and u.deactivated_at is null`),
      /** A server's members now, demo accounts and bots left out. */
      membersNow: (serverId: string) => n(sql`select count(*)::int as n from server_members m join "user" u on u.id = m.user_id where m.server_id = ${serverId} and ${counted}`),
      /**
       * People active since an instant: their last active time is since then, or they're connected now and were active
       * since (the time kept while they're connected is saved to the account when they go).
       */
      async activeSince(since: Date): Promise<number> {
        const at = since.getTime()
        const stamps = await fastify.redis.hgetall(ACTIVE_KEY)
        const now = Object.entries(stamps).filter(([, stamp]) => Number(stamp) >= at).map(([id]) => id)
        // The connected ones as one parameter (a JSON array), however many there are
        return n(sql`select count(*)::int as n from "user" u where ${counted} and (u.last_active_at >= ${since.toISOString()}${now.length ? sql` or u.id = any(array(select jsonb_array_elements_text(${JSON.stringify(now)}::jsonb)))` : sql``})`)
      },
      /**
       * Messages sent since an instant in servers' channels (deleted later or not; a thread's replies count in its
       * channel), and how many different people sent them: for each server, or with `serverId`, for each of its
       * channels. Only places with a message are listed. With `viewer` (a user id, with `serverId`), only the channels
       * that person can see (as `access.channels` says; none when they can't see the server) and may open (an
       * age-restricted channel only for an adult, as reading it is), so each can be named to them with its count.
       */
      async senders({ since, serverId, viewer }: { since: Date; serverId?: string; viewer?: string }): Promise<{ id: string; messages: number; senders: number }[]> {
        if (viewer && !serverId) throw new Error('counts.senders: a viewer goes with a serverId')
        let seen = sql``
        if (viewer && serverId) {
          const access = await getServerAccess(db, viewer, serverId)
          if (!access) return []
          // An age-restricted channel's count is something of its contents: only for those who may open it (lib/reads, search, mediaView)
          seen = seesAll(access) ? sql`and ${ageOpenSql(viewer)}` : sql`and ${visibleChannelsSql(access, viewer, serverId)} and ${ageOpenSql(viewer)}`
        }
        // "channels" unaliased: visibleChannelsSql is a condition on it
        const by = serverId ? sql`"channels".id` : sql`"channels".server_id`
        const rows = await db.execute<{ id: string; messages: number; senders: number }>(sql`
          select ${by} as id, count(*)::int as messages, count(distinct m.author_id)::int as senders
          from messages m join channels on "channels".id = m.channel_id join "user" u on u.id = m.author_id
          where m.created_at >= ${since.toISOString()} and "channels".server_id is not null ${serverId ? sql`and "channels".server_id = ${serverId}` : sql``} ${seen} and ${counted}
          group by 1 order by 2 desc`)
        return rows.rows.map((r) => ({ id: r.id, messages: Number(r.messages), senders: Number(r.senders) }))
      },
      /**
       * How many different people took part since an instant: sent a message, reacted or voted, in a server's channels
       * (with `serverId`, in that server's). Calls leave nothing to count.
       */
      tookPart: ({ since, serverId }: { since: Date; serverId?: string }) => {
        const at = since.toISOString()
        const inServer = serverId ? sql`c.server_id = ${serverId}` : sql`c.server_id is not null`
        return n(sql`select count(distinct p.id)::int as n from (
            select m.author_id as id from messages m join channels c on c.id = m.channel_id where m.created_at >= ${at} and ${inServer}
            union select r.user_id from message_reactions r join messages m on m.id = r.message_id join channels c on c.id = m.channel_id where r.created_at >= ${at} and ${inServer}
            union select v.user_id from poll_votes v join polls pl on pl.id = v.poll_id join messages m on m.id = pl.message_id join channels c on c.id = m.channel_id where v.created_at >= ${at} and ${inServer}
          ) p join "user" u on u.id = p.id where ${counted}`)
      },
    },
  }
}

export type PluginAsk = ReturnType<typeof pluginAsk>
