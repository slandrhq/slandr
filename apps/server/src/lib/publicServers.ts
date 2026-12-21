import type { FastifyInstance } from 'fastify'
import { and, asc, count, desc, eq, ilike, isNotNull, or, sql } from 'drizzle-orm'
import { FILLED_IN_LATER, inEnglish, tk, type Translate, type BannerDesign, type PublicServerCard, type PublicState, type ServerTour } from '@slandr/shared'
import { Refusal, instanceLanguageNow, tFor } from './i18n.js'
import { invites, serverMembers, servers, user, type getDb } from '../db/index.js'
import { joinRefusal, refusalWords, rejoinRefused } from './raids.js'
import { addMember, generateCode, landingChannel } from './invites.js'
import { getInstanceSettings, instanceName } from './instance.js'
import { notify, noticeSubject } from './reports.js'
import { audit, auditServer } from './audit.js'
import { refreshCard } from './serverCard.js'
import { countedMembersSql, notDemo } from './demo.js'
import { SAY_ADULT, adultOnlyRefuses } from './adultOnly.js'

/**
 * Public servers (0.9.10): a server anyone on the instance can find and
 * join without an invite, listed on Find a server and, signed out, on the
 * instance's front page. Off by default. The Principal asks and an Admin
 * (Public servers on the instance) approves or declines with a reason; a
 * Principal who holds that permission turns it on. Joining goes through what
 * an invite does: bans, a lockdown, the server's own onboarding.
 */

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** What a public server's page says in search results and shared links without words of its own (0.9.10's). */
// (in the instance's language, 0.9.20, as its public pages are: `t` from lib/i18n.ts's tFor, or htmlFor for a page)
export const serverPageTitle = (name: string, t: Translate = inEnglish) => t('{{server}} on {{instance}}', { server: name, instance: instanceName() })
/** An 18+ server's page signed out (0.10.0, S73): it says nothing of itself, so its description is this. */
export const adultPageDescription = (t: Translate = inEnglish) => t('An 18+ server on {{instance}}.', { instance: instanceName() })
export const serverPageDescription = (name: string, description: string | null, t: Translate = inEnglish) => description?.trim() || t('{{server}}, a public server on {{instance}}.', { server: name, instance: instanceName() })

/** Whether there is a public server at all, for GET /api/instance and the landing page. */
let anyPublic: boolean | null = null
export async function hasPublicServers(db: Db) {
  if (anyPublic === null) anyPublic = (await db.select({ id: servers.id }).from(servers).where(eq(servers.public, true)).limit(1)).length > 0
  return anyPublic
}
/** Asked again next time: a server's public state changed, or (0.9.18) a server was deleted (lib/servers.ts; an owner's
 * account goes only after its servers do, so that's every way the last public server can go). And (0.9.19) the open
 * tabs are told, so the front page's count of public servers (/about, Home's Front page card) is asked again: routes/
 * instance sends its public info again (whenPublicServersChange), whose arrival makes clients read the page again. */
let onChange: (() => void) | null = null
export const whenPublicServersChange = (fn: () => void) => { onChange = fn }
export const forgetPublicServers = () => { anyPublic = null; onChange?.() }
const forget = forgetPublicServers

