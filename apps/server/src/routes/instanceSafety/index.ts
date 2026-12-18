import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { errorWords } from '../../lib/i18n.js'
import { eq } from 'drizzle-orm'
import {
  FILTERS_MAX, FILTER_WORDS_MAX, FilterSchema, FilterWordSchema, FiltersFileSchema, InstancePermissions, ScamListSchema, normalizeSite,
  SocketEvents, type FiltersFile, type InstanceSafety, type ReadyList, type Translate, issueWords,
} from '@slandr/shared'
import { filters, user } from '../../db/index.js'
import { requireInstancePermission } from '../../middleware/requireAuth.js'
import { audit } from '../../lib/audit.js'
import { filterOf, filterView, filtersFor, ownFilterCount } from '../../lib/filters.js'
import { imageScanners } from '../../lib/imageScan.js'
import { readyList, readyLists } from '../../lib/readyLists.js'
import { fetchScamList, saveScamList, scamListView } from '../../lib/scamSites.js'
import { userRoom } from '../../socket/handlers/presence.js'
import { once } from '../safety/index.js'

// ------------------------------------------------------------------
// Instance admin → Safety (0.9.12): the filters every server is read by,
// the ready-made lists they can start from, filters in and out as a file,
// the list of known scam sites, and whether an image scanner is plugged in.
// With Manage safety. Mounted at /api/instance/safety.
// ------------------------------------------------------------------
const instanceSafetyRoutes: FastifyPluginAsync = async (fastify) => {
  const db = fastify.db
  const manage = [requireInstancePermission(InstancePermissions.MANAGE_SAFETY)]

  async function describe(): Promise<InstanceSafety> {
    const own = await filtersFor(db, null)
    const lists: ReadyList[] = readyLists().map((l) => ({ id: l.id, name: l.name, count: l.words.length, source: l.source, licence: l.licence, version: l.version, inUse: own.some((f) => f.preset === l.id) }))
    return { filters: own.map((f) => filterView(f)), lists, scam: await scamListView(db), scanner: { installed: imageScanners().length > 0 } }
  }

  fastify.get('/', { preHandler: manage }, async (_request, reply) => reply.send(await describe()))

  /** An instance filter reads every server and every name, and skips nobody: it has no channels or roles of its own. */
  function cleaned(request: FastifyRequest, reply: FastifyReply) {
    const parsed = FilterSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      reply.status(400).send({ error: request.t('Validation failed'), message: parsed.error.issues[0] ? issueWords(parsed.error.issues[0], request.t) : request.t('Check the filter.'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      return null
    }
    return { ...parsed.data, words: once(parsed.data.words), allowed: once(parsed.data.allowed), scope: 'all' as const, channelIds: [], exemptRoleIds: [] }
  }

  // POST /api/instance/safety/filters  { name, words, …, fromList? }
  fastify.post('/filters', { preHandler: manage }, async (request, reply) => {
    const f = cleaned(request, reply)
    if (!f) return
    if (await ownFilterCount(db, null) >= FILTERS_MAX) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('An instance keeps {{max}} filters at most.', { max: FILTERS_MAX }) })
    const fromList = (request.body as { fromList?: unknown } | undefined)?.fromList
    const list = typeof fromList === 'string' ? readyList(fromList) : null
    if (typeof fromList === 'string' && !list) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That list isn’t on this instance.') })
    const words = list ? once([...list.words, ...f.words]).slice(0, FILTER_WORDS_MAX) : f.words
    const [row] = await db.insert(filters).values({ ...f, words, serverId: null, preset: list?.id ?? null, presetVersion: list?.version ?? null, createdById: request.user!.id }).returning()
    await audit(db, { actorId: request.user!.id, category: 'moderation', action: 'instance.filter.add', details: { filter: row.name, words: row.words.length, does: row.action, ...(list && { list: list.name }) } })
    return reply.status(201).send({ filter: filterView(row) })
  })

  // PUT /api/instance/safety/filters/:filterId
  fastify.put<{ Params: { filterId: string } }>('/filters/:filterId', { preHandler: manage }, async (request, reply) => {
    const before = await filterOf(db, request.params.filterId, null)
    if (!before) return reply.status(404).send({ error: request.t('Not found') })
    const f = cleaned(request, reply)
    if (!f) return
    const [row] = await db.update(filters).set({ ...f, updatedAt: new Date() }).where(eq(filters.id, before.id)).returning()
    await audit(db, { actorId: request.user!.id, category: 'moderation', action: 'instance.filter.change', details: { filter: row.name, words: row.words.length, wordsBefore: before.words.length, does: row.action } })
    return reply.send({ filter: filterView(row) })
  })

  // DELETE /api/instance/safety/filters/:filterId
  fastify.delete<{ Params: { filterId: string } }>('/filters/:filterId', { preHandler: manage }, async (request, reply) => {
    const before = await filterOf(db, request.params.filterId, null)
    if (!before) return reply.status(404).send({ error: request.t('Not found') })
    await db.delete(filters).where(eq(filters.id, before.id))
    await audit(db, { actorId: request.user!.id, category: 'moderation', action: 'instance.filter.remove', details: { filter: before.name, words: before.words.length } })
    return reply.status(204).send()
  })

  // ----------------------------------------------------------------
  // A filter that started from a ready-made list, when a release brings a
  // newer one: what the list has that the filter doesn't, shown before
  // anything is added.
  // GET  /api/instance/safety/filters/:filterId/list   { list, version, was, added: [...] }
  // POST /api/instance/safety/filters/:filterId/list   adds them
  // ----------------------------------------------------------------
  async function listChange(filterId: string) {
    const f = await filterOf(db, filterId, null)
    const list = f?.preset ? readyList(f.preset) : null
    if (!f || !list) return null
    const have = new Set(f.words.map((w) => w.toLowerCase()))
    return { f, list, added: list.words.filter((w) => !have.has(w.toLowerCase())) }
  }
  fastify.get<{ Params: { filterId: string } }>('/filters/:filterId/list', { preHandler: manage }, async (request, reply) => {
    const c = await listChange(request.params.filterId)
    if (!c) return reply.status(404).send({ error: request.t('Not found') })
    return reply.send({ list: c.list.name, version: c.list.version, was: c.f.presetVersion, added: c.added })
  })
  fastify.post<{ Params: { filterId: string } }>('/filters/:filterId/list', { preHandler: manage }, async (request, reply) => {
    const c = await listChange(request.params.filterId)
    if (!c) return reply.status(404).send({ error: request.t('Not found') })
    const words = [...c.f.words, ...c.added].slice(0, FILTER_WORDS_MAX)
    const [row] = await db.update(filters).set({ words, presetVersion: c.list.version, updatedAt: new Date() }).where(eq(filters.id, c.f.id)).returning()
    await audit(db, { actorId: request.user!.id, category: 'moderation', action: 'instance.filter.change', details: { filter: row.name, words: row.words.length, wordsBefore: c.f.words.length, list: c.list.name } })
    return reply.send({ filter: filterView(row) })
  })

  // ----------------------------------------------------------------
  // Filters as a file. An export carries words, allowed phrases and what
  // each filter does; no channels, roles or people.
  // GET  /api/instance/safety/export
  // POST /api/instance/safety/import/preview  { name, content }
  // POST /api/instance/safety/import          { name, content, choices: { [filter name]: 'new' | 'merge' | 'skip' } }
  // A file is a Slandr export, or a plain list with one word or phrase to a line.
  // ----------------------------------------------------------------
  fastify.get('/export', { preHandler: manage }, async (_request, reply) => {
    const file: FiltersFile = {
      slandr: 'filters', version: 1,
      filters: (await filtersFor(db, null)).map((f) => ({ name: f.name, words: f.words, allowed: f.allowed, loose: f.loose, action: f.action, timeoutMinutes: f.timeoutMinutes, report: f.report })),
    }
    return reply.header('Content-Disposition', 'attachment; filename="filters.json"').send(file)
  })

  /** The filters a file holds. A plain list becomes one filter, named for the file. */
  function read(name: string, content: string, t: Translate): { kind: 'export' | 'list'; filters: FiltersFile['filters']; skipped: number } | string {
    const text = content.replace(/^\uFEFF/, '')
    if (text.trimStart().startsWith('{')) {
      let json: unknown
      try { json = JSON.parse(text) } catch { return t('That file isn’t valid JSON.') }
      const parsed = FiltersFileSchema.safeParse(json)
      if (!parsed.success) return t('That isn’t a Slandr filters file.')
      return { kind: 'export', filters: parsed.data.filters.map((f) => ({ ...f, words: once(f.words), allowed: once(f.allowed) })), skipped: 0 }
    }
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    const words = lines.map((l) => FilterWordSchema.safeParse(l)).flatMap((w) => (w.success ? [w.data] : []))
    if (!words.length) return t('No words were found in that file. A list has one word or phrase to a line.')
    const kept = once(words).slice(0, FILTER_WORDS_MAX)
    const title = name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim().slice(0, 40) || t('Imported list')
    return { kind: 'list', filters: [{ name: title, words: kept, allowed: [], loose: true, action: 'refuse', timeoutMinutes: 10, report: false }], skipped: lines.length - kept.length }
  }

  async function compare(found: FiltersFile['filters']) {
    const own = await filtersFor(db, null)
    return found.map((f) => {
      const same = own.find((o) => o.name.toLowerCase() === f.name.toLowerCase())
      const have = new Set(same?.words.map((w) => w.toLowerCase()) ?? [])
      const fresh = f.words.filter((w) => !have.has(w.toLowerCase()))
      return { name: f.name, count: f.words.length, action: f.action, existing: same ? { id: same.id, already: f.words.length - fresh.length, fresh: fresh.length } : null, fresh }
    })
  }

  const body = (b: unknown) => {
    const { name, content, choices } = (b ?? {}) as { name?: unknown; content?: unknown; choices?: unknown }
    if (typeof content !== 'string' || content.length > 2_000_000) return null
    return { name: typeof name === 'string' ? name.slice(0, 120) : 'filters', content, choices: (choices && typeof choices === 'object' ? choices : {}) as Record<string, unknown> }
  }

  fastify.post('/import/preview', { preHandler: manage }, async (request, reply) => {
    const b = body(request.body)
    if (!b) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Choose a file up to 2 MB.') })
    const found = read(b.name, b.content, request.t)
    if (typeof found === 'string') return reply.status(400).send({ error: request.t('Bad request'), message: found })
    return reply.send({ kind: found.kind, skipped: found.skipped, filters: (await compare(found.filters)).map(({ fresh: _fresh, ...f }) => f) })
  })

  fastify.post('/import', { preHandler: manage }, async (request, reply) => {
    const b = body(request.body)
    if (!b) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Choose a file up to 2 MB.') })
    const found = read(b.name, b.content, request.t)
    if (typeof found === 'string') return reply.status(400).send({ error: request.t('Bad request'), message: found })
    const compared = await compare(found.filters)
    let have = await ownFilterCount(db, null)
    let added = 0, merged = 0
    for (const [i, f] of found.filters.entries()) {
      const c = compared[i]
      // Without a choice: the new words go into the filter of the same name, and a name that isn't here yet makes a new filter.
      const choice = b.choices[f.name] === 'skip' || b.choices[f.name] === 'new' || b.choices[f.name] === 'merge' ? b.choices[f.name] : c.existing ? 'merge' : 'new'
      if (choice === 'skip') continue
      if (choice === 'merge' && c.existing) {
        if (!c.fresh.length) continue
        const before = await filterOf(db, c.existing.id, null)
        if (!before) continue
        await db.update(filters).set({ words: [...before.words, ...c.fresh].slice(0, FILTER_WORDS_MAX), updatedAt: new Date() }).where(eq(filters.id, before.id))
        merged++
        continue
      }
      if (have >= FILTERS_MAX) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('An instance keeps {{max}} filters at most. {{count}} were imported before the limit.', { max: FILTERS_MAX, count: added + merged, defaultValue_one: 'An instance keeps {{max}} filters at most. {{count}} was imported before the limit.' }) })
      await db.insert(filters).values({ ...f, name: c.existing ? request.t('{{name}} (imported)', { name: f.name }).slice(0, 40) : f.name, serverId: null, scope: 'all', channelIds: [], exemptRoleIds: [], createdById: request.user!.id })
      added++
      have++
    }
    await audit(db, { actorId: request.user!.id, category: 'moderation', action: 'instance.filter.import', details: { file: b.name, added, merged } })
    return reply.send({ added, merged, safety: await describe() })
  })

  // ----------------------------------------------------------------
  // Known scam sites.
  // PUT  /api/instance/safety/scam  { enabled?, url?, own?, never? }
  // POST /api/instance/safety/scam/fetch   fetch the named list now
  // ----------------------------------------------------------------
  fastify.put('/scam', { preHandler: manage }, async (request, reply) => {
    const parsed = ScamListSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const change: Parameters<typeof saveScamList>[1] = {}
    for (const key of ['own', 'never'] as const) {
      const given = parsed.data[key]
      if (!given) continue
      const sites = given.map((site) => ({ site, name: normalizeSite(site) }))
      const bad = sites.find((x) => !x.name)
      if (bad) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('“{{site}}” isn’t a site. Write it like example.com.', { site: bad.site }) })
      change[key] = [...new Set(sites.map((x) => x.name!))]
    }
    if (parsed.data.enabled !== undefined) change.enabled = parsed.data.enabled
    const before = await scamListView(db)
    if (parsed.data.url !== undefined && parsed.data.url !== before.url) Object.assign(change, { url: parsed.data.url, error: null })
    await saveScamList(db, change)
    await audit(db, { actorId: request.user!.id, category: 'moderation', action: 'instance.scam-sites', details: { ...(change.enabled !== undefined && { enabled: change.enabled }), ...(change.url !== undefined && { url: change.url }), ...(change.own && { own: change.own.length }), ...(change.never && { never: change.never.length }) } })
    // Turned on, or pointed at another list: fetched at once, so the count is true when the page shows it.
    const now = await scamListView(db)
    if (now.enabled && now.url && (!before.enabled || now.url !== before.url || !now.fetchedAt)) await fetchScamList(fastify).catch(() => {})
    return reply.send({ scam: await scamListView(db) })
  })

  fastify.post('/scam/fetch', { preHandler: manage }, async (request, reply) => {
    try {
      await fetchScamList(fastify)
    } catch (err) {
      return reply.status(502).send({ error: request.t('Bad gateway'), message: err instanceof Error ? errorWords(err, request.t) : request.t('The list couldn’t be fetched.'), scam: await scamListView(db) })
    }
    return reply.send({ scam: await scamListView(db) })
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/safety/adult/:userId
  // Clear someone's answer to "are you 18 or older?", so they're asked again.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { userId: string } }>('/adult/:userId', { preHandler: manage }, async (request, reply) => {
    const [row] = await db.update(user).set({ adult: null, adultAnsweredAt: null }).where(eq(user.id, request.params.userId)).returning({ id: user.id, name: user.name })
    if (!row) return reply.status(404).send({ error: request.t('Not found') })
    await audit(db, { actorId: request.user!.id, category: 'moderation', action: 'user.adult-cleared', targetUserId: row.id, details: { name: row.name } })
    fastify.io.to(userRoom(row.id)).emit(SocketEvents.CHANNELS_CHANGED, { serverId: null })
    return reply.status(204).send()
  })
}

export default instanceSafetyRoutes
