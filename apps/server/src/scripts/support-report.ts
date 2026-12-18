/**
 * node dist/scripts/support-report.js --machine [--one-off]
 *
 * The server's part of a support report (0.10.0, K9), for deploy/slandr report: reads the machine's part on standard
 * input (lib/supportReport.ts says its lines), learns the secrets kept in the database as the server's start does
 * (lib/storedSecrets.ts), adds Health as the server sees it, the mail server's line and the server's own recent errors,
 * cleans every line again, and prints the whole report on standard output. If the stored secrets can't be looked up
 * (Postgres doesn't answer), no log line goes in, only how many were left out. --one-off: run in a container of its
 * own (compose run, the server not running), so the container's memory isn't the server's.
 *
 * It writes nothing (no file, no database row, no Redis key), starts no sweep and no socket, and closes what it opened.
 * Everything else it would print goes to standard error, so standard output is the report alone.
 */
import Redis from 'ioredis'
import { config } from '../config.js'
import { closeDb, getDb } from '../db/index.js'
import { learnStoredSecrets } from '../lib/storedSecrets.js'
import { withDeadline } from '../lib/hostHealth.js'
import { machineReport, readMachineParts, serverParts } from '../lib/supportReport.js'

for (const k of ['log', 'info', 'warn', 'debug'] as const) console[k] = console.error

if (!process.argv.includes('--machine')) {
  console.error('node dist/scripts/support-report.js --machine [--one-off], with the machine\'s part on standard input (deploy/slandr report)')
  process.exit(2)
}

// The machine's part, at most 16 MB of it
async function input() {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of process.stdin as AsyncIterable<Buffer>) {
    size += c.length
    if (size > 16 * 1024 * 1024) break
    chunks.push(c)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const parts = readMachineParts(await input())
const db = getDb()
// What went wrong, in words (fix round 1): Postgres not there, or there but not as this version reads it (an update's
// migrations not run, the database's role refused), never the error's own text
const failure = (err: unknown) => {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null
  const code = String(e?.cause?.code ?? e?.code ?? '')
  if (/^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|57P0[1-3])$/.test(code)) return "Postgres didn't answer"
  if (code === '42P01' || code === '42703') return "the database isn't as this version reads it: its migrations may not have run"
  if (code === '28P01' || code === '28000' || code === '42501') return 'the database refused Slandr\'s role'
  return "the secrets kept in the database couldn't be read"
}
const learned = await withDeadline(learnStoredSecrets(db).then(() => ({ ok: true, why: '' }), (err) => ({ ok: false, why: failure(err) })), 15_000, { ok: false, why: "Postgres didn't answer within 15 seconds" })
const secretsKnown = learned.ok
const why = learned.why
const redis = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 5_000, enableOfflineQueue: false, retryStrategy: () => null })
redis.on('error', () => {})
await redis.connect().catch(() => {})
const server = await serverParts(db, redis, { secretsKnown, serverMemory: !process.argv.includes('--one-off') })
process.stdout.write(machineReport(parts, server, { madeAt: new Date(), secretsKnown, why }), () => {
  redis.disconnect()
  void withDeadline(closeDb(), 2_000, undefined).finally(() => process.exit(0))
})
