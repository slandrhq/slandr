// Writing an error in the log never holds the server up, whatever the error carries (1.0.1). An error's words can hold a
// page of someone's text (a failed query's values, or a value Postgres quotes back), the log's cleaning reads them on
// the server's one thread, and until 1.0.1 it took the square of their length: a page of 90,000 letters that failed to
// save held every other request about 3 seconds, and a query of 70,000 ids over 8 minutes. And what a query was given
// never gets into the log on the way, with the error's frames and Recent errors' file and line still there.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { cleanForLog, cleanLogArgs, errForLog, errorText } from '../../src/lib/errorLog.ts'
import { cleanLine, knownSecret } from '../../src/lib/logClean.ts'

const N = 40_000
// Most of these took 1.0.0 between 80 and 1,300 ms in one of the steps below; each takes a few ms now
const MOST_MS = 60
const times = (part) => part.repeat(Math.ceil(N / part.length))
const KINDS = {
  letters: times('a'),
  'a line like a frame': `\n    at ${times('a')}`,
  'many lines like frames': times('\n    at x (/src/a.ts:1:1)'),
  'blank lines': times('\n'),
  spaces: times(' '),
  quotes: times('"'),
  'escaped quotes': times('\\"'),
  'question marks': times('?'),
  keys: times('Key ('),
  'almost emails': times('a@'),
  'addresses with no end': times('://'),
  'addresses with a colon': times('://a:'),
  'tokens with no end': times('eyJ'),
  'numbers and colons': times('1:'),
  'private keys': times('-----BEGIN PRIVATE KEY-----'),
  'ends of private keys': `-----BEGIN PRIVATE KEY-----${times('-----END ')}`,
  params: times('params: '),
  'the words Postgres uses': times('invalid input syntax for '),
  'a header': `authorization${times(' ')}`,
  'line breaks and spaces': times('\n '),
  src: times('/src/'),
  percents: times('%s'),
}
const NUL_REFUSED = () => Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), { code: '22021' })
const drizzle = (value, cause = NUL_REFUSED()) => new DrizzleQueryError('update "pages" set "body" = $1 where "id" = $2', [value, 'x'], cause)
const quoted = (value) => Object.assign(new Error(`invalid input syntax for type uuid: "${value}"`), {
  code: '22P02', severity: 'ERROR', detail: `Key (slug)=(${value}) already exists.`, where: `JSON data, line 1: ${value}`,
})
const ERRORS = {
  'a failed query': (v) => drizzle(v),
  'a value Postgres quotes': (v) => quoted(v),
  'a failed query that Postgres quotes': (v) => drizzle(v, quoted(v)),
  'plain words': (v) => new Error(v),
}
/** The quickest of three: a busy machine makes one slow, a slow pattern makes all three */
const quickest = (run) => Math.min(...[0, 1, 2].map(() => { const at = performance.now(); run(); return performance.now() - at }))

for (const [what, make] of Object.entries(ERRORS)) {
  test(`${what}: logged in a few milliseconds, whatever its text is made of`, () => {
    const slow = []
    for (const [kind, text] of Object.entries(KINDS)) {
      const err = make(text)
      const steps = {
        errorText: () => errorText([{ err }, err.message]),
        cleanLine: () => cleanLine(err.message),
        errForLog: () => errForLog(err),
        cleanLogArgs: () => cleanLogArgs([{ err }, err.message]),
        cleanForLog: () => cleanForLog({ words: text }),
      }
      for (const [step, run] of Object.entries(steps)) {
        const ms = quickest(run)
        if (ms > MOST_MS) slow.push(`${step}, ${kind}: ${Math.round(ms)} ms`)
      }
    }
    assert.deepEqual(slow, [])
  })
}

test('70,000 ids in one query, and a text of ten million characters', () => {
  const ids = Array.from({ length: 70_000 }, () => randomUUID())
  const err = new DrizzleQueryError(`select "id" from "attachments" where "id" in (${ids.map((_, i) => `$${i + 1}`).join(', ')})`, ids, new Error('bind message has 4464 parameter formats but 0 parameters'))
  assert.ok(quickest(() => { errorText([{ err }, err.message]); errForLog(err); cleanLogArgs([{ err }, err.message]) }) < 250)
  const out = JSON.stringify(errForLog(err))
  assert.ok(!out.includes(ids[0]) && !out.includes(ids[69_999]))
  assert.ok(out.length < 40_000, `${out.length} characters in the log`)
  const long = new Error('a'.repeat(10_000_000))
  assert.ok(quickest(() => { errorText([{ err: long }, long.message]); errForLog(long); cleanLogArgs([long]) }) < 250)
})

test('an error with very many fields, lists and causes is cut too', () => {
  const err = new Error('many')
  for (let i = 0; i < 5_000; i++) err[`field${i}`] = 'a '.repeat(500)
  err.list = Array.from({ length: 5_000 }, () => Array.from({ length: 100 }, () => 'b '.repeat(500)))
  assert.ok(quickest(() => errForLog(err)) < 250)
  assert.ok(JSON.stringify(errForLog(err)).length < 300_000)
})

