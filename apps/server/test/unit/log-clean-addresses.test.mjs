// The passwords inside DATABASE_URL and REDIS_URL taken out of log lines on their own (lib/logClean.ts, 0.10.0 S57):
// deploy/compose.yml blanks POSTGRES_PASSWORD for the server (it's only inside DATABASE_URL now), and that setting was
// how the password alone was taken out of a line before.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'

// As deploy/compose.yml gives them to the server: the password blanked, the addresses whole (one with escapes in it)
process.env.POSTGRES_PASSWORD = ''
process.env.REDIS_PASSWORD = ''
process.env.DATABASE_URL = 'postgresql://slandr:pg%2Fpass%40word-1234@postgres:5432/slandr'
process.env.REDIS_URL = 'redis://:redisPassw0rd5678@redis:6379'
const { cleanLine } = await import('../../src/lib/logClean.ts')

test('the database\'s password alone in a line is taken out, as it is and as JSON has it', () => {
  assert.equal(cleanLine('auth failed with pg/pass@word-1234 here', { addresses: false }), 'auth failed with ‹secret› here')
  assert.equal(cleanLine('{"password":"pg/pass@word-1234"}', { addresses: false }), '{"password":"‹secret›"}')
})

test('Redis\'s password alone in a line is taken out', () => {
  assert.equal(cleanLine('NOAUTH redisPassw0rd5678', { addresses: false }), 'NOAUTH ‹secret›')
})

test('the rest of a line, and ordinary words, stay', () => {
  assert.equal(cleanLine('slandr connected to postgres', { addresses: false }), 'slandr connected to postgres')
})
