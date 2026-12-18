import fp from 'fastify-plugin'
import type { FastifyPluginAsync } from 'fastify'
import { config } from '../config.js'
import { SocketEvents } from '@slandr/shared'
import { getStorage, useStorageHooks, type Storage } from '../lib/storage.js'
import { STORAGE_ROOM } from '../socket/handlers/presence.js'
import { clearVideoWork } from '../lib/video.js'

declare module 'fastify' {
  interface FastifyInstance {
    storage: Storage
  }
}

const storagePlugin: FastifyPluginAsync = async (fastify) => {
  const storage = getStorage()
  await storage.init()
  // Videos being worked on (0.9.18) are originals with their metadata still in: whatever a stop left goes now
  await clearVideoWork()
  fastify.decorate('storage', storage)
  // A full disk (0.9.18): said in the log, and those who hold Manage storage hear it (Home's Instance health asks
  // again), at most once a minute (every time for the integration tests, whose stand-ins are set up here too, outside
  // production: lib/storage.ts).
  let toldAt = 0
  const every = config.STORAGE_TEST_ENDPOINTS === 'on' ? 0 : 60_000
  useStorageHooks({
    redis: fastify.redis,
    onFull: () => {
      if (Date.now() - toldAt < every) return
      toldAt = Date.now()
      fastify.log.warn('The disk is out of room: uploads are refused until there is more (Control panel → Storage, docs/self-hosting/troubleshooting.md: Running out of room).')
      fastify.io?.to(STORAGE_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
    },
  })
  fastify.log.info(storage.driver === 'disk' ? `Uploads stored on disk in ${config.UPLOADS_DIR}` : `Uploads stored in the S3 bucket ${config.MINIO_BUCKET}`)
}

export default fp(storagePlugin, { name: 'storage' })
