import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { landingHtml, publicServerHtml, robotsTxt, sitemapXml } from '../../lib/landing.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { publicServerCard } from '../../lib/publicServers.js'
import { isCrawler } from '../../lib/crawlers.js'
import { listening, tellPagePressed, tellPageServed } from '../../lib/tell.js'
import { withFrom, type SignUpFrom } from '../../lib/signUpFrom.js'

const SLUG = /^[A-Za-z0-9-]{1,64}$/
const crawler = (request: FastifyRequest) => isCrawler(request.headers['user-agent'])

// ------------------------------------------------------------------
// The pages a signed-out visitor and a search engine get as plain HTML
// (0.9.10): the front page, a public server's page, the sitemap. nginx
// sends / and /s/<slug> here for a visitor with no session cookie, and
// takes a 404 as "the app, as before".
//
// 0.9.19: a page sent is told on the bus (page.served, GET only: a HEAD
// asks whether it's there), and its Join and Create an account buttons go
// through /api/public/press/*, which tells the press (page.pressed) and
// sends the browser on: the pages carry no script, so a press can only be
// counted on its way through. Both say whether a program asked (crawler).
// A press sends the browser on with the page in the address (?from=), so
// the sign-up it leads to can say where it came from (account.created's
// `from`, lib/signUpFrom.ts): no cookie, nothing kept.
// ------------------------------------------------------------------
export const publicPageRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/landing', { preHandler: [rateLimit('invitePreview')] }, async (request, reply) => {
    const page = await landingHtml(fastify.db)
    if (!page) return reply.status(404).send({ error: request.t('Not found') })
    if (request.method === 'GET') tellPageServed('front', null, crawler(request))
    return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(page)
  })
  fastify.get('/s/:slug', { preHandler: [rateLimit('invitePreview')] }, async (request, reply) => {
    const { slug } = request.params as { slug: string }
    const page = SLUG.test(slug) ? await publicServerHtml(fastify.db, slug) : null
    if (!page) return reply.status(404).send({ error: request.t('Not found') })
    if (request.method === 'GET' && listening('page.served')) {
      const card = await publicServerCard(fastify.db, slug, null)
      tellPageServed('server', card?.id ?? null, crawler(request))
    }
    return reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(page)
  })
  // Join on a public server's page: on to its Join link (/i/<code>), or back to its page (which is the app's once
  // it's no longer public). Told only while it's public.
  fastify.get('/api/public/press/join/:slug', { preHandler: [rateLimit('invitePreview')] }, async (request, reply) => {
    const { slug } = request.params as { slug: string }
    const card = SLUG.test(slug) ? await publicServerCard(fastify.db, slug, null) : null
    reply.header('cache-control', 'no-store')
    if (!card?.joinCode) return reply.redirect(SLUG.test(slug) ? `/s/${slug}` : '/', 303)
    if (request.method === 'GET') tellPagePressed('server', card.id, 'join', crawler(request))
    return reply.redirect(withFrom(`/i/${encodeURIComponent(card.joinCode)}`, { serverId: card.id }), 303)
  })
  // Create an account in a page's top bar: on to /register. `from` is the page: 'front', or a public server's word or id;
  // anything else (a link made up, a server no longer public) still goes on, but isn't told.
  fastify.get('/api/public/press/register', { preHandler: [rateLimit('invitePreview')] }, async (request, reply) => {
    const from = String((request.query as { from?: unknown }).from ?? '')
    reply.header('cache-control', 'no-store')
    const card = from !== 'front' && SLUG.test(from) ? await publicServerCard(fastify.db, from, null) : null
    const page: SignUpFrom | null = from === 'front' ? 'front' : card ? { serverId: card.id } : null
    if (page && request.method === 'GET') tellPagePressed(page === 'front' ? 'front' : 'server', card?.id ?? null, 'register', crawler(request))
    return reply.redirect(page ? withFrom('/register', page) : '/register', 303)
  })
  fastify.get('/sitemap.xml', { preHandler: [rateLimit('invitePreview')] }, async (_request, reply) => {
    const map = await sitemapXml(fastify.db)
    if (!map) return reply.status(404).send({ error: 'Not found' }) // i18n-english: a crawler's answer
    return reply.header('cache-control', 'no-cache').type('application/xml; charset=utf-8').send(map)
  })
  fastify.get('/robots.txt', { preHandler: [rateLimit('invitePreview')] }, async (_request, reply) => {
    return reply.header('cache-control', 'no-cache').type('text/plain; charset=utf-8').send(await robotsTxt(fastify.db))
  })
}
