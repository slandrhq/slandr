import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { BetterAuthPlugin } from 'better-auth'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { API_MAJOR, API_VERSION, CREDENTIAL_HEADERS, RESERVED_PLUGIN_NAMES, isPluginName, prefixesOf, type AuditEvent, type Plugin, type PluginContext, type PluginEventBus, type PluginHandler, type PluginReply, type PluginRequest, type PluginRouter, type Viewer } from '@slandr/plugin/server'
import { config, type Config } from '../config.js'
import { withLongStatements } from '../db/index.js'
import { emitSafely, events, logListenerFailuresWith, type AuditEntry } from '../lib/events.js'
import { audit, auditServer, type AuditCategory } from '../lib/audit.js'
import { entitlement, entitlements, provideEntitlements } from '../lib/entitlements.js'
import { guardDeletions, heldFor } from '../lib/deletions.js'
import { registerEventSource } from '../lib/eventSources.js'
import { scanImagesWith } from '../lib/imageScan.js'
import { getInstanceSettings } from '../lib/instance.js'
import { VERSION } from '../lib/version.js'
import { pluginAsk } from './ask.js'
import { checkMigrations, journalOf } from './migrations.js'
import { pluginRedis } from './redis.js'

/**
 * Plugins (0.9.21, the Plugin API, version 1; server modules since 0.9.1): optional code named in SLANDR_PLUGINS
 * (comma-separated package names, or paths from the working directory), which the server loads at start. The
 * interface a plugin is written against is @slandr/plugin/server (MIT): a `Plugin` with its name, `api: 1`, its
 * migrations and `register(ctx)`, and the `PluginContext` built here from Slandr's own pieces, typed with `satisfies`
 * against it, so the two can't drift apart. What's handed over is that context and nothing more: a small router for
 * its routes (not Fastify; a request without the credentials it came with, a reply that sets no cookie), a pool's
 * query and connect, a narrowed Redis of its own (redis.ts), the bus and the asks.
 *
 * The checks here (the migration check, the Redis wrapper, the router) are guard rails, not a sandbox: they catch a
 * plugin's mistakes (tables, keys or channels outside its own prefix). A plugin is trusted code an Admin chooses to
 * install, since it runs in Slandr's own process, with its privileges. The Plugin API is what's supported and permitted.
 *
 * Order at start:
 *   1. Imported once, and checked (lib/auth.ts asks first, for an internal, undocumented `authPlugins`; not in API 1):
 *      its name (isPluginName), `api` the major offered, its migrations only its own (migrations.ts). **A plugin that
 *      fails a check stops the server from starting**, with a line naming the plugin and why, as one that can't be
 *      imported does: a setup without a plugin someone named (a legal hold, a scanner) is worse than none at all.
 *   2. Migrations, after Slandr's own, in `<prefix>migrations`.
 *   3. register(ctx): after every core route, before the server listens.
 *   A migration that fails, or a register() that throws, stops the start with the same one line.
 *
 * Plugin API 1.0.0 strips credentials: a plugin's request never carries `Cookie`, `Authorization` or
 * `Proxy-Authorization` (CREDENTIAL_HEADERS), and its reply can't set `Set-Cookie`; it knows who's asking from
 * `request.viewer`. Lending it more later is an addition; taking it away would have been a breaking change.
 *
 * SLANDR_MODULES, the name until 0.9.21, is read too, with a warning, for one release.
 */

/** What a plugin may carry that isn't part of the interface (Better Auth's plugins, to be designed with SSO). */
interface LoadedPlugin extends Plugin {
  authPlugins?: (ctx: { config: Config }) => BetterAuthPlugin[] | Promise<BetterAuthPlugin[]>
}

let loading: Promise<LoadedPlugin[]> | null = null