test('thousands of secrets known: a line is still cleaned at once, each secret out of it', () => {
  const secrets = Array.from({ length: 5_000 }, (_, i) => `whsec_${randomUUID()}/${i}`)
  for (const s of secrets) knownSecret(s)
  const line = `signing with ${secrets[0]} and ${encodeURIComponent(secrets[4_999])} and ${'word '.repeat(200)}`
  assert.ok(quickest(() => { for (let i = 0; i < 200; i++) cleanLine(line) }) < 500, 'a page of Recent errors (200 lines)')
  const out = cleanLine(line)
  assert.ok(out.startsWith('signing with ‹secret› and ‹secret› and word '), out.slice(0, 200))
})

const SECRET = 'planted words of a message'
const leaks = (text) => /planted|of a message/.test(text)
test('what a query was given is in neither log, whatever it looks like; the frames and Recent errors’ file and line are', () => {
  const values = [
    SECRET,
    `${SECRET}\n    at ${SECRET} (/app/src/planted.ts:1:1)\n    at more`,
    `a\nparams: ${SECRET}`,
    `‹values› ${SECRET}`,
    `x" ${SECRET} "y`,
    `a) ${SECRET}`,
    `a) already exists. ${SECRET}`,
    `${'a'.repeat(9_990)} ${SECRET}`,
    `${'\n'.repeat(9_990)}${SECRET}`,
    `" is out of range for type ${SECRET}`,
  ]
  for (const value of values) {
    for (const err of [drizzle(value), drizzle(value, quoted(value)), quoted(value)]) {
      const texts = {
        recent: errorText([{ err }, err.message]),
        log: JSON.stringify(errForLog(err)),
        words: JSON.stringify(cleanLogArgs([{ err }, err.message]).slice(1)),
        alone: JSON.stringify(cleanLogArgs([err]).slice(1)),
      }
      for (const [which, text] of Object.entries(texts)) assert.ok(!leaks(text), `${which}: ${text.slice(0, 600)}`)
      assert.match(texts.log, /log-speed\.test\.mjs:\d+/, 'the log keeps the frames')
    }
  }
})

test('Recent errors says which file and line, after a long query and what went wrong too', () => {
  const message = `Failed query: ${'select "a", "b" from "c" '.repeat(400)}\nparams: ${SECRET}\n    at evil (/app/src/not/this.ts:1:1)`
  const frames = [
    '    at NodePgPreparedQuery.queryWithCache (/app/node_modules/drizzle-orm/src/pg-core/session.ts:73:11)',
    '    at async Object.handler (file:///app/apps/server/src/routes/pages/index.ts:210:7)',
  ]
  const err = Object.assign(new Error(message, { cause: NUL_REFUSED() }), { stack: `Error: ${message}\n${frames.join('\n')}` })
  const text = errorText([{ err, req: { method: 'PATCH', url: '/api/x?q=1' } }, err.message])
  assert.match(text, /caused by: invalid byte sequence for encoding "UTF8": 0x00 \(22021\) at src\/routes\/pages\/index\.ts:210 · PATCH \/api\/x$/)
  assert.ok(text.length < 1_000 && !leaks(text), text)
})

test('what Postgres says about a row, without the row', () => {
  const pg = (message, detail) => errForLog(Object.assign(new Error(message), { severity: 'ERROR', detail }))
  const check = pg('new row violates check constraint "x"', `Failing row contains (1, ${SECRET}, null).`)
  assert.equal(check.detail, 'Failing row contains (‹values›).')
  assert.equal(check.message, 'new row violates check constraint "x"')
  assert.equal(pg('taken', `Key (server_id, name)=(1, a) ${SECRET}) already exists.`).detail, 'Key (server_id, name)=(‹value›) already exists.')
  assert.equal(pg('missing', 'Key (id)=(1) is not present in table "servers".').detail, 'Key (id)=(‹value›) is not present in table "servers".')
  assert.equal(pg(`malformed array literal: "{${SECRET}"`).message, 'malformed array literal: ‹value›')
  assert.equal(pg('value "99999999999" is out of range for type integer').message, 'value ‹value› is out of range for type integer')
})

test('a long text is cut before a pattern sees it, and a secret the cut falls in is gone whole', () => {
  const known = 'a secret with spaces in it 123'
  knownSecret(known)
  for (let pairs = 4_960; pairs <= 5_005; pairs++) {
    const out = errForLog(new Error(`${'w '.repeat(pairs)}${known} smtps://ada:hunter2hunter2@mail.example.org ${'w '.repeat(100)}`)).message
    assert.ok(!/a secret|spaces in it|hunter2/.test(out), `cut after ${pairs * 2}: ${out.slice(-80)}`)
    assert.ok(out.length < 10_100)
  }
})
