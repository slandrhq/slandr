// 0.9.21: the desktop app's packages behind sign-in. nginx asks GET /api/desktop/allowed (auth_request) before it serves
// anything under /desktop/ while DESKTOP_DOWNLOADS is signed-in: 204 for a signed-in session of an account that isn't
// deactivated, 401 for nobody, a deactivated account, a bot's token or a cookie that isn't a session.
// With WEB_URL set (CI: the web image on the runner, its API this one, a placeholder latest.yml in /srv/desktop) it
// asks nginx too, in the mode DESKTOP_DOWNLOADS names (signed-in unless set): 401 and the page that says to sign in,
// 200 with a session, 206 for a range of it (the updater's differential download); open, 200 for anyone. The update
// file's signature beside it (0.10.0 K10, a placeholder latest.yml.sig) passes the same gate: the app asks for both
// with the same session.
// With DESKTOP_SOURCE too (1.0.0; CI: an archive of that name in /srv/desktop/source with its .sha256, index.html,
// index.json, SHA256SUMS, and a link sneaky.yml → ../latest.yml): the source folder answers anyone in either mode,
// as text, JSON and gzip; paths that leave it are answered by the rule of where they land; the link isn't followed;
// 300 archive downloads at once from one address all answer, while the updater's latest.yml keeps answering.
import nodeHttp from 'node:http'
import { createHash } from 'node:crypto'
import { check, finish, http, signUp, signIn, deleteAccount, cleanupLeftovers, PASSWORD, ORIGIN, BASE } from './helpers.mjs'

const P = 'it-desktopdl'
await cleanupLeftovers(P)
const users = []
const WEB = process.env.WEB_URL
const MODE = process.env.DESKTOP_DOWNLOADS ?? 'signed-in'
const PACKAGE = process.env.DESKTOP_PACKAGE ?? 'latest.yml'
const SIGNATURE = process.env.DESKTOP_SIGNATURE ?? `${PACKAGE}.sig`
const SOURCE = process.env.DESKTOP_SOURCE
/** A GET with the path exactly as written (fetch would tidy ../ and %2e%2e away before sending): status and body. */
const raw = (path, headers = {}) => new Promise((resolve, reject) => {
  const url = new URL(WEB)
  const req = nodeHttp.request({ host: url.hostname, port: url.port || 80, path, method: 'GET', headers }, (res) => {
    const body = []
    res.on('data', (c) => body.push(c))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(body) }))
  })
  req.on('error', reject)
  req.setTimeout(15_000, () => req.destroy(new Error(`${path}: no answer in 15 s`)))
  req.end()
})

const allowed = (headers = {}) => fetch(`${BASE}/api/desktop/allowed`, { headers: { Origin: ORIGIN, ...headers } })

