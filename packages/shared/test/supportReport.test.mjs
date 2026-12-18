// A support report's shape (0.10.0, K9): the allowlist of values shown (by name, never by what a value looks like),
// settings as names with set or unset, the words derived from settings never shown, and the text both forms write.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REPORT_ENV_VALUES, REPORT_SECTIONS, derivedSettings, envNames, installWords, mailWords, memoryWords, renderReport } from '../dist/index.js'

const DEPLOY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../deploy')

test('the allowlist holds no name that sounds like a secret or an address (PUBLIC_URL excepted: its host only)', () => {
  for (const name of REPORT_ENV_VALUES) {
    if (name === 'PUBLIC_URL') continue
    assert.doesNotMatch(name, /SECRET|PASSWORD|PASSWD|TOKEN|KEY|CREDENTIAL|URL$/, name)
  }
  assert.deepEqual([...REPORT_ENV_VALUES].sort(), ['COMPOSE_PROFILES', 'DOMAIN', 'PUBLIC_URL', 'SLANDR_INSTALL', 'STORAGE_DRIVER'])
})

// Every secret the templates name, K5's and F8's too, and one the code has never heard of
const PLANTED_ENV = {
  BETTER_AUTH_SECRET: '7f3c1e0b9a8d4c2e6f1a0b3c5d7e9f11a2b4c6d8e0f1a3b5c7d9e1f3a5b7c9d1',
  BETTER_AUTH_PREVIOUS_SECRETS: '9c1e7a5b3d2f4e6a8b0c1d3e5f7a9b2c,1e3b5d7f9a2c4e6b8d0f1a3c5e7b9d2f',
  POSTGRES_PASSWORD: 'correct-horse-battery-staple-42',
  POSTGRES_APP_PASSWORD: 'app-role-password-0123456789',
  REDIS_PASSWORD: '4d2a6c8e0f1b3d5a7c9e2b4d6f8a0c1e',
  LIVEKIT_API_KEY: 'APIk3yV4lu3xyz',
  LIVEKIT_API_SECRET: 'l1v3k1tS3cr3tV4lu3l1v3k1tS3cr3t',
  ANTHROPIC_API_KEY: 'sk-ant-api03-Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFi',
  CLAUDE_BOT_TOKEN: 'slandr_Q2xhbmRyQm90VG9rZW5WYWx1ZTEyMzQ1Njc4',
  MINIO_ACCESS_KEY: 'AKIAIOSFODNN7EXAMPL2',
  MINIO_SECRET_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  CLOUDFLARE_TUNNEL_TOKEN: 'eyJhIjoiMTIzNDU2Nzg5MCIsInQiOiJ0dW5uZWwifQ',
  FOO_SECRET: 'made-up-secret-nobody-listed',
  LIVEKIT_URL: 'wss://lk.example.org/?key=inline-livekit-secret',
  SLANDR_RELEASES_URL: 'https://user:releasespw@releases.example.org/',
}
const HONEST_ENV = {
  PUBLIC_URL: 'https://chat.example.com/some/path?x=1',
  COMPOSE_PROFILES: 'caddy,voice',
  DOMAIN: 'chat.example.com',
  CLOUDFLARE_TUNNEL_TOKEN: '',
  STORAGE_DRIVER: 'disk',
  TURN: 'true',
  MINIO_ENDPOINT: '   ',
  TURN_DOMAIN: 'turn.chat.example.com',
}

test('settings as names: every planted value absent (as it is, URL-encoded and base64), set or unset beside each name, the allowlist with its values', () => {
  const entries = [...Object.entries(HONEST_ENV), ...Object.entries(PLANTED_ENV)]
  const lines = envNames(entries)
  const text = lines.join('\n')
  for (const [name, value] of Object.entries(PLANTED_ENV)) {
    for (const form of [value, encodeURIComponent(value), Buffer.from(value).toString('base64'), ...value.split(',')]) {
      assert.ok(!text.includes(form), `${name}'s value shows: ${text}`)
    }
    assert.ok(lines.some((l) => new RegExp(`^${name} +set$`).test(l)), `${name} set`)
  }
  assert.ok(lines.some((l) => /^PUBLIC_URL +chat\.example\.com$/.test(l)), text)
  assert.ok(lines.some((l) => /^DOMAIN +chat\.example\.com$/.test(l)), text)
  assert.ok(lines.some((l) => /^STORAGE_DRIVER +disk$/.test(l)), text)
  assert.ok(lines.some((l) => /^COMPOSE_PROFILES +caddy,voice$/.test(l)), 'the guide\'s profiles shown (0.10.0 K9c)')
  assert.ok(lines.some((l) => /^MINIO_ENDPOINT +unset$/.test(l)), 'empty is unset')
  assert.ok(!text.includes('/some/path') && !text.includes('x=1'), 'PUBLIC_URL as its host only')
  // In the order names first appear, each once, the last value counting (CLOUDFLARE_TUNNEL_TOKEN is set later)
  assert.equal(lines.filter((l) => l.startsWith('CLOUDFLARE_TUNNEL_TOKEN')).length, 1)
  assert.deepEqual(lines.map((l) => l.split(/ +/)[0]).slice(0, 4), ['PUBLIC_URL', 'COMPOSE_PROFILES', 'DOMAIN', 'CLOUDFLARE_TUNNEL_TOKEN'])
})

