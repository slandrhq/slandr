// A database connection Postgres ends while the service has it out, between two of a transaction's queries (1.0.1): the
// job it was queueing fails, and the service stays up. The pool listens for a connection's end only while it's idle, so
// this one had no listener and ended the whole process.
// A stand-in for Postgres, speaking just enough of its protocol, ends the connection with the answer to "begin", as a
// real one does when someone ends it (pg_terminate_backend) at that moment; the service's code runs in a process of its own.
//   pnpm --filter @slandr/backup test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const message = (type, body = Buffer.alloc(0)) => {
  const head = Buffer.alloc(5)
  head.write(type, 0)
  head.writeInt32BE(body.length + 4, 1)
  return Buffer.concat([head, body])
}
const READY = message('Z', Buffer.from('I'))
const SIGNED_IN = Buffer.concat([message('R', Buffer.alloc(4)), READY])
const done = (tag) => Buffer.concat([message('C', Buffer.from(`${tag}\0`)), READY])
const ENDED = message('E', Buffer.from('SFATAL\0VFATAL\0C57P01\0Mterminating connection due to administrator command\0\0'))

test('a connection ended between two queries of a transaction: the queueing fails, the service goes on', async () => {
  let connections = 0
  const postgres = createServer((socket) => {
    connections++
    socket.on('error', () => {})
    socket.once('data', () => {
      socket.write(SIGNED_IN)
      socket.on('data', (data) => {
        if (data.includes('begin')) { socket.write(Buffer.concat([done('BEGIN'), ENDED])); socket.end() } else socket.write(done('SELECT 0'))
      })
    })
  })
  await new Promise((ok) => postgres.listen(0, '127.0.0.1', ok))
  const run = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
    const { queueScheduled, stopAsked } = await import('./src/db.ts')
    const why = await queueScheduled('backup', {}, '00000000-0000-4000-8000-000000000001').then(() => 'queued', (err) => 'failed: ' + err.message)
    await new Promise((ok) => setTimeout(ok, 200))
    // Still here, and the next query gets a new connection
    console.log(JSON.stringify([why.startsWith('failed'), await stopAsked('00000000-0000-4000-8000-000000000001')]))
    process.exit(0)`], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, DATABASE_URL: `postgres://slandr@127.0.0.1:${postgres.address().port}/slandr` } })
  let out = '', err = ''
  run.stdout.on('data', (d) => { out += d })
  run.stderr.on('data', (d) => { err += d })
  const code = await new Promise((ok) => run.on('close', ok))
  postgres.close()
  assert.equal(code, 0, `the service's process ended with ${code}: ${err.slice(-600)}`)
  assert.deepEqual(JSON.parse(out), [true, true])
  assert.equal(connections, 2)
  assert.match(err, /A database connection in use dropped: terminating connection due to administrator command/)
})
