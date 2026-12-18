// The web image's security headers (0.10.0 K6, §3.13): for each path in apps/server/test/security-headers.json, asked
// plain and with X-Forwarded-Proto: https, the policy and the other six headers exactly as that list has them, each
// once (a second copy only where the list names it); the policy the same bytes whatever Host a request names; and an
// answer only one account sees carrying nothing a shared computer's browser could keep.
// With WEB_URL set (CI: the web image on the runner, its API this one); nothing to check without it.
//   WEB_LIVEKIT_CSP   the LIVEKIT_CSP the web container was started with (default empty)
//   WEB_SIGN_UP_CHECK_PROVIDER  the SIGN_UP_CHECK_PROVIDER it was started with (0.10.0 k4d; default empty): the app's
//                     frame-src gains 'self', and each path's 'withProvider' answer stands; while hCaptcha isn't
//                     offered (0.10.0 k4d-hide, @slandr/shared's HCAPTCHA_OFFERED), hcaptcha answers as empty does
//   WEB_VIA_CADDY=1   WEB_URL is Caddy in front of the web image (https): Strict-Transport-Security on every answer
import http from 'node:http'
import https from 'node:https'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { REPO, BASE, ORIGIN, check, finish, signUp, deleteAccount, cleanupLeftovers } from './helpers.mjs'

const WEB = process.env.WEB_URL
const LIST = JSON.parse(readFileSync(`${REPO}/apps/server/test/security-headers.json`, 'utf8'))
const LIVEKIT_CSP = process.env.WEB_LIVEKIT_CSP ?? ''
const VIA_CADDY = process.env.WEB_VIA_CADDY === '1'
const { HCAPTCHA_OFFERED } = await import(`${REPO}/packages/shared/dist/index.js`)
const PROVIDER = HCAPTCHA_OFFERED ? process.env.WEB_SIGN_UP_CHECK_PROVIDER ?? '' : ''
/** A path's answer: its own, or the one it gives while a provider is allowed */
const answerOf = (entry) => (PROVIDER && entry.withProvider ? { ...entry, ...entry.withProvider } : entry)
const P = 'it-sechead'

/** A request with its raw headers (fetch joins a header sent twice into one), and a Host of our choosing. */
function ask(path, { headers = {}, host } = {}) {
  const url = new URL(path, WEB)
  const lib = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method: 'GET', headers: { ...(host && { Host: host }), ...headers }, rejectUnauthorized: false, setHost: !host }, (res) => {
      const raw = {}
      for (let i = 0; i < res.rawHeaders.length; i += 2) (raw[res.rawHeaders[i].toLowerCase()] ??= []).push(res.rawHeaders[i + 1])
      const body = []
      res.on('data', (c) => body.push(c))
      res.on('end', () => resolve({ status: res.statusCode, raw, body: Buffer.concat(body).toString('utf8') }))
    })
    req.on('error', reject)
    req.setTimeout(10_000, () => req.destroy(new Error(`${path}: no answer in 10 s`)))
    req.end()
  })
}

/** What the list says a path answers with, header by header (each an array of the values, in no order). */
function expected(entry, secure) {
  const want = {}
  for (const name of LIST.headers) {
    const values = []
    const every = LIST.every[name]
    const instead = entry.instead?.[name]
    if (instead !== undefined) values.push(instead)
    else if (every !== undefined) values.push(every.replace('${LIVEKIT_CSP}', LIVEKIT_CSP).replace('${SIGN_UP_CHECK_FRAME}', PROVIDER ? " 'self'" : ''))
    if (secure && LIST.https[name] !== undefined) values.push(LIST.https[name])
    for (const also of entry.also?.[name] ?? []) values.push(also)
    want[name] = values.sort()
  }
  return want
}
const got = (res) => Object.fromEntries(LIST.headers.map((name) => [name, [...(res.raw[name] ?? [])].sort()]))

if (!WEB) {
  console.log('  SKIP  the web image’s headers (WEB_URL isn’t set: CI runs the web image for it)')
  await finish()
}

await cleanupLeftovers(P)
const users = []
try {
  const U = await signUp(P, 'user', 'Sec Head')
  users.push(U)
  // A picture of theirs, for a /media/ answer that isn't a 404
  const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
  const form = new FormData()
  form.append('file', new Blob([await sharp({ create: { width: 16, height: 16, channels: 3, background: '#3d4f9a' } }).png().toBuffer()]), 'me.png')
  await fetch(`${BASE}/api/users/me/avatar`, { method: 'POST', headers: { Cookie: U.cookie, Origin: ORIGIN }, body: form })
  const me = await (await fetch(`${BASE}/api/users/me`, { headers: { Cookie: U.cookie } })).json()
  const avatar = me.user?.image ?? me.image
  // A built file and a font, as the page names them
  const index = (await ask('/index.html')).body
  const asset = index.match(/\/assets\/[^"']+\.js/)?.[0]
  const css = index.match(/\/assets\/[^"']+\.css/)?.[0]
  const font = css ? (await ask(css)).body.match(/\/fonts\/[^)"'?#]+/)?.[0] : undefined
  const fill = { '{asset}': asset, '{font}': font, '{avatar}': avatar }
  check('the page names a built file, a font and the account’s picture', [true, true, true], [!!asset, !!font, /^\/media\//.test(avatar ?? '')])

  for (const listed of LIST.paths) {
    const entry = answerOf(listed)
    const path = fill[entry.path] ?? entry.path
    if (!path) continue
    const label = `${entry.signedIn ? 'signed in, ' : ''}${path}`
    const cookie = entry.signedIn ? { Cookie: U.cookie } : {}
    for (const secure of VIA_CADDY ? [true] : [false, true]) {
      const res = await ask(path, { headers: { ...cookie, ...(secure && !VIA_CADDY && { 'X-Forwarded-Proto': 'https' }) } })
      const how = VIA_CADDY ? 'through Caddy' : secure ? 'as https' : 'plain'
      if (entry.status) check(`${label} (${how}): answers ${entry.status.join(' or ')}`, true, entry.status.includes(res.status) || res.status)
      check(`${label} (${how}): its security headers, each once, as the list has them`, expected(entry, secure), got(res))
      if (entry.noCache) check(`${label} (${how}): no ETag or Last-Modified`, [undefined, undefined], [res.raw.etag, res.raw['last-modified']])
    }
  }

  // The policy is the same bytes whatever Host a request names (H1: it was built from it, and a request could write
  // its own text into its own answer's policy). Through Caddy the Host picks the site, so asked of the web image alone.
  if (!VIA_CADDY) {
    const policy = expected({}, false)['content-security-policy']
    // (nginx refuses a Host with a space as a bad request, but lets ';' through, which ended a directive and began one)
    for (const host of ['evil.example;script-src', 'x;report-uri', 'localhost', '192.168.1.5:8080', '[2001:db8::5]:8080'])
      check(`Host: ${host}: the same policy`, policy, [...((await ask('/', { host })).raw['content-security-policy'] ?? [])].sort())
  }
} catch (err) {
  check(`ran without errors (${String(err).split('\n')[0]})`, true, false)
} finally {
  for (const u of users) await deleteAccount(u)
}
await finish()
