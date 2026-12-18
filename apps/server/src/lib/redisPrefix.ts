// An instance's name in Redis (0.9.21, config.ts's REDIS_PREFIX). Pub/sub channels ignore the database number, so
// the restart channel (lib/restart.ts) and the Socket.IO adapter's (plugins/socket.ts) start with this, and two
// instances on one Redis server, each on a database of its own, don't hear each other.

/**
 * The database number in a Redis address, read as ioredis reads it: the path's first part (redis://host:6379/2, and
 * redis://host:6379/2/ too), or ?db=2; for a Unix socket (redis+socket:///run/redis.sock?db=2, unix:…), only ?db=. 0 when
 * it names none or can't be read. A plain socket path (/run/redis.sock) has no number: set REDIS_PREFIX for it.
 */
export function redisDatabase(url: string): number {
  try {
    const u = new URL(url)
    const socket = u.protocol === 'redis+socket:' || u.protocol === 'unix:'
    if (!socket && u.protocol !== 'redis:' && u.protocol !== 'rediss:') return 0
    const fromPath = socket ? '' : u.pathname.split('/').filter(Boolean)[0] ?? ''
    const raw = fromPath || u.searchParams.get('db') || '0'
    if (!/^\d+$/.test(raw)) return 0
    return Number.parseInt(raw, 10)
  } catch {
    return 0
  }
}

/** slandr:<database>: from REDIS_URL: instances on one database share its keys anyway, so it names the instance. */
export const defaultRedisPrefix = (url: string) => `slandr:${redisDatabase(url)}:`