// The subqueries on invites are written out: inside one, Drizzle renders the columns of both tables
// bare, and "server_id" = "id" compares the invite with itself (the outer query's table is `servers`).
const cardFields = (userId: string | null) => ({
  id: servers.id, name: servers.name, description: servers.description, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
  showMemberCount: servers.showMemberCount, publicSince: servers.publicSince, ageRestricted: servers.ageRestricted, bannerUrl: servers.bannerUrl,
  bannerDesign: servers.bannerDesign,
  demoAt: servers.demoAt,
  // Its tour video (0.9.19), from its own table
  tour: sql<ServerTour | null>`(select json_build_object('url', t.video_url, 'posterUrl', t.poster_url, 'durationMs', t.duration_ms, 'width', t.width, 'height', t.height) from server_tours t where t.server_id = servers.id)`,
  // Demo accounts (0.9.19) left out, as in every count
  memberCount: countedMembersSql(servers.id),
  slug: sql<string | null>`(select i.code from invites i where i.server_id = servers.id and i.vanity = true limit 1)`,
  joinCode: sql<string | null>`(select i.code from invites i where i.server_id = servers.id and i.public_join = true limit 1)`,
  member: userId ? sql<boolean>`exists (select 1 from ${serverMembers} where ${serverMembers.serverId} = ${servers.id} and ${serverMembers.userId} = ${userId})` : sql<boolean>`false`,
  // Whether the one looking has said they're 18 or older (a bot counts as its owner's business, as in ageOpenSql)
  viewerAdult: userId ? sql<boolean>`exists (select 1 from "user" au where au.id = ${userId} and (au.adult is true or au.is_bot))` : sql<boolean>`false`,
})
type CardRow = { viewerAdult: boolean; id: string; name: string; description: string | null; iconUrl: string | null; iconColor: string | null; iconLabel: string | null; iconStyle: string | null; showMemberCount: boolean; publicSince: Date | null; ageRestricted: boolean; bannerUrl: string | null; bannerDesign: BannerDesign | null; demoAt: Date | null; tour: ServerTour | null; memberCount: number; slug: string | null; joinCode: string | null; member: boolean }
/**
 * Signed out, an 18+ server's card is its name only (0.10.0, S73, decided 2026-11-01): the keys stay, and
 * what it shows and says of itself (its description, icon, colour, banner, tour, member count) is null, as is the hidden
 * Join invite's code, so a stranger signs in, or makes an account, before anything else. Its page (lib/landing.ts, the
 * app's PublicServerPage) shows the name, that it's for people 18 and older, and Sign in.
 */
// Signed in without having said they're 18 or older (fix round 2): the name and the description,
// nothing more (no pictures, member count or Join invite), so they join only once they've said so
const nameOnly = (c: PublicServerCard, description = false): PublicServerCard => ({
  ...c, description: description ? c.description : null, iconUrl: null, iconColor: null, iconLabel: null, iconStyle: null, bannerUrl: null, bannerDesign: null, tour: null, memberCount: null, joinCode: null,
})
// (a member who never answered sees it whole: they see the server already, fix round 4)
const card = (r: CardRow, signedIn: boolean): PublicServerCard => (!r.ageRestricted || (signedIn && (r.viewerAdult || r.member)) ? fullCard(r, signedIn) : nameOnly(fullCard(r, signedIn), signedIn))
const fullCard = (r: CardRow, signedIn: boolean): PublicServerCard => ({
  id: r.id, name: r.name, description: r.description, iconUrl: r.iconUrl, iconColor: r.iconColor, iconLabel: r.iconLabel, iconStyle: r.iconStyle as PublicServerCard['iconStyle'],
  memberCount: r.showMemberCount ? r.memberCount : null, slug: r.slug, joinCode: r.joinCode, publicSince: (r.publicSince ?? new Date()).toISOString(), ageRestricted: r.ageRestricted,
  bannerUrl: r.bannerUrl,
  // Its banner made in the app (0.9.21), drawn where there's no uploaded one
  bannerDesign: r.bannerDesign ?? null,
  // A demo server (0.9.19): the Demo tag beside its name on its page and cards
  demo: !!r.demoAt,
  // Its tour video (0.9.19): a card exists only while it's public, so the tour shows only then
  tour: r.tour ?? null,
  ...(signedIn && { member: r.member }),
})

/** The public servers, newest first; signed out, the age-restricted ones are left out. */
export async function listPublicServers(db: Db, { userId = null, q = '' }: { userId?: string | null; q?: string } = {}): Promise<PublicServerCard[]> {
  const settings = await getInstanceSettings(db)
  if (!settings.publicServers) return []
  const needle = q.trim().slice(0, 100)
  const rows = await db.select(cardFields(userId)).from(servers)
    .where(and(eq(servers.public, true), userId ? undefined : eq(servers.ageRestricted, false),
      needle ? or(ilike(servers.name, `%${needle.replace(/[%_\\]/g, '\\$&')}%`), ilike(servers.description, `%${needle.replace(/[%_\\]/g, '\\$&')}%`)) : undefined))
    .orderBy(desc(servers.publicSince), asc(servers.name)).limit(200)
  return rows.map((r) => card(r, !!userId))
}

