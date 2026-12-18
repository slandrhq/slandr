import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { and, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm'
import { AccessToken, WebhookReceiver } from 'livekit-server-sdk'
import { z } from 'zod'
import {
  Permissions, SocketEvents, StageTopicSchema, StartStageSchema, VoiceModerationSchema, VoiceScreenSchema, cameraStep, screenStep, voiceStep,
  type Permission, type VoiceCameraRefused, type VoiceJoinRefusal, type VoiceModerated, type VoiceScreenRefused, type VoiceSound, type VoiceTokenResponse,
  issueWords,
  type Translate,
} from '@slandr/shared'
import { channels, messages, serverEvents, serverMembers, serverSounds, servers, user, voiceInvites } from '../../db/index.js'
import { announceStart, eventsChanged } from '../../lib/serverEvents.js'
import { avatarOf } from '../../lib/avatar.js'
import { config } from '../../config.js'
import { requireAuth, requireNotDemo } from '../../middleware/requireAuth.js'
import { DEMO_UNREACHABLE } from '../../lib/demo.js'
import { requireMember } from '../../middleware/serverAccess.js'
import { can, getChannelAccess, getServerAccess, outranks, type ChannelAccess } from '../../lib/access.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { auditServer } from '../../lib/audit.js'
import { userRoom } from '../../socket/handlers/presence.js'
import {
  callChannelsSeen, callLimitsOf, callPeopleCapOf, callRoomFor, capacityOf, reserveCallPlace, stageRoomForSpeaker, claimCamera, claimScreen, cleanScreenName, currentChannelOf, grantsFor, heldBy, modStateOf, othersIn, participantsIn, releaseCamera, releaseScreen,
  removeFromCall, callRights, isCallChannel, mayJoinCall, outForHow, refreshGrants, roomClosed, sessionIn, setModState, setVoiceTab, trackChanged, voiceJoined, voiceLeft, voiceStateOf, voiceTabOf,
} from '../../lib/voice.js'
import { announceStage, endStage, isLive, isSpeaker, setHand, setSpeaker, setTopic, stageOf, stagesOf, startStage } from '../../lib/stage.js'
import { inviteRefusal, sendVoiceInvite } from '../../lib/voiceInvites.js'
import { VERIFY_TO_POST, mustVerifyToPost } from '../../lib/verification.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from '../../lib/about.js'
import { blockedWith } from '../../lib/people.js'
import { heldHere } from '../../lib/evasion.js'
import { joinedDuringLockdown } from '../../lib/raids.js'
import { VOICE_EVENT_KEY } from '../../lib/hostHealth.js'
import { clearTrackIn } from '../../lib/dmCalls.js'
import { claimTalk, heldOut, joiningKey, neverHeld, passTalk, setInLine, takeOutOfLine, talkOpenAtJoin, talkStateOf, talkStatesOf, waitsOf } from '../../lib/talk.js'
import { raidMuteBeforeJoin } from '../../lib/raidVoice.js'
import { instanceName } from '../../lib/instance.js'
import { recordStep } from '../../lib/videoLimits.js'
import { isMeter, meterSeen, meterSoonIfWanted } from '../../lib/meter.js'
import meterRoutes from './meter.js'

type Params = { serverId: string; channelId: string }
// Which tab or device of yours is asking to join (0.9.16): the client's own random id for the page
const JoinBodySchema = z.object({ tab: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional() }).optional()

const refuse = (t: Translate, reason: VoiceJoinRefusal, message: string) => ({ error: t('Cannot join'), reason, message })
// A moderator moved someone: where to, for a minute (see the move action)
const moveKey = (userId: string) => `voicemove:${userId}`
// LiveKit's reasons (livekit.DisconnectReason) for a connection that went without its person leaving: the same
// person connecting again, which replaces it (2: a reconnect overtaking itself, another tab), the server shutting
// down (3), a resume it didn't know (6), a join that never finished (7), a migration (8), the signal connection
// closing (9), a timed-out session (14), media that stopped (15). Not a Leave (1), nor someone taken out (4, 5, 10)
const DROPPED = new Set([2, 3, 6, 7, 8, 9, 14, 15])
const joinedAtOf = (p: { joinedAtMs?: bigint; joinedAt: bigint }) => new Date(Number(p.joinedAtMs || p.joinedAt * 1000n)).toISOString()

// What each moderation action needs (3.11); a channel's moderators may do
// all of them in their channel.
const NEEDS: Record<VoiceModerated['action'], Permission> = {
  mute: Permissions.MUTE_MEMBERS, unmute: Permissions.MUTE_MEMBERS,
  deafen: Permissions.DEAFEN_MEMBERS, undeafen: Permissions.DEAFEN_MEMBERS,
  // Stopping someone's video or screen share is part of muting them (3.45).
  'stop-video': Permissions.MUTE_MEMBERS, 'allow-video': Permissions.MUTE_MEMBERS,
  'stop-screen': Permissions.MUTE_MEMBERS, 'allow-screen': Permissions.MUTE_MEMBERS,
  'stop-screen-sound': Permissions.MUTE_MEMBERS, 'allow-screen-sound': Permissions.MUTE_MEMBERS,
  move: Permissions.MOVE_MEMBERS, disconnect: Permissions.MOVE_MEMBERS, removed: Permissions.MOVE_MEMBERS,
}

// ------------------------------------------------------------------
// Voice channels (0.2.0). Joining asks this server for a short-lived
// LiveKit token, after checking the channel and your permissions; LiveKit's
// webhooks then say who actually joined and left (lib/voice.ts).
// Moderators mute, deafen, move and disconnect (3.11), and people in a
// call invite others to it (3.13).
// ------------------------------------------------------------------
const voiceRoutes: FastifyPluginAsync = async (fastify) => {
  /** A voice channel of this server that you can see, with your access to it. */
  async function voiceChannelFor(userId: string, serverId: string, channelId: string) {
    const access = await getChannelAccess(fastify.db, userId, channelId)
    if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) return null
    const [channel] = await fastify.db.select({ id: channels.id, name: channels.name, type: channels.type, memberLimit: channels.memberLimit })
      .from(channels).where(eq(channels.id, channelId)).limit(1)
    return channel ? { access, channel } : null
  }

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/voice
  // A token to join this voice channel (3.10). 404 if you can't see it,
  // 403 without Join voice or when it's full (unless you can move members or
  // moderate the channel), 503 when voice isn't set up. Without Speak, or
  // while a moderator has you muted, you join to listen; deafened by one,
  // you hear nothing either. With Video you may turn on a camera; a screen
  // share also needs one of the channel's places (…/voice/screen).
  // Body (optional, 0.9.16): { tab }, the asking page's own id: your other
  // connections are told (voice:tab), and a call of yours that dropped gets
  // back by itself only in the tab that asked last (GET /api/voice/me).
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice', {
    // A demo account (0.9.19) is never in a call
    preHandler: [requireAuth, requireNotDemo, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const me = request.user!
      // Whether they may be in this call at all (0.10.0): the same checks LiveKit's join and the sweep make again
      // (lib/voice mayJoinCall), so a token in hand stops counting when they no longer pass
      const may = await mayJoinCall(fastify, me.id, channelId, { serverId, arriving: true })
      const [channel] = may.access ? await fastify.db.select({ id: channels.id, name: channels.name, type: channels.type, memberLimit: channels.memberLimit })
        .from(channels).where(eq(channels.id, channelId)).limit(1) : []
      if (may.refusal === 'not-found' || !may.access || !channel) return reply.status(404).send({ error: request.t('Not found') })
      const access = may.access
      if (may.refusal === 'not-voice') return reply.status(400).send(refuse(request.t, 'not-voice', request.t("That isn't a voice channel.")))
      if (!config.VOICE) return reply.status(503).send(refuse(request.t, 'voice-off', request.t("Voice isn't set up on this Slandr.")))
      if (may.refusal === 'no-permission') return reply.status(403).send(refuse(request.t, 'no-permission', request.t("You don't have permission to join voice here.")))
      if (may.refusal === 'timed-out') return reply.status(403).send(refuse(request.t, 'timed-out', request.t("You're timed out in this server, so you can't join calls until it ends.")))
      // Taken out of this call a moment ago for video past its limits (0.10.0, K7): a minute before joining it again
      const out = await outForHow(fastify, channelId, me.id)
      // …or, the third time within the hour, the rest of the hour (0.10.0, K11-D4)
      if (out) return reply.status(403).send(refuse(request.t, 'video-limit', out === 'hour' ? request.t('Your app sent more than this call allows again. You can join again in an hour.') : request.t('Your app sent video past this call’s limits twice. You can join again in a minute.')))
      // A lockdown after a burst of joins keeps out of voice whoever joined during the alert, until it lifts (0.9.18, part seven)
      if (may.refusal === 'locked') return reply.status(403).send(refuse(request.t, 'locked', request.t('{{server}} is locked down after a burst of new members, and you joined during it. Voice opens to you when the lockdown lifts.', { server: may.lockedIn })))
      // A moderator moving you here (3.11) lets you in even when it's full.
      const bypassesLimit = access.moderator || can(access, Permissions.MOVE_MEMBERS) || (await fastify.redis.get(moveKey(me.id))) === channelId
      if (channel.memberLimit && !bypassesLimit && (await othersIn(fastify, channelId, me.id)) >= channel.memberLimit) {
        return reply.status(403).send(refuse(request.t, 'full', request.t('This channel is full.')))
      }
      // Call capacity (0.9.0): the server's people in calls at once, then the
      // instance's. Nobody bypasses these: they're the machine's.
      const room = await callRoomFor(fastify, serverId, me.id)
      if (room === 'server-full') return reply.status(403).send(refuse(request.t, 'server-full', request.t("This server's calls are full right now.")))
      if (room === 'instance-full') return reply.status(403).send(refuse(request.t, 'instance-full', request.t("This instance's calls are full right now.")))
      // A stage (0.9.11) takes an audience while it's live. Nothing on: only those who could start it.
      if (may.refusal === 'stage-off') {
        return reply.status(403).send(refuse(request.t, 'stage-off', request.t('Nothing is on in this stage right now.')))
      }
      // People in one call (0.9.18, slice 7b): the instance's number for any one call, which nobody passes, moderators
      // and someone moved here included (it's the machine's); on a stage, what its speakers leave room for. A place is
      // held a moment for them to arrive, so a burst of tokens can't take the call past it
      const cap = await callPeopleCapOf(fastify, { id: channelId, type: channel.type, serverId })
      if (cap && !(await reserveCallPlace(fastify, channelId, me.id, cap.limit))) {
        return reply.status(403).send(refuse(request.t, 'call-full', cap.speakers
          ? request.t('{{channel}} is full: with {{speakers}} on stage, it has room for {{limit}} people. Try again when someone leaves.', { channel: channel.name, speakers: cap.speakers, limit: cap.limit })
          : request.t('{{channel}} is full: one call on {{instance}} takes {{count}} people at most. Try again when someone leaves.', { channel: channel.name, instance: instanceName(), count: cap.limit, defaultValue_one: '{{channel}} is full: one call on {{instance}} takes {{count}} person at most. Try again when someone leaves.' })))
      }

      // A raid alert's voice mute catches someone of its hour here already, so the token is right from the start (0.9.18)
      await raidMuteBeforeJoin(fastify, serverId, channelId, channel.name, me.id)
      // On the way in (slice 7b): what they say about their microphone before LiveKit says they're here is held for this call
      await fastify.redis.set(joiningKey(me.id), channelId, 'PX', 30_000)
      // On a stage, who speaks is who's on it: the audience joins to listen. In the new-member wait, everyone listens.
      const rights = await callRights(fastify, access, me.id)
      // A voice channel at its number of people talking (0.9.18, part seven): no microphone until a place frees
      const held = { ...(await heldBy(fastify, serverId, channelId, me.id)), talk: await talkOpenAtJoin(fastify, channelId, me.id, access) }
      const grants = grantsFor(rights, await modStateOf(fastify, serverId, me.id), held)
      // Long enough to connect; LiveKit keeps a connected client's token fresh.
      const token = new AccessToken(config.LIVEKIT_API_KEY, config.LIVEKIT_API_SECRET, { identity: me.id, name: me.name, ttl: config.LIVEKIT_TOKEN_TTL })
      token.addGrant({
        room: channelId,
        roomJoin: true,
        canSubscribe: grants.canSubscribe,
        canPublish: grants.canPublish,
        canPublishSources: grants.canPublishSources,
        canPublishData: false,
        canUpdateOwnMetadata: false,
      })
      // The tab asking is now the one your call belongs to: any other of yours lets go (0.9.16)
      const tab = JoinBodySchema.safeParse(request.body ?? undefined).data?.tab
      if (tab) {
        await setVoiceTab(fastify, me.id, tab)
        fastify.io.to(userRoom(me.id)).emit(SocketEvents.VOICE_TAB, { tab })
      }
      // Video quality (0.9.0), and voice quality: what this server's calls publish at
      const { video } = await callLimitsOf(fastify.db, serverId)
      // …and the steps their video is held to in this call, the higher of these and the server's at the time (0.10.0, K7)
      await recordStep(fastify, channelId, me.id, video)
      const body: VoiceTokenResponse = {
        token: await token.toJwt(), url: config.LIVEKIT_URL, canSpeak: rights.speak, canVideo: rights.video,
        video: { camera: cameraStep(video.camera), screen: screenStep(video.screen) },
        voice: voiceStep(video.voice),
        ...(rights.wait && { wait: rights.wait }),
      }
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(body)
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/voice/screen
  // One of this channel's screen-share places (the instance's
  // screenSharesPerChannel, 1 by default), for the call you're in: LiveKit
  // then lets you publish your screen. 409 'taken' with who is sharing when
  // they're all in use; 403 without Video or while a moderator stopped your
  // screen share.
  // DELETE: give it back (it's also given back when the share ends).
  // ----------------------------------------------------------------
  const screenRefusal = (t: Translate, reason: VoiceScreenRefused['reason'], message: string, sharing?: string[]): VoiceScreenRefused =>
    ({ error: t('Cannot share'), reason, message, ...(sharing ? { sharing } : {}) })

  fastify.post<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/screen', {
    preHandler: [requireAuth, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const me = request.user!
      const found = await voiceChannelFor(me.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      if ((await currentChannelOf(fastify, me.id)) !== channelId) {
        return reply.status(409).send(screenRefusal(request.t, 'not-in-call', request.t('Join the call to share your screen in it.')))
      }
      const rights = await callRights(fastify, found.access, me.id)
      if (rights.wait) return reply.status(403).send(screenRefusal(request.t, 'no-permission', rights.wait.held ? request.t('A moderator looks at your account first: you can share your screen once they let you in.') : request.t('New members listen for a while first: you can share your screen when your wait ends.')))
      if (!rights.video) return reply.status(403).send(screenRefusal(request.t, 'no-permission', request.t("Your roles here don't include Video.")))
      if ((await modStateOf(fastify, serverId, me.id)).screenOff) {
        return reply.status(403).send(screenRefusal(request.t, 'moderated', request.t('A moderator stopped your screen share here.')))
      }
      // What the share is called, if the person sharing said (the tile others see before they choose to watch),
      // and whether its sound carries the call (Windows 10): the people watching are told why they hear themselves
      const named = VoiceScreenSchema.safeParse(request.body ?? undefined)
      const said = named.success ? named.data : undefined
      const result = await claimScreen(fastify, serverId, channelId, me.id, rights, { name: cleanScreenName(said?.name), echo: !!said?.echo })
      if (!result.ok) {
        if (result.reason === 'taken') return reply.status(409).send(screenRefusal(request.t, 'taken', request.t('Someone is already sharing.'), result.sharing))
        if (result.reason === 'server-full') return reply.status(409).send(screenRefusal(request.t, 'server-full', request.t("All of this server's screen shares are in use.")))
        return reply.status(409).send(screenRefusal(request.t, 'instance-full', request.t("All of this instance's screen shares are in use.")))
      }
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/voice/camera (0.9.0)
  // One of the server's camera places (its cameras at once, and the
  // instance's), for the call you're in: LiveKit then lets you publish your
  // camera. 409 'server-full' or 'instance-full' when they're all in use;
  // 403 without Video or while a moderator stopped your video.
  // DELETE: give it back (it's also given back when the camera goes off).
  // ----------------------------------------------------------------
  const cameraRefusal = (t: Translate, reason: VoiceCameraRefused['reason'], message: string): VoiceCameraRefused => ({ error: t('Cannot turn on the camera'), reason, message })

  fastify.post<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/camera', {
    preHandler: [requireAuth, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const me = request.user!
      const found = await voiceChannelFor(me.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      if ((await currentChannelOf(fastify, me.id)) !== channelId) {
        return reply.status(409).send(cameraRefusal(request.t, 'not-in-call', request.t('Join the call to turn on your camera in it.')))
      }
      const rights = await callRights(fastify, found.access, me.id)
      if (rights.wait) return reply.status(403).send(cameraRefusal(request.t, 'no-permission', rights.wait.held ? request.t('A moderator looks at your account first: you can turn on your camera once they let you in.') : request.t('New members listen for a while first: you can turn on your camera when your wait ends.')))
      if (!rights.video) return reply.status(403).send(cameraRefusal(request.t, 'no-permission', request.t("Your roles here don't include Video.")))
      if ((await modStateOf(fastify, serverId, me.id)).videoOff) {
        return reply.status(403).send(cameraRefusal(request.t, 'moderated', request.t('A moderator turned off your video here.')))
      }
      const result = await claimCamera(fastify, serverId, channelId, me.id, rights)
      if (!result.ok) {
        return reply.status(409).send(result.reason === 'server-full'
          ? cameraRefusal(request.t, 'server-full', request.t("All of this server's cameras are in use."))
          : cameraRefusal(request.t, 'instance-full', request.t("All of this instance's cameras are in use.")))
      }
      return reply.status(204).send()
    },
  })

  fastify.delete<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/camera', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const me = request.user!
      const found = await voiceChannelFor(me.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      await releaseCamera(fastify, serverId, channelId, me.id, await callRights(fastify, found.access, me.id))
      return reply.status(204).send()
    },
  })

  fastify.delete<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/screen', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const me = request.user!
      const found = await voiceChannelFor(me.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      await releaseScreen(fastify, serverId, channelId, me.id, await callRights(fastify, found.access, me.id))
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/voice
  // Who is in each voice channel you can see, earliest first, whether
  // voice is set up at all, and what the server's calls use of its limits.
  // ----------------------------------------------------------------
  fastify.get<{ Params: { serverId: string } }>('/api/servers/:serverId/voice', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params
      const access = request.serverAccess!
      // Each call channel by its own permissions (0.10.0: View channel isn't asked server-wide first)
      const visible = await callChannelsSeen(fastify, access, request.user!.id, serverId)
      // With what the server's calls use of its limits (0.9.0), and the stages that are live (0.9.11)
      const ids = visible.map((c) => c.id)
      const state = await voiceStateOf(fastify, serverId, ids)
      // People talking at once (0.9.18, part seven): each call's places and line; to whoever can mute members, who in them is in the new-member wait
      const inCall = Object.keys(state)
      return reply.send({
        enabled: config.VOICE, channels: state, capacity: await capacityOf(fastify, serverId), stages: await stagesOf(fastify, ids),
        talk: await talkStatesOf(fastify, inCall), ...(can(access, Permissions.MUTE_MEMBERS) && { waiting: await waitsOf(fastify, inCall) }),
      })
    },
  })

  // ----------------------------------------------------------------
  // People talking at once (0.9.18, part seven): a voice channel's line.
  //   GET    …/voice/talk                 its places and line (VoiceTalkState)
  //   PUT    …/voice/line { in }          join the line ("Let me talk next"), or leave it. 409 'open' when a place is
  //                                       free (unmute instead), 'free' for whoever is never held, 'talking' with a place
  //   POST   …/voice/line/pass            pass on the place kept for you: it goes to the next in line
  //   DELETE …/voice/line/:userId         a moderator (Mute members) takes someone out of the line
  // Muting or unmuting stays each person's own (voice:state); a moderator's Mute frees a place.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/talk', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const found = await voiceChannelFor(request.user!.id, request.params.serverId, request.params.channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ talk: await talkStateOf(fastify, request.params.channelId) })
    },
  })

  // POST …/voice/talk: a place, now (push to talk's key going down, 0.9.18). 204 with one (or never held), 409 'held'
  // when every place is taken: the app offers the line, as for an unmute
  fastify.post<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/talk', {
    preHandler: [requireAuth, rateLimit('voiceState')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const found = await voiceChannelFor(request.user!.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      if (!(await sessionIn(fastify, channelId, request.user!.id))) return reply.status(409).send({ error: request.t('Conflict'), reason: 'not-in-call', message: request.t('Join the call to talk in it.') })
      const got = await claimTalk(fastify, channelId, request.user!.id)
      if (got === 'held') return reply.status(409).send({ error: request.t('Conflict'), reason: 'held', message: request.t('Every place to talk here is taken.') })
      if (got === 'none') return reply.status(403).send({ error: request.t('Forbidden'), reason: 'cannot-speak', message: request.t('You can’t talk here now.') })
      return reply.status(204).send()
    },
  })

  fastify.put<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/line', {
    preHandler: [requireAuth, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const found = await voiceChannelFor(request.user!.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      const wanted = (request.body as { in?: unknown } | null)?.in
      if (typeof wanted !== 'boolean') return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('in must be true or false') })
      const done = await setInLine(fastify, channelId, request.user!.id, wanted)
      if (done === 'not-in-call') return reply.status(409).send({ error: request.t('Conflict'), reason: done, message: request.t('Join the call to get in line.') })
      if (done === 'free') return reply.status(409).send({ error: request.t('Conflict'), reason: done, message: request.t('Moderators aren’t held: you can just unmute.') })
      if (done === 'talking') return reply.status(409).send({ error: request.t('Conflict'), reason: done, message: request.t('You have a place to talk already.') })
      if (done === 'open') return reply.status(409).send({ error: request.t('Conflict'), reason: done, message: request.t('There’s a place free: you can just unmute.') })
      return reply.send({ talk: await talkStateOf(fastify, channelId) })
    },
  })

  fastify.post<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/line/pass', {
    preHandler: [requireAuth, rateLimit('voiceJoin')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const found = await voiceChannelFor(request.user!.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      await passTalk(fastify, channelId, request.user!.id)
      return reply.send({ talk: await talkStateOf(fastify, channelId) })
    },
  })

  fastify.delete<{ Params: Params & { userId: string } }>('/api/servers/:serverId/channels/:channelId/voice/line/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId, userId } = request.params
      const found = await voiceChannelFor(request.user!.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      if (userId !== request.user!.id) {
        if (!neverHeld(found.access) || !(await mayModerate(found.access, userId, serverId, channelId, Permissions.MUTE_MEMBERS))) {
          return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Taking someone out of the line takes Mute others.') })
        }
      }
      const was = await takeOutOfLine(fastify, channelId, userId)
      if (was && userId !== request.user!.id) {
        const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'voice.line-out', targetUserId: userId, details: { channel: found.channel.name, name: who?.name } })
      }
      return reply.send({ talk: await talkStateOf(fastify, channelId) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels/:channelId/voice/invitable
  // Who you could invite to this call (3.13): members who can join it and
  // aren't in it, and whom an invitation (a direct message) may reach: no
  // block either way (0.10.0 F5, S41). Names and online come from the
  // member list.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/invitable', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const found = await voiceChannelFor(request.user!.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      const inCall = new Set((await participantsIn(fastify, channelId, serverId)).map((p) => p.userId))
      const members = await fastify.db
        .select({ id: serverMembers.userId })
        .from(serverMembers)
        .innerJoin(user, eq(serverMembers.userId, user.id))
        .where(and(eq(serverMembers.serverId, serverId), isNull(user.deactivatedAt)))
      const me = request.user!.id
      const blocked = await blockedWith(fastify.db, me)
      // Held here (a ban-evasion hold, a lockdown join), this server doesn't reach its members: each asks the DM rules
      const reachHere = !(await heldHere(fastify.db, serverId, me)) && !(await joinedDuringLockdown(fastify.db, serverId, me))
      const userIds: string[] = []
      for (const m of members) {
        if (m.id === me || inCall.has(m.id) || blocked.has(m.id)) continue
        const access = await getChannelAccess(fastify.db, m.id, channelId)
        if (!access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.CONNECT_VOICE)) continue
        if (reachHere || !(await inviteRefusal(fastify.db, me, m.id))) userIds.push(m.id)
      }
      return reply.send({ userIds })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/voice/invite { userId }
  // Invite someone to the call you're in (3.13). They must be able to join
  // it, and you must be able to message them (0.10.0 F5, S41): asked after
  // the 404, so only someone who could be invited learns of a block. A bot
  // invites only into a conversation someone started with it.
  // Sending again while your invitation is open does nothing.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/invite', {
    preHandler: [requireAuth, rateLimit('voiceInvite')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const parsed = z.object({ userId: z.string().min(1).max(64) }).safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!
      const them = parsed.data.userId
      const found = await voiceChannelFor(me.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      if ((await currentChannelOf(fastify, me.id)) !== channelId) {
        return reply.status(409).send({ error: request.t('Not in the call'), message: request.t('Join the call to invite people to it.') })
      }
      if (them === me.id) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You're already here.") })
      const [person] = await fastify.db.select({ deactivatedAt: user.deactivatedAt, demoAt: user.demoAt }).from(user).where(eq(user.id, them)).limit(1)
      // An invitation comes as a direct message: a demo account (0.9.19) neither sends nor takes one
      if (me.demo || person?.demoAt) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_UNREACHABLE), code: 'DEMO' })
      const theirs = person && !person.deactivatedAt ? await getChannelAccess(fastify.db, them, channelId) : null
      if (!theirs || !can(theirs, Permissions.VIEW_CHANNEL) || !can(theirs, Permissions.CONNECT_VOICE)) {
        return reply.status(404).send({ error: request.t('Not found'), message: request.t("They can't join this channel.") })
      }
      // What sending a direct message asks, in the order it asks it: a confirmed email ('everywhere'), then About
      if (await mustVerifyToPost(fastify.db, me.id, null)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(VERIFY_TO_POST), code: 'EMAIL_UNVERIFIED' })
      }
      if (await mustAcceptAbout(fastify.db, me.id)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' })
      }
      const [server] = await fastify.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)).limit(1)
      const sent = await sendVoiceInvite(fastify, {
        fromId: me.id, toId: them, serverId, serverName: server.name, channelId, channelName: found.channel.name,
      })
      // A bot with no conversation yet, as POST /api/dms answers it
      if ('refused' in sent && sent.refused === 'BOT') {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('A bot can answer people who message it, not message them first.'), code: 'BOT' })
      }
      // A block either way, or nothing that lets you start a conversation with them: as the encrypted-DM route answers
      if ('refused' in sent) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can’t message them.'), code: 'BLOCKED' })
      return reply.status(sent.resent ? 200 : 201).send(sent)
    },
  })

  // ----------------------------------------------------------------
  // GET /api/voice/me (0.9.16)
  // The tab or device of yours that last asked to join a call ({ tab }, or
  // null) and the channel you're in now ({ channelId }, or null). A call
  // that dropped asks before it joins again by itself.
  // ----------------------------------------------------------------
  fastify.get('/api/voice/me', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const [tab, channelId] = await Promise.all([voiceTabOf(fastify, me), currentChannelOf(fastify, me)])
      return reply.send({ tab, channelId })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/voice/invites
  // Your open invitations from the last half hour, as toasts (3.14): the
  // client asks again whenever it (re)connects, so one sent while it was
  // reconnecting isn't lost. Not one from someone blocked either way now
  // (0.10.0 F5, S41).
  // ----------------------------------------------------------------
  fastify.get('/api/voice/invites', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const rows = await fastify.db
        .select({
          messageId: voiceInvites.messageId, dmChannelId: messages.channelId,
          from: { id: user.id, name: user.name, image: avatarOf(user) },
          serverId: voiceInvites.serverId, serverName: servers.name, channelId: voiceInvites.channelId, channelName: channels.name,
        })
        .from(voiceInvites)
        .innerJoin(messages, eq(messages.id, voiceInvites.messageId))
        .innerJoin(user, eq(user.id, voiceInvites.inviterId))
        .innerJoin(channels, eq(channels.id, voiceInvites.channelId))
        .innerJoin(servers, eq(servers.id, voiceInvites.serverId))
        .where(and(eq(voiceInvites.inviteeId, request.user!.id), isNull(voiceInvites.endedAt), isNull(messages.deletedAt),
          gt(voiceInvites.createdAt, new Date(Date.now() - 30 * 60_000))))
      const blocked = await blockedWith(fastify.db, request.user!.id)
      return reply.send({ invites: rows.filter((r) => !blocked.has(r.from.id)) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/voice/members/:userId { action, channelId? }
  // A moderator acting on someone in a call (3.11): mute or deafen them for
  // everyone (and undo it), move them to another voice channel, disconnect
  // them. Needs Mute others, Deafen others or Move members and a rank above
  // theirs, or to moderate their channel. Nobody acts on the Principal.
  // Audited; they're told (3.12).
  // ----------------------------------------------------------------
  fastify.post<{ Params: { serverId: string; userId: string } }>('/api/servers/:serverId/voice/members/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, userId } = request.params
      const parsed = VoiceModerationSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const input = parsed.data
      const me = request.user!
      if (!config.VOICE) return reply.status(503).send({ error: request.t('Voice is off') })
      const channelId = await currentChannelOf(fastify, userId)
      const mine = channelId ? await getChannelAccess(fastify.db, me.id, channelId) : null
      if (!channelId || !mine || mine.channel.serverId !== serverId || !can(mine, Permissions.VIEW_CHANNEL)) {
        return reply.status(404).send({ error: request.t('Not found'), message: request.t("They aren't in a call here.") })
      }
      if (userId === me.id) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Use your own controls.') })
      if (!(await mayModerate(mine, userId, serverId, channelId, NEEDS[input.action]))) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("You can't do that to them.") })
      }
      const [channel] = await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
      const why: VoiceModerated = { action: input.action, serverId, channelId, channelName: channel.name, by: { id: me.id, name: me.name } }
      const details: Record<string, unknown> = { channel: channel.name }

      switch (input.action) {
        case 'mute': case 'unmute':
          await setModState(fastify, serverId, channelId, userId, { muted: input.action === 'mute' })
          break
        case 'deafen': case 'undeafen':
          await setModState(fastify, serverId, channelId, userId, { deafened: input.action === 'deafen' })
          break
        case 'stop-video': case 'allow-video':
          await setModState(fastify, serverId, channelId, userId, { videoOff: input.action === 'stop-video' })
          break
        case 'stop-screen': case 'allow-screen':
          await setModState(fastify, serverId, channelId, userId, { screenOff: input.action === 'stop-screen' })
          break
        // Only the share's sound: the picture carries on (the person sharing forgot what's playing).
        case 'stop-screen-sound': case 'allow-screen-sound':
          await setModState(fastify, serverId, channelId, userId, { screenSoundOff: input.action === 'stop-screen-sound' })
          break
        case 'disconnect':
          await removeFromCall(fastify, channelId, userId, why)
          break
        case 'move': {
          if (input.channelId === channelId) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("They're already there.") })
          const to = await voiceChannelFor(me.id, serverId, input.channelId)
          if (!to || !isCallChannel(to.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
          const theirs = await getChannelAccess(fastify.db, userId, input.channelId)
          if (!theirs || !can(theirs, Permissions.VIEW_CHANNEL) || !can(theirs, Permissions.CONNECT_VOICE)) {
            return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('They can\'t join {{name}}.', { name: to.channel.name }) })
          }
          // A move passes the channel's own number, never the instance's for one call (0.9.18, slice 7b)
          const cap = await callPeopleCapOf(fastify, { id: input.channelId, type: to.channel.type, serverId })
          if (cap && (await othersIn(fastify, input.channelId, userId)) >= cap.limit) {
            return reply.status(409).send({ error: request.t('Conflict'), reason: 'call-full', message: request.t('{{channel}} is full: one call there takes {{count}} people at most.', { channel: to.channel.name, count: cap.limit, defaultValue_one: '{{channel}} is full: one call there takes {{count}} person at most.' }) })
          }
          // Their app switches when told (self-hosted LiveKit can't move
          // people itself), let in even if it's full. If it doesn't within
          // 15 seconds, they're taken out of the old call anyway.
          // (Only the same session: coming back by themselves later is fine.)
          await fastify.redis.set(moveKey(userId), input.channelId, 'EX', 60)
          const session = await sessionIn(fastify, channelId, userId)
          setTimeout(() => {
            sessionIn(fastify, channelId, userId)
              .then(async (now) => { if (now && now === session) await removeFromCall(fastify, channelId, userId, { ...why, action: 'disconnect' }) })
              .catch((err) => fastify.log.error({ err }, 'finishing a move failed'))
          }, 15_000).unref()
          why.toChannelId = input.channelId
          why.toChannelName = to.channel.name
          details.to = to.channel.name
          break
        }
      }
      if (input.action !== 'disconnect') fastify.io.to(userRoom(userId)).emit(SocketEvents.VOICE_MODERATED, why)
      await auditServer(fastify.db, { actorId: me.id, serverId, category: 'moderation', action: `voice.${input.action}`, targetUserId: userId, details })
      return reply.status(204).send()
    },
  })

  /**
   * The rank rule for calls: the permission and a rank above theirs; or
   * moderating the channel, over people who don't hold that permission,
   * don't moderate it too and don't outrank you. Never the Principal.
   */
  async function mayModerate(mine: ChannelAccess, target: string, serverId: string, channelId: string, needs: Permission) {
    const theirs = await getServerAccess(fastify.db, target, serverId)
    if (theirs?.isOwner) return false
    const rank = theirs?.rank ?? 0
    if (can(mine, needs) && outranks(mine, rank)) return true
    if (!mine.moderator) return false
    const theirsHere = await getChannelAccess(fastify.db, target, channelId)
    return !theirsHere?.moderator && !(theirs && can(theirs, needs)) && rank <= mine.rank
  }

  // ----------------------------------------------------------------
  // POST /api/voice/webhook
  // LiveKit's events, signed with the API secret. Only the room and
  // participant events matter here.
  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/voice/sound  { soundId }
  // Play one of the server's soundboard sounds into the call you're in
  // (0.9.11). With Use soundboard, and only where you may speak: not while
  // a moderator has you muted, and not from a stage's audience. One at a
  // time in a call. Everyone in it is told, and their own app plays it at
  // the volume they chose (or not at all).
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/api/servers/:serverId/channels/:channelId/voice/sound', {
    preHandler: [requireAuth, rateLimit('react')],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const me = request.user!
      const found = await voiceChannelFor(me.id, serverId, channelId)
      if (!found || !isCallChannel(found.channel.type)) return reply.status(404).send({ error: request.t('Not found') })
      const soundId = (request.body as { soundId?: unknown } | null)?.soundId
      if (typeof soundId !== 'string' || !/^[0-9a-f-]{36}$/i.test(soundId)) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Which sound?') })
      if (!can(found.access, Permissions.USE_SOUNDBOARD)) return reply.status(403).send({ error: request.t('Forbidden'), code: 'NO_SOUNDBOARD', message: request.t('Your roles here don’t include Use soundboard.') })
      if (!(await sessionIn(fastify, channelId, me.id))) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Join the call to play a sound in it.') })
      const rights = await callRights(fastify, found.access, me.id)
      if (!rights.speak || (await modStateOf(fastify, serverId, me.id)).muted) return reply.status(403).send({ error: request.t('Forbidden'), code: 'CANNOT_SPEAK', message: request.t('Sounds are for people who can speak in the call.') })
      // In a channel at its number of people talking, sounds are for people with a place (or who are never held) (0.9.18)
      if (await heldOut(fastify, channelId, me.id)) return reply.status(403).send({ error: request.t('Forbidden'), code: 'NO_PLACE', message: request.t('Every place to talk here is taken: sounds are for the people talking.') })
      const [sound] = await fastify.db.select().from(serverSounds).where(and(eq(serverSounds.id, soundId), eq(serverSounds.serverId, serverId))).limit(1)
      if (!sound) return reply.status(404).send({ error: request.t('Not found') })
      // One at a time: the call is busy until this one has run.
      const free = await fastify.redis.set(`voice:sound:${channelId}`, me.id, 'PX', Math.max(300, sound.durationMs), 'NX')
      if (!free) return reply.status(429).send({ error: request.t('Too many requests'), code: 'SOUND_PLAYING', message: request.t('A sound is playing. Yours can go when it ends.') })
      const event: VoiceSound = { channelId, userId: me.id, sound: { id: sound.id, name: sound.name, url: sound.url, durationMs: sound.durationMs } }
      const there = (await participantsIn(fastify, channelId, serverId)).map((p) => userRoom(p.userId))
      if (there.length) fastify.io.to(there).emit(SocketEvents.VOICE_SOUND, event)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // Stage rooms (0.9.11): /api/servers/:serverId/channels/:channelId/stage
  // A stage is a call with an audience. Manage stage starts it (with a
  // topic), ends it, and brings people on and off; Request to speak
  // raises a hand in the audience. What it is now goes to everyone who
  // can see the channel (stage:updated), for the live mark in the list.
  //   GET     the stage
  //   POST    { topic, eventId?, speakers? }   go live; you're on stage
  //   PATCH   { topic }
  //   DELETE  end it
  //   PUT     /hand { up }                     your own hand
  //   PUT     /speakers/:userId                bring someone up
  //   DELETE  /speakers/:userId                back to the audience (anyone may step down themselves)
  //   DELETE  /hands/:userId                   lower someone's hand
  // ----------------------------------------------------------------
  /** The stage channel and your access, or null with the reply sent. */
  async function stageFor(request: { params: unknown; user?: { id: string } | null; t: FastifyRequest['t'] }, reply: { status: (n: number) => { send: (b: unknown) => unknown } }, needs?: Permission) {
    const { serverId, channelId } = request.params as Params
    const found = await voiceChannelFor(request.user!.id, serverId, channelId)
    if (!found || found.channel.type !== 'stage') { reply.status(404).send({ error: request.t('Not found') }); return null }
    if (needs && !can(found.access, needs)) { reply.status(403).send({ error: request.t('Forbidden'), message: needs === Permissions.MANAGE_STAGE ? request.t('Running a stage takes Manage stage.') : request.t('Your roles here don’t include Request to speak.') }); return null }
    return found
  }
  const stageBase = '/api/servers/:serverId/channels/:channelId/stage'
  const told = (channelId: string, serverId: string) => announceStage(fastify, { id: channelId, serverId })

  fastify.get<{ Params: Params }>(stageBase, { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await stageFor(request, reply))) return
    return reply.send({ stage: await stageOf(fastify, request.params.channelId) })
  })

  fastify.post<{ Params: Params }>(stageBase, { preHandler: [requireAuth, rateLimit('voiceJoin')] }, async (request, reply) => {
    const found = await stageFor(request, reply, Permissions.MANAGE_STAGE)
    if (!found) return
    const { serverId, channelId } = request.params
    if (!config.VOICE) return reply.status(503).send(refuse(request.t, 'voice-off', request.t("Voice isn't set up on this Slandr.")))
    const body = StartStageSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
    if (await isLive(fastify, channelId)) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This stage is already live.') })
    // Who goes on with you: members of this server only.
    const wanted = [...new Set(body.data.speakers ?? [])].filter((id) => id !== request.user!.id)
    const members = wanted.length
      ? (await fastify.db.select({ id: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), inArray(serverMembers.userId, wanted)))).map((m) => m.id)
      : []
    // As an event (one of this server's, in this stage): its Interested people are told it started.
    const [event] = body.data.eventId
      ? await fastify.db.select({ id: serverEvents.id }).from(serverEvents).where(and(eq(serverEvents.id, body.data.eventId), eq(serverEvents.serverId, serverId), eq(serverEvents.channelId, channelId))).limit(1)
      : []
    if (body.data.eventId && !event) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('That event isn’t in this stage.') })
    // Its speakers to everyone listening stay within what one call carries (0.9.18, slice 7b)
    const room = await stageRoomForSpeaker(fastify, channelId, 1 + members.length)
    if (!room.ok) return reply.status(409).send({ error: request.t('Conflict'), reason: 'stage-full', message: request.t('{{people}} people are here: {{instance}} carries {{most}} on stage with that many listening. Start with fewer on stage.', { people: room.people, instance: instanceName(), most: room.most }) })
    await startStage(fastify, channelId, { topic: body.data.topic, userId: request.user!.id, eventId: event?.id ?? null, speakers: members })
    if (event) await announceStart(fastify, event.id, request.user!.id)
    // Anyone already in the call who is on stage now gets their microphone.
    for (const id of [request.user!.id, ...members]) if (await sessionIn(fastify, channelId, id)) await refreshGrants(fastify, serverId, channelId, id)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'stage.start', details: { channel: found.channel.name, topic: body.data.topic } })
    return reply.status(201).send({ stage: await told(channelId, serverId) })
  })

  fastify.patch<{ Params: Params }>(stageBase, { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await stageFor(request, reply, Permissions.MANAGE_STAGE))) return
    const { serverId, channelId } = request.params
    const topic = StageTopicSchema.safeParse((request.body as { topic?: unknown } | null)?.topic)
    if (!topic.success) return reply.status(400).send({ error: request.t('Validation failed'), message: issueWords(topic.error.issues[0], request.t) })
    if (!(await isLive(fastify, channelId))) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Nothing is on in this stage.') })
    await setTopic(fastify, channelId, topic.data)
    return reply.send({ stage: await told(channelId, serverId) })
  })

  fastify.delete<{ Params: Params }>(stageBase, { preHandler: [requireAuth] }, async (request, reply) => {
    const found = await stageFor(request, reply, Permissions.MANAGE_STAGE)
    if (!found) return
    const { serverId, channelId } = request.params
    if (!(await isLive(fastify, channelId))) return reply.status(204).send()
    // The event it was is over with it.
    const { eventId } = await stageOf(fastify, channelId)
    if (eventId) {
      await fastify.db.update(serverEvents).set({ endsAt: new Date() }).where(and(eq(serverEvents.id, eventId), lte(serverEvents.startsAt, sql`now()`)))
      eventsChanged(fastify, serverId)
    }
    // Everyone stays in the call, as audience of a stage with nothing on: the microphones go back.
    for (const id of await endStage(fastify, channelId)) if (await sessionIn(fastify, channelId, id)) await refreshGrants(fastify, serverId, channelId, id)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'stage.end', details: { channel: found.channel.name } })
    await told(channelId, serverId)
    return reply.status(204).send()
  })

  fastify.put<{ Params: Params }>(`${stageBase}/hand`, { preHandler: [requireAuth, rateLimit('react')] }, async (request, reply) => {
    if (!(await stageFor(request, reply, Permissions.REQUEST_TO_SPEAK))) return
    const { serverId, channelId } = request.params
    const up = (request.body as { up?: unknown } | null)?.up
    if (typeof up !== 'boolean') return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('up must be true or false') })
    const me = request.user!.id
    if (!(await isLive(fastify, channelId)) || !(await sessionIn(fastify, channelId, me))) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Join the stage to raise a hand.') })
    if (up && await isSpeaker(fastify, channelId, me)) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('You’re on stage already.') })
    await setHand(fastify, channelId, me, up)
    return reply.send({ stage: await told(channelId, serverId) })
  })

  fastify.put<{ Params: Params & { userId: string } }>(`${stageBase}/speakers/:userId`, { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await stageFor(request, reply, Permissions.MANAGE_STAGE))) return
    const { serverId, channelId, userId } = request.params
    if (!(await isLive(fastify, channelId))) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Nothing is on in this stage.') })
    if (!(await sessionIn(fastify, channelId, userId))) return reply.status(404).send({ error: request.t('Not found'), message: request.t('They’re not in the stage.') })
    // One more on stage is one more voice to everyone listening: within what one call carries (0.9.18, slice 7b)
    if (!(await isSpeaker(fastify, channelId, userId))) {
      const room = await stageRoomForSpeaker(fastify, channelId, (await stageOf(fastify, channelId)).speakers.length + 1)
      if (!room.ok) return reply.status(409).send({ error: request.t('Conflict'), reason: 'stage-full', message: request.t('{{people}} people are listening: {{instance}} carries {{most}} on stage with that many. Someone on stage can step down first.', { people: room.people, instance: instanceName(), most: room.most }) })
    }
    await setSpeaker(fastify, channelId, userId, true)
    await refreshGrants(fastify, serverId, channelId, userId)
    return reply.send({ stage: await told(channelId, serverId) })
  })

  fastify.delete<{ Params: Params & { userId: string } }>(`${stageBase}/speakers/:userId`, { preHandler: [requireAuth] }, async (request, reply) => {
    const { serverId, channelId, userId } = request.params
    // Stepping down is anyone's own; taking someone else down takes Manage stage.
    if (!(await stageFor(request, reply, userId === request.user!.id ? undefined : Permissions.MANAGE_STAGE))) return
    if (!(await isSpeaker(fastify, channelId, userId))) return reply.send({ stage: await stageOf(fastify, channelId) })
    await setSpeaker(fastify, channelId, userId, false)
    if (await sessionIn(fastify, channelId, userId)) await refreshGrants(fastify, serverId, channelId, userId)
    return reply.send({ stage: await told(channelId, serverId) })
  })

  fastify.delete<{ Params: Params & { userId: string } }>(`${stageBase}/hands/:userId`, { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await stageFor(request, reply, Permissions.MANAGE_STAGE))) return
    const { serverId, channelId, userId } = request.params
    await setHand(fastify, channelId, userId, false)
    return reply.send({ stage: await told(channelId, serverId) })
  })

  // ----------------------------------------------------------------
  if (!config.VOICE) return
  // The video meter's requests (0.10.0, K11): their own body parser, in a plugin of their own
  await fastify.register(meterRoutes)
  const receiver = new WebhookReceiver(config.LIVEKIT_API_KEY!, config.LIVEKIT_API_SECRET!)
  // The signature covers the body exactly as sent, so keep it as text.
  fastify.addContentTypeParser('application/webhook+json', { parseAs: 'string' }, (_request, body, done) => done(null, body))

  fastify.post('/api/voice/webhook', async (request, reply) => {
    if (typeof request.body !== 'string') return reply.status(415).send({ error: request.t('Unsupported media type') })
    let event
    try {
      event = await receiver.receive(request.body, request.headers.authorization)
    } catch {
      return reply.status(401).send({ error: request.t('Unauthorized') })
    }
    const channelId = event.room?.name ?? ''
    // Rooms are named after channels. Any other room on this LiveKit (a load
    // tester's, one made by hand) is none of Slandr's business: dropped here
    // rather than failing the UUID lookup below, which made LiveKit retry.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(channelId)) return reply.status(204).send()
    // When LiveKit last reached the server about a call, for Instance admin → Health (0.9.18): calls that work while
    // nobody shows in them is a webhook that stopped arriving
    void fastify.redis.set(VOICE_EVENT_KEY, String(Date.now())).catch(() => {})
    const p = event.participant
    // The video meter (0.10.0, K11) is the server's own hidden listener, never a person in the call: its joins and
    // leaves change nothing (it publishes nothing, so no track event names it). Who has its identity is noted, and one
    // it doesn't name as its own is taken out (round 2, S3)
    if (p && isMeter(p.identity)) {
      if (event.event === 'participant_joined' || event.event === 'participant_left' || event.event === 'participant_connection_aborted') {
        await meterSeen(fastify, channelId, p.identity, event.event === 'participant_joined').catch(() => {})
      }
      return reply.status(204).send()
    }
    switch (event.event) {
      case 'participant_joined':
        if (p) await voiceJoined(fastify, { channelId, userId: p.identity, sid: p.sid, joinedAt: joinedAtOf(p), permission: p.permission })
        // Someone joining a call can make it one the meter watches (with any LiveKit but Slandr's: two people, k11d-lk)
        if (p) await meterSoonIfWanted(fastify, channelId).catch(() => {})
        break
      case 'participant_left':
      case 'participant_connection_aborted':
        // Their connection went (LiveKit gave up on it, or LiveKit itself went), rather than they left or were taken
        // out: a conversation's call waits for them to come back (lib/dmCalls.ts)
        if (p) await voiceLeft(fastify, { channelId, userId: p.identity, sid: p.sid, dropped: event.event === 'participant_connection_aborted' || DROPPED.has(p.disconnectReason) })
        break
      case 'room_finished':
        await roomClosed(fastify, channelId)
        break
      case 'track_published':
      case 'track_unpublished':
        // The whole track: a video's claim (its size, layers and codec) is checked against the call's step (0.10.0, K7)
        if (p && event.track) await trackChanged(fastify, channelId, p.identity, event.track.source, event.event === 'track_published', event.track, p.sid)
        // An encrypted conversation's call takes no track sent in the clear (lib/dmCalls.ts)
        if (p && event.track && event.event === 'track_published') await clearTrackIn(fastify, channelId, p.identity, event.track.encryption)
        // …and the meter is sent there at its next ask (0.10.0, K11)
        if (p && event.event === 'track_published') await meterSoonIfWanted(fastify, channelId)
        break
    }
    return reply.status(204).send()
  })
}

export default voiceRoutes
