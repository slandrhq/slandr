import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify'
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import {
  BUILTIN_BADGES, BUILTIN_BADGE_KINDS, BadgeSettingsSchema, GiveBadgeSchema, MakeBadgeSchema, TakeBadgeSchema, UpdateBadgeSchema,
  builtinBadgeNamed, builtinBadgeWords, type Badge, type BadgeHolder, type TakenBadge, issueWords,
  inEnglish, type Translate,
} from '@slandr/shared'
import type { ZodIssue } from 'zod'
import { auditLog, badgeHolders, badges, instanceSettings, user } from '../../db/index.js'
import { badgelessSql, isBadgeless, NO_BADGES, staffSql, yearsSql } from '../../lib/badges.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { deleteImage, storeImage } from '../../lib/media.js'
import { readUpload } from '../media/index.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { avatarOf } from '../../lib/avatar.js'
import { isNoEmail } from '../../lib/demo.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** How many holders a badge's page lists of an automatic one (Years here on a large instance) */
const AUTOMATIC_LISTED = 1000
/** How long Undo after taking a badge away keeps when and by whom it was given */
const UNDO_MINUTES = 10

type Refusal = { status: number; body: Record<string, unknown> }
type Row = typeof badges.$inferSelect
export type BadgeAuditEntry = { actorId: string; serverId: string | null; action: string; targetUserId?: string | null; details: Record<string, unknown> }

/**
 * What differs between the instance's badges (Instance admin → Badges, routes/badges/instance.ts) and a server's
 * (Server settings → Badges, routes/badges/server.ts): who may read and change them, where they belong, how many it may
 * make, what a name must also pass, whom they can be given to, and how it's recorded and told.
 */
export interface BadgeScope {
  /** The server (from the address), or null for the instance's */
  serverId(request: FastifyRequest): string | null
  read: preHandlerHookHandler[]
  change: preHandlerHookHandler[]
  /** Its name in words: "slandr.app", or the server's */
  label(fastify: FastifyInstance, serverId: string | null): Promise<string | null>
  limit(fastify: FastifyInstance, serverId: string | null): Promise<number>
  /** A further refusal for a name (a server's: the built-ins' names, the word filter) */
  nameRefused?(fastify: FastifyInstance, request: FastifyRequest, serverId: string | null, name: string): Promise<Refusal | null>
  /** A further refusal for a description (a server's: the word filter) */
  descriptionRefused?(fastify: FastifyInstance, request: FastifyRequest, serverId: string | null, description: string): Promise<Refusal | null>
  /** A further refusal for an icon in a colour (a server's: a built-in badge's look) */
  lookRefused?(request: FastifyRequest, icon: string, colour: string): Refusal | null
  /** Whether these people may be given (or have taken, `giving` false) its badges by whoever asks: a refusal, or null */
  mayGive(fastify: FastifyInstance, request: FastifyRequest, serverId: string | null, people: { id: string }[], giving: boolean): Promise<Refusal | null>
  audit(fastify: FastifyInstance, entry: BadgeAuditEntry): Promise<void>
  announce(fastify: FastifyInstance, serverId: string | null, userIds?: string[]): Promise<void>
  /** Holders' addresses on a badge's page, to whoever asks (the instance's, to those who see emails: 0.10.0 F9, S68) */
  emails(request: FastifyRequest): boolean
}