/**
 * Whether a signed-out visitor gets the front page at / (0.9.19): what lib/landing.ts answers a page for (public servers
 * allowed, the visitor's page on, and a server it lists, so not only age-restricted ones). In the instance's public info,
 * so the app's "Go to the front page" goes there only when there is one, and to /about otherwise.
 */
export async function hasVisitorPage(db: Db, s: { publicServers: boolean; landingPage: boolean }) {
  return s.publicServers && s.landingPage && (await countPublicServers(db, null)) > 0
}

/** How many public servers this person would see listed (0.9.19: the front page card and /about name them): listPublicServers'
 * filter as one count; 0 while the instance allows none, and signed out the age-restricted ones are left out. */
export async function countPublicServers(db: Db, userId: string | null) {
  const settings = await getInstanceSettings(db)
  if (!settings.publicServers) return 0
  const [row] = await db.select({ n: count() }).from(servers).where(and(eq(servers.public, true), userId ? undefined : eq(servers.ageRestricted, false)))
  return row?.n ?? 0
}

/** One public server's card, by its id or its own word (the vanity link): null when it isn't public (or the instance allows none). */
export async function publicServerCard(db: Db, idOrSlug: string, userId: string | null): Promise<PublicServerCard | null> {
  const settings = await getInstanceSettings(db)
  if (!settings.publicServers) return null
  const byId = /^[0-9a-f-]{36}$/.test(idOrSlug)
  const [row] = await db.select(cardFields(userId)).from(servers)
    .where(and(eq(servers.public, true), byId ? eq(servers.id, idOrSlug) : sql`${servers.id} = (select i.server_id from invites i where i.code = ${idOrSlug.toLowerCase()} and i.vanity = true limit 1)`))
    .limit(1)
  return row ? card(row, !!userId) : null
}

/** The hidden invite a public server's page sends a stranger through: made once it's public, gone once it isn't. */
async function listed(db: Db, serverId: string, ownerId: string, on: boolean) {
  if (!on) return db.delete(invites).where(and(eq(invites.serverId, serverId), eq(invites.publicJoin, true)))
  const [have] = await db.select({ id: invites.id }).from(invites).where(and(eq(invites.serverId, serverId), eq(invites.publicJoin, true))).limit(1)
  if (have) return
  for (let i = 0; i < 5; i++) {
    const [made] = await db.insert(invites).values({ code: generateCode(), serverId, createdById: ownerId, publicJoin: true }).onConflictDoNothing().returning({ id: invites.id })
    if (made) return
  }
}
/** A public server's own way in lapses with the listing: as if it weren't there. */
export async function publicJoinLapsed(db: Db, invite: { publicJoin: boolean; serverId: string | null }) {
  if (!invite.publicJoin || !invite.serverId) return false
  const settings = await getInstanceSettings(db)
  if (!settings.publicServers) return true
  const [s] = await db.select({ public: servers.public }).from(servers).where(eq(servers.id, invite.serverId)).limit(1)
  return !s?.public
}

