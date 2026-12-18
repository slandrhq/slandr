// What the server's own log keeps of an error (0.10.0, F7, S99): the logger's err serializer (lib/errorLog.ts's
// errForLog) and its warning and error words (cleanLogArgs, app.ts's logMethod hook). A failed query's error carries
// the query and what it was given, and Postgres quotes a taken key back; a mail transport's error carries the mail
// server's answer and the refused addresses. Docker keeps that log by size alone, so what Health's copy takes out
// comes out here too, and the error's stack keeps its frames. test/resilience/server-log.test.mjs reads a running
// server's log for the same.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { cleanLogArgs, errForLog, mailFailure } from '../../src/lib/errorLog.ts'
import { knownSecret } from '../../src/lib/logClean.ts'

const EMAIL = 'alice.planted@example.com'
const TOKEN = 'resetTokenPlanted0123456789'

function failedQuery() {
  const cause = Object.assign(new Error('duplicate key value violates unique constraint "verification_pkey"'), {
    code: '23505', detail: `Key (id)=(${TOKEN}) already exists.`, table: 'verification', constraint: 'verification_pkey',
  })
  return new DrizzleQueryError('insert into verification (id, identifier, value, expires_at) values ($1, $2, $3, now())', [TOKEN, EMAIL, 'planted'], cause)
}

test('a failed query: its query kept, what it was given and the key Postgres quoted back taken out', () => {
  const out = errForLog(failedQuery())
  const text = JSON.stringify(out)
  assert.ok(!text.includes(TOKEN), text)
  assert.ok(!text.includes(EMAIL), text)
  assert.ok(!('params' in out), 'no params field')
  assert.equal(out.type, 'DrizzleQueryError')
  assert.match(out.message, /^Failed query: insert into verification \(id, identifier, value, expires_at\) values \(\$1, \$2, \$3, now\(\)\) params: ‹values›$/)
  assert.equal(out.query, 'insert into verification (id, identifier, value, expires_at) values ($1, $2, $3, now())')
  assert.equal(out.cause.code, '23505')
  assert.equal(out.cause.detail, 'Key (id)=(‹value›) already exists.')
})

test('…and its stack keeps its frames, this file’s among them', () => {
  const out = errForLog(failedQuery())
  assert.match(out.stack, /^\w*Error: Failed query: insert into verification .* params: ‹values›\n\s+at /)
  assert.match(out.stack, /log-errors\.test\.mjs:\d+/)
  assert.ok(!out.stack.includes(TOKEN) && !out.stack.includes(EMAIL), out.stack)
})

test('a mail transport’s error: only its kind', () => {
  const err = Object.assign(new Error(`Can't send mail - all recipients were rejected: 550 5.1.1 <${EMAIL}>: Recipient address rejected`), {
    code: 'EENVELOPE', response: `550 5.1.1 <${EMAIL}>: Recipient address rejected`, responseCode: 550, command: `RCPT TO:<${EMAIL}>`, rejected: [EMAIL],
  })
  assert.deepEqual(errForLog(err), { type: 'Error', code: 'EENVELOPE', responseCode: 550, command: 'RCPT' })
  assert.deepEqual(mailFailure(err), { code: 'EENVELOPE', responseCode: 550, command: 'RCPT' })
  // Logged on its own (no words of its own): its message is only its kind too
  assert.deepEqual(cleanLogArgs([err]).slice(1), ['A mail failed (EENVELOPE)'])
})

test('a secret the server knows, a token in an address, an email and a network address in an error’s words', () => {
  const secret = 'storedSmtpPassword-0987654321'
  knownSecret(secret)
  const err = new Error(`login failed for ${EMAIL} with ${secret} from 203.0.113.77 at /api/auth/magic-link/verify?token=${TOKEN}`)
  const out = errForLog(err)
  for (const field of [out.message, out.stack]) {
    assert.ok(![secret, EMAIL, TOKEN, '203.0.113.77'].some((v) => field.includes(v)), field)
    assert.ok(field.includes('‹secret›') && field.includes('‹email›') && field.includes('203.0.113.0/24'), field)
  }
})

test('the line’s own words: cleaned, a failed query’s message as the error handler gives it included', () => {
  const err = failedQuery()
  const [obj, msg] = cleanLogArgs([{ err }, err.message])
  assert.equal(obj.err, err, 'the error is left to the serializer')
  assert.match(msg, /params: ‹values›$/)
  assert.ok(!msg.includes(TOKEN) && !msg.includes(EMAIL), msg)
  // An error logged on its own gets its message, cleaned; printf arguments are cleaned too
  assert.match(cleanLogArgs([err])[1], /^Failed query: .* params: ‹values›$/)
  assert.deepEqual(cleanLogArgs(['%s could not sign in', EMAIL]), ['%s could not sign in', '‹email›'])
})

test('what isn’t an error is left as it is; a loop in one doesn’t hang it', () => {
  assert.equal(errForLog('just words'), 'just words')
  const plain = { a: 1 }
  assert.equal(errForLog(plain), plain)
  const looped = new Error('looped')
  looped.self = looped
  looped.list = [looped, { back: looped }]
  const out = errForLog(looped)
  assert.equal(out.self, '[…]')
  assert.deepEqual(out.list, ['[…]', { back: '[…]' }])
})