/** The badges of a list (the instance's built-in four first), each with how many hold it */
export async function listBadges(fastify: FastifyInstance, serverId: string | null, t: Translate = inEnglish): Promise<Badge[]> {
  const db = fastify.db
  const rows = await db.select().from(badges).where(serverId ? eq(badges.serverId, serverId) : isNull(badges.serverId)).orderBy(asc(badges.createdAt))
  const counted = await db.select({ id: badgeHolders.badgeId, n: count() }).from(badgeHolders).innerJoin(user, eq(user.id, badgeHolders.userId))
    .where(and(inArray(badgeHolders.badgeId, rows.length ? rows.map((r) => r.id) : ['00000000-0000-0000-0000-000000000000']), sql`not ${badgelessSql()}`))
    .groupBy(badgeHolders.badgeId)
  const holders = new Map(counted.map((c) => [c.id, c.n]))
  if (!serverId) {
    const [auto] = await db.select({
      staff: sql<number>`count(*) filter (where ${staffSql()})::int`,
      years: sql<number>`count(*) filter (where ${yearsSql()} >= 1)::int`,
    }).from(user).where(sql`not ${badgelessSql()}`)
    for (const r of rows) if (r.builtin === 'staff') holders.set(r.id, auto?.staff ?? 0); else if (r.builtin === 'years') holders.set(r.id, auto?.years ?? 0)
  }
  const { name } = await getInstanceSettings(db)
  const order = (r: Row) => (r.builtin ? BUILTIN_BADGE_KINDS.indexOf(r.builtin) : BUILTIN_BADGE_KINDS.length)
  return rows.sort((a, b) => order(a) - order(b)).map((r) => badgeView(r, holders.get(r.id) ?? 0, name, t))
}

/** A badge as its list shows it: a built-in's name and words in the reader's language (`t`, 0.9.20), a made one's as written */
export function badgeView(r: Row, holders: number, instanceName: string, t: Translate = inEnglish): Badge {
  const info = r.builtin ? BUILTIN_BADGES[r.builtin] : null
  return {
    id: r.id, serverId: r.serverId, builtin: r.builtin, name: info ? t(info.name) : r.name,
    description: r.builtin ? r.description ?? builtinBadgeWords(r.builtin, instanceName, undefined, t) : r.description ?? '',
    customDescription: !!r.builtin && r.description !== null,
    icon: info ? info.icon : r.icon, colour: info ? info.colour : r.colour, picture: r.picture,
    enabled: r.enabled, automatic: info?.automatic ?? false, holders, createdAt: r.createdAt.toISOString(),
  }
}

/** Who holds a badge, newest first (an automatic one: everyone it's worked out for, by name, up to 1,000) */
async function holdersOf(fastify: FastifyInstance, row: Row, emails: boolean): Promise<{ holders: BadgeHolder[]; more: boolean }> {
  const db = fastify.db
  const shown = (email: string | null) => (emails && email && !isNoEmail(email) ? email : null)
  if (row.builtin === 'staff' || row.builtin === 'years') {
    const found = await db.select({ id: user.id, name: user.name, image: avatarOf(user), email: user.email, years: yearsSql() }).from(user)
      .where(and(sql`not ${badgelessSql()}`, row.builtin === 'staff' ? staffSql() : sql`${yearsSql()} >= 1`))
      .orderBy(asc(user.name)).limit(AUTOMATIC_LISTED + 1)
    return {
      holders: found.slice(0, AUTOMATIC_LISTED).map((p) => ({ id: p.id, name: p.name, image: p.image, email: shown(p.email), givenAt: null, givenBy: null, ...(row.builtin === 'years' && { years: p.years }) })),
      more: found.length > AUTOMATIC_LISTED,
    }
  }
  const giver = alias(user, 'giver')
  const found = await db.select({ id: user.id, name: user.name, image: avatarOf(user), email: user.email, givenAt: badgeHolders.givenAt, giverId: giver.id, giverName: giver.name })
    .from(badgeHolders).innerJoin(user, eq(user.id, badgeHolders.userId)).leftJoin(giver, eq(giver.id, badgeHolders.givenBy))
    .where(and(eq(badgeHolders.badgeId, row.id), sql`not ${badgelessSql()}`))
    .orderBy(desc(badgeHolders.givenAt), asc(user.name))
  return {
    holders: found.map((p) => ({ id: p.id, name: p.name, image: p.image, email: shown(p.email), givenAt: p.givenAt.toISOString(), givenBy: p.giverId ? { id: p.giverId, name: p.giverName! } : null })),
    more: false,
  }
}

/** One of this list's badges by its id, or the reply is sent (404) and null returned */
async function found(fastify: FastifyInstance, request: FastifyRequest, reply: FastifyReply, serverId: string | null, id: string) {
  if (!UUID_RE.test(id)) { reply.status(404).send({ error: request.t('Not found') }); return null }
  const [row] = await fastify.db.select().from(badges).where(and(eq(badges.id, id), serverId ? eq(badges.serverId, serverId) : isNull(badges.serverId))).limit(1)
  if (!row) { reply.status(404).send({ error: request.t('Not found') }); return null }
  return row
}