/** Its public state, for Server settings → Overview. */
export async function publicState(db: Db, serverId: string, decides: boolean): Promise<PublicState> {
  const settings = await getInstanceSettings(db)
  const [s] = await db.select({
    public: servers.public, publicSince: servers.publicSince, askedAt: servers.publicAskedAt, outcome: servers.publicOutcome, note: servers.publicNote, decidedAt: servers.publicDecidedAt,
    showMemberCount: servers.showMemberCount, slug: sql<string | null>`(select i.code from invites i where i.server_id = servers.id and i.vanity = true limit 1)`,
    name: servers.name, description: servers.description, ageRestricted: servers.ageRestricted,
    searchTitle: servers.searchTitle, searchDescription: servers.searchDescription, searchImage: servers.searchImage, searchHidden: servers.searchHidden, cardUrl: servers.cardUrl,
  }).from(servers).where(eq(servers.id, serverId)).limit(1)
  return {
    public: s.public, publicSince: s.publicSince?.toISOString() ?? null, askedAt: s.askedAt?.toISOString() ?? null,
    outcome: s.outcome as PublicState['outcome'], note: s.note, decidedAt: s.decidedAt?.toISOString() ?? null,
    showMemberCount: s.showMemberCount, slug: s.slug, allowed: settings.publicServers, decides,
    // Search and sharing (0.9.18)
    search: {
      title: s.searchTitle, description: s.searchDescription, image: s.searchImage, hidden: s.searchHidden,
      ageRestricted: s.ageRestricted, instanceHidden: settings.searchHidden, cardUrl: s.cardUrl,
      auto: { title: serverPageTitle(s.name, tFor(instanceLanguageNow())), description: serverPageDescription(s.name, s.description, tFor(instanceLanguageNow())) },
    },
  }
}

/** A public server's refusal (0.9.20: a phrase, said in the asker's language where it's sent) */
export class PublicRefused extends Refusal {
  constructor(phrase: string, readonly status: number, values: Record<string, unknown> = {}) { super(phrase, values) }
}

/** The Principal's side: ask, withdraw, or (holding Public servers) turn it on or off. */
export async function changePublic(fastify: FastifyInstance, serverId: string, actorId: string, action: 'ask' | 'withdraw' | 'on' | 'off', decides: boolean) {
  const db = fastify.db
  const settings = await getInstanceSettings(db)
  const [s] = await db.select({ name: servers.name, public: servers.public, askedAt: servers.publicAskedAt, ownerId: servers.ownerId }).from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s) throw new PublicRefused(tk('Not found'), 404)
  if (action === 'ask') {
    if (!settings.publicServers) throw new PublicRefused(tk('{{instance}} doesn’t have public servers.', FILLED_IN_LATER), 409, { instance: instanceName() })
    if (s.public) throw new PublicRefused(tk('{{server}} is public already.', FILLED_IN_LATER), 409, { server: s.name })
    if (decides && actorId === s.ownerId) return changePublic(fastify, serverId, actorId, 'on', true)
    await db.update(servers).set({ publicAskedAt: new Date(), publicOutcome: null, publicNote: null, publicDecidedBy: null, publicDecidedAt: null }).where(eq(servers.id, serverId))
    await auditServer(db, { actorId, serverId, category: 'servers', action: 'server.public.ask', details: { server: s.name } })
  } else if (action === 'withdraw') {
    await db.update(servers).set({ publicAskedAt: null }).where(eq(servers.id, serverId))
  } else if (action === 'on') {
    // Only the Principal, holding Public servers, lists their own server (0.9.18, part five); anyone else asks
    if (!decides || actorId !== s.ownerId) throw new PublicRefused(tk('Ask an Admin to make it public: they decide which servers are listed.'), 403)
    if (!settings.publicServers) throw new PublicRefused(tk('{{instance}} doesn’t have public servers.', FILLED_IN_LATER), 409, { instance: instanceName() })
    if (!s.public) {
      await db.update(servers).set({ public: true, publicSince: new Date(), publicAskedAt: null, publicOutcome: null, publicNote: null, publicDecidedBy: actorId, publicDecidedAt: new Date() }).where(eq(servers.id, serverId))
      await listed(db, serverId, s.ownerId, true)
      await auditServer(db, { actorId, serverId, category: 'servers', action: 'server.public.on', details: { server: s.name } })
      forget()
      void refreshCard(db, serverId, fastify.log)
    }
  } else if (action === 'off') {
    if (s.public) {
      await db.update(servers).set({ public: false, publicSince: null }).where(eq(servers.id, serverId))
      await listed(db, serverId, s.ownerId, false)
      await auditServer(db, { actorId, serverId, category: 'servers', action: 'server.public.off', details: { server: s.name } })
      forget()
    }
  }
}

