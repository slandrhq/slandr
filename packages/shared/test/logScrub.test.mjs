// The log cleaner's passwords in addresses (0.10.0, K5 S44): Redis's REDIS_URL has a password and no user name
// (redis://:password@redis:6379), which the rule for postgres://user:password@ missed.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scrubLogLine } from '../dist/index.js'

const PW = '9f2c4e6a8b0d1f3e5a7c9e1b3d5f7a9c0e2a4c6e8b0d2f4a6c8e0b2d4f6a8c0e'

test('a password in an address is cleaned, with a user name or without one', () => {
  assert.equal(scrubLogLine(`connect redis://:${PW}@redis:6379 failed`), 'connect redis://:‹secret›@redis:6379 failed')
  assert.equal(scrubLogLine(`ERROR: postgres://slandr:${PW}@postgres:5432 refused`), 'ERROR: postgres://slandr:‹secret›@postgres:5432 refused')
  assert.equal(scrubLogLine(`REDIS_URL=redis://default:${PW}@redis:6379/2`), 'REDIS_URL=redis://default:‹secret›@redis:6379/2')
  for (const line of [`redis://:${PW}@redis:6379`, `rediss://:${PW}@cache.example.com:6380/0`]) assert.ok(!scrubLogLine(line).includes(PW), line)
})

test('an address without a password is left alone', () => {
  for (const line of ['redis://redis:6379', 'http://localhost:3000/api/instance', 'https://chat.example.com/@ada']) {
    assert.equal(scrubLogLine(line, { addresses: false }), line)
  }
})

