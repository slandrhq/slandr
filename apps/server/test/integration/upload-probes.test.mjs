// Uploads shaped to reach a parser's flaw (0.9.21). A multipart boundary of 252 characters pinned the event loop in
// @fastify/busboy before 3.2.2 (one request and the server answered nobody until it was restarted): now it's answered
// at once and the server goes on answering. An SVG, or anything else that isn't a picture by its first bytes, never
// reaches sharp (whose librsvg had a memory bug; lib/pictureBytes.ts): refused as an avatar, kept as a plain download
// as an attachment, byte for byte, as it always was. A theme zip whose entries inflate far past what they declare
// (0.10.0 F6, S70) is refused at once with the damaged-package words, and the server goes on answering meanwhile:
// fflate inflated all of it on the event loop, about 2 s per MB uploaded.
import { gzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, setRank, query, deflatedZeros, zipByHand, watchHealth, BASE, ORIGIN, REPO } from './helpers.mjs'

const P = 'it-upload-probes'
await cleanupLeftovers(P)
const O = await signUp(P, 'owner', 'Probe Owner')
let serverId

/** A request with its own time limit: its status and how long it took, or 'timed out' */
async function within(ms, path, init = {}) {
  const started = Date.now()
  try {
    const res = await fetch(BASE + path, { ...init, signal: AbortSignal.timeout(ms) })
    return { status: res.status, json: await res.json().catch(() => null), ms: Date.now() - started }
  } catch (err) {
    return { status: err?.name === 'TimeoutError' ? 'timed out' : String(err), ms: Date.now() - started }
  }
}
const upload = (path, bytes, name, type) => {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type }), name)
  return within(15_000, path, { method: 'POST', body: form, headers: { cookie: O.cookie, origin: ORIGIN } })
}

