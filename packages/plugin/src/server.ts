/**
 * @slandr/plugin/server: what a plugin's server side is written against (the Plugin API, version 1).
 *
 * A plugin is a module whose default export is a `Plugin`, named in SLANDR_PLUGINS. Slandr loads it into its server
 * process, runs its migrations after Slandr's own, and calls `register(ctx)` with a `PluginContext`: what the Plugin
 * API supports and permits a plugin to use of Slandr. These are types and a few small helpers, under the MIT License;
 * Slandr's implementation of them (AGPL) is checked against these types, so the two can't drift apart.
 *
 * **Guard rails, not a sandbox.** Slandr's checks (the migration check, the Redis wrapper, the router) catch a
 * plugin's mistakes: tables, keys or channels outside its own prefix. They don't stop a plugin written to get round
 * them. A plugin is trusted code an Admin chooses to install, since it runs in Slandr's own process, with the
 * server's privileges. The Plugin API is what's supported and permitted, not a boundary.
 *
 * node-postgres and ioredis are third-party libraries the interface names: a plugin's database is a node-postgres
 * pool's `query` and `connect`, and its Redis a narrowed ioredis connection (`PluginRedis`).
 */
import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import type { ChannelType, InstanceAccess, InstancePermission, InstancePermissions, Permission, Permissions } from '@slandr/interface'

/**
 * The Plugin API's version (its own, not Slandr's). A plugin says which major it was written for (`api: 1`).
 * @since 0.9.21
 */
export const API_VERSION = '1.0.0'
/**
 * The major a plugin declares; Slandr refuses to load another, saying so.
 * @since 0.9.21
 */
export const API_MAJOR = 1

/**
 * A plugin's name: lower-case letters and digits, a letter first, in words joined by single dashes
 * (`candr-insights`), 2 to 40 characters. No two dashes together and none at the end, so no name's table prefix is
 * the start of another's.
 * @since 0.9.21
 */
