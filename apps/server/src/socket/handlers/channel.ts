import type { Socket } from 'socket.io'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { Permissions, SocketEvents } from '@slandr/shared'
import { can, getChannelAccess, isSessionActive } from '../../lib/access.js'
import { allowed } from '../../lib/rateLimit.js'
import { socketT } from '../../lib/i18n.js'
import type { Translate } from '@slandr/shared'

const ChannelRefSchema = z.object({ channelId: z.string().uuid() })

export function registerChannelHandlers(socket: Socket, fastify: FastifyInstance, userId: string) {
  // Its refusals in the words of whoever is connected (0.9.20, lib/i18n.ts's socketT; read at each answer)
  const t: Translate = (key, options) => socketT(socket)(key, options)
  // Joining a channel's room is what lets a socket receive its messages and
  // typing updates, so it's gated on the same access check as reading the
  // channel over HTTP. Unknown channels and non-members get the same answer.
  socket.on(SocketEvents.CHANNEL_JOIN, async (data, ack) => {
    const result = ChannelRefSchema.safeParse(data)
    if (!result.success) {
      return ack?.({ success: false, error: t('Invalid channel') })
    }
    const { channelId } = result.data

    try {
      if (!(await allowed(fastify, 'channelJoin', (socket.data.limitKey as string | undefined) ?? userId))) return ack?.({ success: false, error: t('Too many requests') })
      if (!(await isSessionActive(fastify.db, socket.data.sessionId))) {
        socket.disconnect(true)
        return
      }

      const access = await getChannelAccess(fastify.db, userId, channelId)
      if (!access || !can(access, Permissions.VIEW_CHANNEL)) {
        return ack?.({ success: false, error: t('Not found') })
      }

      await socket.join(`channel:${channelId}`)
      ack?.({ success: true })
    } catch (err) {
      fastify.log.error(err, 'Failed to join channel')
      ack?.({ success: false, error: t('Failed to join channel') })
    }
  })

  socket.on(SocketEvents.CHANNEL_LEAVE, async (data, ack) => {
    const result = ChannelRefSchema.safeParse(data)
    if (!result.success) {
      return ack?.({ success: false, error: t('Invalid channel') })
    }
    // (a listener's failure is answered, never left to the process: S79)
    try {
      await socket.leave(`channel:${result.data.channelId}`)
      ack?.({ success: true })
    } catch (err) {
      fastify.log.error(err, 'Failed to leave channel')
      ack?.({ success: false, error: t('Failed') })
    }
  })
}