test('SLANDR_INSTALL and COMPOSE_PROFILES show only in their expected forms: a profile nobody knows, or a kind nobody knows, isn\'t named', () => {
  const lines = envNames([['COMPOSE_PROFILES', 'caddy,my-secret-thing'], ['SLANDR_INSTALL', 'hunter2hunter2']])
  assert.deepEqual(lines.map((l) => l.replace(/ +/g, ' ')), ['COMPOSE_PROFILES set (with a profile not in the guide)', 'SLANDR_INSTALL set (not a known kind)'])
  assert.deepEqual(envNames([['SLANDR_INSTALL', 'coolify'], ['COMPOSE_PROFILES', 'voice']]).map((l) => l.replace(/ +/g, ' ')), ['SLANDR_INSTALL coolify', 'COMPOSE_PROFILES voice'])
})

test('a "name" that isn\'t a setting\'s is never shown, only counted (a key in base64 split at its padding, a pasted secret)', () => {
  const lines = envNames([['dGhpcyBpcyBhIHNlY3JldA', '='], ['sk-ant-api03-abcdefghijklmnop', ''], ['export FOO', 'x'], ['STORAGE_DRIVER', 'disk']])
  assert.deepEqual(lines.map((l) => l.replace(/ +/g, ' ')), ['STORAGE_DRIVER disk', '(3 lines not named as a setting, left out)'])
})

test('an allowlisted value not of its expected form is "set", not shown', () => {
  const lines = envNames([['STORAGE_DRIVER', 'disk # hunter2hunter2'], ['DOMAIN', 'chat.example.com password=hunter2'], ['PUBLIC_URL', 'not a url hunter2hunter2'], ['PUBLIC_URL', 'https://user:hunter2hunter2@chat.example.com']])
  const text = lines.join('\n')
  assert.ok(!text.includes('hunter2'), text)
  assert.ok(lines.some((l) => /^PUBLIC_URL +chat\.example\.com$/.test(l)), 'a password in PUBLIC_URL never shows, its host does')
  assert.ok(lines.some((l) => /^STORAGE_DRIVER +set \(not a known value\)$/.test(l)))
})

test("the templates' settings files, as names: every name in deploy/.env.example once, no value but the allowlist's", () => {
  const file = readFileSync(path.join(DEPLOY, '.env.example'), 'utf8')
  const entries = file.split('\n').filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
  const lines = envNames(entries)
  assert.equal(lines.length, new Set(entries.map(([n]) => n)).size)
  for (const line of lines) assert.match(line, /^[A-Z][A-Z0-9_]* +(set|unset|slandr\.example|disk|caddy)$/, line)
})

test('the derived words (K9-D3): voice, TURN on 443 and the profiles, from settings never shown by value', () => {
  const env = (o) => (n) => o[n]
  assert.deepEqual(derivedSettings(env(HONEST_ENV)), ['Voice: on, beside Slandr', 'TURN on 443: on', 'Running beside Slandr: Caddy, voice'])
  assert.deepEqual(derivedSettings(env({ COMPOSE_PROFILES: 'tunnel', LIVEKIT_URL: 'wss://lk.example.org/?key=inline-livekit-secret', TURN: 'true' })),
    ['Voice: on, elsewhere', 'TURN on 443: off (TURN=true, but TURN_DOMAIN is empty)', 'Running beside Slandr: the tunnel'])
  assert.deepEqual(derivedSettings(env({ COMPOSE_PROFILES: '', TURN_DOMAIN: 'turn.example.org' })),
    ['Voice: off', 'TURN on 443: on in the settings, but it needs Caddy and voice here', "Running beside Slandr: none of the guide's profiles"])
  assert.deepEqual(derivedSettings(env({})), ['Voice: off', 'TURN on 443: off', 'Running beside Slandr: no profiles set'])
  assert.equal(derivedSettings(env({ COMPOSE_PROFILES: 'caddy,hunter2hunter2,claude-bot,caddy' }))[2], 'Running beside Slandr: Caddy, the Claude bot and 1 other profile')
  assert.equal(derivedSettings(env({ COMPOSE_PROFILES: 'mine' }))[2], 'Running beside Slandr: 1 other profile')
})