// `field`: which of the form's fields a refusal is about (0.9.20: the dialog puts the words under it by this, whatever
// the language; 'name', 'description', 'picture' or 'look')
const bad = (request: FastifyRequest, reply: FastifyReply, issues: ZodIssue[]) => reply.status(400).send({
  error: request.t('Validation failed'), message: issues[0] ? issueWords(issues[0], request.t) : request.t('That isn’t right'),
  ...(issues[0] && ['name', 'description', 'icon', 'colour'].includes(String(issues[0].path[0])) && { field: ['icon', 'colour'].includes(String(issues[0].path[0])) ? 'look' : String(issues[0].path[0]) }),
})
const builtinOwn = (request: FastifyRequest, name: string) => request.t('{{badge}} is a built-in badge: only its description can change, and it can be switched off.', { badge: request.t(name) })

/** The routes of one list of badges: the same for the instance's and a server's (see BadgeScope). */
export function badgeRoutes(scope: BadgeScope): FastifyPluginAsync {
  return async (fastify) => {
    /** A name this list can take (409 or the scope's refusal otherwise); `except` is the badge being renamed */
    async function nameRefusal(request: FastifyRequest, serverId: string | null, name: string, except?: string): Promise<Refusal | null> {
      const builtin = builtinBadgeNamed(name)
      if (builtin && !serverId) return { status: 409, body: { error: request.t('Taken'), message: request.t('{{name}} is one of the built-in badges. Pick another name.', { name: request.t(BUILTIN_BADGES[builtin].name) }), field: 'name' } }
      const more = await scope.nameRefused?.(fastify, request, serverId, name)
      if (more) return more
      const [taken] = await fastify.db.select({ id: badges.id }).from(badges)
        .where(and(serverId ? eq(badges.serverId, serverId) : isNull(badges.serverId), sql`lower(${badges.name}) = lower(${name})`)).limit(1)
      if (taken && taken.id !== except) return { status: 409, body: { error: request.t('Taken'), message: request.t('There’s a badge called {{name}} here already. Pick another name.', { name }), field: 'name' } }
      return null
    }
    const announceList = (serverId: string | null) => scope.announce(fastify, serverId)
    /** Its description and look as the scope allows them (null: fine) */
    async function wordsAndLook(request: FastifyRequest, serverId: string | null, p: { description?: string | null; icon?: string | null; colour?: string | null }) {
      if (p.description) {
        const refused = await scope.descriptionRefused?.(fastify, request, serverId, p.description)
        if (refused) return refused
      }
      return p.icon && p.colour ? scope.lookRefused?.(request, p.icon, p.colour) ?? null : null
    }
    const fullMessage = async (request: FastifyRequest, serverId: string | null, limit: number) => {
      const place = await scope.label(fastify, serverId)
      return {
        error: request.t('Full'), code: 'BADGE_LIMIT',
        message: place ? request.t('{{place}} has {{count}} of {{count}} badges. Delete one to make another.', { place, count: limit, defaultValue_one: '{{place}} has {{count}} of {{count}} badge. Delete it to make another.' }) : request.t('This server has {{count}} of {{count}} badges. Delete one to make another.', { count: limit, defaultValue_one: 'This server has {{count}} of {{count}} badge. Delete it to make another.' }),
      }
    }
    const madeIn = (serverId: string | null) => and(serverId ? eq(badges.serverId, serverId) : isNull(badges.serverId), isNull(badges.builtin))

    // GET / — the list, with how many it holds and may hold
    fastify.get('/', {
      preHandler: scope.read,
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        const list = await listBadges(fastify, serverId, request.t)
        const made = list.filter((b) => !b.builtin).length
        return reply.send({ badges: list, made, limit: await scope.limit(fastify, serverId), ...(!serverId && { serverLimit: (await getInstanceSettings(fastify.db)).serverBadgeLimit }) })
      },
    })

    // POST / — make one: JSON { name, description?, icon, colour }, or a multipart form with the picture and name, description (and crop)
    fastify.post('/', {
      preHandler: [...scope.change, rateLimit('upload'), requireRoom],
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        // Counted first so a full list refuses before a picture is read; counted again under the list's lock below
        const [{ n }] = await fastify.db.select({ n: count() }).from(badges).where(madeIn(serverId))
        const limit = await scope.limit(fastify, serverId)
        if (n >= limit) return reply.status(409).send(await fullMessage(request, serverId, limit))
        let values: { name: string; description: string; icon: string | null; colour: Row['colour']; picture: string | null }
        if (request.isMultipart()) {
          const image = await readUpload(request, reply, 'badge', { fields: 3 })
          if (!image) return reply
          const form = MakeBadgeSchema.pick({ name: true, description: true }).safeParse({ name: image.fields.name ?? '', description: image.fields.description ?? '' })
          if (!form.success) return bad(request, reply, form.error.issues)
          const refused = await nameRefusal(request, serverId, form.data.name) ?? await wordsAndLook(request, serverId, { description: form.data.description })
          if (refused) return reply.status(refused.status).send(refused.body)
          const picture = await storeImage(fastify, 'badges', serverId ?? 'instance', image)
          values = { name: form.data.name, description: form.data.description, icon: null, colour: null, picture }
        } else {
          const body = MakeBadgeSchema.safeParse(request.body ?? {})
          if (!body.success) return bad(request, reply, body.error.issues)
          const refused = await nameRefusal(request, serverId, body.data.name) ?? await wordsAndLook(request, serverId, body.data)
          if (refused) return reply.status(refused.status).send(refused.body)
          values = { name: body.data.name, description: body.data.description, icon: body.data.icon, colour: body.data.colour, picture: null }
        }
        // The list's own lock around counting and adding (pg_advisory_xact_lock, held to the end of the transaction), so
        // makes at the same moment can't pass the limit together
        const row = await fastify.db.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`badges:${serverId ?? 'instance'}`}))`)
          const [{ n: now }] = await tx.select({ n: count() }).from(badges).where(madeIn(serverId))
          if (now >= limit) return 'full' as const
          const [made] = await tx.insert(badges).values({ serverId, ...values, description: values.description || null, createdBy: request.user!.id })
            .onConflictDoNothing().returning()
          return made ?? null
        })
        if (row === 'full') {
          await deleteImage(fastify, values.picture)
          return reply.status(409).send(await fullMessage(request, serverId, limit))
        }
        if (!row) {
          // Made at the same moment by someone else
          await deleteImage(fastify, values.picture)
          return reply.status(409).send({ error: request.t('Taken'), message: request.t('There’s a badge called {{name}} here already. Pick another name.', { name: values.name }), field: 'name' })
        }
        await scope.audit(fastify, { actorId: request.user!.id, serverId, action: 'badge.make', details: { badge: row.name, badgeId: row.id, look: row.picture ? 'picture' : `${row.icon} ${row.colour}` } })
        await announceList(serverId)
        return reply.status(201).send({ badge: badgeView(row, 0, (await getInstanceSettings(fastify.db)).name, request.t) })
      },
    })

    // GET /:badgeId — one badge, with who holds it
    fastify.get('/:badgeId', {
      preHandler: scope.read,
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        const row = await found(fastify, request, reply, serverId, (request.params as { badgeId: string }).badgeId)
        if (!row) return reply
        const { holders, more } = await holdersOf(fastify, row, scope.emails(request))
        const counted = (await listBadges(fastify, serverId, request.t)).find((b) => b.id === row.id)
        return reply.send({ badge: counted ?? badgeView(row, holders.length, (await getInstanceSettings(fastify.db)).name, request.t), holders, more })
      },
    })

    // PATCH /:badgeId — { name?, description?, icon?, colour?, enabled? }; a built-in takes only description and enabled
    fastify.patch('/:badgeId', {
      preHandler: scope.change,
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        const row = await found(fastify, request, reply, serverId, (request.params as { badgeId: string }).badgeId)
        if (!row) return reply
        const body = UpdateBadgeSchema.safeParse(request.body ?? {})
        if (!body.success) return bad(request, reply, body.error.issues)
        const { name, description, icon, colour, enabled } = body.data
        const set: Partial<typeof badges.$inferInsert> = {}
        if (row.builtin) {
          if (name !== undefined || icon !== undefined || colour !== undefined) return reply.status(400).send({ error: request.t('Bad request'), message: builtinOwn(request, BUILTIN_BADGES[row.builtin].name) })
          if (description !== undefined) set.description = description === null || description === '' ? null : description
        } else {
          if (description === null) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Write a description, or leave it empty.') })
          if (name !== undefined && name !== row.name) {
            const refused = await nameRefusal(request, serverId, name, row.id)
            if (refused) return reply.status(refused.status).send(refused.body)
            set.name = name
          }
          if (description !== undefined) set.description = description || null
          if (icon !== undefined || colour !== undefined) {
            // An icon needs its colour: from a picture, both at once
            const nextIcon = icon ?? row.icon, nextColour = colour ?? row.colour
            if (!nextIcon || !nextColour) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Pick an icon and its colour together.') })
            Object.assign(set, { icon: nextIcon, colour: nextColour, picture: null })
          }
          const refused = await wordsAndLook(request, serverId, { description: set.description !== row.description ? set.description : null, icon: set.icon, colour: set.colour })
          if (refused) return reply.status(refused.status).send(refused.body)
        }
        if (enabled !== undefined) set.enabled = enabled
        if (!Object.keys(set).length) return reply.send({ badge: (await listBadges(fastify, serverId, request.t)).find((b) => b.id === row.id) })
        const [after] = await fastify.db.update(badges).set(set).where(eq(badges.id, row.id)).returning()
        if (set.picture === null && row.picture) await deleteImage(fastify, row.picture)
        const label = row.builtin ? BUILTIN_BADGES[row.builtin].name : row.name
        const edits: Record<string, unknown> = {}
        if (set.name !== undefined) Object.assign(edits, { from: row.name, to: set.name })
        if (set.description !== undefined && set.description !== row.description) edits.description = set.description
        if (set.icon !== undefined && (set.icon !== row.icon || set.colour !== row.colour)) edits.look = `${set.icon} ${set.colour}`
        if (Object.keys(edits).length) await scope.audit(fastify, { actorId: request.user!.id, serverId, action: 'badge.edit', details: { badge: after!.name === row.name ? label : after!.name, badgeId: row.id, ...edits } })
        if (enabled !== undefined && enabled !== row.enabled) await scope.audit(fastify, { actorId: request.user!.id, serverId, action: enabled ? 'badge.on' : 'badge.off', details: { badge: label, badgeId: row.id } })
        await announceList(serverId)
        return reply.send({ badge: (await listBadges(fastify, serverId, request.t)).find((b) => b.id === row.id) })
      },
    })

    // PUT /:badgeId/picture — a new picture for a made badge (multipart), in place of its icon or its old picture
    fastify.put('/:badgeId/picture', {
      preHandler: [...scope.change, rateLimit('upload'), requireRoom],
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        const row = await found(fastify, request, reply, serverId, (request.params as { badgeId: string }).badgeId)
        if (!row) return reply
        if (row.builtin) return reply.status(400).send({ error: request.t('Bad request'), message: builtinOwn(request, BUILTIN_BADGES[row.builtin].name) })
        const image = await readUpload(request, reply, 'badge')
        if (!image) return reply
        const picture = await storeImage(fastify, 'badges', serverId ?? 'instance', image)
        const [after] = await fastify.db.update(badges).set({ picture, icon: null, colour: null }).where(eq(badges.id, row.id)).returning()
        if (!after) {
          await deleteImage(fastify, picture)
          return reply.status(404).send({ error: request.t('Not found') })
        }
        await deleteImage(fastify, row.picture)
        await scope.audit(fastify, { actorId: request.user!.id, serverId, action: 'badge.picture', details: { badge: row.name, badgeId: row.id } })
        await announceList(serverId)
        return reply.send({ badge: (await listBadges(fastify, serverId, request.t)).find((b) => b.id === row.id) })
      },
    })

    // DELETE /:badgeId — a made badge, from everyone who holds it, and its picture
    fastify.delete('/:badgeId', {
      preHandler: scope.change,
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        const row = await found(fastify, request, reply, serverId, (request.params as { badgeId: string }).badgeId)
        if (!row) return reply
        if (row.builtin) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('{{name}} is a built-in badge: switch it off instead.', { name: request.t(BUILTIN_BADGES[row.builtin].name) }) })
        const holders = (await fastify.db.select({ id: badgeHolders.userId }).from(badgeHolders).where(eq(badgeHolders.badgeId, row.id))).map((h) => h.id)
        const [gone] = await fastify.db.delete(badges).where(eq(badges.id, row.id)).returning({ id: badges.id })
        if (!gone) return reply.status(404).send({ error: request.t('Not found') })
        await deleteImage(fastify, row.picture)
        await scope.audit(fastify, { actorId: request.user!.id, serverId, action: 'badge.delete', details: { badge: row.name, badgeId: row.id, holders: holders.length } })
        await announceList(serverId)
        if (holders.length) await scope.announce(fastify, serverId, holders)
        return reply.status(204).send()
      },
    })

    /**
     * The people a give or a take names: every one must exist (404), be the asker's to give to, and (giving) be able to
     * hold badges (400): a holding kept from before an account became a bot or a demo account can still be taken.
     */
    async function people(request: FastifyRequest, reply: FastifyReply, row: Row, serverId: string | null, ids: string[], giving: boolean) {
      if (row.builtin && BUILTIN_BADGES[row.builtin].automatic) {
        reply.status(400).send({ error: request.t('Bad request'), code: 'AUTOMATIC', message: request.t('{{name}} is worked out by itself: it can’t be given or taken by hand.', { name: request.t(BUILTIN_BADGES[row.builtin].name) }) })
        return null
      }
      const unique = [...new Set(ids)]
      const rows = await fastify.db.select({ id: user.id, name: user.name, isBot: user.isBot, isWebhook: user.isWebhook, demoAt: user.demoAt }).from(user).where(inArray(user.id, unique))
      if (rows.length !== unique.length) {
        reply.status(404).send({ error: request.t('Not found'), message: request.t('Someone picked doesn’t have an account here.') })
        return null
      }
      const left = giving ? rows.filter((r) => isBadgeless(r)) : []
      if (left.length) {
        reply.status(400).send({ error: request.t('Bad request'), code: 'NO_BADGES', message: request.t(NO_BADGES), userIds: left.map((r) => r.id) })
        return null
      }
      const refused = await scope.mayGive(fastify, request, serverId, rows, giving)
      if (refused) {
        reply.status(refused.status).send(refused.body)
        return null
      }
      return rows
    }

    // POST /:badgeId/give — { userIds, restore? }: given at once to each, one audit entry for each person
    fastify.post('/:badgeId/give', {
      preHandler: scope.change,
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        const row = await found(fastify, request, reply, serverId, (request.params as { badgeId: string }).badgeId)
        if (!row) return reply
        const body = GiveBadgeSchema.safeParse(request.body ?? {})
        if (!body.success) return bad(request, reply, body.error.issues)
        const to = await people(request, reply, row, serverId, body.data.userIds, true)
        if (!to) return reply
        const me = request.user!.id
        const label = row.builtin ? BUILTIN_BADGES[row.builtin].name : row.name
        const given: string[] = []
        for (const person of to) {
          // Undo: when and by whom it was first given, if this person's latest take of it was yours and says the same
          const asked = body.data.restore?.find((r) => r.userId === person.id)
          let first: { givenAt: Date; givenBy: string | null; seenAt: Date | null } | null = null
          if (asked) {
            const [entry] = await fastify.db.select({ details: auditLog.details }).from(auditLog)
              .where(and(eq(auditLog.action, 'badge.take'), eq(auditLog.targetUserId, person.id), eq(auditLog.actorId, me),
                sql`${auditLog.details}->>'badgeId' = ${row.id}`, sql`${auditLog.createdAt} > now() - make_interval(mins => ${UNDO_MINUTES})`))
              .orderBy(desc(auditLog.createdAt)).limit(1)
            const d = entry?.details as { givenAt?: string; givenById?: string | null; seenAt?: string | null } | undefined
            if (d?.givenAt && Date.parse(d.givenAt) === Date.parse(asked.givenAt) && (d.givenById ?? null) === asked.givenById) {
              // Whoever first gave it may have deleted their account since: then nobody is named
              const [giver] = d.givenById ? await fastify.db.select({ id: user.id }).from(user).where(eq(user.id, d.givenById)).limit(1) : []
              first = { givenAt: new Date(d.givenAt), givenBy: giver?.id ?? null, seenAt: d.seenAt ? new Date(d.seenAt) : null }
            }
          }
          const [added] = await fastify.db.insert(badgeHolders).values({
            badgeId: row.id, userId: person.id, serverId: row.serverId,
            givenBy: first ? first.givenBy : me, givenAt: first?.givenAt ?? new Date(),
            // A badge you give yourself, or one put back, isn't news on your dashboard
            seenAt: first ? first.seenAt ?? new Date() : person.id === me ? new Date() : null,
          }).onConflictDoNothing().returning({ userId: badgeHolders.userId })
          if (!added) continue
          given.push(person.id)
          await scope.audit(fastify, { actorId: me, serverId, action: 'badge.give', targetUserId: person.id, details: { badge: label, badgeId: row.id, name: person.name, ...(first && { restored: true }) } })
        }
        if (given.length) await scope.announce(fastify, serverId, given)
        return reply.send({ given, already: to.map((p) => p.id).filter((id) => !given.includes(id)) })
      },
    })

    // POST /:badgeId/take — { userIds }: taken at once; answers what Undo needs to put each back as it was
    fastify.post('/:badgeId/take', {
      preHandler: scope.change,
      async handler(request, reply) {
        const serverId = scope.serverId(request)
        const row = await found(fastify, request, reply, serverId, (request.params as { badgeId: string }).badgeId)
        if (!row) return reply
        const body = TakeBadgeSchema.safeParse(request.body ?? {})
        if (!body.success) return bad(request, reply, body.error.issues)
        const from = await people(request, reply, row, serverId, body.data.userIds, false)
        if (!from) return reply
        const label = row.builtin ? BUILTIN_BADGES[row.builtin].name : row.name
        const gone = await fastify.db.delete(badgeHolders).where(and(eq(badgeHolders.badgeId, row.id), inArray(badgeHolders.userId, from.map((p) => p.id))))
          .returning({ userId: badgeHolders.userId, givenAt: badgeHolders.givenAt, givenBy: badgeHolders.givenBy, seenAt: badgeHolders.seenAt })
        const taken: TakenBadge[] = []
        for (const g of gone) {
          const t = { userId: g.userId, givenAt: g.givenAt.toISOString(), givenById: g.givenBy }
          taken.push(t)
          await scope.audit(fastify, {
            actorId: request.user!.id, serverId, action: 'badge.take', targetUserId: g.userId,
            details: { badge: label, badgeId: row.id, name: from.find((p) => p.id === g.userId)?.name, givenAt: t.givenAt, givenById: t.givenById, seenAt: g.seenAt?.toISOString() ?? null },
          })
        }
        if (taken.length) await scope.announce(fastify, serverId, taken.map((t) => t.userId))
        return reply.send({ taken })
      },
    })
  }
}

/** PUT /settings — { serverLimit }: how many badges each server may make (the instance's list only) */
export const badgeSettingsRoute = (scope: BadgeScope): FastifyPluginAsync => async (fastify) => {
  fastify.put('/settings', {
    preHandler: scope.change,
    async handler(request, reply) {
      const body = BadgeSettingsSchema.safeParse(request.body ?? {})
      if (!body.success) return bad(request, reply, body.error.issues)
      const { serverBadgeLimit: before } = await getInstanceSettings(fastify.db)
      if (before !== body.data.serverLimit) {
        await fastify.db.update(instanceSettings).set({ serverBadgeLimit: body.data.serverLimit }).where(eq(instanceSettings.id, 1))
        await scope.audit(fastify, { actorId: request.user!.id, serverId: null, action: 'badge.limit', details: { from: before, to: body.data.serverLimit } })
      }
      return reply.send({ serverLimit: body.data.serverLimit })
    },
  })
}