export const PLUGIN_NAME = /^(?=.{2,40}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
/**
 * Names no plugin may have: Slandr's own words (`plugin` would emit `plugin:ready`, Slandr's event).
 * @since 0.9.21
 */
export const RESERVED_PLUGIN_NAMES: readonly string[] = ['plugin', 'plugins', 'slandr', 'core', 'api', 'instance', 'test']

/**
 * What a plugin's name gives it: its tables' prefix, its Redis keys', its routes' and its events'.
 * @since 0.9.21
 */
export interface PluginPrefixes {
  /**
   * `candr-insights` → `plugin_candr_insights__`: every table, index, sequence and type its migrations
   * make starts with it. Slandr names none of its own `plugin_…`, and the double underscore ends a name's part (a name
   * has no two dashes together), so no plugin's prefix covers another's.
   */
  table: string
  /**
   * `plugin:candr-insights:`: every key of its Redis connection starts with it, by itself. Its channels do too, after
   * the instance's own prefix (`slandr:<database>:plugin:candr-insights:<channel>` on the wire), since pub/sub ignores
   * the database number: two instances on one Redis don't hear each other's plugins. The plugin names a channel
   * without either.
   */
  redis: string
  /** `/api/plugins/candr-insights`: where its routes are. */
  routes: string
  /** `candr-insights:`: the events it emits are named `<name>:<event>`. */
  events: string
}

/**
 * Whether a name may be a plugin's: PLUGIN_NAME, and none of RESERVED_PLUGIN_NAMES.
 * @since 0.9.21
 */
export const isPluginName = (name: string) => PLUGIN_NAME.test(name) && !RESERVED_PLUGIN_NAMES.includes(name)

/**
 * The prefixes a plugin's name gives it. Throws for a name that isn't one (isPluginName).
 * @since 0.9.21
 */
export function prefixesOf(name: string): PluginPrefixes {
  if (!isPluginName(name)) throw new Error(`A plugin's name is lower-case letters and digits in words joined by single dashes, a letter first, 2 to 40 characters, and not one of Slandr's own (${RESERVED_PLUGIN_NAMES.join(', ')}): "${name}"`)
  return { table: `plugin_${name.replace(/-/g, '_')}__`, redis: `plugin:${name}:`, routes: `/api/plugins/${name}`, events: `${name}:` }
}

// ---------------------------------------------------------------- who is asking

/**
 * Who sent a request to a plugin's routes (`request.viewer`), or null when nobody is signed in. A public shape: an
 * account's id, whether it's deactivated, a demo account or a bot, and its instance access.
 * @since 0.9.21
 */
export interface Viewer {
  id: string
  /** A deactivated account can sign in, but reaches only what brings it back. */
  deactivated: boolean
  /** A demo account (signed in with its token), which Slandr counts nowhere. */
  demo: boolean
  /** A bot, connected with its token. */
  bot: boolean
  /** Its instance rank and permissions: check them with `ctx.access.instance`. */
  instance: InstanceAccess
}

// ---------------------------------------------------------------- its routes

/**
 * The headers a plugin's request never carries (lower case): the session's cookie, a bot's token, a proxy's
 * credentials. A plugin knows who's asking from `request.viewer`.
 * @since 0.9.21
 */
export const CREDENTIAL_HEADERS: readonly string[] = Object.freeze(['cookie', 'authorization', 'proxy-authorization'])

/**
 * A request to one of a plugin's routes, as the router hands it over.
 * @since 0.9.21
 */
export interface PluginRequest {
  /** Who sent it: null when nobody is signed in. */
  viewer: Viewer | null
  /** The path's named parts (`/servers/:serverId` → `{ serverId }`). */
  params: Record<string, string>
  /** The query string, parsed. */
  query: Record<string, string | string[] | undefined>
  /** The body, parsed from JSON (undefined without one). */
  body: unknown
  /**
   * Its headers, lower case, without the credentials it came with (CREDENTIAL_HEADERS: `cookie`, `authorization`,
   * `proxy-authorization`). Who's asking is `viewer`.
   */
  headers: Readonly<Record<string, string | string[] | undefined>>
  method: string
  /** Its path and query, as asked. */
  url: string
}

/**
 * The answer to a request. Return a value from the handler to answer it as JSON (200), or use these first.
 * @since 0.9.21
 */
export interface PluginReply {
  /** The status code (200 unless set). */
  status(code: number): PluginReply
  /**
   * A header of the answer. `Set-Cookie`, and `Clear-Site-Data` naming `"cookies"` or `"*"`, are refused (it throws):
   * Slandr's session is Slandr's. However the answer is made, one that would set or clear a cookie becomes an error.
   */
  header(name: string, value: string): PluginReply
  /**
   * Answer now with this (JSON for an object, as it is for a string); return the reply from the handler after it. A web
   * `Response` is refused (it throws): its headers would go out unread.
   */
  send(payload?: unknown): PluginReply
  /** Whether it has been sent. */
  readonly sent: boolean
}

/**
 * A route's handler. What it returns is the answer (JSON; a web `Response` is refused); a thrown error answers as Slandr's
 * own routes' errors do.
 * @since 0.9.21
 */
export type PluginHandler = (request: PluginRequest, reply: PluginReply) => unknown

/**
 * A plugin's routes, under `/api/plugins/<name>`: a path such as `/week` or `/servers/:serverId`.
 * @since 0.9.21
 */
export interface PluginRouter {
  get(path: string, handler: PluginHandler): void
  post(path: string, handler: PluginHandler): void
  put(path: string, handler: PluginHandler): void
  patch(path: string, handler: PluginHandler): void
  delete(path: string, handler: PluginHandler): void
}

// ---------------------------------------------------------------- its Redis

/**
 * The commands a plugin's Redis connection runs: each names its keys, which are put under `plugin:<name>:` by
 * themselves. Anything else is refused (an error, nothing sent): commands over the whole database (KEYS, SCAN,
 * FLUSHDB, FLUSHALL, SELECT, CONFIG, INFO…), scripts (EVAL, EVALSHA, SCRIPT, FUNCTION), SORT (it reads other keys),
 * pub/sub outside its own channels, blocking reads, and a connection of its own (duplicate, quit).
 * @since 0.9.21
 */
export const REDIS_COMMANDS = [
  'get', 'set', 'setex', 'psetex', 'setnx', 'getset', 'getdel', 'getex', 'mget', 'mset', 'msetnx', 'append', 'strlen', 'getrange', 'setrange',
  'incr', 'incrby', 'incrbyfloat', 'decr', 'decrby',
  'del', 'unlink', 'exists', 'type', 'rename', 'renamenx', 'expire', 'expireat', 'pexpire', 'pexpireat', 'persist', 'ttl', 'pttl',
  'hget', 'hset', 'hsetnx', 'hmget', 'hmset', 'hdel', 'hexists', 'hgetall', 'hkeys', 'hvals', 'hlen', 'hincrby', 'hincrbyfloat', 'hstrlen', 'hscan',
  'lpush', 'rpush', 'lpushx', 'rpushx', 'lpop', 'rpop', 'llen', 'lrange', 'lindex', 'lset', 'lrem', 'ltrim', 'linsert', 'lpos', 'lmove', 'rpoplpush',
  'sadd', 'srem', 'smembers', 'sismember', 'smismember', 'scard', 'spop', 'srandmember', 'smove', 'sinter', 'sunion', 'sdiff', 'sinterstore', 'sunionstore', 'sdiffstore', 'sscan',
  'zadd', 'zrem', 'zscore', 'zmscore', 'zincrby', 'zcard', 'zcount', 'zrange', 'zrangebyscore', 'zrevrange', 'zrevrangebyscore', 'zrank', 'zrevrank',
  'zremrangebyscore', 'zremrangebyrank', 'zpopmin', 'zpopmax', 'zunionstore', 'zinterstore', 'zscan',
  'pfadd', 'pfcount', 'pfmerge',
] as const
/** @since 0.9.21 */
export type RedisCommand = (typeof REDIS_COMMANDS)[number]

/**
 * A transaction or a pipeline of its own commands: each queued (with the same refusals), then `exec`.
 * @since 0.9.21
 */
export type PluginPipeline = { [K in RedisCommand]: (...args: (string | number | Buffer)[]) => PluginPipeline } & {
  exec(): Promise<[error: Error | null, result: unknown][] | null>
}

/**
 * A plugin's Redis: its own connection, narrowed to REDIS_COMMANDS (ioredis's own signatures), with every key under
 * `plugin:<name>:` by itself, and these, kept inside its prefix too:
 * @since 0.9.21
 */
export type PluginRedis = Pick<Redis, RedisCommand> & {
  /** Its own keys matching a pattern (KEYS under its prefix), the prefix taken off. For a few keys, not a big list. */
  keys(pattern: string): Promise<string[]>
  /** SCAN under its prefix: `scan(cursor, 'MATCH', pattern?, 'COUNT', n?)`, the keys' prefix taken off. */
  scan(cursor: string | number, ...args: (string | number)[]): Promise<[cursor: string, keys: string[]]>
  /** Publish on one of its own channels (`<channel>`, `slandr:<db>:plugin:<name>:<channel>` on the wire): how a plugin's nodes tell each other. */
  publish(channel: string, message: string): Promise<number>
  /** Hear one of its own channels; resolves to a function that stops hearing it. */
  subscribe(channel: string, listener: (message: string, channel: string) => void): Promise<() => Promise<void>>
  multi(): PluginPipeline
  pipeline(): PluginPipeline
}

/**
 * What a person may do in a server (`ctx.access.server`).
 * @since 0.9.21
 */
export interface ServerAccess {
  /** The server is theirs (its Principal). */
  isOwner: boolean
  /** Their server permissions, 64-bit: check them with `ctx.access.can`, which also leaves out what is withheld. */
  permissions: bigint
  /** Their highest role's position (0: only @everyone); the Principal outranks every role (Infinity). */
  rank: number
  /** Not a member: an instance Admin looking in, read-only ('view') or as a moderator ('moderate'). */
  adminView?: 'view' | 'moderate'
  /** Bits an instance Admin has locked in this server: nobody holds them there. */
  withheld?: bigint
}

// ---------------------------------------------------------------- events

/**
 * An audit log entry, right after it's written (the `audit` event, and what `ctx.audit.write` gives back).
 * @since 0.9.21
 */
export interface AuditEvent {
  id: string
  /** 'roles', 'moderation', 'servers', 'access', 'badges', 'hosting', or a plugin's own. */
  category: string
  /** What was done: 'member.ban', 'server.lock'… */
  action: string
  /** Who did it; null for the server's own doing. */
  actorId: string | null
  /** The server it happened in; null for the instance itself. */
  serverId: string | null
  /** The person it was done to, if anyone. */
  targetId: string | null
  /** What else was written down with it (names as they were, the reason). */
  details: Record<string, unknown>
  at: Date
}

/**
 * What may be deleted: what a deletion guard is asked about, and the `deleting` event.
 * @since 0.9.21
 */
export type DeletionKind = 'message' | 'channel' | 'server' | 'page' | 'attachment' | 'account' | 'bot' | 'group' | 'avatar' | 'audit' | 'report' | 'held'

/** @since 0.9.21 */
export interface Deletion {
  kind: DeletionKind
  /** What's going: its ids (an avatar's: its account's). */
  ids: string[]
  serverId?: string | null
  channelId?: string | null
  /** Who asked; null for the server's own sweeps. */
  actorId: string | null
  /**
   * 'deleted' (asked for), 'deactivated' (an account paused), 'swept' (unsent files past a day, records past their
   * time), 'left' (the last person left a group), 'cleanup' (removed to make room from Control panel → Storage).
   */
  reason: 'deleted' | 'deactivated' | 'swept' | 'left' | 'cleanup'
}

/**
 * What the account is, on every event about a person: a listener that counts people leaves both out.
 * @since 0.9.21
 */
export interface PersonFlags {
  demo: boolean
  bot: boolean
}

/**
 * The kind of invite an account or a membership came by. 'host' makes a Host; 'instance' is an invite to the instance alone.
 * @since 0.9.21
 */
export type InviteKind = 'public_join' | 'vanity' | 'server' | 'instance' | 'host'
/**
 * Which of the instance's public pages led to a sign-up: its front page, or a public server's page.
 * @since 0.9.21
 */
export type SignUpFrom = 'front' | { serverId: string }
/**
 * How someone joined: 'public_join' a public server's Join link, 'public' its join button signed in, 'invite' any
 * other invite, 'vanity' its vanity link, 'discord' with their Discord roles, 'bot' a bot added; null when nothing says.
 * @since 0.9.21
 */
export type JoinVia = 'public_join' | 'public' | 'invite' | 'vanity' | 'discord' | 'bot' | null

/** @since 0.9.21 */
export interface PageServed { page: 'front' | 'server'; serverId: string | null; crawler: boolean }
/** @since 0.9.21 */
export interface PagePressed { page: 'front' | 'server'; serverId: string | null; button: 'join' | 'register'; crawler: boolean }
/** @since 0.9.21 */
export interface AccountCreated extends PersonFlags { userId: string; via: 'email' | 'provider' | 'admin'; invite: { kind: InviteKind; serverId: string | null } | null; from: SignUpFrom | null }
/** @since 0.9.21 */
export interface AccountGone extends PersonFlags { userId: string; how: 'deleted' | 'deactivated' }
/** @since 0.9.21 */
export interface MemberJoined extends PersonFlags { userId: string; serverId: string; via: JoinVia; atSignUp: boolean }
/** @since 0.9.21 */
export interface MemberLeft extends PersonFlags { userId: string; serverId: string; how: 'left' | 'removed' | 'banned' }
/**
 * `lastActiveAt`: when they were last active before now (null: never). Told again as their activity crosses each quarter hour.
 * @since 0.9.21
 */
export interface PersonConnected extends PersonFlags { userId: string; lastActiveAt: Date | null }
/**
 * Someone took part in a server's channel (never a direct message or a group).
 * @since 0.9.21
 */
export interface TookPart extends PersonFlags { userId: string; serverId: string; channelId: string }

/**
 * What people do, by name: ids, flags and kinds, never what was written, an address or a user agent. Each is told
 * after what it tells of is saved. Days are the listener's: Slandr gives instants.
 * @since 0.9.21
 */
export type PeopleEvents = {
  'page.served': [PageServed]
  'page.pressed': [PagePressed]
  'account.created': [AccountCreated]
  'account.gone': [AccountGone]
  'member.joined': [MemberJoined]
  'member.left': [MemberLeft]
  'person.connected': [PersonConnected]
  'message.posted': [TookPart]
  'reaction.added': [TookPart]
  'poll.voted': [TookPart]
  'call.joined': [TookPart]
}

/**
 * Every event a plugin can hear, by name, with what it carries.
 * @since 0.9.21
 */
export type PluginEvents = {
  audit: [AuditEvent]
  deleting: [Deletion]
  /** A plugin finished registering. */
  'plugin:ready': [{ name: string }]
} & PeopleEvents

/**
 * A listener. It runs inline, as the event is told, so it must be quick; one that throws or rejects is logged, and the others still run.
 * @since 0.9.21
 */
export type Listener<A extends unknown[]> = (...args: A) => void | Promise<void>

/**
 * The event bus.
 * @since 0.9.21
 */
export interface PluginEventBus {
  on<K extends keyof PluginEvents>(event: K, listener: Listener<PluginEvents[K]>): void
  /** Another plugin's events, `<name>:<event>`. */
  on(event: `${string}:${string}`, listener: Listener<[unknown]>): void
  off<K extends keyof PluginEvents>(event: K, listener: Listener<PluginEvents[K]>): void
  off(event: `${string}:${string}`, listener: Listener<[unknown]>): void
  /** Tell an event of your own: `<your name>:<event>` (another name is refused). */
  emit(event: `${string}:${string}`, payload: unknown): void
}

// ---------------------------------------------------------------- what a plugin may ask

/** @since 0.9.21 */
export interface PluginAccess {
  /**
   * What this person may do in a server, or null when they can't see it. An instance Admin looking in without being a
   * member gets their look's access: check `adminView` to tell a member from an Admin looking in.
   */
  server(userId: string, serverId: string): Promise<ServerAccess | null>
  /** The channels of a server this person can see, as ids, or 'all' when they see every one; [] when they can't see the server. */
  channels(userId: string, serverId: string): Promise<string[] | 'all'>
  /** Whether someone's instance access (`request.viewer.instance`) holds an instance permission: Slandr's own check. */
  instance(instance: InstanceAccess | null | undefined, permission: InstancePermission): boolean
  /** Whether a server access holds a permission, less what an instance Admin has locked there: Slandr's own check. */
  can(access: ServerAccess, permission: Permission): boolean
  /** Whether a server access sees every channel, private ones included: its Principal, an Admin looking in, or Manage channels. */
  seesEveryChannel(access: ServerAccess): boolean
}

/**
 * Slandr's permission bits, for `access.instance` and `access.can`: the very objects `@slandr/interface` exports.
 * @since 0.9.21
 */
export interface PluginPermissions {
  readonly instance: typeof InstancePermissions
  readonly server: typeof Permissions
}

/** @since 0.9.21 */
export interface ServerName {
  id: string
  name: string
  public: boolean
  /** Since when it's public; null while it isn't. */
  publicSince: Date | null
  demo: boolean
  /** Its picture, a path on this instance; else it's drawn as its letters on its colour. */
  iconUrl: string | null
  /** One of Slandr's icon colours ('ocean'…); null: Slandr's own pick. */
  iconColor: string | null
  /** Its letters; null: the name's first. */
  iconLabel: string | null
}

/** @since 0.9.21 */
export interface ChannelName {
  id: string
  /** Null for a direct message or a group, which have no name here. */
  name: string | null
  /** Its kind, as the API says it (`@slandr/interface`'s ChannelType). */
  type: ChannelType
  serverId: string | null
}

/** @since 0.9.21 */
export interface PublicServer {
  id: string
  name: string
  publicSince: Date | null
  /** A page shown signed out leaves these out, as Slandr's front page does. */
  ageRestricted: boolean
  demo: boolean
}

/**
 * Names to show for ids an event carried. Ids that aren't one are left out.
 * @since 0.9.21
 */
export interface PluginDirectory {
  serverNames(ids: string[]): Promise<ServerName[]>
  channelNames(ids: string[]): Promise<ChannelName[]>
  /** Every public server now, newest first; none while the instance has public servers off. */
  publicServers(): Promise<PublicServer[]>
}

/** @since 0.9.21 */
export interface PluginPeople {
  /** Whether an account is a demo account. */
  isDemo(userId: string): Promise<boolean>
  /**
   * Not a demo account and not a bot: a condition, as SQL text, on an alias of the account table (`countedSql('u')`),
   * for the plugin's own queries. The alias must be lower case.
   */
  countedSql(alias: string): string
}

/**
 * Counts of people, read from what Slandr already keeps, demo accounts and bots always left out. Numbers only.
 * @since 0.9.21
 */
export interface PluginCounts {
  /** Accounts now, not deactivated. */
  accountsNow(): Promise<number>
  /** A server's members now. */
  membersNow(serverId: string): Promise<number>
  /** People active since an instant (their last activity, or connected now and active since). */
  activeSince(since: Date): Promise<number>
  /**
   * Messages sent since an instant in servers' channels, and how many different people sent them: for each server,
   * or with `serverId` for each of its channels. With `viewer` (and `serverId`), only the channels that person can
   * see and may open, so each can be named to them with its count.
   */
  senders(query: { since: Date; serverId?: string; viewer?: string }): Promise<{ id: string; messages: number; senders: number }[]>
  /** How many different people took part since an instant (a message, a reaction, a vote), in servers' channels or one server's. */
  tookPart(query: { since: Date; serverId?: string }): Promise<number>
}

/**
 * The instance, as a plugin may know it.
 * @since 0.9.21
 */
export interface InstanceInfo {
  /** Its name, as people see it. */
  name: string
  /** Its public address (where people open it), with no slash at the end. */
  url: string
  /** The Slandr version running. */
  version: string
  /** The Plugin API version it offers (API_VERSION). */
  pluginApi: string
}

/**
 * Slandr's audit log categories; a plugin may write its own.
 * @since 0.9.21
 */
export type AuditCategory = 'roles' | 'moderation' | 'servers' | 'access' | 'badges' | 'hosting'

/** @since 0.9.21 */
export interface AuditWrite {
  /** Who did it; null for the plugin's own doing. */
  actorId: string | null
  serverId?: string | null
  category: AuditCategory | (string & {})
  action: string
  targetUserId?: string | null
  details?: Record<string, unknown>
}

/** @since 0.9.21 */
export interface PluginAudit {
  /** Write to the audit log as Slandr does (with the actor's name as it is now); told on the bus as `audit`. */
  write(entry: AuditWrite): Promise<AuditEvent | undefined>
  /** An entry inside a server: its name as it is now is kept with it. */
  inServer(entry: AuditWrite & { serverId: string }): Promise<void>
}

/**
 * A guard answers nothing to let a deletion go, or a reason (a string) to hold it: the person is told 423 with the reason.
 * @since 0.9.21
 */
export type DeletionGuard = (deletion: Deletion) => Promise<string | void | null | undefined> | string | void | null | undefined

/** @since 0.9.21 */
export interface PluginDeletions {
  /** Add a guard; returns a function that takes it out. */
  guard(guard: DeletionGuard): () => void
  /** Why a deletion would be held, or null when it may go ahead. */
  heldFor(deletion: Deletion): Promise<string | null>
}

/**
 * Per-server limits and per-person extras, each read through one place a plugin can raise or grant.
 * @since 0.9.21
 */
export interface EntitlementValues {
  'server.emoji': number
  'server.gifs': number
  'server.sounds': number
  'server.badges': number
  /** The largest file a message in it can carry, in MB. */
  'server.attachmentMb': number
  'server.callPeople': number
  'server.callCameras': number
  'server.callScreens': number
  /** Quality step ids. */
  'server.cameraQuality': string
  'server.screenQuality': string
  'server.voiceQuality': string
  /** A link of its own, /i/<word>. */
  'server.vanityInvite': boolean
  'account.bots': number
  'account.serverSlots': number
}
/** @since 0.9.21 */
export type EntitlementKey = keyof EntitlementValues

/** @since 0.9.21 */
export interface EntitlementScope {
  serverId?: string
  userId?: string
}

/** @since 0.9.21 */
export interface Entitlement<T> {
  value: T
  /** When a granted value stops applying (null: it doesn't). Past dates are ignored. */
  until: Date | null
  /** Where the value came from: 'instance', 'server', 'account', or a plugin's name. */
  source: string
}

/**
 * Looks at the value so far and may return another (and when it ends); nothing leaves it. Providers run in the order they were added.
 * @since 0.9.21
 */
export type EntitlementProvider = <K extends EntitlementKey>(
  key: K,
  scope: EntitlementScope,
  current: Entitlement<EntitlementValues[K]>,
) => Promise<Partial<Entitlement<EntitlementValues[K]>> | null | undefined> | Partial<Entitlement<EntitlementValues[K]>> | null | undefined

/** @since 0.9.21 */
export interface PluginEntitlements {
  get<K extends EntitlementKey>(key: K, scope: EntitlementScope): Promise<Entitlement<EntitlementValues[K]>>
  getMany<K extends EntitlementKey>(keys: K[], scope: EntitlementScope): Promise<{ [P in K]: Entitlement<EntitlementValues[P]> }>
  /** Add a provider; returns a function that takes it out. */
  provide(provider: EntitlementProvider): () => void
}

/**
 * 'pass': as if no scanner were there; 'hold': its message waits for a moderator; 'refuse': the upload is turned away.
 * @since 0.9.21
 */
export type ImageVerdict = 'pass' | 'hold' | 'refuse'

/**
 * A picture uploaded to a server channel, before it can be posted. Encrypted conversations are never shown to a scanner.
 * @since 0.9.21
 */
export interface ScannedImage {
  /** The picture as stored: re-encoded, with no location or camera data. */
  data: Buffer
  contentType: string
  width: number | null
  height: number | null
  /** A video's cover frame (WebP), standing for the whole video: the rest of it isn't scanned. */
  videoCover?: boolean
  uploaderId: string
  channelId: string
  serverId: string
}
/** @since 0.9.21 */
export type ImageScanner = (image: ScannedImage) => Promise<ImageVerdict> | ImageVerdict

/** @since 0.9.21 */
export interface PluginImages {
  /** Be shown each picture uploaded to a server channel before it can be posted. Returns a function that takes the scanner out. */
  scan(scanner: ImageScanner): () => void
}

/**
 * The secret an outside service signs with; a function when it's kept somewhere that changes.
 * @since 0.9.21
 */
export type EventSourceSecret = string | (() => string | null | Promise<string | null>)

/** @since 0.9.21 */
export interface PluginEventSources {
  /**
   * Take signed events from an outside service at POST /api/events/<source> (signed as outgoing webhooks are); they
   * arrive on the bus as `<plugin name>:<event>`. A source's name is lower-case letters, digits and hyphens.
   */
  register(source: string, secret: EventSourceSecret): void
}

/** @since 0.9.21 */
export interface PluginLifecycle {
  /** Run as the server stops (after the last request, before the database closes): clear timers, write what's pending. */
  onClose(fn: () => void | Promise<void>): void
}

/**
 * The plugin's own lines in the server's log, marked with its name.
 * @since 0.9.21
 */
export interface PluginLogger {
  debug(obj: unknown, msg?: string): void
  debug(msg: string): void
  info(obj: unknown, msg?: string): void
  info(msg: string): void
  warn(obj: unknown, msg?: string): void
  warn(msg: string): void
  error(obj: unknown, msg?: string): void
  error(msg: string): void
}

/**
 * Everything a plugin may use of Slandr, handed to `register`.
 * @since 0.9.21
 */
export interface PluginContext {
  /** The plugin's name, as it declared it. */
  name: string
  /**
   * Its routes, under `/api/plugins/<name>`: `define` adds them to the router it's given (method, path, handler), each
   * request handed over with `viewer` set. Called once, in `register`.
   */
  routes(define: (router: PluginRouter) => void | Promise<void>): Promise<void>
  /** Postgres, for the plugin's own tables (named with its prefix). Slandr's tables aren't part of the interface. */
  postgres: Pick<Pool, 'query' | 'connect'>
  /** A Redis connection of its own, narrowed to its own keys and channels (PluginRedis, REDIS_COMMANDS). */
  redis: PluginRedis
  events: PluginEventBus
  access: PluginAccess
  permissions: PluginPermissions
  directory: PluginDirectory
  people: PluginPeople
  counts: PluginCounts
  instance: { info(): Promise<InstanceInfo> }
  audit: PluginAudit
  deletions: PluginDeletions
  entitlements: PluginEntitlements
  images: PluginImages
  eventSources: PluginEventSources
  lifecycle: PluginLifecycle
  log: PluginLogger
}

/**
 * A plugin.
 * @since 0.9.21
 */
export interface Plugin {
  /** Its name (isPluginName): logged, and what its tables', Redis keys', routes' and events' prefixes come from. */
  name: string
  /** The Plugin API major it was written for. */
  api: typeof API_MAJOR
  /**
   * Its own migrations: a Drizzle-kit folder (its `meta/_journal.json` names the files, each in the folder itself), run
   * after Slandr's in a journal table of its own (`<prefix>migrations`, `plugin_<name>__migrations`). A migration may
   * create, change and drop its own tables, indexes, sequences and types (named with its prefix, in the public schema)
   * and change the rows in its own tables; it may read any table (copying from an old one). Every other statement is
   * refused (a view, a function, a trigger, a rule, a policy, SET, GRANT, DO…), as is a foreign key to a table not its
   * own. A guard rail for mistakes, not a sandbox. A plugin that fails this, or any check, stops Slandr from starting,
   * saying why.
   */
  migrations?: { folder: string }
  /** Routes, listeners, guards and providers, after Slandr's own routes and before the server listens. */
  register?(ctx: PluginContext): Promise<void> | void
}

/**
 * A typed way to write one: `export default definePlugin({ name: 'my-plugin', api: 1, register(ctx) { … } })`.
 * @since 0.9.21
 */
export function definePlugin<P extends Plugin>(plugin: P): P {
  return plugin
}
