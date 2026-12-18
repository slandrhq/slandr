import type { FastifyPluginAsync } from 'fastify'
import { SignUpCheckPurposes, type SignUpCheckPurpose } from '@slandr/shared'
import { rateLimit } from '../../lib/rateLimit.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { checkKind, newChallenge } from '../../lib/signUpCheck.js'

// ------------------------------------------------------------------
// The sign-up check (0.10.0, K4; lib/signUpCheck.ts). Signed out: the
// sign-up and forgotten-password pages ask for a challenge, solve it on
// the device, and send the answer with the form.
// ------------------------------------------------------------------
const signUpCheckRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/sign-up-check/challenge?for=sign-up|reset
  // A new challenge for that purpose. 404 while the instance asks no
  // check. Costs an HMAC and stores nothing; per address (signed out),
  // its own limit, scaled with API_REQUESTS_PER_ADDRESS.
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { for?: string } }>('/challenge', { preHandler: [rateLimit('signUpChallenge')] }, async (request, reply) => {
    const purpose = request.query.for
    if (!(SignUpCheckPurposes as readonly string[]).includes(purpose ?? '')) return reply.status(400).send({ error: request.t('Validation failed') })
    if (checkKind(await getInstanceSettings(fastify.db)) !== 'altcha') return reply.status(404).send({ error: request.t('Not found') })
    return reply.header('Cache-Control', 'no-store').send(await newChallenge(fastify, purpose as SignUpCheckPurpose))
  })
}

export default signUpCheckRoutes