test("the mail server's line: host, port and encryption; the user name and password as set or unset", () => {
  assert.equal(mailWords({ host: 'mail.example.org', port: 465, encryption: 'tls', username: 'ada@example.org', password: 'hunter2hunter2' }),
    'Mail server: mail.example.org, port 465, TLS; user name set, password set')
  assert.equal(mailWords({ host: 'smtp.example.org', port: 587, encryption: 'starttls' }), 'Mail server: smtp.example.org, port 587, STARTTLS; user name unset, password unset')
  assert.equal(mailWords({ host: '' }), 'Mail server: not set')
  assert.equal(mailWords({ host: 'smtps://ada:hunter2@mail', port: 99999, encryption: 'rot13' }), 'Mail server: set (not a host name), no port, encryption not set; user name unset, password unset')
})

test("the machine's memory as people know its size (a 4 GB droplet read as 3 GB)", () => {
  assert.equal(memoryWords(4005032), 'about 4 GB (3,911 MB seen)')
  assert.equal(memoryWords(8245824), 'about 8 GB (8,053 MB seen)') // a Pi 5's 8 GB
  assert.equal(memoryWords(2014000), 'about 2 GB (1,967 MB seen)')
  assert.equal(memoryWords(1004000), 'about 1 GB (980 MB seen)')
  assert.equal(memoryWords(480000), '469 MB')
  assert.equal(memoryWords(0), 'not known')
  assert.equal(memoryWords(Number.NaN), 'not known')
})

test('the install kind in words (K9-D4), and one this version does not know', () => {
  assert.equal(installWords('coolify'), 'Coolify')
  assert.equal(installWords('digitalocean'), "DigitalOcean's one-click image")
  assert.equal(installWords('constructor'), 'not known')
  assert.equal(installWords('hunter2hunter2'), 'not known')
  assert.equal(installWords(undefined), 'not known')
})

test('the text: the title, the reminder, the sections in their order with ## headings, each in a block', () => {
  const madeAt = new Date('2026-11-08T17:04:09Z')
  const text = renderReport([
    { id: 'errors', lines: ['one error'] },
    { id: 'slandr', lines: ['Version  0.10.0'] },
    { id: 'settings', lines: [] },
    { id: 'slandr', lines: ['Built  release'] },
  ], { madeAt, form: 'machine' })
  assert.equal(text, [
    '# Slandr support report',
    '',
    'Made 2026-11-08 17:04 UTC, on the machine (deploy/slandr report).',
    'Read it before you share it. Secrets were taken out by their names, their values and their shapes; one in a shape nobody listed could still be here. Nothing has been sent anywhere.',
    '',
    '## Slandr and the install',
    '',
    '```',
    'Version  0.10.0',
    'Built  release',
    '```',
    '',
    '## Settings',
    '',
    '```',
    '(nothing)',
    '```',
    '',
    '## Errors in the last 24 hours',
    '',
    '```',
    'one error',
    '```',
    '',
  ].join('\n'))
  assert.match(renderReport([], { madeAt, form: 'app' }), /^Made 2026-11-08 17:04 UTC, in the app \(Health, Save a support report\)\.$/m)
  assert.deepEqual(REPORT_SECTIONS.map((s) => s.id), ['slandr', 'machine', 'doctor', 'voice', 'health', 'voice-browser', 'settings', 'errors', 'app', 'missing'])
})

test("a line can't end its block or start a heading, and every line is cleaned once more and cut", () => {
  const text = renderReport([{ id: 'errors', lines: ['a ``` b', '## Slandr\n```', `bot slandr_Q2xhbmRyQm90VG9rZW5WYWx1ZTEyMzQ1Njc4 and x-api-key: sk-ant-api03-Zm9vYmFyYmF6cXV4MTIz`, 'x'.repeat(5000), 'doctor: DNS points to 203.0.113.7  '] }], { madeAt: new Date(0), form: 'app' })
  const body = text.slice(text.indexOf('## Errors'))
  assert.match(body, /^## Errors in the last 24 hours\n\n````\n/)
  assert.equal(body.split('\n').filter((l) => /^`{4}$/.test(l)).length, 2, 'the fence is longer than any run inside')
  assert.ok(!text.includes('slandr_Q2xh') && !text.includes('sk-ant-api03'), text)
  assert.ok(text.includes('bot ‹token› and x-api-key: ‹secret›'))
  assert.ok(body.split('\n').every((l) => l.length <= 1000))
  assert.ok(text.includes('doctor: DNS points to 203.0.113.7\n'), "the machine's own address kept, trailing space trimmed")
})
