import type { Socket } from 'socket.io'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { SocketEvents } from '@slandr/shared'
import { allowed } from '../../lib/rateLimit.js'
import { setSelfState, setWatching } from '../../lib/voice.js'
import { socketT } from '../../lib/i18n.js'
import type { Translate } from '@slandr/shared'

const SelfStateSchema = z.object({ muted: z.boolean(), deafened: z.boolean() })
const WatchSchema = z.object({ userId: z.string().min(1).max(64).nullable() })

export function registerVoiceHandlers(socket: Socket, fastify: FastifyInstance, userId: string) {
  // Its refusals in the words of whoever is connected (0.9.20, lib/i18n.ts's socketT; read at each answer)
  const t: Translate = (key, options) => socketT(socket)(key, options)
  // Your own mute and deafen (3.8): others in the channel see them. Only
  // what you show; the audio itself is stopped in your browser.
  socket.on(SocketEvents.VOICE_STATE, async (data, ack) => {
    const result = SelfStateSchema.safeParse(data)
    if (!result.success) return ack?.({ success: false, error: t('Invalid state') })
    try {
      if (!(await allowed(fastify, 'voiceState', (socket.data.limitKey as string | undefined) ?? userId))) return ack?.({ success: false, error: t('Too many requests') })
      await setSelfState(fastify, userId, result.data)
      ack?.({ success: true })
    } catch (err) {
      fastify.log.error(err, 'Failed to update voice state')
      ack?.({ success: false, error: t('Failed to update voice state') })
    }
  })

  // Whose share you chose to watch in your call, or that you stopped: the
  // person sharing is told who is watching, and only they are.
  socket.on(SocketEvents.VOICE_WATCH, async (data, ack) => {
    const result = WatchSchema.safeParse(data)
    if (!result.success) return ack?.({ success: false, error: t('Invalid request') })
    try {
      if (!(await allowed(fastify, 'voiceState', (socket.data.limitKey as string | undefined) ?? userId))) return ack?.({ success: false, error: t('Too many requests') })
      const done = await setWatching(fastify, userId, result.data.userId)
      // (a code beside the words: the app asks again while it's NOT_IN_CALL, whatever the language)
      ack?.(done === 'ok' ? { success: true } : done === 'not-in-call' ? { success: false, error: t("You're not in a call."), code: 'NOT_IN_CALL' } : { success: false, error: t("They aren't sharing their screen."), code: 'NOT_SHARING' })
    } catch (err) {
      fastify.log.error(err, 'Failed to note who is watching a share')
      ack?.({ success: false, error: t('Failed') })
    }
  })
}
