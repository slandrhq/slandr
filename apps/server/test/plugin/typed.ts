// A plugin's typecheck against the Plugin API alone (0.9.21): @slandr/plugin/server and nothing of Slandr's. What a
// plugin may use is typed; Slandr's internals are not reachable through it (no Fastify instance: a router; no raw
// Redis: PluginRedis), each line marked @ts-expect-error failing the check if one ever is. Never loaded; checked by
// `pnpm --filter @slandr/server typecheck` (tsconfig.json here includes only this file).
import { API_MAJOR, definePlugin, prefixesOf, type AuditEvent, type PluginContext, type ServerAccess } from '@slandr/plugin/server'

export default definePlugin({
  name: 'typed',
  api: API_MAJOR,
  migrations: { folder: './migrations' },
  async register(ctx: PluginContext) {
    const { access, permissions, directory, counts, events, postgres, redis } = ctx
    const prefixes: { table: string; redis: string; routes: string } = prefixesOf(ctx.name)
    events.on('audit', (entry: AuditEvent) => { const at: Date = entry.at; void at })
    events.on('member.joined', (e) => { const via: string | null = e.via; void via })
    const kept: string | null = await redis.get('typed')
    const queued = await redis.multi().set('a', '1').get('a').exec()
    const stop: () => Promise<void> = await redis.subscribe('hello', (message: string) => void message)
    await stop()
    // @ts-expect-error a plugin's Redis runs nothing over the whole database
    void redis.flushdb
    // @ts-expect-error nor a script
    void redis.eval
    // @ts-expect-error nor CONFIG
    void redis.config
    // @ts-expect-error nor hands over a connection of its own
    void redis.duplicate
    await ctx.routes((router) => {
      router.get('/:serverId', async (request, reply) => {
        const me = request.viewer
        if (!me || !access.instance(me.instance, permissions.instance.VIEW_SERVERS)) return reply.status(403).send({ ok: false })
        const { serverId } = request.params
        const seen: string[] | 'all' = await access.channels(me.id, serverId)
        const server: ServerAccess | null = await access.server(me.id, serverId)
        const manages: boolean = !!server && access.can(server, permissions.server.MANAGE_SERVER)
        const names = await directory.serverNames([serverId])
        const iconColor: string | null | undefined = names[0]?.iconColor
        const kinds = (await directory.channelNames([serverId])).map((c) => c.type)
        const perChannel = await counts.senders({ since: new Date(0), serverId, viewer: me.id })
        const rows: unknown[] = (await postgres.query('select 1')).rows
        // @ts-expect-error the request is the interface's: no session of Slandr's
        void request.user
        // @ts-expect-error nor a server's access as Slandr's routes read it
        void request.serverAccess
        // @ts-expect-error nor the raw request
        void request.raw
        return { seen, manages, iconColor, kinds, perChannel, kept, queued, rows: rows.length, prefixes }
      })
      // @ts-expect-error the router is no Fastify: no HTTP server
      void router.server
      // @ts-expect-error nor injecting requests into Slandr's routes
      void router.inject
      // @ts-expect-error nor Slandr's decorations
      void router.redis
      // @ts-expect-error nor hooks over everything
      void router.addHook
    })
  },
})

// @ts-expect-error a plugin says which Plugin API it was written for
definePlugin({ name: 'no-api', register() {} })
// @ts-expect-error and it is this one's major
definePlugin({ name: 'old-api', api: 0 })
