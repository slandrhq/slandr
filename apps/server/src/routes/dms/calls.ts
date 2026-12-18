import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, ne } from 'drizzle-orm'
import { AccessToken } from 'livekit-server-sdk'
import {
  DeclineCallSchema, RingAgainSchema, SocketEvents, StartCallSchema, VoiceScreenSchema, cameraStep, screenStep, voiceStep,
  type DmCall, type VoiceCameraRefused, type VoiceJoinRefusal, type VoiceScreenRefused, type VoiceTokenResponse,
  issueWords,
  type Translate,
} from '@slandr/shared'
import { channels, dmParticipants, user } from '../../db/index.js'
import { config } from '../../config.js'
import { requireAuth, requireNotDemo, requirePerson } from '../../middleware/requireAuth.js'
import { DEMO_UNREACHABLE, dmHasDemo } from '../../lib/demo.js'
import { getChannelAccess } from '../../lib/access.js'
import { allowed, rateLimit, tooMany, withinLimit } from '../../lib/rateLimit.js'
import { userRoom } from '../../socket/handlers/presence.js'
import { dmBlocked } from '../../lib/people.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from '../../lib/about.js'
import { VERIFY_TO_POST, mustVerifyToPost } from '../../lib/verification.js'
import {
  DM_RIGHTS, callLimitsOf, callRoomFor, claimCamera, claimScreen, cleanScreenName, currentChannelOf, grantsFor, heldBy, outForHow, releaseCamera, releaseScreen, setVoiceTab,
} from '../../lib/voice.js'
import { answered, callIn, callsIn, cancelCall, decline, leftCall, ringAgain, ringRefusal, ringsFor, startCall, useAnswerToken } from '../../lib/dmCalls.js'
import { recordStep } from '../../lib/videoLimits.js'

type Params = { channelId: string }

const refuse = (t: Translate, reason: VoiceJoinRefusal, message: string) => ({ error: t('Cannot call'), reason, message })
const NOT_MODERATED = { muted: false, deafened: false, videoOff: false, screenOff: false, screenSoundOff: false }

