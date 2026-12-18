import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { WebhookHeaders, issueWords } from '@slandr/shared'
import { emitSafely } from '../../lib/events.js'
import { EVENT_TOLERANCE_SECONDS, eventSource, signedBy } from '../../lib/eventSources.js'
import { rateLimit } from '../../lib/rateLimit.js'

const EventSchema = z.object({
  /** Unique per event, the same on every retry: a repeat is acknowledged and dropped */
  id: z.string().min(1).max(128),
  event: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/),
  data: z.unknown().optional(),
}).passthrough()

// ------------------------------------------------------------------
// POST /api/events/:source — signed events from an outside service a
// module registered (lib/eventSources.ts). No sign-in: the signature is
// the key. Every refusal that could tell a stranger something says the
// same thing, so the route doesn't reveal which sources exist.
// ------------------------------------------------------------------
export const eventReceiverRoutes: FastifyPluginAsync = async (fastify) => {
  // The signature is over the body exactly as sent, so it's read as text here.
  fastify.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body))

  fastify.post('/:source', { bodyLimit: 64 * 1024, preHandler: rateLimit('eventReceiver') }, async (request, reply) => {
    const { source } = request.params as { source: string }
    const entry = eventSource(source)
    const notFound = () => reply.status(404).send({ error: request.t('Not found') })
    if (!entry) return notFound()
    const raw = typeof request.body === 'string' ? request.body : ''
    const ok = await signedBy(entry, request.headers[WebhookHeaders.TIMESTAMP] as string | undefined, request.headers[WebhookHeaders.SIGNATURE] as string | undefined, raw)
    if (!ok) return reply.status(401).send({ error: request.t('Unauthorized'), message: request.t('The signature doesn’t match, or the timestamp is too old.') })
    let json: unknown
    try { json = JSON.parse(raw) } catch { json = null }
    const parsed = EventSchema.safeParse(json)
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    // A repeat within the window a signature is good for (and a while after) is taken once.
    const fresh = await fastify.redis.set(`evt:${source}:${parsed.data.id}`, '1', 'EX', EVENT_TOLERANCE_SECONDS * 4, 'NX')
    if (!fresh) return reply.status(200).send({ received: true, duplicate: true })
    emitSafely(`${entry.module}:${parsed.data.event}`, { source, ...parsed.data })
    return reply.status(202).send({ received: true })
  })
}
