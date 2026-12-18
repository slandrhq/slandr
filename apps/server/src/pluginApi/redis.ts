import type { Redis } from 'ioredis'
import { REDIS_COMMANDS, type PluginRedis } from '@slandr/plugin/server'
import type { FastifyBaseLogger } from 'fastify'
import { quietErrors } from '../lib/redisLog.js'

/**
 * A plugin's Redis (0.9.21, the Plugin API): a connection of its own, handed over as `PluginRedis`, never as the raw
 * connection. Only REDIS_COMMANDS run, each with its keys under `plugin:<name>:` (ioredis's keyPrefix; the database
 * number keeps one instance's keys from another's); `keys` and `scan` only ever look under the prefix and give names
 * back without it; `publish` and `subscribe` only use the plugin's own channels, which on the wire also start with the
 * instance's REDIS_PREFIX (`slandr:<db>:plugin:<name>:<channel>`), since pub/sub ignores the database number and two
 * instances on one Redis would otherwise hear each other's plugins. Everything else (FLUSHDB, KEYS on everything, EVAL,
 * CONFIG, SELECT, another connection…) throws before anything is sent, in a transaction or a pipeline too.
 *
 * A guard rail, not a sandbox: it catches a plugin's mistakes (a key or a channel outside its own), and a plugin is
 * trusted code an Admin chooses to install, since it runs in Slandr's own process.
 */

const ALLOWED = new Set<string>(REDIS_COMMANDS)

const refused = (what: string) => () => {
  throw new Error(`ctx.redis: ${what} isn't one of the commands a plugin may run (REDIS_COMMANDS in @slandr/plugin/server)`)
}

export interface OwnRedis {
  redis: PluginRedis
  close(): void
}

/**
 * `prefix` is the plugin's keys' (`plugin:<name>:`); `channels` its channels' on the wire (the instance's REDIS_PREFIX
 * and then `prefix`).
 */
export function pluginRedis(base: Redis, prefix: string, channels: string, log: FastifyBaseLogger, name: string): OwnRedis {
  // A copy of the server's connection, with its timeouts (lib/redisClient.ts: a command fails in 2 s); its errors said
  // as the server's are, at most once a minute while they go on (0.10.0, F7: each one, every 2 s, while Redis was away)
  const conn = base.duplicate({ keyPrefix: prefix })
  quietErrors(conn, log, `Redis (plugin ${name})`)
  let sub: Redis | null = null
  const listeners = new Map<string, Set<(message: string, channel: string) => void>>()
  // A channel's subscription as Redis confirms it: a second listener waits for the first's
  const subscribed = new Map<string, Promise<unknown>>()
  const strip = (key: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : key)
  const unwire = (channel: string) => (channel.startsWith(channels) ? channel.slice(channels.length) : channel)

  // A transaction or pipeline: the same commands only, each queued and the same queue handed back; then exec
  function queue(raw: ReturnType<Redis['multi']>): unknown {
    const proxy: unknown = new Proxy({}, {
      get(_, prop) {
        if (typeof prop !== 'string' || prop === 'then') return undefined
        if (prop === 'exec') return () => raw.exec()
        if (!ALLOWED.has(prop)) return refused(prop)
        return (...args: unknown[]) => {
          (raw as unknown as Record<string, (...a: unknown[]) => unknown>)[prop](...args)
          return proxy
        }
      },
    })
    return proxy
  }

  const own: Record<string, unknown> = {
    async keys(pattern: string) {
      return (await conn.keys(`${prefix}${pattern}`)).map(strip)
    },
    async scan(cursor: string | number, ...args: (string | number)[]) {
      const rest: (string | number)[] = []
      let match: string | null = null
      for (let i = 0; i < args.length; i += 2) {
        const word = String(args[i]).toUpperCase()
        if (word === 'MATCH') match = String(args[i + 1])
        else if (word === 'COUNT' || word === 'TYPE') rest.push(word, args[i + 1])
        else refused(`scan's ${word}`)()
      }
      const scan = conn.scan.bind(conn) as unknown as (...a: (string | number)[]) => Promise<[string, string[]]>
      const [next, keys] = await scan(cursor, 'MATCH', `${prefix}${match ?? '*'}`, ...rest)
      return [next, keys.map(strip)]
    },
    publish(channel: string, message: string) {
      // ioredis puts no keyPrefix on a channel: the whole name is given here
      return conn.publish(`${channels}${channel}`, message)
    },
    async subscribe(channel: string, listener: (message: string, channel: string) => void) {
      const full = `${channels}${channel}`
      if (!sub) {
        sub = base.duplicate()
        quietErrors(sub, log, `Redis (plugin ${name}, subscriptions)`)
        sub.on('message', (from: string, message: string) => { for (const l of listeners.get(from) ?? []) l(message, unwire(from)) })
      }
      const set = listeners.get(full) ?? new Set()
      listeners.set(full, set)
      set.add(listener)
      if (!subscribed.has(full)) subscribed.set(full, sub.subscribe(full).catch((err: unknown) => { subscribed.delete(full); throw err }))
      await subscribed.get(full)
      return async () => {
        if (!set.delete(listener) || set.size) return
        listeners.delete(full)
        subscribed.delete(full)
        await sub?.unsubscribe(full)
      }
    },
    multi: () => queue(conn.multi()),
    pipeline: () => queue(conn.pipeline() as ReturnType<Redis['multi']>),
  }

  const raw = conn as unknown as Record<string, unknown>
  const redis = new Proxy({}, {
    get(_, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined
      if (prop in own) return own[prop]
      if (ALLOWED.has(prop)) return (raw[prop] as (...a: unknown[]) => unknown).bind(conn)
      // A command or a method of the connection's: refused when called, saying so. Anything else (`status`, `options`)
      // isn't there: undefined, as on any object, rather than a function standing for it
      return typeof raw[prop] === 'function' ? refused(prop) : undefined
    },
  }) as PluginRedis

  return { redis, close: () => { conn.disconnect(); sub?.disconnect() } }
}
