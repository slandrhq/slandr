// A plugin for the suites (plugins.test.mjs; the Plugin API, version 1): uses every part of the context a real one
// would. Loaded with SLANDR_PLUGINS=<this folder>/index.mjs (CI mounts the folder into the container at /plugins; the
// fixtures beside it are each one Slandr must refuse to start with, which the suite tries in a server of its own). Plain JavaScript importing nothing of Slandr's, as a plugin outside
// the tree would be. Its routes are under /api/plugins/test-plugin:
//   GET  /ping                 -> { plugin: 'test-plugin' }
//   GET  /viewer               -> request.viewer (null signed out)
//   GET  /events               -> the audit and deleting events heard so far (audit in the interface's shape)
//   POST /hold { channelId }   -> deletions in that channel are held; DELETE /hold/:channelId
//   POST /hold-item { id }     -> a deletion asked about that id alone is held (one file in a channel); DELETE /hold-item/:id
//   POST /held                 { deletion } -> what ctx.deletions.heldFor says of it
//   GET  /notes                -> rows of its own table (its migration made it)
//   POST /scanner              -> an image scanner, until DELETE: it passes everything and keeps what it was shown
//   GET  /scanned              -> what it was shown: each one's type, size and whether it stood for a video
//   POST /api/events/test-source  <- signed events (secret below), heard as `test-plugin:paid`
//   GET  /told                 -> Slandr's events about what people do, each { name, payload }, as heard
//   POST /misbehave { on }     -> while on, a listener that throws and one that rejects, ahead of the others, on audit
//                                 and message.posted (neither may break a request)
//   GET  /pid                  -> this process's id (whether the server lived)
//   GET  /info                 -> ctx.instance.info()
//   PUT  /kept { value }       -> ctx.redis set 'kept' (its key is plugin:test-plugin:kept in Redis); GET /kept reads it
//   GET  /redis                -> what its Redis refuses (FLUSHDB, EVAL, CONFIG…), its keys, a message on its own channel
//   POST /listen { channel }   -> hear one of its channels from now on; GET /heard: what came, each [channel, message]
//   POST /say { channel, message } -> publish on one of its channels: how many heard it (redis-instances: two
//                                 instances on one Redis, this plugin in both, don't hear each other)
//   GET  /headers              -> the request's headers as the plugin is given them (never a cookie or a token)
//   GET  /set-cookie           -> what reply.header('Set-Cookie', …) does (refused, saying why); the answer sets none
//   GET  /response-cookie      -> a web Response carrying Set-Cookie, returned (refused: the answer is an error, no cookie)
//   POST /audit { actorId, serverId?, action } -> ctx.audit.write (or inServer with a serverId), the entry it gave back
//   POST /emit { event }       -> ctx.events.emit(event): its own name is told (and heard back), another refused
//   GET  /entitled?serverId=   -> ctx.entitlements.get and getMany for server.emoji
//   GET  /ask/...              -> what a plugin can ask: access, directory, people, counts (below)
//   POST /ask/checks           { instance: [{ access, permission }], server: [{ access, permission }] } -> each
//                                 answered with the context's own checks, permissions named (the context's bits)
// Servers whose name starts with "Entitled" may keep 3 more emoji (and badges) than the instance allows; servers named
// "Lapsed…" get a grant that ended. As the server stops, it writes 'closed' to its Redis (ctx.lifecycle.onClose).
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const heard = []
const held = new Set()
const heldItems = new Set()
const scanned = []
const told = []
const echoed = []
const listened = []
const listening = new Set()
let misbehaving = false
// Slandr's events about what people do: every one of them, kept as it came
const PEOPLE_EVENTS = ['page.served', 'page.pressed', 'account.created', 'account.gone', 'member.joined', 'member.left', 'person.connected', 'message.posted', 'reaction.added', 'poll.voted', 'call.joined']
let stopScanning = null

const BOOT = `${Date.now()}-${Math.random().toString(36).slice(2)}`

