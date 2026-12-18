import pg from 'pg'

/**
 * Whether the server's two stores answer (0.10.0, F8: /health, Docker's healthcheck and anything watching it): a query
 * that does nothing on a connection of its own (ownConnection: so a password the database role no longer has or a
 * Postgres that's gone count, but a pool busy with requests doesn't), and a ping to Redis, each within `ms`. Only yes
 * or no: what went wrong is for the log and Instance admin, Health, never for an address anyone can ask.
 */
export interface StoreProbes { database: () => Promise<unknown>; redis: () => Promise<unknown> }

function answers(work: () => Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(false), ms)
    timer.unref()
    let started: Promise<unknown>
    try { started = work() } catch { clearTimeout(timer); done(false); return }
    started.then(() => { clearTimeout(timer); done(true) }, () => { clearTimeout(timer); done(false) })
  })
}

/**
 * /health's own connection to the database (read F8 round 2 N1): opened when first asked, and again after it fails or
 * drops, so its `select 1` never waits behind the pool's queue, and a server busy with requests isn't reported as its
 * database down. One query at a time: a /health asked meanwhile waits for the same one. A query or a connection that
 * takes over 5 seconds is given up, and the connection made again next time.
 */
export function ownConnection(url: string, open: (url: string) => pg.Client = (u) => new pg.Client({ connectionString: u, connectionTimeoutMillis: 5000, query_timeout: 5000, application_name: 'slandr-health' })) {
  let client: pg.Client | null = null
  let connecting: Promise<pg.Client> | null = null
  let asking: Promise<unknown> | null = null
  let closed = false
  const drop = (c: pg.Client) => {
    if (client === c) client = null
    c.end().catch(() => {})
  }
  const connect = () => {
    connecting ??= (async () => {
      const c = open(url)
      c.on('error', () => drop(c))
      c.on('end', () => { if (client === c) client = null })
      try {
        await c.connect()
        if (closed) { drop(c); throw new Error('closed') }
        client = c
        return c
      } catch (err) {
        drop(c)
        throw err
      }
    })().finally(() => { connecting = null })
    return connecting
  }
  const probe = () => {
    asking ??= (async () => {
      const c = client ?? await connect()
      try { await c.query('select 1') } catch (err) { drop(c); throw err }
    })().finally(() => { asking = null })
    return asking
  }
  const close = async () => {
    closed = true
    const c = client
    client = null
    await c?.end().catch(() => {})
  }
  return { probe, close }
}

export async function storesAnswer(probes: StoreProbes, ms = 2000): Promise<{ database: boolean; redis: boolean }> {
  const [database, redis] = await Promise.all([answers(probes.database, ms), answers(probes.redis, ms)])
  return { database, redis }
}