function specifiers(): string[] {
  const list = (value: string | undefined) => (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const named = list(config.SLANDR_PLUGINS)
  const old = list(config.SLANDR_MODULES)
  if (old.length) console.warn('SLANDR_MODULES is now SLANDR_PLUGINS (0.9.21): it is read this release only. Rename it in the environment.')
  return [...new Set([...named, ...old])]
}

async function importPlugin(spec: string): Promise<LoadedPlugin> {
  const target = spec.startsWith('.') || spec.startsWith('/') ? pathToFileURL(path.resolve(process.cwd(), spec)).href : spec
  const imported = (await import(target)) as { default?: unknown; plugin?: unknown; module?: unknown }
  const candidate = (imported.default ?? imported.plugin ?? imported.module) as LoadedPlugin | undefined
  if (!candidate || typeof candidate !== 'object' || typeof candidate.name !== 'string' || !candidate.name) {
    throw new Error(`SLANDR_PLUGINS: "${spec}" doesn't export a plugin (a default export with a name).`)
  }
  return candidate
}

/**
 * The plugins named, imported once and checked. One that can't be imported, or fails a check, stops the server: the
 * line says which and why, then the start fails with it.
 */
export function loadPlugins(): Promise<LoadedPlugin[]> {
  loading ??= (async () => {
    const specs = specifiers()
    const plugins = await Promise.all(specs.map(importPlugin))
    const seen = new Set<string>()
    plugins.forEach((p, i) => {
      const why = refusal(p, seen)
      if (why) stopFor(p.name, specs[i], why)
      seen.add(p.name)
      named.set(p, specs[i])
    })
    return plugins
  })()
  return loading
}

// Each plugin's specifier as SLANDR_PLUGINS named it, for the line that stops the start
const named = new WeakMap<LoadedPlugin, string>()

/** Each plugin loaded, with its specifier as SLANDR_PLUGINS named it (1.0.0: /source lists them, lib/pluginSources.ts). */
export async function loadedPlugins(): Promise<{ name: string; spec: string }[]> {
  return (await loadPlugins()).map((p) => ({ name: p.name, spec: named.get(p) ?? '' }))
}

/** The one line a plugin that can't be loaded stops the start with (printed, then thrown). */
function stopFor(name: string, spec: string, why: string): never {
  const line = `Plugin ${name} (${spec}) can't be loaded: ${why}. Slandr won't start with it: correct it, or take it out of SLANDR_PLUGINS.`
  console.error(line)
  throw new Error(line)
}

// Postgres's own words where Drizzle wrapped them ("Failed query: …", the database's error as its cause)
const reason = (err: unknown): string => {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : undefined
  if (cause instanceof Error && cause.message) return reason(cause)
  return (err instanceof Error ? err.message : String(err)).split('\n')[0]
}

/** Why Slandr won't load this plugin, or null (the checks before anything of it runs). */
export function refusal(plugin: LoadedPlugin, seen: Set<string>): string | null {
  if (RESERVED_PLUGIN_NAMES.includes(plugin.name)) return `its name "${plugin.name}" is one of Slandr's own (${RESERVED_PLUGIN_NAMES.join(', ')})`
  if (!isPluginName(plugin.name)) return `its name "${plugin.name}" isn't lower-case letters and digits in words joined by single dashes, a letter first, 2 to 40 characters`
  if (seen.has(plugin.name)) return `another plugin already has the name "${plugin.name}"`
  if (plugin.api !== API_MAJOR) {
    return plugin.api === undefined
      ? `it says no Plugin API version (\`api: ${API_MAJOR}\`); this Slandr offers ${API_VERSION}`
      : `it was written for Plugin API ${String(plugin.api)}; this Slandr offers ${API_VERSION}`
  }
  if (plugin.migrations) {
    const { table } = prefixesOf(plugin.name)
    const folder = plugin.migrations.folder
    if (typeof folder !== 'string' || !folder) return 'its migrations name no folder'
    let problems
    try {
      problems = checkMigrations(folder, table)
    } catch (err) {
      return `its migrations can't be read (${err instanceof Error ? err.message : String(err)})`
    }
    if (problems.length) return `its migrations may touch only its own tables, indexes, sequences and types (${table}…) and the rows in them: ${problems.map((p) => `${p.file} ${p.what}`).join('; ')}`
  }
  return null
}

/** Every plugin's Better Auth plugins (internal, not in API 1), for lib/auth.ts. */
export async function pluginAuthPlugins(): Promise<BetterAuthPlugin[]> {
  const plugins: BetterAuthPlugin[] = []
  for (const p of await loadPlugins()) if (p.authPlugins) plugins.push(...(await p.authPlugins({ config })))
  return plugins
}

/** An audit row as the interface has it: no column names of Slandr's. */
export const auditEvent = (row: AuditEntry): AuditEvent => ({
  id: row.id, category: row.category, action: row.action, actorId: row.actorId, serverId: row.serverId, targetId: row.targetUserId,
  // A copy: a listener that changes it changes nothing for the next one (the audit stream, outgoing webhooks)
  details: { ...row.details }, at: row.createdAt,
})

/** Who sent a request, as a plugin's routes see them (`request.viewer`). */
export const viewerOf = (user: FastifyRequest['user']): Viewer | null =>
  user ? { id: user.id, deactivated: !!user.deactivatedAt, demo: user.demo, bot: user.bot, instance: user.instance } : null

/** The bus as a plugin hears it: the audit rows in their public shape, and its own events only under its name. */
function busFor(name: string): PluginEventBus {
  const own = `${name}:`
  // A plugin's listener and the one Slandr's bus holds for it (the audit row turned into an AuditEvent first)
  const inner = new Map<string, Map<(...a: never[]) => unknown, (...a: never[]) => unknown>>()
  const wrap = (event: string, listener: (...a: never[]) => unknown) => {
    const kept = inner.get(event) ?? new Map()
    inner.set(event, kept)
    const found = kept.get(listener)
    if (found) return found
    const made = event === 'audit' ? ((row: AuditEntry) => (listener as (e: AuditEvent) => unknown)(auditEvent(row))) as (...a: never[]) => unknown : listener
    kept.set(listener, made)
    return made
  }
  const bus = events as unknown as { on(e: string, l: (...a: never[]) => unknown): void; off(e: string, l: (...a: never[]) => unknown): void }
  return {
    on(event: string, listener: (...a: never[]) => unknown) { bus.on(event, wrap(event, listener)) },
    off(event: string, listener: (...a: never[]) => unknown) {
      const made = inner.get(event)?.get(listener)
      if (!made) return
      bus.off(event, made)
      inner.get(event)?.delete(listener)
    },
    emit(event: string, payload: unknown) {
      if (!event.startsWith(own) || event.length === own.length) throw new Error(`A plugin emits only its own events, "${own}<event>": "${event}"`)
      emitSafely(event as `${string}:${string}`, payload)
    },
  } as PluginEventBus
}

// Slandr's own copy of CREDENTIAL_HEADERS (which a plugin is handed too, frozen): what a plugin's request never carries
const STRIPPED = new Set(CREDENTIAL_HEADERS.map((h) => h.toLowerCase()))

/** A request in the interface's shape: what it asked, and who. */
const requestOf = (request: FastifyRequest): PluginRequest => ({
  viewer: viewerOf(request.user),
  params: { ...(request.params as Record<string, string>) },
  query: { ...(request.query as Record<string, string | string[] | undefined>) },
  body: request.body,
  // Without the credentials it came with (the session's cookie, a bot's token): who's asking is `viewer`
  headers: Object.fromEntries(Object.entries(request.headers).filter(([name]) => !STRIPPED.has(name.toLowerCase()))),
  method: request.method,
  url: request.url,
})

/** A plugin's handler run: its value answered as JSON, or the answer it sent itself; nothing at all is 204. */
// A plugin's answer leaves Slandr's session to Slandr: no cookie set (Set-Cookie), none cleared (Clear-Site-Data naming
// cookies, or everything)
const SET_COOKIE = 'A plugin\'s reply can\'t set a cookie (Set-Cookie): the Plugin API leaves Slandr\'s session to Slandr, and a plugin knows who\'s asking from request.viewer'
const CLEAR_COOKIES = 'A plugin\'s reply can\'t clear the browser\'s cookies (Clear-Site-Data with "cookies" or "*"): the Plugin API leaves Slandr\'s session to Slandr'
const clearsCookies = (value: unknown) => /"(cookies|\*)"/i.test(String(value ?? ''))
// A web Response carries headers of its own, which Fastify would copy onto the answer unread
const RESPONSE = 'A plugin answers with a value (JSON) or reply.send(), not a web Response: its headers would go out unread'
const isResponse = (value: unknown) => (typeof Response !== 'undefined' && value instanceof Response)
  || (!!value && typeof value === 'object' && typeof (value as { headers?: { get?: unknown } }).headers?.get === 'function' && typeof (value as { status?: unknown }).status === 'number')
// What Set-Cookie held as the plugin's handler began (Slandr's own session renewal, its onRequest hook), for the check
// as the answer goes out (scopeChecks)
const cookiesBefore = new WeakMap<FastifyReply, unknown>()

/** A plugin's handler run: its value answered as JSON, or the answer it sent itself; nothing at all is 204. */
async function answer(handler: PluginHandler, request: FastifyRequest, reply: FastifyReply) {
  cookiesBefore.set(reply, reply.getHeader('set-cookie'))
  const given: PluginReply = {
    status(code) { reply.status(code); return given },
    header(name, value) {
      const header = String(name).trim().toLowerCase()
      if (header === 'set-cookie') throw new Error(SET_COOKIE)
      if (header === 'clear-site-data' && clearsCookies(value)) throw new Error(CLEAR_COOKIES)
      reply.header(name, value)
      return given
    },
    send(payload) {
      if (isResponse(payload)) throw new Error(RESPONSE)
      void reply.send(payload)
      return given
    },
    get sent() { return reply.sent },
  }
  const out = await handler(requestOf(request), given)
  if (out === given || reply.sent) return reply
  if (isResponse(out)) throw new Error(RESPONSE)
  if (out === undefined) return reply.status(reply.statusCode === 200 ? 204 : reply.statusCode).send()
  return out
}

/**
 * The plugin's scope, as each answer goes out, whatever way it was made: a Set-Cookie other than Slandr's own (what
 * its session renewal set before the handler ran) or a Clear-Site-Data that clears cookies is taken off, and the answer
 * becomes the error saying so. An answer made before the handler ran is left alone.
 */
function scopeChecks(scope: FastifyInstance) {
  scope.addHook('onSend', async (_request, reply, payload) => {
    // An answer made before the plugin's handler ran (a root hook's 429, Fastify's 400 for a body it can't read, the
    // 404 for a malformed id) carries nothing of the plugin's: a plugin reaches a reply only through its handler. Its
    // Set-Cookie is Slandr's own renewal, and goes out as it is.
    if (!cookiesBefore.has(reply)) return payload
    const before = cookiesBefore.get(reply)
    const now = reply.getHeader('set-cookie')
    const cookie = JSON.stringify(now ?? null) !== JSON.stringify(before ?? null)
    const cleared = clearsCookies(reply.getHeader('clear-site-data'))
    if (!cookie && !cleared) return payload
    if (before === undefined) reply.removeHeader('set-cookie')
    else reply.header('set-cookie', before as string | string[])
    if (cleared) reply.removeHeader('clear-site-data')
    throw new Error(cookie ? SET_COOKIE : CLEAR_COOKIES)
  })
}

/** The context a plugin's register() gets: Slandr's own pieces, as @slandr/plugin/server types them. */
export function contextFor(fastify: FastifyInstance, plugin: Plugin, ask: ReturnType<typeof pluginAsk>, closing: (() => void | Promise<void>)[]): PluginContext {
  const { name } = plugin
  const prefixes = prefixesOf(name)
  const db = fastify.db
  const pool = db.$client
  // Its own connection, narrowed (redis.ts): its keys under plugin:<name>:, its channels under the instance's prefix and
  // that (pub/sub ignores the database number); closed with the server
  const own = pluginRedis(fastify.redis, prefixes.redis, `${config.REDIS_PREFIX}${prefixes.redis}`, fastify.log, name)
  closing.push(() => own.close())
  return {
    name,
    async routes(define) {
      await fastify.register(async (scope) => {
        scopeChecks(scope)
        // A router, not Fastify: each route's request and reply handed over in the interface's shapes
        const add = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE') => (url: string, handler: PluginHandler) => {
          if (typeof url !== 'string' || !url.startsWith('/')) throw new Error(`A plugin's route is a path starting with /: "${String(url)}"`)
          if (typeof handler !== 'function') throw new Error(`A plugin's route needs a handler: ${method} ${url}`)
          scope.route({ method, url, handler: (request, reply) => answer(handler, request, reply) })
        }
        const router: PluginRouter = { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE') }
        await define(router)
      }, { prefix: prefixes.routes })
    },
    postgres: { query: pool.query.bind(pool), connect: pool.connect.bind(pool) } as PluginContext['postgres'],
    redis: own.redis,
    events: busFor(name),
    access: ask.access,
    permissions: ask.permissions,
    directory: ask.directory,
    people: ask.people,
    counts: ask.counts,
    instance: {
      async info() {
        const settings = await getInstanceSettings(db)
        return { name: settings.name, url: config.CLIENT_URL.replace(/\/+$/, ''), version: VERSION, pluginApi: API_VERSION }
      },
    },
    audit: {
      write: async (entry) => {
        const row = await audit(db, { ...entry, category: entry.category as AuditCategory })
        return row ? auditEvent(row) : undefined
      },
      inServer: (entry) => auditServer(db, { ...entry, category: entry.category as AuditCategory }),
    },
    deletions: { guard: guardDeletions, heldFor },
    entitlements: {
      get: (key, scope) => entitlement(db, key, scope),
      getMany: (keys, scope) => entitlements(db, keys, scope),
      provide: provideEntitlements,
    },
    images: { scan: (scanner) => scanImagesWith(name, scanner) },
    eventSources: { register: (source, secret) => registerEventSource(source, { module: name, secret }) },
    lifecycle: { onClose: (fn) => { closing.push(fn) } },
    log: fastify.log.child({ plugin: name }),
  } satisfies PluginContext
}

/** Migrate and register every plugin (each checked as it loaded); app.ts calls it after the core routes, before listening. Its names, as loaded. */
export async function startPlugins(fastify: FastifyInstance): Promise<string[]> {
  const plugins = await loadPlugins()
  // A listener that throws or rejects is written to the server's log, with the event's name (lib/events.ts)
  logListenerFailuresWith((err, event) => fastify.log.error({ err, event }, 'a listener on the event bus failed'))
  const ask = pluginAsk(fastify)
  const closing: (() => void | Promise<void>)[] = []
  // Each plugin's own clean-up as the server stops, last added first
  fastify.addHook('onClose', async () => {
    for (const fn of closing.reverse()) {
      try { await fn() } catch (err) { fastify.log.error({ err }, 'a plugin’s clean-up failed') }
    }
  })
  const loaded: string[] = []
  for (const p of plugins) {
    const spec = named.get(p) ?? p.name
    if (p.migrations) {
      const table = journalOf(prefixesOf(p.name).table)
      const folder = p.migrations.folder
      try {
        // With no statement timeout, as Slandr's own migrations (0.10.0, F7: db/index.ts)
        await withLongStatements(0, (db) => migrate(db, { migrationsFolder: folder, migrationsTable: table }))
      } catch (err) {
        stopFor(p.name, spec, `one of its migrations failed (${reason(err)}), so none of its new ones were kept`)
      }
      fastify.log.info(`Plugin ${p.name}: migrations are up to date (${table})`)
    }
    try {
      await p.register?.(contextFor(fastify, p, ask, closing))
    } catch (err) {
      stopFor(p.name, spec, `its register() failed (${reason(err)})`)
    }
    emitSafely('plugin:ready', { name: p.name })
    loaded.push(p.name)
    fastify.log.info(`Plugin ${p.name} is on (Plugin API ${API_VERSION})`)
  }
  return loaded
}
