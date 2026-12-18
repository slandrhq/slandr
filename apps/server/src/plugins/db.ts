import fp from 'fastify-plugin'
import type { FastifyPluginAsync } from 'fastify'
import { getDb } from '../db/index.js'

declare module 'fastify' {
  interface FastifyInstance {
    db: ReturnType<typeof getDb>
  }
}

const dbPlugin: FastifyPluginAsync = async (fastify) => {
  fastify.decorate('db', getDb())
  fastify.log.info('Database connection established')
}

export default fp(dbPlugin, { name: 'db' })