try {
  // ------------------------------------------------------------ a 252-character boundary
  const boundary = 'a'.repeat(252)
  // Any byte that isn't in the boundary: the search's step (256, kept in a byte) was 0, so it never moved on
  const probe = (path) => within(5_000, path, {
    method: 'POST', body: Buffer.alloc(4096, 'z'),
    headers: { cookie: O.cookie, origin: ORIGIN, 'content-type': `multipart/form-data; boundary=${boundary}` },
  })
  const avatarProbe = await probe('/api/users/me/avatar')
  check('a 252-character boundary is answered at once (no file in it): 400', [400, true], [avatarProbe.status, avatarProbe.ms < 5_000])
  const health = await within(3_000, '/health')
  check('…and the server still answers', [200, 'ok'], [health.status, health.json?.status])

  // ------------------------------------------------------------ SVGs never reach sharp
  const svg = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#3d4f9a"/></svg>')
  const svgz = gzipSync(svg)
  const textFirst = Buffer.concat([Buffer.from('a line of plain text before the picture '), svg.subarray(svg.indexOf('<svg'))])
  const avatars = [await upload('/api/users/me/avatar', svg, 'me.svg', 'image/svg+xml'), await upload('/api/users/me/avatar', svgz, 'me.svgz', 'image/svg+xml'), await upload('/api/users/me/avatar', textFirst, 'me.png', 'image/png')]
  check('an SVG avatar is refused, gzipped or after some text too, saying to try a JPG, PNG, GIF or WebP', [[400, 400, 400], [true, true, true]],
    [avatars.map((r) => r.status), avatars.map((r) => /Try a JPG, PNG, GIF or WebP/.test(r.json?.message ?? r.json?.error ?? ''))])
  check('…and no avatar was kept', null, (await http(O.cookie, 'GET', '/api/auth/get-session')).json?.user?.image ?? null)

  const created = (await http(O.cookie, 'POST', '/api/servers', { name: 'Probe Server' })).json
  serverId = created.server.id
  const general = created.defaultChannelId
  for (const [what, bytes, name] of [['an SVG', svg, 'drawing.svg'], ['a gzipped SVG', svgz, 'drawing.svgz']]) {
    const up = await upload(`/api/attachments?channelId=${general}`, bytes, name, 'image/svg+xml')
    const a = up.json?.attachment
    const served = a ? await fetch(BASE + a.url, { headers: { cookie: O.cookie, origin: ORIGIN } }) : null
    const body = served ? Buffer.from(await served.arrayBuffer()) : Buffer.alloc(0)
    check(`${what} attachment is kept as a file, not a picture: its name, a download, byte for byte`, [201, false, name, 'application/octet-stream', 'attachment', true],
      [up.status, a?.image, a?.filename, served?.headers.get('content-type'), served?.headers.get('content-disposition')?.split(';')[0], body.equals(bytes)])
  }
  check('the server still answers', 200, (await within(3_000, '/health')).status)

  // ------------------------------------------------------------ theme zip bombs (0.10.0 F6, S70)
  // (a) a server's theme: theme.json says 16 KB, under 1 MB uploaded, and inflates to about 1 GB
  const gig = await deflatedZeros(1000)
  const bombA = zipByHand([{ name: 'theme.json', method: 8, size: 16 * 1024, data: gig }])
  // (b) an Admin's package: a real theme.json naming three fonts, each saying 600 KB and inflating to about 600 MB
  const { fonts: _, ...arcade } = JSON.parse(readFileSync(`${REPO}/apps/server/test/integration/fixtures/themes/arcade.slandr-theme.json`, 'utf8'))
  const named = ['one', 'two', 'three']
  const themeJson = Buffer.from(JSON.stringify({ ...arcade, name: 'Probe Bomb', fonts: named.map((n) => ({ family: `Probe ${n}`, file: `fonts/${n}.woff2`, weight: 400 })) }))
  const six = await deflatedZeros(600)
  const bombB = zipByHand([{ name: 'theme.json', method: 0, size: themeJson.length, data: themeJson }, ...named.map((n) => ({ name: `fonts/${n}.woff2`, method: 8, size: 600 * 1024, data: six }))])
  check('the bombs are what they say: (a) under 1 MB, (b) under 2 MB', [true, true], [bombA.length < 1024 * 1024, bombB.length < 2 * 1024 * 1024])
  await setRank(O.id, 'admin')
  const watch = watchHealth()
  const themed = (path, bytes) => upload(path, bytes, 'bomb.zip', 'application/zip')
  const answers = await Promise.all([
    themed(`/api/servers/${serverId}/themes`, bombA), themed(`/api/servers/${serverId}/themes?check=1`, bombA), themed(`/api/servers/${serverId}/themes`, bombA),
    themed('/api/instance/themes', bombB), themed('/api/instance/themes?check=1', bombB),
  ])
  const longest = await watch.stop()
  const refusal = (r) => (r.json?.checks ?? []).filter((c) => !c.ok).map((c) => c.text)
  check('three server themes that inflate to a gigabyte, sent at once: each 400, the package damaged', [[400, 400, 400], [true, true, true]],
    [answers.slice(0, 3).map((r) => r.status), answers.slice(0, 3).map((r) => refusal(r).join() === 'The package can’t be opened. It may be damaged.')])
  check('…two Admin packages whose fonts inflate to 600 MB each: 400, the fonts damaged', [[400, 400], [true, true]],
    [answers.slice(3).map((r) => r.status), answers.slice(3).map((r) => refusal(r).includes('The package’s fonts can’t be opened. It may be damaged.'))])
  check('…every one answered within a second (fflate: about 2 s each, one after another)', true, answers.every((r) => r.ms < 1000) || answers.map((r) => r.ms))
  check('…and /health answered within half a second all the while', true, longest < 500 || longest)
  check('…and nothing was kept', [0, 0], [(await query(`select count(*)::int n from server_themes where server_id = $1`, [serverId]))[0].n, (await query(`select count(*)::int n from instance_themes where name = 'Probe Bomb'`))[0].n])
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  if (serverId) await http(O.cookie, 'DELETE', `/api/servers/${serverId}`)
  await deleteAccount(O)
}
await finish()
