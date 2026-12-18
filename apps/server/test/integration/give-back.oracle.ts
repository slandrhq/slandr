// sign-up-check's give-back across a window (0.10.0 k4c; a small item from K4): lib/rateLimit.ts's reserve and
// giveBack, run against the lane's own Redis (REDIS_URL) with named limits on, on a key of its own. A sign-up through a
// group invite reserves a place in its address's signUpInvite with 300 ms left in that window; once it has ended,
// another sign-up reserves in the next window (count 1), and only then is the first answered (200) and its place given
// back. Before k4c that give-back lowered the next window's count to 0; now it gives nothing (1), and a place given back
// inside its own window still is (0). Starts no server; closes its connection; deletes its key.
//   RATE_LIMITS=on apps/server/node_modules/.bin/tsx test/integration/give-back.oracle.ts   (from apps/server)
// Prints one line, ORACLE <json>.
import { randomBytes } from 'node:crypto'
import Redis from 'ioredis'

const { reserve, giveBack } = await import('../../src/lib/rateLimit.ts')
// (the lane's own, named: never one picked here)
if (!process.env.REDIS_URL) throw new Error('REDIS_URL (the lane’s own Redis) is needed')
const redis = new Redis(process.env.REDIS_URL)
const quiet = { warn() {}, error() {}, info() {} }
const fastify = { redis, log: quiet } as unknown as Parameters<typeof reserve>[0]
const who = `ip:give-back-${randomBytes(6).toString('hex')}`
const key = `limit:signUpInvite:${who}`
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
try {
  // (an earlier sign-up opens the window, which then has 300 ms left when this one reserves its place in it)
  await reserve(fastify, 'signUpInvite', who)
  await redis.pexpire(key, 300)
  const first = await reserve(fastify, 'signUpInvite', who)
  await sleep(450)
  const second = await reserve(fastify, 'signUpInvite', who)
  // (the first sign-up, answered after its window ended)
  await giveBack(fastify, 'signUpInvite', who, first || undefined)
  const afterLate = await redis.get(key)
  // (the second, answered inside its own window)
  await giveBack(fastify, 'signUpInvite', who, second || undefined)
  const afterOwn = await redis.get(key)
  console.log(`ORACLE ${JSON.stringify({ first: !!first, second: !!second, afterLate, afterOwn })}`)
} finally {
  await redis.del(key)
  redis.disconnect()
}
