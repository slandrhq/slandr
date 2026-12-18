// Server icons (4.1): made from letters (or a symbol) on a color, or an
// uploaded image; a new image shows, and switching back keeps both.
import { createRequire } from 'node:module'
import { check, finish, http, signUp, deleteAccount, cleanupLeftovers, query, joinByInvite, BASE, ORIGIN, REPO } from './helpers.mjs'

const sharp = createRequire(`${REPO}/apps/server/package.json`)('sharp')
const P = 'it-srvicons'
await cleanupLeftovers(P)

const O = await signUp(P, 'owner', 'Otto Owner'), U = await signUp(P, 'user', 'Una User')
try {
  const created = await http(O.cookie, 'POST', '/api/servers', { name: 'Tile Swap', iconColor: 'ocean', iconLabel: '★' })
  const id = created.json.server.id
  check('create with a made icon', [201, 'ocean', '★'], [created.status, created.json.server.iconColor, created.json.server.iconLabel])
  await joinByInvite(O, id, U)
  const listed = async (who = U) => (await http(who.cookie, 'GET', '/api/servers')).json.servers.find((s) => s.id === id)
  check('members see it', ['ocean', '★', null], await listed().then((s) => [s.iconColor, s.iconLabel, s.iconStyle]))

  const patch = (body, who = O) => http(who.cookie, 'PATCH', `/api/servers/${id}`, body)
  check('change the color and letters', [200, 'violet', 'TS'], await patch({ iconColor: 'violet', iconLabel: 'TS' }).then((r) => [r.status, r.json.server.iconColor, r.json.server.iconLabel]))
  check('an emoji counts as one', 200, (await patch({ iconLabel: '👩‍💻' })).status)
  check('empty means the initials', null, (await patch({ iconLabel: '  ' })).json.server.iconLabel)
  check('at most two', 400, (await patch({ iconLabel: 'ABC' })).status)
  check('only the ten colors', 400, (await patch({ iconColor: 'teal' })).status)
  check('members without Manage server cannot', 403, (await patch({ iconColor: 'plum' }, U)).status)

  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3d4f9a' } }).png().toBuffer()
  const form = new FormData()
  form.append('file', new Blob([png]), 'icon.png')
  const up = await fetch(BASE + `/api/servers/${id}/icon`, { method: 'POST', headers: { Cookie: O.cookie, Origin: ORIGIN }, body: form })
  const upJson = await up.json()
  check('upload an image: it shows', [200, 'upload', true], [up.status, upJson.server.iconStyle, !!upJson.server.iconUrl])
  check('back to color and letters, keeping the image', ['made', true, 'violet'], await patch({ iconStyle: 'made' }).then((r) => [r.json.server.iconStyle, !!r.json.server.iconUrl, r.json.server.iconColor]))
} catch (err) {
  check('suite completed', true, String(err?.stack ?? err))
} finally {
  for (const u of [O, U]) {
    for (const s of await query(`select id from servers where owner_id = $1`, [u.id])) await http(u.cookie, 'DELETE', `/api/servers/${s.id}`)
    await deleteAccount(u)
  }
}
await finish()