/** An Admin's side: approve a request, decline it, or take a listed server off, each with a reason the Principal reads. */
export async function decidePublic(fastify: FastifyInstance, serverId: string, actorId: string, decision: 'approve' | 'decline' | 'remove', note: string | null) {
  const db = fastify.db
  const [s] = await db.select({ name: servers.name, public: servers.public, askedAt: servers.publicAskedAt, ownerId: servers.ownerId }).from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s) throw new PublicRefused(tk('Not found'), 404)
  const [actor] = await db.select({ name: user.name }).from(user).where(eq(user.id, actorId)).limit(1)
  // (each notice whole, 0.9.20: with the Admin's name or "An Admin", with their note or without)
  const v = { name: actor?.name, server: s.name, instance: instanceName(), note }
  if (decision === 'approve') {
    if (s.public) return
    // Only what its Principal asked for (0.9.18, part five): until then a holder of Public servers could list any server.
    // Their own server they make public from its settings, which is the 'on' above; nobody else's is theirs to list
    if (!s.askedAt) throw new PublicRefused(tk('Nobody is asking for that server to be public.'), 409)
    if (!(await getInstanceSettings(db)).publicServers) throw new PublicRefused(tk('{{instance}} doesn’t have public servers.', FILLED_IN_LATER), 409, { instance: instanceName() })
    await db.update(servers).set({ public: true, publicSince: new Date(), publicAskedAt: null, publicOutcome: null, publicNote: null, publicDecidedBy: actorId, publicDecidedAt: new Date() }).where(eq(servers.id, serverId))
    await listed(db, serverId, s.ownerId, true)
    await audit(db, { actorId, serverId, category: 'servers', action: 'server.public.approve', details: { server: s.name } })
    await notify(fastify, s.ownerId, (t) => (actor ? t('{{server}} is public now: {{name}} approved it. It’s listed on Find a server and on {{instance}}’s front page.', v) : t('{{server}} is public now: an Admin approved it. It’s listed on Find a server and on {{instance}}’s front page.', v)), 'public-server', noticeSubject.server(serverId))
    forget()
    void refreshCard(db, serverId, fastify.log)
  } else if (decision === 'decline') {
    if (!s.askedAt) throw new PublicRefused(tk('Nobody is asking for that server to be public.'), 409)
    await db.update(servers).set({ publicAskedAt: null, publicOutcome: 'declined', publicNote: note, publicDecidedBy: actorId, publicDecidedAt: new Date() }).where(eq(servers.id, serverId))
    await audit(db, { actorId, serverId, category: 'servers', action: 'server.public.decline', details: { server: s.name, note } })
    await notify(fastify, s.ownerId, (t) => (actor
      ? (note ? t('{{name}} declined making {{server}} public. “{{note}}” You can ask again from Server settings.', v) : t('{{name}} declined making {{server}} public. You can ask again from Server settings.', v))
      : (note ? t('An Admin declined making {{server}} public. “{{note}}” You can ask again from Server settings.', v) : t('An Admin declined making {{server}} public. You can ask again from Server settings.', v))), 'public-server', noticeSubject.server(serverId))
  } else {
    if (!s.public) throw new PublicRefused(tk('{{server}} isn’t public.', FILLED_IN_LATER), 409, { server: s.name })
    await db.update(servers).set({ public: false, publicSince: null, publicOutcome: 'removed', publicNote: note, publicDecidedBy: actorId, publicDecidedAt: new Date() }).where(eq(servers.id, serverId))
    await listed(db, serverId, s.ownerId, false)
    await audit(db, { actorId, serverId, category: 'servers', action: 'server.public.remove', details: { server: s.name, note } })
    await notify(fastify, s.ownerId, (t) => (actor
      ? (note ? t('{{name}} took {{server}} off the list of public servers. “{{note}}” Its members keep their place. You can ask again from Server settings.', v) : t('{{name}} took {{server}} off the list of public servers. Its members keep their place. You can ask again from Server settings.', v))
      : (note ? t('An Admin took {{server}} off the list of public servers. “{{note}}” Its members keep their place. You can ask again from Server settings.', v) : t('An Admin took {{server}} off the list of public servers. Its members keep their place. You can ask again from Server settings.', v))), 'public-server', noticeSubject.server(serverId))
    forget()
  }
}