// ------------------------------------------------------------------
// Calls in DMs and groups (0.9.18, part two). A call is the conversation's
// LiveKit room; starting one rings the others (lib/dmCalls.ts), and joining
// one that rings you answers it. Anyone who may message in the conversation
// now may call in it: a block either way stops it, as does a conversation
// that only opens to read. In a DM, someone whose Privacy doesn't take calls
// from you can't be called (the app's buttons say why); in a group the call
// starts and simply doesn't ring them. It counts in the instance's call sizes.
// ------------------------------------------------------------------
const dmCallRoutes: FastifyPluginAsync = async (fastify) => {
  /**
   * The conversation, if you're in it and may call in it now: the other person of a DM (null for a group), and the
   * call running there. Otherwise the reply is sent.
   */
  async function callable(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply) {
    const me = request.user!.id
    const access = await getChannelAccess(fastify.db, me, request.params.channelId)
    if (!access?.dm) { reply.status(404).send({ error: request.t('Not found') }); return null }
    const channelId = access.channel.id
    const [conversation] = await fastify.db.select({ encryption: channels.encryption, isGroup: channels.isGroup }).from(channels).where(eq(channels.id, channelId)).limit(1)
    let other: { id: string; name: string; bot: boolean } | null = null
    if (!conversation.isGroup) {
      const [person] = await fastify.db.select({ id: user.id, name: user.name, bot: user.isBot, deactivatedAt: user.deactivatedAt })
        .from(dmParticipants).innerJoin(user, eq(user.id, dmParticipants.userId))
        .where(and(eq(dmParticipants.channelId, channelId), ne(dmParticipants.userId, me))).limit(1)
      // The other person deleted or deactivated their account: the conversation is gone, as GET /api/dms/:id says
      if (!person || person.deactivatedAt) { reply.status(404).send({ error: request.t('Not found') }); return null }
      other = { id: person.id, name: person.name, bot: person.bot }
      if (person.bot) { reply.status(403).send(refuse(request.t, 'bot', request.t('Bots don’t take calls.'))); return null }
      // A block either way ends a DM (2.10): it opens to read, and nobody calls in it
      if (await dmBlocked(fastify.db, channelId, me)) { reply.status(403).send(refuse(request.t, 'blocked', request.t('You can’t call them.'))); return null }
    }
    if (await mustAcceptAbout(fastify.db, me)) { reply.status(403).send(refuse(request.t, 'read-only', request.t(ACCEPT_TO_POST))); return null }
    if (await mustVerifyToPost(fastify.db, me, null)) { reply.status(403).send(refuse(request.t, 'read-only', request.t(VERIFY_TO_POST))); return null }
    // An encrypted conversation (1.0.0): its calls were encrypted end to end, which this version doesn't do, so it has
    // none until someone in it continues without encryption. One still waiting for its keys calls as one that's off.
    if (conversation.encryption === 'on') { reply.status(403).send(refuse(request.t, 'encrypted', request.t('This conversation is encrypted, and this version of Slandr can’t call in it. To call here, continue without encryption.'))); return null }
    return { channelId, other, group: conversation.isGroup }
  }

  /** What a call in a conversation publishes at: the instance's quality. */
  async function token(me: { id: string; name: string }, channelId: string): Promise<VoiceTokenResponse> {
    const grants = grantsFor(DM_RIGHTS, NOT_MODERATED, await heldBy(fastify, null, channelId, me.id))
    // Two minutes at most to connect with it (LiveKit refreshes a connected client's own; a call that drops asks again).
    const at = new AccessToken(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET, {
      identity: me.id, name: me.name, ttl: Math.min(config.LIVEKIT_TOKEN_TTL, 120),
    })
    at.addGrant({ room: channelId, roomJoin: true, canSubscribe: grants.canSubscribe, canPublish: grants.canPublish, canPublishSources: grants.canPublishSources, canPublishData: false, canUpdateOwnMetadata: false })
    const { video } = await callLimitsOf(fastify.db, null)
    // The steps their video is held to in this call (0.10.0, K7: lib/videoLimits)
    await recordStep(fastify, channelId, me.id, video)
    return {
      token: await at.toJwt(), url: config.LIVEKIT_URL!, canSpeak: true, canVideo: true,
      video: { camera: cameraStep(video.camera), screen: screenStep(video.screen) }, voice: voiceStep(video.voice),
    }
  }

  // ----------------------------------------------------------------
  // GET /api/dms/calls
  // The calls running in your conversations (each as dmcall:state says it,
  // with who is in them), and what rings for you now. The app asks when it
  // starts and whenever it reconnects.
  // ----------------------------------------------------------------
  fastify.get('/calls', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const ids = (await fastify.db.select({ id: dmParticipants.channelId }).from(dmParticipants).where(eq(dmParticipants.userId, me))).map((r) => r.id)
      const { calls, participants } = await callsIn(fastify, ids)
      return reply.send({ enabled: config.VOICE, calls, participants, rings: await ringsFor(fastify, me, ids) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/call  { video?, join?, tab?, device? }
  // Start a call here (it rings the others for 20 seconds), or join the one
  // running (which answers it, if it was ringing you; it stops ringing on
  // your other devices). Either way, a LiveKit token for the conversation's
  // room, and the call. 403 'blocked', 'bot', 'read-only', 'encrypted' (1.0.0:
  // a conversation that's encrypted, which has no calls in this version); in a
  // DM, 'cannot-ring' when their Privacy doesn't take calls from you (the
  // message says why); 'instance-full'; 409 'call-ended' with `join` and no
  // call; 503 'voice-off'.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/call', {
    preHandler: [requireAuth, requirePerson, requireNotDemo, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const parsed = StartCallSchema.safeParse(request.body ?? undefined)
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const body = parsed.data ?? {}
      const me = request.user!
      const found = await callable(request, reply)
      if (!found) return
      // A conversation with a demo account in it (0.9.19) has no calls
      if (await dmHasDemo(fastify.db, found.channelId, me.id)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_UNREACHABLE), code: 'DEMO' })
      if (!config.VOICE) return reply.status(503).send(refuse(request.t, 'voice-off', request.t('Voice isn’t set up on this Slandr.')))
      const { channelId } = found
      // Taken out of this call a moment ago for video past its limits (0.10.0, K7): a minute before joining it again
      const out = await outForHow(fastify, channelId, me.id)
      // …or, the third time within the hour, the rest of the hour (0.10.0, K11-D4)
      if (out) return reply.status(403).send(refuse(request.t, 'video-limit', out === 'hour' ? request.t('Your app sent more than this call allows again. You can join again in an hour.') : request.t('Your app sent video past this call’s limits twice. You can join again in a minute.')))
      let call = await callIn(fastify, channelId)
      if (!call && (body.join || body.answerToken)) return reply.status(409).send(refuse(request.t, 'call-ended', request.t('This call has ended.')))
      // An encrypted call from before the update, in a conversation continued without encryption since: it's ending
      if (call?.encrypted) return reply.status(409).send(refuse(request.t, 'call-ended', request.t('This call has ended.')))
      if (!call && found.other) {
        const why = await ringRefusal(fastify, me.id, found.other.id)
        if (why === 'blocked') return reply.status(403).send(refuse(request.t, 'blocked', request.t('You can’t call them.')))
        if (why === 'friends') return reply.status(403).send(refuse(request.t, 'cannot-ring', request.t('{{name}} takes calls from friends only', { name: found.other.name })))
        if (why === 'nobody') return reply.status(403).send(refuse(request.t, 'cannot-ring', request.t('{{name}} doesn’t take calls', { name: found.other.name })))
      }
      // The instance's call sizes (0.9.0): nobody bypasses them
      if ((await callRoomFor(fastify, null, me.id)) !== 'ok') return reply.status(403).send(refuse(request.t, 'instance-full', request.t('This instance’s calls are full right now.')))
      // A push notification's Answer: only with its one-time token, which only the person rung can use, for this call.
      // Used up only once nothing else stands in the way (a full instance leaves it for another try)
      if (body.answerToken && !(await useAnswerToken(fastify, channelId, me.id, body.answerToken))) return reply.status(409).send(refuse(request.t, 'call-ended', request.t('That ring has ended.')))
      if (!call) {
        // Ringing people is what's limited (each start rings), not joining: the instance's limit on ringing, and,
        // whatever the instance says, five calls in ten minutes in one conversation (a ring isn't a way to harass)
        if (!(await allowed(fastify, 'dmRing', me.id))) return tooMany(fastify, reply, 'dmRing', me.id)
        if (!(await withinLimit(fastify, `dmcall-start:${me.id}:${channelId}`, 5, 600))) {
          return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('That’s a lot of calls here in a few minutes. Try again in a little while.') })
        }
        await startCall(fastify, channelId, me.id, !!body.video)
        call = await callIn(fastify, channelId)
      }
      await answered(fastify, channelId, me.id, body.device)
      // Joining a call that ended just as it was asked for (its last one out left meanwhile): no token for a room with no
      // call, which would bring the person into nothing
      if ((body.join || body.answerToken) && !(await callIn(fastify, channelId))) return reply.status(409).send(refuse(request.t, 'call-ended', request.t('This call has ended.')))
      // The tab asking is now the one your call belongs to: any other of yours lets go (0.9.16)
      if (body.tab) {
        await setVoiceTab(fastify, me.id, body.tab)
        fastify.io.to(userRoom(me.id)).emit(SocketEvents.VOICE_TAB, { tab: body.tab })
      }
      const grant = await token(me, channelId)
      return reply.send({ ...grant, call: call ?? (await callIn(fastify, channelId)) } satisfies VoiceTokenResponse & { call: DmCall | null })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/call/decline
  // Decline a call that rings you: it stops on all your devices. In a DM the
  // caller isn't told (it reads as no answer); a group's call page lists it.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/call/decline', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const parsed = DeclineCallSchema.safeParse(request.body ?? undefined)
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      // From a push notification: the ring was someone's, and only they decline it (another account signed in there doesn't)
      if (parsed.data?.userId && parsed.data.userId !== request.user!.id) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('That ring wasn’t for this account.') })
      const access = await getChannelAccess(fastify.db, request.user!.id, request.params.channelId)
      if (!access?.dm) return reply.status(404).send({ error: request.t('Not found') })
      await decline(fastify, access.channel.id, request.user!.id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/call/cancel
  // Hang up a call you started before anyone answered, from outside it
  // (your app couldn't get into it). 409 when it isn't yours to cancel.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/call/cancel', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const access = await getChannelAccess(fastify.db, request.user!.id, request.params.channelId)
      if (!access?.dm) return reply.status(404).send({ error: request.t('Not found') })
      if (!(await cancelCall(fastify, access.channel.id, request.user!.id))) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('There’s no call of yours to cancel here.') })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/call/leave (0.9.18)
  // You left the call here from your app, whether or not you'd reached its
  // room: you're no longer on your way into it, and a call nobody is in or
  // on the way into ends at once (so the next Start rings). 204 either way.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/call/leave', {
    preHandler: [requireAuth, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const access = await getChannelAccess(fastify.db, request.user!.id, request.params.channelId)
      if (!access?.dm) return reply.status(404).send({ error: request.t('Not found') })
      await leftCall(fastify, access.channel.id, request.user!.id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/call/ring  { userId }
  // From a group's call: ring someone in the group who isn't in it, again.
  // Someone who doesn't take calls from you isn't rung, and nothing says so.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/:channelId/call/ring', {
    preHandler: [requireAuth, requirePerson, requireNotDemo, rateLimit('dmRing')],
    async handler(request, reply) {
      const found = await callable(request, reply)
      if (!found) return
      const parsed = RingAgainSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      if (!found.group) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Only a group’s call rings people again.') })
      const done = await ringAgain(fastify, found.channelId, request.user!.id, parsed.data.userId)
      if (done === 'no-call') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('There’s no call here.') })
      if (done === 'not-in-call') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Join the call to ring someone.') })
      if (done === 'not-here') return reply.status(404).send({ error: request.t('Not found') })
      if (done === 'cooling') return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('They declined a moment ago. Ring again in a couple of minutes.') })
      if (done === 'too-many') return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('That’s three rings in ten minutes. Give them a while.') })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/dms/:channelId/call/camera, …/call/screen  ({ name, echo })
  // DELETE (give it back)
  // One of the instance's camera places, or a screen-share place (the
  // conversation's, as a channel has them, then the instance's), for the
  // call you're in here. 409 when they're all in use.
  // ----------------------------------------------------------------
  const inThisCall = async (request: FastifyRequest<{ Params: Params }>, reply: FastifyReply) => {
    const access = await getChannelAccess(fastify.db, request.user!.id, request.params.channelId)
    if (!access?.dm) { reply.status(404).send({ error: request.t('Not found') }); return null }
    return access.channel.id
  }
  const cameraRefusal = (t: Translate, reason: VoiceCameraRefused['reason'], message: string): VoiceCameraRefused => ({ error: t('Cannot turn on the camera'), reason, message })
  const screenRefusal = (t: Translate, reason: VoiceScreenRefused['reason'], message: string, sharing?: string[]): VoiceScreenRefused => ({ error: t('Cannot share'), reason, message, ...(sharing ? { sharing } : {}) })

  fastify.post<{ Params: Params }>('/:channelId/call/camera', {
    preHandler: [requireAuth, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const channelId = await inThisCall(request, reply)
      if (!channelId) return
      if ((await currentChannelOf(fastify, request.user!.id)) !== channelId) return reply.status(409).send(cameraRefusal(request.t, 'not-in-call', request.t('Join the call to turn on your camera in it.')))
      const result = await claimCamera(fastify, null, channelId, request.user!.id, DM_RIGHTS)
      if (!result.ok) return reply.status(409).send(cameraRefusal(request.t, 'instance-full', request.t('All of this instance’s cameras are in use.')))
      return reply.status(204).send()
    },
  })
  fastify.delete<{ Params: Params }>('/:channelId/call/camera', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const channelId = await inThisCall(request, reply)
      if (!channelId) return
      await releaseCamera(fastify, null, channelId, request.user!.id, DM_RIGHTS)
      return reply.status(204).send()
    },
  })
  fastify.post<{ Params: Params }>('/:channelId/call/screen', {
    preHandler: [requireAuth, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const channelId = await inThisCall(request, reply)
      if (!channelId) return
      if ((await currentChannelOf(fastify, request.user!.id)) !== channelId) return reply.status(409).send(screenRefusal(request.t, 'not-in-call', request.t('Join the call to share your screen in it.')))
      const said = VoiceScreenSchema.safeParse(request.body ?? undefined).data
      const result = await claimScreen(fastify, null, channelId, request.user!.id, DM_RIGHTS, { name: cleanScreenName(said?.name), echo: !!said?.echo })
      if (!result.ok) {
        if (result.reason === 'taken') return reply.status(409).send(screenRefusal(request.t, 'taken', request.t('Someone is already sharing.'), result.sharing))
        return reply.status(409).send(screenRefusal(request.t, 'instance-full', request.t('All of this instance’s screen shares are in use.')))
      }
      return reply.status(204).send()
    },
  })
  fastify.delete<{ Params: Params }>('/:channelId/call/screen', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const channelId = await inThisCall(request, reply)
      if (!channelId) return
      await releaseScreen(fastify, null, channelId, request.user!.id, DM_RIGHTS)
      return reply.status(204).send()
    },
  })
}

export default dmCallRoutes