try {
  const A = await signUp(P, 'a', 'Ada Desktop', { host: false }), D = await signUp(P, 'd', 'Dee Deactivated', { host: false })
  const H = await signUp(P, 'h', 'Hal Botmaker')
  users.push(A, D, H)

  // ------------------------------------------------------------ the API's answer
  const nobody = await allowed()
  check('signed out: 401, never kept', [401, 'no-store'], [nobody.status, nobody.headers.get('cache-control')])
  const yes = await allowed({ Cookie: A.cookie })
  check('signed in: 204, nothing in it, never kept', [204, '', 'no-store'], [yes.status, await yes.text(), yes.headers.get('cache-control')])
  check('a cookie that isn’t a session: 401', 401, (await allowed({ Cookie: 'better-auth.session_token=not-a-session' })).status)

  const off = await http(D.cookie, 'POST', '/api/users/me/deactivate', { password: PASSWORD })
  const again = await signIn(D.email)
  check('a deactivated account, signed in again: 401', [200, 200, 401], [off.status, again.status, (await allowed({ Cookie: again.cookie })).status])
  D.cookie = again.cookie

  const made = await http(H.cookie, 'POST', '/api/bots', { name: 'Download Bot' })
  check('a bot’s token: 401 (nothing to install for a bot)', [201, 401], [made.status, (await allowed({ Authorization: `Bearer ${made.json?.token}` })).status])
  if (made.json?.bot?.id) await http(H.cookie, 'DELETE', `/api/bots/${made.json.bot.id}`)

  // ------------------------------------------------------------ nginx in front (the web image)
  if (!WEB) console.log('  SKIP  nginx in front (WEB_URL isn’t set: CI runs the web image for it)')
  else if (MODE === 'open') {
    const anyone = await fetch(`${WEB}/desktop/${PACKAGE}`)
    check('DESKTOP_DOWNLOADS=open: anyone gets a package, signed in or not', [200, 200], [anyone.status, (await fetch(`${WEB}/desktop/${PACKAGE}`, { headers: { Cookie: A.cookie } })).status])
    check('DESKTOP_DOWNLOADS=open: and its signature', [200, 200], [(await fetch(`${WEB}/desktop/${SIGNATURE}`)).status, (await fetch(`${WEB}/desktop/${SIGNATURE}`, { headers: { Cookie: A.cookie } })).status])
  } else {
    const out = await fetch(`${WEB}/desktop/${PACKAGE}`)
    const page = await out.text()
    check('signed out, a package is 401 with the page that says to sign in', [401, true, true, 'no-store'],
      [out.status, /text\/html/.test(out.headers.get('content-type') ?? ''), page.includes('Sign in to download Slandr') && page.includes('href="/login"'), out.headers.get('cache-control')])
    const inside = await fetch(`${WEB}/desktop/${PACKAGE}`, { headers: { Cookie: A.cookie } })
    const ranged = await fetch(`${WEB}/desktop/${PACKAGE}`, { headers: { Cookie: A.cookie, Range: 'bytes=0-3' } })
    check('signed in, it’s served (private: no cache in between keeps it), and a range of it (the updater’s differential download)', [200, 'private, no-cache', 206, 4],
      [inside.status, inside.headers.get('cache-control'), ranged.status, (await ranged.arrayBuffer()).byteLength])
    check('a deactivated account’s session: 401', 401, (await fetch(`${WEB}/desktop/${PACKAGE}`, { headers: { Cookie: D.cookie } })).status)
    const sigOut = await fetch(`${WEB}/desktop/${SIGNATURE}`), sigIn = await fetch(`${WEB}/desktop/${SIGNATURE}`, { headers: { Cookie: A.cookie } })
    check('the update file’s signature: 401 signed out, 200 signed in with its bytes as they are', [401, 200, 'private, no-cache', true],
      [sigOut.status, sigIn.status, sigIn.headers.get('cache-control'), (await sigIn.text()).startsWith('{"format":"slandr-update-signature/1"')])
    check('a file that isn’t there, signed in: 404 (signed out: 401, saying nothing of what’s there)', [404, 401],
      [(await fetch(`${WEB}/desktop/nothing-here.exe`, { headers: { Cookie: A.cookie } })).status, (await fetch(`${WEB}/desktop/nothing-here.exe`)).status])
    if (SOURCE) check('the page that says to sign in says where the source is, open to anyone (1.0.0)', true, page.includes('href="/desktop/source/"'))
  }

  // ------------------------------------------------------------ the source, open to anyone (1.0.0)
  if (WEB && !SOURCE) console.log('  SKIP  the source folder (DESKTOP_SOURCE isn’t set: CI puts one in /srv/desktop/source)')
  else if (WEB) {
    const index = await raw('/desktop/source/')
    check(`${MODE}: signed out, /desktop/source/ is the index page, public for 5 minutes`, [200, true, 'public, max-age=300', true],
      [index.status, /^text\/html/.test(index.headers['content-type'] ?? ''), index.headers['cache-control'], index.body.toString('utf8').includes(SOURCE)])
    const bare = await raw('/desktop/source')
    check(`${MODE}: /desktop/source without its slash: to the folder, as a path`, [301, '/desktop/source/'], [bare.status, bare.headers.location])
    const json = await raw('/desktop/source/index.json'), sums = await raw('/desktop/source/SHA256SUMS')
    check(`${MODE}: index.json as JSON, SHA256SUMS as text`, [200, true, 200, true],
      [json.status, /^application\/json/.test(json.headers['content-type'] ?? ''), sums.status, /^text\/plain/.test(sums.headers['content-type'] ?? '')])
    const archive = await raw(`/desktop/source/${SOURCE}`), side = await raw(`/desktop/source/${SOURCE}.sha256`)
    const sum = createHash('sha256').update(archive.body).digest('hex')
    check(`${MODE}: signed out, the archive as gzip, its bytes those its .sha256 and SHA256SUMS name`, [200, 'application/gzip', true, true],
      [archive.status, archive.headers['content-type'], side.body.toString('utf8') === `${sum}  ${SOURCE}\n`, sums.body.toString('utf8').includes(`${sum}  ${SOURCE}`)])
    check(`${MODE}: and with a session, the same`, 200, (await raw(`/desktop/source/${SOURCE}`, { Cookie: A.cookie })).status)
    // Paths that leave the folder land in /desktop/'s rule, exactly as the plain path does there
    const plain = (await raw(`/desktop/${PACKAGE}`)).status, plainManifest = (await raw('/desktop/desktop.json')).status
    const tricks = [`/desktop/source/../${PACKAGE}`, `/desktop/source/%2e%2e/${PACKAGE}`, `/desktop/source/%2E%2E/${PACKAGE}`, `/desktop/source/.%2e/${PACKAGE}`, `/desktop/source/%2e%2e%2f${PACKAGE}`, `/desktop/source/..%2f${PACKAGE}`, `/desktop/source/./../${PACKAGE}`]
    const landed = []
    for (const t of tricks) landed.push((await raw(t)).status)
    check(`${MODE}: ../, %2e%2e and the like out of source/ answer as /desktop/${PACKAGE} does signed out (${plain})`, tricks.map(() => true), landed.map((s) => s === plain || s === 400))
    check(`${MODE}: …and //.. as /desktop/desktop.json does (${plainManifest})`, true, [plainManifest, 400].includes((await raw('/desktop/source//../desktop.json')).status))
    const link = await raw('/desktop/source/sneaky.yml')
    check(`${MODE}: a link in source/ to ../${PACKAGE} isn't followed (403 or 404), and its bytes never come back`, [true, false], [[403, 404].includes(link.status), link.body.toString('utf8').includes('version: 0.0.0-ci')])
    // A campus behind one address: 300 downloads at once, no 429; the updater's own file keeps answering meanwhile
    const many = Promise.all(Array.from({ length: 300 }, () => raw(`/desktop/source/${SOURCE}`).then((r) => r.status, () => 0)))
    const updater = await raw(`/desktop/${PACKAGE}`, { Cookie: A.cookie })
    const statuses = await many
    check(`${MODE}: 300 archive downloads at once from one address: all 200; latest.yml with a session meanwhile: 200`, [300, 200],
      [statuses.filter((s) => s === 200).length, updater.status])
  }
} finally {
  for (const u of users) await deleteAccount(u)
}
await finish()