export default {
  name: 'test-plugin',
  api: 1,
  migrations: { folder: path.join(here, 'migrations') },
  async register(ctx) {
    const { events, entitlements, deletions, eventSources, images, access, permissions, directory, people, counts, postgres, redis, audit, instance, lifecycle, log } = ctx
    // Misbehaving listeners, first in line: one throws, one rejects (Slandr's bus must log both and go on)
    for (const name of ['audit', 'message.posted']) {
      events.on(name, () => { if (misbehaving) throw new Error(`test plugin: a throwing listener on ${name}`) })
      events.on(name, async () => { if (misbehaving) throw new Error(`test plugin: a rejecting listener on ${name}`) })
    }
    eventSources.register('test-source', 'test-plugin-secret')
    events.on('test-plugin:paid', (e) => heard.push({ event: 'received', id: e.id, data: e.data, source: e.source }))
    events.on('test-plugin:hello', (e) => echoed.push(e))
    events.on('audit', (entry) => heard.push({ event: 'audit', ...entry }))
    events.on('deleting', (d) => heard.push({ event: 'deleting', ...d }))
    for (const name of PEOPLE_EVENTS) events.on(name, (payload) => { told.push({ name, payload }); if (told.length > 20000) told.splice(0, 10000) })
    deletions.guard((d) => (d.channelId && held.has(d.channelId) ? 'This channel is on legal hold.' : undefined))
    // Only when asked about the item alone: a guard that never holds a deletion of several (Slandr must ask row by row)
    deletions.guard((d) => (d.ids.length === 1 && heldItems.has(d.ids[0]) ? 'This file is on legal hold.' : undefined))
    entitlements.provide(async (key, scope, current) => {
      // Emoji and badges: three more for a server named Entitled…, a lapsed grant for one named Lapsed…
      if ((key !== 'server.emoji' && key !== 'server.badges') || !scope.serverId) return null
      const name = (await directory.serverNames([scope.serverId]))[0]?.name ?? ''
      if (name.startsWith('Entitled')) return { value: current.value + 3, source: 'test-plugin' }
      if (name.startsWith('Lapsed')) return { value: current.value + 3, until: new Date(Date.now() - 1000), source: 'test-plugin' }
      return null
    })
    lifecycle.onClose(async () => { await redis.set('closed', new Date().toISOString()) })

    await ctx.routes((app) => {
      app.get('/ping', async () => ({ plugin: 'test-plugin' }))
      app.get('/viewer', async (request) => ({ viewer: request.viewer }))
      app.get('/events', async () => ({ events: heard }))
      app.post('/hold', async (request) => { held.add(request.body.channelId); return { held: [...held] } })
      app.delete('/hold/:channelId', async (request) => { held.delete(request.params.channelId); return { held: [...held] } })
      app.post('/hold-item', async (request) => { heldItems.add(request.body.id); return { held: [...heldItems] } })
      app.delete('/hold-item/:id', async (request) => { heldItems.delete(request.params.id); return { held: [...heldItems] } })
      app.post('/held', async (request) => ({ reason: await deletions.heldFor(request.body.deletion) }))
      app.get('/notes', async () => ({ notes: (await postgres.query('select * from plugin_test_plugin__notes')).rows }))
      // What ctx.postgres's role may do (0.10.0, S92, S101; database-role.test.mjs): each thing only Postgres's
      // superuser may, tried on a connection of its own and answered with its SQLSTATE (null: it worked, and what it
      // made is undone). Fixed statements, nothing from the request.
      app.get('/database-probe', async () => {
        const tag = Math.random().toString(36).slice(2, 10)
        const tries = {
          copyToProgram: ["COPY (select 1) TO PROGRAM 'id'"],
          alterSystem: ["ALTER SYSTEM SET log_statement = 'none'", 'ALTER SYSTEM RESET log_statement'],
          createRole: ['BEGIN', `CREATE ROLE plugin_probe_${tag} SUPERUSER`, 'ROLLBACK'],
          readFile: ["select pg_read_file('/etc/passwd')"],
          fileFdw: ['BEGIN', 'CREATE EXTENSION file_fdw', 'ROLLBACK'],
        }
        const results = {}
        await Promise.all(Object.entries(tries).map(async ([name, statements]) => {
          const client = await postgres.connect()
          try {
            results[name] = null
            for (const sql of statements) await client.query(sql)
          } catch (err) {
            results[name] = err.code ?? 'error'
            await client.query('ROLLBACK').catch(() => {})
          } finally { client.release() }
        }))
        const who = (await postgres.query('select current_user as role, (select rolsuper from pg_roles where rolname = current_user) as superuser')).rows[0]
        return { ...who, results }
      })
      // Only while asked for: other suites expect no scanner (keeping-safe-2)
      app.post('/scanner', async () => {
        scanned.length = 0
        stopScanning ??= images.scan((image) => { scanned.push({ contentType: image.contentType, bytes: image.data.length, width: image.width, height: image.height, videoCover: !!image.videoCover, channelId: image.channelId }); return 'pass' })
        return { on: true }
      })
      app.delete('/scanner', async () => { stopScanning?.(); stopScanning = null; return { on: false } })
      app.get('/scanned', async () => ({ scanned }))
      app.get('/told', async () => ({ told }))
      app.post('/misbehave', async (request) => { misbehaving = !!request.body?.on; return { on: misbehaving } })
      // `boot` tells one start of the server from the next: in a container a restarted server often has the same pid
      app.get('/pid', async () => ({ pid: process.pid, boot: BOOT }))
      app.get('/info', async () => ({ info: await instance.info() }))
      app.put('/kept', async (request) => ({ ok: (await redis.set('kept', String(request.body.value), 'EX', 600)) === 'OK' }))
      app.get('/kept', async () => ({ value: await redis.get('kept'), closed: await redis.get('closed') }))
      // Its Redis, narrowed: what's refused, and its own keys and channels
      app.get('/redis', async () => {
        const tries = {
          flushdb: () => redis.flushdb(), flushall: () => redis.flushall(), eval: () => redis.eval('return 1', 0), config: () => redis.config('GET', 'maxmemory'),
          select: () => redis.select(0), sort: () => redis.sort('kept'), duplicate: () => redis.duplicate(), sendCommand: () => redis.call('FLUSHDB'),
          inMulti: () => redis.multi().set('x', '1').flushdb(),
        }
        const refused = {}
        for (const [name, run] of Object.entries(tries)) {
          try { await run(); refused[name] = false } catch (err) { refused[name] = /isn't one of the commands a plugin may run/.test(String(err.message)) }
        }
        const heardOwn = []
        const stop = await redis.subscribe('hello', (message, channel) => heardOwn.push([channel, message]))
        const reached = await redis.publish('hello', 'hi')
        await new Promise((r) => setTimeout(r, 200))
        await stop()
        const multi = await redis.multi().set('multi', '1', 'EX', 60).get('multi').exec()
        const [, scanned] = await redis.scan(0, 'MATCH', 'k*', 'COUNT', 1000)
        return { refused, keys: (await redis.keys('*')).sort(), scanned: scanned.sort(), reached, heardOwn, multi: multi?.map(([, v]) => v) }
      })
      app.post('/listen', async (request) => {
        const channel = String(request.body.channel)
        if (!listening.has(channel)) { listening.add(channel); await redis.subscribe(channel, (message, from) => listened.push([from, message])) }
        return { listening: [...listening] }
      })
      app.get('/heard', async () => ({ heard: listened }))
      app.post('/say', async (request) => ({ reached: await redis.publish(String(request.body.channel), String(request.body.message)) }))
      app.get('/headers', async (request) => ({ headers: request.headers }))
      app.get('/set-cookie', async (request, reply) => {
        const tries = {}
        for (const name of ['Set-Cookie', 'set-cookie', ' SET-COOKIE ']) {
          try { reply.header(name, 'plugin=1; Path=/'); tries[name] = 'set' } catch (err) { tries[name] = String(err.message) }
        }
        reply.header('x-test-plugin', 'answered')
        return { tries }
      })
      app.get('/response-cookie', async () => new Response('{}', { headers: { 'set-cookie': 'plugin=1; Path=/', 'content-type': 'application/json' } }))
      app.post('/audit', async (request) => {
        const { actorId = null, serverId, action } = request.body
        if (serverId) { await audit.inServer({ actorId, serverId, category: 'servers', action, details: { by: 'test-plugin' } }); return { entry: null } }
        return { entry: await audit.write({ actorId, category: 'access', action, details: { by: 'test-plugin' } }) }
      })
      app.post('/emit', async (request, reply) => {
        try {
          events.emit(request.body.event, { said: request.body.event })
          return { emitted: true, echoed }
        } catch (err) {
          return reply.status(400).send({ emitted: false, error: String(err.message) })
        }
      })
      app.get('/entitled', async (request) => {
        const one = await entitlements.get('server.emoji', { serverId: request.query.serverId })
        const many = await entitlements.getMany(['server.emoji', 'server.gifs'], { serverId: request.query.serverId })
        return { one, many }
      })
      // What a plugin can ask, each through its own route; ids come comma-separated, instants as ISO
      const ids = (q) => String(q ?? '').split(',').filter(Boolean)
      app.get('/ask/access', async (request) => {
        const a = await access.server(request.query.userId, request.query.serverId)
        return { access: a && { isOwner: a.isOwner, rank: a.rank === Infinity ? 'top' : a.rank, permissions: String(a.permissions) } }
      })
      // The channels someone can see (ids, or 'all'), and messages per channel as they may see them
      app.get('/ask/channels-seen', async (request) => ({ channels: await access.channels(request.query.userId, request.query.serverId) }))
      app.get('/ask/senders', async (request) => ({ senders: await counts.senders({ since: new Date(request.query.since), serverId: request.query.serverId, viewer: request.query.viewer }) }))
      // Slandr's own checks, with the bits from the context (a permission named, never a number copied here); an access's
      // bits come as decimal strings
      app.post('/ask/checks', async (request) => {
        const serverAccess = (a) => ({ ...a, permissions: BigInt(a.permissions), ...(a.withheld !== undefined && { withheld: BigInt(a.withheld) }) })
        return {
          instance: request.body.instance.map((c) => access.instance(c.access, permissions.instance[c.permission])),
          can: request.body.server.map((c) => access.can(serverAccess(c.access), permissions.server[c.permission])),
          seesEveryChannel: request.body.server.map((c) => access.seesEveryChannel(serverAccess(c.access))),
          bits: { instance: permissions.instance, server: Object.fromEntries(Object.entries(permissions.server).map(([k, v]) => [k, String(v)])) },
        }
      })
      app.get('/ask/servers', async (request) => ({ servers: await directory.serverNames(ids(request.query.ids)) }))
      app.get('/ask/public-servers', async () => ({ servers: await directory.publicServers() }))
      app.get('/ask/channels', async (request) => ({ channels: await directory.channelNames(ids(request.query.ids)) }))
      app.get('/ask/demo', async (request) => ({ demo: await people.isDemo(request.query.userId) }))
      // countedSql in a query of the plugin's own: the accounts whose address starts so
      app.get('/ask/counted', async (request) => {
        const like = `${String(request.query.prefix).replace(/[^a-z0-9-]/g, '')}%`
        const rows = await postgres.query(`select count(*)::int as n from "user" u where u.email like $1 and ${people.countedSql('u')}`, [like])
        return { counted: rows.rows[0].n, sql: people.countedSql('u') }
      })
      app.get('/ask/counted-alias', async (request) => ({ sql: people.countedSql(String(request.query.alias)) }))
      app.get('/ask/counts', async (request) => {
        const since = new Date(request.query.since)
        const serverId = request.query.serverId
        return {
          accountsNow: await counts.accountsNow(),
          membersNow: serverId ? await counts.membersNow(serverId) : null,
          activeSince: await counts.activeSince(since),
          senders: await counts.senders({ since, ...(request.query.byChannel && { serverId }) }),
          tookPart: await counts.tookPart({ since, serverId }),
          tookPartEverywhere: await counts.tookPart({ since }),
        }
      })
    })
    log.info('test plugin registered')
  },
}