/** The Admin's list: servers asking, and the ones listed. */
export async function adminPublicList(db: Db) {
  const owner = { id: user.id, name: user.name }
  const fields = {
    id: servers.id, name: servers.name, description: servers.description, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
    owner, askedAt: servers.publicAskedAt, publicSince: servers.publicSince, ageRestricted: servers.ageRestricted, showMemberCount: servers.showMemberCount,
    memberCount: countedMembersSql(servers.id),
  }
  const asking = await db.select(fields).from(servers).innerJoin(user, eq(user.id, servers.ownerId)).where(and(isNotNull(servers.publicAskedAt), eq(servers.public, false))).orderBy(asc(servers.publicAskedAt))
  const listed = await db.select(fields).from(servers).innerJoin(user, eq(user.id, servers.ownerId)).where(eq(servers.public, true)).orderBy(desc(servers.publicSince))
  const view = (r: (typeof asking)[number]) => ({ ...r, askedAt: r.askedAt?.toISOString() ?? null, publicSince: r.publicSince?.toISOString() ?? null })
  return { asking: asking.map(view), listed: listed.map((r) => view(r)) }
}

/**
 * Join a public server, as an invite would: bans and a lockdown hold, a
 * member already is told so. Returns where to land.
 */
export async function joinPublicServer(fastify: FastifyInstance, userId: string, serverId: string) {
  const settings = await getInstanceSettings(fastify.db)
  if (!settings.publicServers) throw new PublicRefused(tk('This instance has no public servers.'), 404)
  // An 18+ server (fix round 3): not before the account has said it's 18 or older (a server that isn't public is 404 below)
  const [listed] = await fastify.db.select({ public: servers.public }).from(servers).where(eq(servers.id, serverId)).limit(1)
  const [member] = await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  if (listed?.public && !member && (await adultOnlyRefuses(fastify.db, serverId, userId))) throw Object.assign(new PublicRefused(SAY_ADULT, 403), { code: 'SAY_ADULT' })
  const outcome = await fastify.db.transaction(async (tx: Tx) => {
    const [s] = await tx.select({ name: servers.name, public: servers.public }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!s || !s.public) return { status: 404 as const, phrase: tk('That server isn’t public.'), values: {} }
    const [existing] = await tx.select({ userId: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
    if (existing) return { status: 200 as const, channelId: await landingChannel(tx, { serverId, channelId: null }), alreadyMember: true }
    // Joining it again and again (0.10.0): the route answers 429 with the wait
    const wait = await rejoinRefused(fastify, serverId, userId)
    if (wait) return { status: 429 as const, phrase: '', values: {}, wait }
    const refusal = await joinRefusal(tx, serverId, userId)
    if (refusal?.kind === 'banned') return { status: 403 as const, ...refusalWords(refusal), banned: { reason: refusal.reason, expiresAt: refusal.expiresAt } }
    if (refusal) return { status: 423 as const, ...refusalWords(refusal) }
    // (false when another tab of theirs joined at the same moment, 1.0.1: announced once, by that one)
    const joined = await addMember(tx, userId, serverId)
    return { status: 200 as const, channelId: await landingChannel(tx, { serverId, channelId: null }), alreadyMember: !joined }
  })
  if (outcome.status !== 200) throw Object.assign(new PublicRefused(outcome.phrase, outcome.status, outcome.values), 'banned' in outcome ? { banned: outcome.banned } : {}, 'wait' in outcome ? { wait: outcome.wait } : {})
  return { serverId, channelId: outcome.channelId, alreadyMember: outcome.alreadyMember }
}

/** How many members, for a report's snapshot and the like: demo accounts (0.9.19) left out. */
export const memberCountOf = async (db: Db, serverId: string) =>
  (await db.select({ n: count() }).from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId)).where(and(eq(serverMembers.serverId, serverId), notDemo(user))))[0].n