// The planted kinds (0.10.0, K9): secrets with shapes of their own, which used to show in clear when a line carried them
// bare: a bot's token, an Anthropic key, TURN's credential, and other services' keys by their shapes (S78). Each value must be gone from what comes out, as it is and URL-encoded.
const BOT = 'slandr_' + 'Q2xhbmRyQm90VG9rZW5WYWx1ZTEyMzQ1Njc4OTAx'.slice(0, 40)
const ANT = 'sk-ant-api03-' + 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A'
const TURNPW = 'Vq7mPz3kR9tL2wXc8bNf'
const GH = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'
const AWS = 'AKIA' + 'IOSFODNN7EXAMPL2'
const STRIPE = 'sk_live_' + '51Habcdefghijklmnopqrstu'
const DO = 'dop_v1_' + 'a'.repeat(32) + 'b'.repeat(32)
const PLANTED = [
  ['a bare bot token', `bot ${BOT} failed to send`, BOT],
  ['a bot token after Bearer', `Authorization: Bearer ${BOT}`, BOT],
  ['a bot token after Bot', `{"authorization":"Bot ${BOT}"}`, BOT],
  ['a bot token in ?token=', `GET /socket.io/?EIO=4&token=${BOT}`, BOT],
  ['a bot token in an error message', `Error: token ${BOT} is not a bot's`, BOT],
  ['a bare Anthropic key', `anthropic answered 401 for ${ANT}`, ANT],
  ['an Anthropic key as x-api-key', `x-api-key: ${ANT}`, ANT],
  ['an Anthropic key in JSON', `{"x-api-key":"${ANT}"}`, ANT],
  ['TURN\'s credential in JSON', `{"urls":["turn:turn.example.org:443?transport=tcp"],"username":"1730000000:u1","credential":"${TURNPW}"}`, TURNPW],
  ['TURN\'s credential as credential=', `iceServers credential=${TURNPW} username=u1`, TURNPW],
  ['credentials:', `credentials: ${TURNPW}`, TURNPW],
  ['turn_password=', `turn_password=${TURNPW}`, TURNPW],
  ['a password in an SMTP address', 'mail failed: smtps://ada:hunter2hunter2@mail.example.org:465', 'hunter2hunter2'],
  ['an email address', 'mail to ada.lovelace@example.org bounced', 'ada.lovelace@example.org'],
  ['a GitHub token', `git fetch with ${GH} refused`, GH],
  ['an AWS key id', `S3 refused ${AWS}`, AWS],
  ['a Stripe key', `stripe: ${STRIPE} invalid`, STRIPE],
  ['a DigitalOcean token', `doctl: ${DO}`, DO],
  ['the device pass', 'cookie __Host-slandr.known=IcW_JPb7ckeXlm75ubaGcqgI-2fWdRxhKfq-DOLAOByRZRi; better-auth.session_token=x', 'IcW_JPb7ckeXlm75ubaGcqgI'],
  ['the device pass on http', 'cookie slandr.known=IcW_JPb7ckeXlm75ubaGcqgI-2fWdRxhKfq-DOLAOByRZRi', 'IcW_JPb7ckeXlm75ubaGcqgI'],
  ['an AWS secret key by its name (0.10.0 K9, fix round 1)', 'error: aws_secret_access_key=sakEr4tQw9plantedAwsSecret0 refused', 'sakEr4tQw9plantedAwsSecret0'],
  ['a private key by its name', 'VAPID_PRIVATE_KEY=pkQw3rPlantedVapidPrivate77 rejected', 'pkQw3rPlantedVapidPrivate77'],
  ['an access key by its name', 'minio: access_key: akPlantedAccessKey4471 denied', 'akPlantedAccessKey4471'],
  ['a secret key by its name', '{"secret_key":"skPlantedSecretKey9902"}', 'skPlantedSecretKey9902'],
  ['a private key', '{"key":"-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\\n-----END PRIVATE KEY-----"} read', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'],
]

test('every planted kind is taken out, as it is and URL-encoded', () => {
  for (const [kind, line, secret] of PLANTED) {
    const out = scrubLogLine(line)
    assert.ok(!out.includes(secret), `${kind}: ${out}`)
    assert.ok(!out.includes(encodeURIComponent(secret)), `${kind} (URL-encoded): ${out}`)
    assert.equal(scrubLogLine(out), out, `${kind}: scrubbing a scrubbed line changes nothing`)
  }
})

test('what stands in for them', () => {
  assert.equal(scrubLogLine(`bot ${BOT} failed to send`), 'bot ‹token› failed to send')
  assert.equal(scrubLogLine(`anthropic answered 401 for ${ANT}`), 'anthropic answered 401 for ‹secret›')
  assert.equal(scrubLogLine(`x-api-key: ${ANT}`), 'x-api-key: ‹secret›')
  assert.equal(scrubLogLine(`{"username":"1730000000:u1","credential":"${TURNPW}"}`), '{"username":"1730000000:u1","credential":"‹secret›"}')
  assert.equal(scrubLogLine(`Authorization: Bearer ${BOT}`), 'Authorization: Bearer ‹secret›')
  assert.equal(scrubLogLine('{"key":"-----BEGIN PRIVATE KEY-----\\nMIIE\\n-----END PRIVATE KEY-----"} read'), '{"key":"‹secret›"} read')
})

test('ordinary lines with those words or prefixes are left as they are', () => {
  for (const line of [
    'password authentication failed for user "slandr_app"',
    'volume slandr_postgres_data and network slandr_default are in use',
    'relation "slandr_backup_settings" does not exist',
    'Could not load credentials from any providers',
    'the bot slandr_ prefix is reserved',
    'sk-ant- keys are set in deploy/.env',
    'TURN on 443: on',
    'Memory: about 4 GB (3,911 MB seen)',
    '{"level":50,"msg":"upstream timed out","service":"livekit"}',
  ]) assert.equal(scrubLogLine(line, { addresses: false }), line)
})

test('a value given back with no closing quote (a message cut short) is hidden to the end (1.0.1)', () => {
  assert.equal(scrubLogLine('invalid input syntax for type uuid: "their words, cut sho'), 'invalid input syntax for type uuid: ‹value›')
  assert.equal(scrubLogLine('invalid input syntax for type uuid: "their words" at once'), 'invalid input syntax for type uuid: ‹value› at once')
})

test('a long line is cleaned in a time that grows with its length, not its square, whatever it’s made of (1.0.1)', () => {
  const N = 200_000
  const of = (piece, head = '', tail = '') => head + piece.repeat(Math.ceil(N / piece.length)) + tail
  const lines = {
    letters: of('a'), digits: of('1'), spaces: of(' ', 'x', 'x'), 'blank lines': of('\n', 'x', 'x'), slashes: of('/'), quotes: of('"'), 'a JWT’s start': of('eyJ'), 'a JWT’s start and a dot': of('eyJa.'),
    'almost emails': of('a.'), 'at signs': of('a@'), 'an address’ start': of('redis://'), 'addresses with a colon': of('x://a:'), 'a query string’s marks': of('?a='), 'Key (': of('Key ('), 'Key (a)=(': of('Key (a)=('),
    'a frame’s start': of('\n    at '), 'invalid input syntax': of('invalid input syntax for type uuid: "'), 'a quote before JSON’s words': of('"a ', '', '" is not valid JSON'),
  }
  const slow = []
  for (const [name, line] of Object.entries(lines)) {
    const t = performance.now()
    scrubLogLine(line)
    const ms = performance.now() - t
    if (ms > 1_000) slow.push(`${name}: ${Math.round(ms)} ms`)
  }
  assert.deepEqual(slow, [])
})
